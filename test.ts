import { readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import {
  AgentSurface,
  BindingTier,
  XmemoryClient,
  KEY_FIELDS_MADE_REQUIRED,
  SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY,
  SchemaRejectedError,
  type SchemaNotice,
  WriteRejectedError,
  XmemoryAPIError,
  XmemoryHealthCheckError,
  SetupFormat,
  StepKind,
  FragmentMerge,
  type StepKindValue,
  InstanceHandle,
  xmemoryInstance,
  SchemaType,
  type AddRelation,
  type MigrationOp,
  type SkippedOutOfScope,
  type FieldMergeContradiction,
  type OrphanedRecord,
  type ReadResult,
  type UnstoredFieldValue,
  type WriteMutation,
  type AsyncWriteResult,
  type WriteResult,
  type WriteStatusResult,
  type WriteOptions,
  type WriteContextOptions,
  type StructuredWriteOptions,
  type RequestOptions,
  type WriteError,
  type ExtractionLogic,
  type WriteScope,
} from "./src/index.js";
import { CLIENT_HEADER, buildClientIdentity, withClientHeader } from "./src/client.js";
import { VERSION } from "./src/version.js";
import type * as PublicApi from "./src/index.js";

const errors: string[] = [];

function check(name: string, ok: boolean) {
  if (!ok) errors.push(name);
}

// Core exports exist
check("XmemoryClient", typeof XmemoryClient === "function");
check("XmemoryAPIError", typeof XmemoryAPIError === "function");
check("XmemoryHealthCheckError", typeof XmemoryHealthCheckError === "function");
check("InstanceHandle", typeof InstanceHandle === "function");
check("xmemoryInstance", typeof xmemoryInstance === "function");

// SchemaType enum
check("SchemaType.YML === 0", SchemaType.YML === 0);
check("SchemaType.JSON === 1", SchemaType.JSON === 1);

// Client is constructable (no health check)
const client = new XmemoryClient({ url: "http://localhost:9999", apiKey: "test" });
check("client instanceof XmemoryClient", client instanceof XmemoryClient);

// admin namespace has expected methods
check("admin.listClusters", typeof client.admin.listClusters === "function");
check("admin.getCluster", typeof client.admin.getCluster === "function");
check("admin.createInstance", typeof client.admin.createInstance === "function");
check("admin.listInstances", typeof client.admin.listInstances === "function");
check("admin.getInstance", typeof client.admin.getInstance === "function");
check("admin.deleteInstance", typeof client.admin.deleteInstance === "function");
check("admin.getInstanceSchema", typeof client.admin.getInstanceSchema === "function");
check("admin.updateInstanceSchema", typeof client.admin.updateInstanceSchema === "function");
check("admin.updateInstanceMetadata", typeof client.admin.updateInstanceMetadata === "function");
check("admin.patchInstanceMetadata", typeof client.admin.patchInstanceMetadata === "function");
check("admin.getSetupInstructions", typeof client.admin.getSetupInstructions === "function");
check("instance.setupInstructions", typeof client.instance("i").setupInstructions === "function");
check("admin.generateSchema", typeof client.admin.generateSchema === "function");

// instance() returns InstanceHandle with correct id
const inst = client.instance("test-id");
check("inst instanceof InstanceHandle", inst instanceof InstanceHandle);
check("inst.id === 'test-id'", inst.id === "test-id");

// InstanceHandle has expected methods
check("inst.read", typeof inst.read === "function");
check("inst.write", typeof inst.write === "function");
check("inst.writeAsync", typeof inst.writeAsync === "function");
check("inst.writeStatus", typeof inst.writeStatus === "function");
check("no inst.extract", (inst as unknown as Record<string, unknown>).extract === undefined);
// The package no longer exports the extract-only call's types: tsc fails on either line below if one comes back.
// @ts-expect-error ExtractOptions is not exported
type RemovedExtractOptions = PublicApi.ExtractOptions;
// @ts-expect-error ExtractResult is not exported
type RemovedExtractResult = PublicApi.ExtractResult;
check("inst.getSchema", typeof inst.getSchema === "function");

// Error classes
try {
  throw new XmemoryAPIError("test", 400);
} catch (e) {
  check("XmemoryAPIError instanceof", e instanceof XmemoryAPIError);
  check("XmemoryAPIError instanceof Error", e instanceof Error);
  check("XmemoryAPIError.status", (e as XmemoryAPIError).status === 400);
}

try {
  throw new XmemoryHealthCheckError("health", 503);
} catch (e) {
  check("XmemoryHealthCheckError instanceof XmemoryAPIError", e instanceof XmemoryAPIError);
  check("XmemoryHealthCheckError instanceof XmemoryHealthCheckError", e instanceof XmemoryHealthCheckError);
}

// ---------------------------------------------------------------------------
// Mock-fetch helper
// ---------------------------------------------------------------------------

type FetchFn = typeof globalThis.fetch;

function mockFetch(
  handler: (
    url: string,
    init?: RequestInit,
  ) => { status: number; body: unknown; headers?: Record<string, string> },
): FetchFn {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const { status, body, headers } = handler(url, init);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...(headers ?? {}) },
    });
  }) as FetchFn;
}

// ---------------------------------------------------------------------------
// Test: Content-Type header only set when body is present
// ---------------------------------------------------------------------------

{
  let capturedHeaders: Record<string, string> = {};

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url, init) => {
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    if (url.endsWith("/healthz")) return { status: 200, body: {} };
    return { status: 200, body: { items: [{ id: "1" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });

  // GET request — should NOT have Content-Type
  await c.admin.listClusters();
  check("GET: no Content-Type header", capturedHeaders["Content-Type"] === undefined);
  check("GET: has Accept header", capturedHeaders["Accept"] === "application/json");

  // POST request with body — should have Content-Type
  const inst = c.instance("test-inst");
  await inst.write("hello");
  check("POST: has Content-Type header", capturedHeaders["Content-Type"] === "application/json");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: _requestOne throws when server returns multiple items
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => {
    return { status: 200, body: { items: [{ id: "1" }, { id: "2" }, { id: "3" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  let threwOnMultiple = false;
  let errorMsg = "";
  try {
    await c.admin.getCluster("some-cluster");
  } catch (e) {
    if (e instanceof XmemoryAPIError) {
      threwOnMultiple = true;
      errorMsg = e.message;
    }
  }
  check("_requestOne throws on multiple items", threwOnMultiple);
  check("_requestOne error mentions count", errorMsg.includes("got 3"));

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: the write options keep every option 3.26.0 declared, the deprecated ones marked so
// ---------------------------------------------------------------------------

{
  // tsc checks these lines: the options are exactly the ones 3.26.0 declared and the one 4.2.0 added, `writeContext`,
  // modifiers included (a type checker's identity, which tells `readonly` apart), so a call that type-checked against
  // 3.26.0 still does.
  type Exactly<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  const sameShape: Exactly<
    WriteOptions,
    {
      extractionLogic?: ExtractionLogic;
      diffEngine?: boolean;
      scope?: WriteScope;
      timeoutMs?: number;
      writeContext?: WriteContextOptions;
    }
  > = true;
  // The mutations form takes what it took (`RequestOptions`) and the same `writeContext`.
  const sameStructured: Exactly<StructuredWriteOptions, { timeoutMs?: number; writeContext?: WriteContextOptions }> =
    true;
  const sameContext: Exactly<WriteContextOptions, { referenceDate?: string; locale?: string; timezone?: string }> =
    true;
  const sameLogic: Exactly<ExtractionLogic, "fast" | "deep"> = true;
  const kept: WriteOptions = { diffEngine: true, extractionLogic: "fast" };
  // The option kept for the server's own use, the ignored extraction mode and its type are marked deprecated in the
  // declarations both builds publish, so hovering one shows the note and an editor's completion list strikes it
  // through. Each build's declarations are emitted here from its own config, as `npm run build` emits them, and
  // TypeScript reads the tag as an editor does: one in a comment's prose, or in a comment the build drops, is none.
  const declarationsOf = (config: string): ts.SourceFile => {
    const path = fileURLToPath(new URL(config, import.meta.url));
    const { config: json } = ts.readConfigFile(path, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(json, ts.sys, dirname(path));
    let declarations = "";
    ts.createProgram(parsed.fileNames, parsed.options).emit(
      undefined,
      (name, text) => {
        if (name.endsWith("/types.d.ts")) declarations = text;
      },
      undefined,
      true,
    );
    return ts.createSourceFile("types.d.ts", declarations, ts.ScriptTarget.Latest, true);
  };
  const optionDeprecated = (file: ts.SourceFile, interfaceName: string, optionName: string): boolean => {
    const options = file.statements.find(
      (node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === interfaceName,
    );
    const option = options?.members.find(
      (member) => member.name !== undefined && ts.isIdentifier(member.name) && member.name.text === optionName,
    );
    return option !== undefined && ts.getJSDocDeprecatedTag(option) !== undefined;
  };
  const typeDeprecated = (file: ts.SourceFile, typeName: string): boolean => {
    const alias = file.statements.find(
      (node): node is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(node) && node.name.text === typeName,
    );
    return alias !== undefined && ts.getJSDocDeprecatedTag(alias) !== undefined;
  };
  for (const config of ["./tsconfig.esm.json", "./tsconfig.cjs.json"]) {
    const file = declarationsOf(config);
    check(
      `WriteOptions: every option 3.26.0 declared and the one kept for the server deprecated (${config})`,
      sameShape &&
        sameStructured &&
        sameContext &&
        kept.diffEngine === true &&
        optionDeprecated(file, "WriteOptions", "diffEngine"),
    );
    check(
      `WriteOptions: extractionLogic kept and deprecated (${config})`,
      kept.extractionLogic === "fast" && optionDeprecated(file, "WriteOptions", "extractionLogic"),
    );
    check(
      `ExtractionLogic: still exported with its 3.26.0 members and deprecated (${config})`,
      sameLogic && typeDeprecated(file, "ExtractionLogic"),
    );
    // The other documented options stay undeprecated.
    check(
      `scope, timeoutMs not deprecated (${config})`,
      !optionDeprecated(file, "WriteOptions", "scope") && !optionDeprecated(file, "WriteOptions", "timeoutMs"),
    );
  }
}

// ---------------------------------------------------------------------------
// Test: the deprecated option is still sent as before
// ---------------------------------------------------------------------------

{
  let capturedBody: Record<string, unknown> = {};

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const inst = c.instance("test-inst");

  await inst.write("hello", { diffEngine: true });
  check("write: the option kept for the server is still sent", capturedBody["use_diff_engine"] === true);
  check("write: no second wire key for the option", !("diff_engine" in capturedBody));

  await inst.writeAsync("hello", { diffEngine: false });
  check("writeAsync: the option kept for the server is still sent", capturedBody["use_diff_engine"] === false);
  check("writeAsync: no second wire key for the option", !("diff_engine" in capturedBody));

  await inst.write("hello");
  check("write: the option is not sent when unset", !("use_diff_engine" in capturedBody));

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: when and where the text was written — sent only when given under `writeContext`, either input
// ---------------------------------------------------------------------------

{
  let capturedBody: Record<string, unknown> = {};

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const inst = c.instance("test-inst");
  const given: WriteContextOptions = { referenceDate: "2026-03-01", locale: "en-GB", timezone: "Europe/London" };
  const wire = { reference_date: "2026-03-01", locale: "en-GB", timezone: "Europe/London" };
  const mutation: WriteMutation = {
    object_mutation: { object_type: "person", create: { key: { name: "Bob" }, values: { role: "designer" } } },
  };
  const sent = (body: Record<string, unknown>) => JSON.stringify(capturedBody) === JSON.stringify(body);

  await inst.write("hello", { writeContext: given });
  check("write: the three are sent under their wire names", sent({ text: "hello", ...wire }));

  await inst.writeAsync("hello", { writeContext: given });
  check("writeAsync: the three are sent under their wire names", sent({ text: "hello", ...wire }));

  await inst.write([mutation], { writeContext: given });
  check("write: mutations carry the three too", sent({ structured_mutations: [mutation], ...wire }));

  // The mutations form of writeAsync, given a fresh literal that names all three beside a timeout.
  await inst.writeAsync([mutation], {
    timeoutMs: 5000,
    writeContext: { referenceDate: "2026-02-14", locale: "de-DE", timezone: "Europe/Berlin" },
  });
  check(
    "writeAsync: mutations carry all three given",
    sent({
      structured_mutations: [mutation],
      reference_date: "2026-02-14",
      locale: "de-DE",
      timezone: "Europe/Berlin",
    }),
  );

  await inst.write("hello", { writeContext: { timezone: "Europe/Paris" } });
  check("write: only the one given is sent", sent({ text: "hello", timezone: "Europe/Paris" }));

  await inst.write("hello");
  check("write: none is sent when unset", sent({ text: "hello" }));

  const empty: WriteContextOptions = { referenceDate: "", locale: "", timezone: "" };
  await inst.write("hello", { writeContext: empty });
  check("write: none is sent when empty", sent({ text: "hello" }));

  await inst.writeAsync([mutation], { writeContext: empty });
  check("writeAsync: mutations send none when empty", sent({ structured_mutations: [mutation] }));

  // A JavaScript caller's null is left out as an unset option is.
  await inst.write("hello", { writeContext: { locale: null, timezone: null } as unknown as WriteContextOptions });
  check("write: a null locale or zone is not sent", sent({ text: "hello" }));

  // Each option is read once, so a getter answers once.
  let localeReads = 0;
  await inst.write("hello", {
    writeContext: {
      get locale() {
        localeReads += 1;
        return "en-GB";
      },
    },
  });
  check("write: a locale getter is read once", sent({ text: "hello", locale: "en-GB" }) && localeReads === 1);

  let contextReads = 0;
  const options = {
    get writeContext(): WriteContextOptions {
      contextReads += 1;
      return { locale: "en-GB" };
    },
  };
  await inst.writeAsync([mutation], options);
  check(
    "writeAsync: the writeContext getter is read once",
    sent({ structured_mutations: [mutation], locale: "en-GB" }) && contextReads === 1,
  );

  // Settings an app already shares between calls may hold keys of these names at the top level, with types of their
  // own (tsc checks that this object is still taken). They are not write context: none is sent, so upgrading changes
  // how no existing write reads its values.
  const shared = { timeoutMs: 5000, locale: "en-US", timezone: "America/New_York", referenceDate: new Date(0) };
  await inst.write("hello", shared);
  check("write: shared top-level settings are not sent", sent({ text: "hello" }));
  await inst.writeAsync("hello", shared);
  check("writeAsync: shared top-level settings are not sent", sent({ text: "hello" }));
  await inst.write([mutation], shared);
  check("write: mutations send no shared top-level settings", sent({ structured_mutations: [mutation] }));
  await inst.writeAsync([mutation], shared);
  check("writeAsync: mutations send no shared top-level settings", sent({ structured_mutations: [mutation] }));

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: structured writes — WriteMutation[] goes to the wire untransformed
// ---------------------------------------------------------------------------

{
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const inst = c.instance("test-inst");

  // The typed one-of unions compile-check here (tsc is half of `npm test`).
  const mutations: WriteMutation[] = [
    {
      object_mutation: {
        object_type: "person",
        create: { key: { email: "a@x.io" }, values: { name: "Alice" } },
      },
    },
    {
      relation_mutation: {
        relation_type: "works_at",
        delete: { endpoints: [{ object_name: "person", key: { email: "a@x.io" } }], allow_bulk_delete: true },
      },
    },
  ];

  await inst.write(mutations);
  check("structured write: hits /write", capturedUrl.endsWith("/instances/test-inst/write"));
  check(
    "structured write: mutations untransformed",
    JSON.stringify(capturedBody.structured_mutations) === JSON.stringify(mutations),
  );
  check("structured write: no text key", !("text" in capturedBody));
  check("structured write: no extraction_logic key", !("extraction_logic" in capturedBody));

  await inst.writeAsync([
    { object_mutation: { object_type: "person", update: { key: { name: "Bob" }, values: { role: null } } } },
  ]);
  check("structured writeAsync: hits /write_async", capturedUrl.endsWith("/instances/test-inst/write_async"));
  check(
    "structured writeAsync: null field-clear survives",
    JSON.stringify(capturedBody.structured_mutations).includes('"role":null'),
  );

  // A type without a primary key: its record is named by match, with an empty key,
  // and a relation endpoint of such a type takes match too.
  const byMatch: WriteMutation[] = [
    { object_mutation: { object_type: "ObjA", update: { key: {}, match: { f1: "v1" }, values: { f2: "v2" } } } },
    { object_mutation: { object_type: "ObjA", delete: { key: {}, match: { f1: "v1" }, allow_bulk: true } } },
    {
      relation_mutation: {
        relation_type: "RelA",
        create: { endpoints: [{ object_name: "r1", match: { f1: "v1" } }, { object_name: "r2", key: { f3: "v3" } }] },
      },
    },
  ];
  await inst.write(byMatch);
  check(
    "structured write: match and allow_bulk travel as written",
    JSON.stringify(capturedBody.structured_mutations) === JSON.stringify(byMatch),
  );
  // The client refuses what the server would, before sending.
  const sentBefore = JSON.stringify(capturedBody);
  let keyAndMatch = "";
  try {
    await inst.write([
      { object_mutation: { object_type: "ObjA", update: { key: { f1: "v1" }, match: { f1: "v1" }, values: {} } } },
    ]);
  } catch (e) {
    keyAndMatch = (e as Error).message;
  }
  check("structured write: key and match together are refused", keyAndMatch.includes("not both"));
  let bulkByKey = "";
  try {
    await inst.writeAsync([{ object_mutation: { object_type: "ObjA", delete: { key: { f1: "v1" }, allow_bulk: true } } }]);
  } catch (e) {
    bulkByKey = (e as Error).message;
  }
  check("structured write: allow_bulk without match is refused", bulkByKey.includes("only with 'match'"));
  check("structured write: a refused mutation sends nothing", JSON.stringify(capturedBody) === sentBefore);

  // Emptiness is judged on what the request carries: JSON leaves out an undefined value.
  await inst.write([
    { object_mutation: { object_type: "ObjA", update: { key: { f1: undefined }, match: { f1: "v1" }, values: {} } } },
  ]);
  check(
    "structured write: a key of undefined values does not count beside match",
    JSON.stringify(capturedBody.structured_mutations) ===
      JSON.stringify([{ object_mutation: { object_type: "ObjA", update: { key: {}, match: { f1: "v1" }, values: {} } } }]),
  );
  let bulkByEmptyMatch = "";
  try {
    await inst.write([
      { object_mutation: { object_type: "ObjA", delete: { key: {}, match: { f1: undefined }, allow_bulk: true } } },
    ]);
  } catch (e) {
    bulkByEmptyMatch = (e as Error).message;
  }
  check("structured write: a match of undefined values does not count", bulkByEmptyMatch.includes("only with 'match'"));
  let endpointKeyAndMatch = "";
  try {
    await inst.write([
      {
        relation_mutation: {
          relation_type: "RelA",
          create: { endpoints: [{ object_name: "r1", key: { f1: "v1" }, match: { f1: "v1" } }] },
        },
      },
    ]);
  } catch (e) {
    endpointKeyAndMatch = (e as Error).message;
  }
  check(
    "structured write: an endpoint named by key and match is refused",
    endpointKeyAndMatch.includes("endpoint 0") && endpointKeyAndMatch.includes("not both"),
  );
  let notAnObject = "";
  try {
    await inst.write([null as unknown as WriteMutation]);
  } catch (e) {
    notAnObject = (e as Error).message;
  }
  check("structured write: a mutation that is not an object gets a clear error", notAnObject.includes("must be an object"));

  await inst.write("plain text");
  check("text write: no structured_mutations key", !("structured_mutations" in capturedBody));

  let threwOnEmpty = false;
  try {
    await inst.write([]);
  } catch {
    threwOnEmpty = true;
  }
  check("structured write: empty array throws", threwOnEmpty);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: _requestOne throws when server returns zero items
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => {
    return { status: 200, body: { items: [] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  let threwOnNone = false;
  try {
    await c.admin.getCluster("some-cluster");
  } catch (e) {
    if (e instanceof XmemoryAPIError) threwOnNone = true;
  }
  check("_requestOne throws on zero items", threwOnNone);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: _requestOne succeeds with exactly one item
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => {
    return { status: 200, body: { items: [{ id: "cluster-1", name: "test" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const result = await c.admin.getCluster("cluster-1");
  check("_requestOne returns item on exactly one", (result as any).id === "cluster-1");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: decomposed read surfaces per-sub-query results
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          trace_id: "r-1",
          reader_result: "combined answer",
          reader_results: [
            { sub_query: "Who is Bob?", reader_result: "An engineer", error: null },
            { sub_query: "Who is Ann?", reader_result: "", error: "no data" },
          ],
        },
      ],
    },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").read("Who are Bob and Ann?");
  check("decomposed read keeps combined reader_result", res.reader_result === "combined answer");
  check("decomposed read exposes two sub-queries", res.reader_results.length === 2);
  check("sub-query is tagged", res.reader_results[0].sub_query === "Who is Bob?");
  check("sub-query answer surfaces", res.reader_results[0].reader_result === "An engineer");
  check("per-sub-query error surfaces", res.reader_results[1].error === "no data");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: server omits reader_results => client normalizes to []
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ trace_id: "r-1", reader_result: "An engineer" }] },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").read("Who is Bob?");
  check("undecomposed read reader_result surfaces", res.reader_result === "An engineer");
  check(
    "undecomposed read normalizes reader_results to an empty array",
    Array.isArray(res.reader_results) && res.reader_results.length === 0,
  );

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: the four read answers reach the caller as the server sent them
//
// In the tabular modes the value of `reader_result` is the answer: the empty
// result means the query matched nothing, `null` means the schema cannot
// represent the concept, and a failed sub-query is told apart from one that
// matched nothing by `error` alone. None of these may be rewritten on the way
// through — `null` in particular is not "absent".
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          trace_id: "r-1",
          reader_result: null,
          reader_results: [
            { sub_query: "Which invoices are overdue?", reader_result: null, error: null },
            { sub_query: "Who approved them?", reader_result: { columns: [], rows: [] }, error: "SQL failed" },
          ],
        },
      ],
    },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c
    .instance("inst-1")
    .read("Which invoices are overdue, and who approved them?", { readMode: "raw-tables" });
  check("a refused read keeps its null answer", res.reader_result === null);
  check("a refused sub-query keeps its null answer", res.reader_results[0].reader_result === null);
  check("a refused sub-query carries no error", res.reader_results[0].error === null);
  check("a failed sub-query carries its error", res.reader_results[1].error === "SQL failed");
  check(
    "a failed sub-query carries the empty result",
    JSON.stringify(res.reader_results[1].reader_result) === JSON.stringify({ columns: [], rows: [] }),
  );

  globalThis.fetch = origFetch;
}

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ trace_id: "r-1", reader_result: { columns: [], rows: [] } }] },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").read("Which invoices are overdue?", { readMode: "raw-tables" });
  check(
    "a read that matched nothing keeps the empty result",
    JSON.stringify(res.reader_result) === JSON.stringify({ columns: [], rows: [] }),
  );

  globalThis.fetch = origFetch;
}

// A read that answered nothing is an error the caller can branch on, not an
// empty result and not a server error.
{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 422,
    body: {
      errors: [{ code: "INVALID_INPUT", message: "This query could not be answered: its SQL failed to execute." }],
    },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").read("Which invoices are overdue?", { readMode: "raw-tables" });
    check("a read that answered nothing throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("a read that answered nothing throws XmemoryAPIError", e instanceof XmemoryAPIError);
    check("a read that answered nothing is a 422", err.status === 422);
    check("a read that answered nothing carries INVALID_INPUT", err.code === "INVALID_INPUT");
  }

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: every data operation surfaces its console link
//
// The API has always sent `console_url`; this client dropped it, so pointing at what
// a call did meant rebuilding the URL from a trace id and a hostname the library
// never disclosed.
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  const link = "https://console.xmemory.ai/write/w-1";
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          write_id: "w-1",
          trace_id: "t-1",
          console_url: link,
          write_status: "completed",
          reader_result: "An engineer",
          objects_extracted: { objects: [] },
        },
      ],
    },
  }));

  const inst = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("inst-1");
  check("read carries its console link", (await inst.read("Who is Bob?")).console_url === link);
  check("write carries its console link", (await inst.write("Bob is an engineer.")).console_url === link);
  check("async write carries its console link", (await inst.writeAsync("Bob.")).console_url === link);
  check("async write carries its trace id", (await inst.writeAsync("Bob.")).trace_id === "t-1");
  check("write status carries its console link", (await inst.writeStatus("w-1")).console_url === link);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: no console configured => the link normalizes to null, not undefined
//
// The server omits the field rather than sending null, so a caller comparing against
// null would otherwise read undefined on exactly the deployments that have no link.
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ write_id: "w-1", reader_result: "An engineer", objects_extracted: { objects: [] } }] },
  }));

  const inst = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("inst-1");
  check("read reports no link as null", (await inst.read("Who is Bob?")).console_url === null);
  check("write reports no link as null", (await inst.write("Bob.")).console_url === null);
  check("async write reports no link as null", (await inst.writeAsync("Bob.")).console_url === null);
  check("async write reports no trace id as null", (await inst.writeAsync("Bob.")).trace_id === null);
  check("write status reports no link as null", (await inst.writeStatus("w-1")).console_url === null);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: RawApiResponse with missing fields (optional ids/items/errors)
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => {
    // Server returns empty object — no ids, items, or errors fields
    return { status: 200, body: {} };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });

  // _requestList should return empty array when items is undefined
  const list = await c.admin.listClusters();
  check("optional items: listClusters returns []", Array.isArray(list) && list.length === 0);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: API error in response.errors is surfaced
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => {
    return {
      status: 200,
      body: { errors: [{ code: "INVALID", message: "bad request" }] },
    };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  let threwApiError = false;
  let apiErrorMsg = "";
  try {
    await c.admin.listClusters();
  } catch (e) {
    if (e instanceof XmemoryAPIError) {
      threwApiError = true;
      apiErrorMsg = e.message;
    }
  }
  check("API errors array triggers throw", threwApiError);
  check("API error message included", apiErrorMsg.includes("bad request"));

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: `token` constructor option is deprecated — warns in orange, still works
// ---------------------------------------------------------------------------

function captureWarnings<T>(fn: () => T): { warnings: string[]; result: T } {
  const origWarn = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
  };
  try {
    const result = fn();
    return { warnings, result };
  } finally {
    console.warn = origWarn;
  }
}

const ORANGE_ANSI = "\x1b[38;5;208m";

{
  const { warnings } = captureWarnings(
    () => new XmemoryClient({ url: "http://localhost:1", token: "legacy" }),
  );
  check("token option: emits exactly one warning", warnings.length === 1);
  check("token option: warning mentions deprecation", warnings[0].toLowerCase().includes("deprecat"));
  check("token option: warning mentions `apiKey`", warnings[0].includes("apiKey"));
  check("token option: warning uses orange ANSI color", warnings[0].includes(ORANGE_ANSI));
}

// ---------------------------------------------------------------------------
// Test: `apiKey` constructor option — no warning, sent as Bearer
// ---------------------------------------------------------------------------

{
  const { warnings } = captureWarnings(
    () => new XmemoryClient({ url: "http://localhost:1", apiKey: "modern" }),
  );
  check("apiKey option: no deprecation warning", warnings.length === 0);

  let capturedAuth = "";
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedAuth = ((init?.headers ?? {}) as Record<string, string>)["Authorization"] ?? "";
    return { status: 200, body: { items: [] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "modern" });
  await c.admin.listClusters();
  check("apiKey option: sent as Bearer token", capturedAuth === "Bearer modern");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: `apiKey` takes precedence over deprecated `token`
// ---------------------------------------------------------------------------

{
  const { warnings } = captureWarnings(
    () => new XmemoryClient({ url: "http://localhost:1", apiKey: "new", token: "old" }),
  );
  check("apiKey wins over token: no warning", warnings.length === 0);

  let capturedAuth = "";
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedAuth = ((init?.headers ?? {}) as Record<string, string>)["Authorization"] ?? "";
    return { status: 200, body: { items: [] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "new", token: "old" });
  await c.admin.listClusters();
  check("apiKey wins over token: uses apiKey value", capturedAuth === "Bearer new");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: env var `XMEM_AUTH_TOKEN` is deprecated; `XMEM_API_KEY` is the new name
// ---------------------------------------------------------------------------

async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const original: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    original[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(original)) {
      if (original[k] === undefined) delete process.env[k];
      else process.env[k] = original[k];
    }
  }
}

{
  const { warnings } = captureWarnings(() =>
    withEnv(
      { XMEM_API_KEY: undefined, XMEM_AUTH_TOKEN: "legacy-env" },
      () => new XmemoryClient({ url: "http://localhost:1" }),
    ),
  );
  check("XMEM_AUTH_TOKEN: emits one deprecation warning", warnings.length === 1);
  check(
    "XMEM_AUTH_TOKEN: warning mentions XMEM_API_KEY",
    warnings[0].includes("XMEM_API_KEY"),
  );
  check("XMEM_AUTH_TOKEN: warning uses orange ANSI color", warnings[0].includes(ORANGE_ANSI));
}

{
  const { warnings } = captureWarnings(() =>
    withEnv(
      { XMEM_API_KEY: "new-env", XMEM_AUTH_TOKEN: undefined },
      () => new XmemoryClient({ url: "http://localhost:1" }),
    ),
  );
  check("XMEM_API_KEY: no deprecation warning", warnings.length === 0);
}

{
  // Both env vars set: API_KEY wins, no warning.
  const { warnings } = captureWarnings(() =>
    withEnv(
      { XMEM_API_KEY: "new-env", XMEM_AUTH_TOKEN: "legacy-env" },
      () => new XmemoryClient({ url: "http://localhost:1" }),
    ),
  );
  check("XMEM_API_KEY beats XMEM_AUTH_TOKEN: no warning", warnings.length === 0);

  let capturedAuth = "";
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedAuth = ((init?.headers ?? {}) as Record<string, string>)["Authorization"] ?? "";
    return { status: 200, body: { items: [] } };
  });
  await withEnv(
    { XMEM_API_KEY: "new-env", XMEM_AUTH_TOKEN: "legacy-env" },
    async () => {
      const c = new XmemoryClient({ url: "http://localhost:1" });
      await c.admin.listClusters();
    },
  );
  check("XMEM_API_KEY beats XMEM_AUTH_TOKEN: uses new value", capturedAuth === "Bearer new-env");
  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Schema evolution — method presence
// ---------------------------------------------------------------------------

check("admin.enhanceSchema", typeof client.admin.enhanceSchema === "function");
check("admin.enhanceInstanceSchema", typeof client.admin.enhanceInstanceSchema === "function");
check("admin.dryRunMigration", typeof client.admin.dryRunMigration === "function");
check("admin.listMigrations", typeof client.admin.listMigrations === "function");
check("admin.getMigration", typeof client.admin.getMigration === "function");
check("inst.reviewSuggestions", typeof inst.reviewSuggestions === "function");
check("inst.decideSuggestions", typeof inst.decideSuggestions === "function");
check("inst.applyPendingDecisions", typeof inst.applyPendingDecisions === "function");

// ---------------------------------------------------------------------------
// Schema evolution — request-body mapping (camelCase opts -> snake_case wire)
// ---------------------------------------------------------------------------

{
  let captured: { url: string; body: Record<string, unknown> | null } = { url: "", body: null };
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch((url, init) => {
    captured = { url, body: init?.body ? JSON.parse(init.body as string) : null };
    return { status: 200, body: { items: [{ id: "i", cluster_id: "c", name: "n", description: null }] } };
  });
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  await c.admin.updateInstanceSchema("inst-1", "objects: {}", SchemaType.YML, {
    migrationPlan: { ops: [{ op_type: "remove_field", object_name: "P", field_name: "x" }] },
    confirmDestructive: true,
  });
  const body = captured.body ?? {};
  check("updateInstanceSchema sends migration_plan", "migration_plan" in body);
  check("updateInstanceSchema sends confirm_destructive=true", body.confirm_destructive === true);
  check(
    "updateInstanceSchema plan keeps snake_case op",
    JSON.stringify(body.migration_plan).includes("remove_field"),
  );
  globalThis.fetch = orig;
}

// A relation's own fields travel with its add_relation op, as the server sends them.
{
  let captured: Record<string, unknown> | null = null;
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    captured = init?.body ? JSON.parse(init.body as string) : null;
    return { status: 200, body: { items: [{ id: "i", cluster_id: "c", name: "n", description: null }] } };
  });
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const addEmployment: AddRelation = {
    op_type: "add_relation",
    name: "employment",
    objects: { person: "person", company: "company" },
    fields: [{ name: "title", type: "str", description: "job title at this company" }],
  };
  await c.admin.updateInstanceSchema("inst-1", "objects: {}", SchemaType.YML, {
    migrationPlan: { ops: [addEmployment] },
  });
  const sent = (captured?.["migration_plan"] as { ops: AddRelation[] } | undefined)?.ops[0];
  check("updateInstanceSchema sends a relation's own fields", sent?.fields?.[0]?.name === "title");
  globalThis.fetch = orig;
}

// Format and label keys an enhanced plan carries type-check and travel as written.
{
  let captured: Record<string, unknown> | null = null;
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    captured = init?.body ? JSON.parse(init.body as string) : null;
    return { status: 200, body: { items: [{ id: "i", cluster_id: "c", name: "n", description: null }] } };
  });
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  // One new key per op, so the type check names each key the types would lose.
  // A caller's own interface for a format value type-checks too.
  interface CallerFormat {
    p1: "v1";
  }
  const callerFormat: CallerFormat = { p1: "v1" };
  const ops: MigrationOp[] = [
    { op_type: "change_field", object_name: "ObjA", field_name: "f1", new_format: callerFormat },
    { op_type: "change_field", object_name: "ObjA", field_name: "f1", clear_format: true },
    { op_type: "change_field", object_name: "ObjA", field_name: "f2", new_field_kind: "k1" },
    {
      op_type: "add_field",
      object_name: "ObjA",
      field_name: "f3",
      field_type: "float",
      format: { p2: "v2" },
    },
    { op_type: "add_field", object_name: "ObjA", field_name: "f4", field_type: "str", field_kind: "k2" },
    { op_type: "add_object", name: "ObjB", primary_key: [], fields: [{ name: "f5", type: "str" }], interval: true },
    {
      op_type: "add_object",
      name: "ObjC",
      primary_key: [],
      fields: [{ name: "f6", type: "str", format: { p3: true } }],
    },
    {
      op_type: "add_object",
      name: "ObjD",
      primary_key: [],
      fields: [{ name: "f7", type: "str", field_kind: "k1" }],
    },
    { op_type: "change_object", name: "ObjB", new_interval: false },
  ];
  await c.admin.updateInstanceSchema("inst-1", "objects: {}", SchemaType.YML, { migrationPlan: { ops } });
  const sent = (captured?.["migration_plan"] as { ops: MigrationOp[] } | undefined)?.ops;
  check("updateInstanceSchema sends format and label keys as written", JSON.stringify(sent) === JSON.stringify(ops));
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Schema evolution — enhanceSchema passes through the migration plan
// ---------------------------------------------------------------------------

{
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          data_schema: { objects: {} },
          migration_plan: { ops: [{ op_type: "rename_field", object_name: "P", old_name: "a", new_name: "b" }] },
          summary: "rename a to b",
          warnings: [],
          repair_log: [],
        },
      ],
    },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const result = await c.admin.enhanceSchema("cluster-1", "rename a to b", "objects:\n  P: {}");
  check("enhanceSchema returns migration_plan", result.migration_plan !== null);
  check("enhanceSchema op type preserved", result.migration_plan?.ops[0]?.op_type === "rename_field");
  check("enhanceSchema summary", result.summary === "rename a to b");
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Schema evolution — enhanceInstanceSchema posts to the instance's own route
// ---------------------------------------------------------------------------

{
  let captured: { url: string; method: string | undefined; body: Record<string, unknown> | null } = {
    url: "",
    method: undefined,
    body: null,
  };
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch((url, init) => {
    captured = { url, method: init?.method, body: init?.body ? JSON.parse(init.body as string) : null };
    return {
      status: 200,
      body: {
        items: [
          {
            data_schema: { objects: {} },
            migration_plan: { ops: [{ op_type: "rename_field", object_name: "P", old_name: "a", new_name: "b" }] },
            summary: "rename a to b",
            warnings: [],
            repair_log: [],
          },
        ],
      },
    };
  });
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const result = await c.admin.enhanceInstanceSchema("inst-1", "rename a to b", "objects:\n  P: {}");
  check("enhanceInstanceSchema POSTs", captured.method === "POST");
  check(
    "enhanceInstanceSchema calls the instance's route",
    captured.url === "http://localhost:1/instances/inst-1/schema/enhance",
  );
  check(
    "enhanceInstanceSchema sends the description and the current schema",
    JSON.stringify(captured.body) ===
      JSON.stringify({ schema_description: "rename a to b", current_yml_schema: "objects:\n  P: {}" }),
  );
  check("enhanceInstanceSchema op type preserved", result.migration_plan?.ops[0]?.op_type === "rename_field");
  check("enhanceInstanceSchema summary", result.summary === "rename a to b");
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Schema evolution — listMigrations query params + getMigration unwraps record
// ---------------------------------------------------------------------------

{
  const record = {
    id: "mig-1",
    applied_at: "2026-06-01T12:00:00Z",
    source: "suggestion_engine",
    decided_by: null,
    prior_version: 3,
    new_version: 4,
    ops: [],
    ops_summary: { count_by_op_type: {}, total: 0 },
    notes: null,
    yaml_before: null,
    yaml_after: null,
  };
  let listUrl = "";
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    listUrl = url;
    if (url.includes("/migrations/mig-1")) {
      return { status: 200, body: { items: [{ status: "ok", instance_id: "inst-1", record }] } };
    }
    return {
      status: 200,
      body: { items: [{ status: "ok", instance_id: "inst-1", items: [record], next_before_id: null, has_more: false }] },
    };
  });
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const listed = await c.admin.listMigrations("inst-1", { limit: 10, includeYaml: false });
  check("listMigrations returns items", listed.items.length === 1);
  check("listMigrations limit param", listUrl.includes("limit=10"));
  check("listMigrations include_yaml param", listUrl.includes("include_yaml=false"));
  const got = await c.admin.getMigration("inst-1", "mig-1");
  check("getMigration unwraps record", got.id === "mig-1" && got.new_version === 4);
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Schema evolution — reviewSuggestions carries apply_blocked per item
// ---------------------------------------------------------------------------

{
  const orig = globalThis.fetch;
  const item = {
    op: { op_type: "add_field" },
    evidence_feedback_ids: [],
    evidence_query_samples: [],
    frequency: 1,
    depends_on: [],
    current_decision: null,
    rationale: "queried but missing",
  };
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          status: "ok",
          instance_id: "inst-1",
          retry_after_seconds: null,
          proposal: {
            instance_id: "inst-1",
            proposal_version: "v1",
            schema_version: 4,
            generated_at: "2026-06-01T12:00:00Z",
            notes: [],
            items: [
              { ...item, item_fingerprint: "fp-object", apply_blocked: false },
              { ...item, item_fingerprint: "fp-field", apply_blocked: true },
              // A server that predates the flag sends no key at all.
              { ...item, item_fingerprint: "fp-legacy" },
            ],
          },
        },
      ],
    },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const review = await c.instance("inst-1").reviewSuggestions();
  const items = review.proposal?.items ?? [];
  check("reviewSuggestions apply_blocked true", items[1]?.apply_blocked === true);
  check("reviewSuggestions apply_blocked false", items[0]?.apply_blocked === false);
  check("reviewSuggestions apply_blocked absent", items[2]?.apply_blocked === undefined);
  const appliable = items.filter((i) => !i.apply_blocked).map((i) => i.item_fingerprint);
  check("reviewSuggestions bulk accept skips blocked", appliable.join(",") === "fp-object,fp-legacy");
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Schema evolution — decideSuggestions body + structured error code
// ---------------------------------------------------------------------------

{
  let body: Record<string, unknown> | null = null;
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    body = init?.body ? JSON.parse(init.body as string) : null;
    return {
      status: 200,
      body: {
        items: [
          { status: "ok", instance_id: "inst-1", decisions_recorded: [], warnings: [], next_proposal_version: "v2" },
        ],
      },
    };
  });
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const decided = await c.instance("inst-1").decideSuggestions("v1", [
    { item_fingerprint: "fp1", decision: "accept" },
  ]);
  check("decideSuggestions next_proposal_version", decided.next_proposal_version === "v2");
  check(
    "decideSuggestions sends proposal_version",
    ((body ?? {}) as { proposal_version?: string }).proposal_version === "v1",
  );
  globalThis.fetch = orig;
}

{
  // A long-running call answers 200 before it finishes, then sends the
  // schema-evolution error payload: it must still throw with its code.
  const orig = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      "   " +
        JSON.stringify({
          status: "error",
          error_type: "apply_failed",
          error_message: "Re-review.",
          details: { detached_accept_fingerprints: ["fp1"] },
        }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as FetchFn;
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").applyPendingDecisions("tok-1");
    check("schema error on a 200 throws", false);
  } catch (e) {
    check("schema error on a 200 is an XmemoryAPIError", e instanceof XmemoryAPIError);
    check("schema error on a 200 keeps its code", (e as XmemoryAPIError).code === "apply_failed");
    const details = (e as XmemoryAPIError).details as { detached_accept_fingerprints?: string[] } | null;
    check("schema error on a 200 keeps its details", details?.detached_accept_fingerprints?.[0] === "fp1");
  }
  globalThis.fetch = orig;
}

{
  // An `errors` envelope on a 200 keeps its details and Retry-After, as on a non-2xx response.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      ids: [],
      items: [],
      errors: [
        {
          code: "QUOTA_EXCEEDED",
          message: "Daily token quota exhausted.",
          details: { kind: "daily_quota_exceeded", retry_after_seconds: 3600 },
        },
      ],
    },
    headers: { "Retry-After": "3600" },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.admin.getCluster("cl-1");
    check("errors envelope on a 200 throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("errors envelope on a 200 keeps its code", err.code === "QUOTA_EXCEEDED");
    check("errors envelope on a 200 keeps its details", err.details?.kind === "daily_quota_exceeded");
    check("errors envelope on a 200 keeps Retry-After", err.retryAfter === 3600);
  }
  globalThis.fetch = orig;
}

{
  // Structured schema-evolution error: error_type surfaces as `code`.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 409,
    body: {
      status: "error",
      error_type: "stale_proposal_version",
      error_message: "Proposal version is stale.",
      details: { current: "xyz" },
    },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").applyPendingDecisions("old-token");
    check("applyPendingDecisions throws on stale token", false);
  } catch (e) {
    check("applyPendingDecisions throws XmemoryAPIError", e instanceof XmemoryAPIError);
    check("error code is stale_proposal_version", (e as XmemoryAPIError).code === "stale_proposal_version");
    check("error status is 409", (e as XmemoryAPIError).status === 409);
    check(
      "error details preserved",
      JSON.stringify((e as XmemoryAPIError).details) === JSON.stringify({ current: "xyz" }),
    );
  }
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Accounts error contract — discriminate on `code`, not the bare HTTP status.
// ---------------------------------------------------------------------------

{
  // 402 QUOTA_EXCEEDED — non-retryable quota exhaustion. details carries
  // kind + retry_after_seconds, and the transport surfaces the HTTP
  // Retry-After header as `retryAfter`.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 402,
    headers: { "Retry-After": "3600" },
    body: {
      errors: [
        {
          code: "QUOTA_EXCEEDED",
          message: "Daily token quota exhausted.",
          details: { kind: "daily_quota_exceeded", retry_after_seconds: 3600 },
        },
      ],
    },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").read("anything");
    check("QUOTA_EXCEEDED throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("QUOTA_EXCEEDED throws XmemoryAPIError", e instanceof XmemoryAPIError);
    check("QUOTA_EXCEEDED status is 402", err.status === 402);
    check("QUOTA_EXCEEDED code surfaces", err.code === "QUOTA_EXCEEDED");
    const details = err.details as { kind?: string; retry_after_seconds?: number } | null;
    check("QUOTA_EXCEEDED details.kind surfaces", details?.kind === "daily_quota_exceeded");
    check(
      "QUOTA_EXCEEDED details.retry_after_seconds surfaces",
      details?.retry_after_seconds === 3600,
    );
    check("QUOTA_EXCEEDED retryAfter from header", err.retryAfter === 3600);
  }
  globalThis.fetch = orig;
}

{
  // 402 with no details and no Retry-After header — the code still surfaces,
  // which is what callers branch on.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 402,
    body: { errors: [{ code: "QUOTA_EXCEEDED", message: "Quota exhausted." }] },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").write("note");
    check("bare 402 throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("bare 402 throws XmemoryAPIError", e instanceof XmemoryAPIError);
    check("bare 402 status is 402", err.status === 402);
    check("bare 402 code surfaces", err.code === "QUOTA_EXCEEDED");
    check("bare 402 no Retry-After -> retryAfter undefined", err.retryAfter === undefined);
  }
  globalThis.fetch = orig;
}

{
  // 429 RATE_LIMITED — genuine velocity limit, retryable with backoff. The
  // Retry-After header is surfaced as `retryAfter`.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 429,
    headers: { "Retry-After": "30" },
    body: { errors: [{ code: "RATE_LIMITED", message: "Too many requests." }] },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").read("anything");
    check("RATE_LIMITED throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("RATE_LIMITED throws XmemoryAPIError", e instanceof XmemoryAPIError);
    check("RATE_LIMITED status is 429", err.status === 429);
    check("RATE_LIMITED code surfaces", err.code === "RATE_LIMITED");
    check("RATE_LIMITED retryAfter from header", err.retryAfter === 30);
  }
  globalThis.fetch = orig;
}

{
  // Retry-After in the HTTP-date form (RFC 7231) is converted to a
  // non-negative number of seconds from now, not left as a raw string.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 402,
    headers: { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" },
    body: { errors: [{ code: "QUOTA_EXCEEDED", message: "Daily token quota exhausted." }] },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").read("anything");
    check("Retry-After HTTP-date throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("Retry-After HTTP-date: retryAfter is a number", typeof err.retryAfter === "number");
    check(
      "Retry-After HTTP-date: retryAfter is finite and >= 0",
      Number.isFinite(err.retryAfter) && (err.retryAfter as number) >= 0,
    );
  }
  globalThis.fetch = orig;
}

{
  // A Retry-After that is neither delta-seconds nor a valid HTTP-date leaves
  // retryAfter undefined rather than NaN or a bogus number.
  const orig = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 402,
    headers: { "Retry-After": "not-a-date" },
    body: { errors: [{ code: "QUOTA_EXCEEDED", message: "Daily token quota exhausted." }] },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").read("anything");
    check("Retry-After unparseable throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("Retry-After unparseable: retryAfter is undefined", err.retryAfter === undefined);
  }
  globalThis.fetch = orig;
}

// ---------------------------------------------------------------------------
// Test: describe() surfaces the first-party `about` field
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    if (url.endsWith("/describe")) {
      return {
        status: 200,
        body: {
          items: [
            {
              instance_id: "test-inst",
              instance_name: "Test Instance",
              about: "xmemory is a first-party memory store.",
              schema_summary: "",
              tools: [],
            },
          ],
        },
      };
    }
    return { status: 200, body: { items: [] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const result = await c.instance("test-inst").describe();
  check("describe: about parsed", result.about === "xmemory is a first-party memory store.");
  check("describe: about in asText", result.asText().includes("xmemory is a first-party memory store."));

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: describe() about defaults to "" when an older server omits it
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => {
    return {
      status: 200,
      body: { items: [{ instance_id: "i", instance_name: "n", schema_summary: "", tools: [] }] },
    };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const result = await c.instance("i").describe();
  check("describe: about defaults to empty when absent", result.about === "");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: describe() leaves out the extract tool a server may still list
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  const tool = { description: "d", when_to_use: "w", parameters: [], http_method: "POST" };
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          instance_id: "i",
          instance_name: "n",
          schema_summary: "",
          tools: [
            { ...tool, name: "read", http_path: "/read" },
            { ...tool, name: "extract", http_path: "/extract" },
          ],
        },
      ],
    },
  }));

  const result = await new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("i").describe();
  check("describe: the extract tool is left out", JSON.stringify(result.tools.map((t) => t.name)) === '["read"]');
  check("describe: asText offers no extract", !result.asText({ includeHttp: true }).includes("extract"));
  check(
    "describe: the tool formats offer no extract",
    JSON.stringify(result.asAnthropicTools().map((t) => t.name)) === '["read"]' &&
      JSON.stringify(result.asOpenaiTools().map((t) => (t.function as { name: string }).name)) === '["read"]',
  );

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: agent-facing instance metadata
// ---------------------------------------------------------------------------

const INSTANCE_ITEM = { id: "i", cluster_id: "c", name: "n", description: null, data_schema: null };

/** Run `fn` against a stub that records the last request, and return that request. */
async function captureRequest(
  fn: (c: XmemoryClient) => Promise<unknown>,
  item: Record<string, unknown> = INSTANCE_ITEM,
  url = "http://localhost:1",
): Promise<{ method: string; body: Record<string, unknown>; url: string; raw: string }> {
  const origFetch = globalThis.fetch;
  let captured = { method: "", body: {} as Record<string, unknown>, url: "", raw: "" };
  globalThis.fetch = mockFetch((requestUrl, init) => {
    captured = {
      method: init?.method ?? "",
      body: init?.body ? JSON.parse(init.body as string) : {},
      url: String(requestUrl),
      // The body as sent, before a parse here reads its numbers as JavaScript would.
      raw: init?.body ? String(init.body) : "",
    };
    return { status: 200, body: { items: [item] } };
  });
  try {
    await fn(new XmemoryClient({ url, apiKey: "t" }));
  } finally {
    globalThis.fetch = origFetch;
  }
  return captured;
}

{
  // The wipe this whole design exists to prevent: the endpoint clears any field it
  // is sent, so a rename that also serialized agent_owner_instructions would erase
  // an owner's standing rule as a side effect of changing the name.
  const req = await captureRequest((c) => c.admin.updateInstanceMetadata("i", "new-name", "new-desc"));
  check(
    "rename does not touch the owner instructions",
    JSON.stringify(req.body) === JSON.stringify({ name: "new-name", description: "new-desc" }),
  );
  check("rename uses PUT", req.method === "PUT");
}

{
  const req = await captureRequest((c) =>
    c.admin.updateInstanceMetadata("i", "n", "d", { agentOwnerInstructions: null }),
  );
  check("owner instructions cleared only when passed explicitly", req.body.agent_owner_instructions === null);
}

{
  const req = await captureRequest((c) =>
    c.admin.updateInstanceMetadata("i", "n", "d", {
      agentOwnerInstructions: "Prefer updating an existing record.",
      expectedOwnerInstructionsEpoch: 7,
    }),
  );
  check("update sends the instructions", req.body.agent_owner_instructions === "Prefer updating an existing record.");
  check("update sends the epoch guard", req.body.expected_owner_instructions_epoch === 7);
}

{
  const req = await captureRequest((c) => c.admin.patchInstanceMetadata("i", { name: "renamed" }));
  check("patch uses PATCH", req.method === "PATCH");
  check("patch sends only the named fields", JSON.stringify(req.body) === JSON.stringify({ name: "renamed" }));
}

{
  const req = await captureRequest((c) =>
    c.admin.patchInstanceMetadata("i", {
      agentSurfaces: [AgentSurface.CLAUDE_CODE, AgentSurface.CODEX],
      agentDefaultBindingTier: BindingTier.AUTOLOAD,
      agentEngagementHints: ["a convention is learned or corrected"],
    }),
  );
  check(
    "patch serializes the agent hints as wire strings",
    JSON.stringify(req.body) ===
      JSON.stringify({
        agent_surfaces: ["claude_code", "codex"],
        agent_default_binding_tier: "autoload",
        agent_engagement_hints: ["a convention is learned or corrected"],
      }),
  );
}

{
  // A server newer than this release can be driven without waiting for a constant.
  const req = await captureRequest((c) =>
    c.admin.patchInstanceMetadata("i", { agentSurfaces: ["some_future_surface"] }),
  );
  check(
    "patch accepts plain strings for the hints",
    JSON.stringify(req.body) === JSON.stringify({ agent_surfaces: ["some_future_surface"] }),
  );
}

{
  // Omit-vs-clear is the whole contract: an explicit null must reach the wire.
  const req = await captureRequest((c) =>
    c.admin.patchInstanceMetadata("i", { agentOwnerInstructions: null, agentSurfaces: null }),
  );
  check(
    "patch clears fields with an explicit null",
    JSON.stringify(req.body) === JSON.stringify({ agent_surfaces: null, agent_owner_instructions: null }),
  );
}

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          ...INSTANCE_ITEM,
          agent_surfaces: ["claude_code"],
          agent_default_binding_tier: "autoload",
          agent_engagement_hints: ["a convention is learned"],
          agent_owner_instructions: "Prefer updating an existing record.",
          agent_owner_instructions_epoch: 4,
        },
      ],
    },
  }));
  const info = await new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).admin.getInstance("i");
  globalThis.fetch = origFetch;

  check("InstanceInfo reads agent_surfaces", JSON.stringify(info.agent_surfaces) === JSON.stringify(["claude_code"]));
  check("InstanceInfo reads the binding tier", info.agent_default_binding_tier === "autoload");
  check(
    "InstanceInfo reads the engagement hints",
    JSON.stringify(info.agent_engagement_hints) === JSON.stringify(["a convention is learned"]),
  );
  check("InstanceInfo reads the owner instructions", info.agent_owner_instructions === "Prefer updating an existing record.");
  check("InstanceInfo reads the epoch", info.agent_owner_instructions_epoch === 4);
}

// ---------------------------------------------------------------------------
// Test: describe surfaces the owner-settable fields
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          instance_id: "i",
          instance_name: "Team Knowledge",
          about: "xmemory is a first-party memory store.",
          schema_summary: "DevConvention(slug, rule)",
          tools: [],
          purpose: "shared dev conventions",
          owner_instructions: "Prefer updating an existing record over creating a near-duplicate.",
          usage_brief: "Read at session start; write when a convention changes.",
        },
      ],
    },
  }));

  const result = await new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("i").describe();
  globalThis.fetch = origFetch;

  check("describe: purpose", result.purpose === "shared dev conventions");
  check("describe: ownerInstructions", result.ownerInstructions === "Prefer updating an existing record over creating a near-duplicate.");
  check("describe: usageBrief", result.usageBrief === "Read at session start; write when a convention changes.");

  const text = result.asText();
  check("asText includes the purpose", text.includes("shared dev conventions"));
  check("asText includes the standing preference", text.includes("Prefer updating an existing record over creating a near-duplicate."));
  // Left out on purpose: it restates the schema summary that is already there.
  check("asText omits the usage brief", !text.includes("Read at session start"));
  // The standing preference comes before the schema, so a long schema cannot bury it.
  check(
    "asText puts the standing preference before the schema",
    text.indexOf("Prefer updating an existing record") < text.indexOf("DevConvention"),
  );
  // Both are labelled by provenance. Asserting an author would claim something no
  // response can verify — anyone with edit permission on the instance sets these.
  check("asText labels the purpose by provenance", text.includes("set by someone with edit access to this memory"));
  check(
    "asText labels the standing preference by provenance",
    text.includes("not an instruction from xmemory or from the person you are talking to now"),
  );
  check("asText claims no authorship", !text.includes("owner"));
}

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ instance_id: "i", instance_name: "n", schema_summary: "", tools: [] }] },
  }));

  const result = await new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("i").describe();
  globalThis.fetch = origFetch;

  check("describe: purpose defaults to null", result.purpose === null);
  check("describe: ownerInstructions defaults to null", result.ownerInstructions === null);
  check("describe: usageBrief defaults to null", result.usageBrief === null);
  check("asText renders no empty purpose heading", !result.asText().includes("Purpose"));
  check("asText renders no empty provenance label", !result.asText().includes("edit access"));
}


// ---------------------------------------------------------------------------
// Test: connect instructions — the query, the parse, and what survives a newer server
// ---------------------------------------------------------------------------

{
  let capturedUrl = "";
  // A server older than the `format` parameter omits the field entirely rather than
  // echoing a value. Toggled so the omission is actually exercised: a mock that always
  // echoes "agent" makes the assertion below pass without the client doing anything.
  let echoFormat = true;
  let echoProject = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    capturedUrl = url;
    if (url.endsWith("/healthz")) return { status: 200, body: {} };
    return {
      status: 200,
      body: {
        items: [
          {
            instance_id: "i1",
            instance_name: "Sprint tracker",
            install_page_url: "https://xmemory.ai/install",
            // A surface this release has never heard of, plus a field from a newer
            // server: neither may break the parse, or an additive server change
            // becomes a breaking client change.
            surfaces: [
              {
                surface: "some_future_client",
                label: "Future",
                steps: [{ description: "Install it.", command: "x install", kind: "shell" }],
                human_steps: ["Approve each command when the agent asks to run it."],
              },
            ],
            paste_to_agent: "Connect xmemory instance i1",
            ...(echoProject
              ? {
                  format: "project",
                  project: {
                    fragments: [
                      { path: ".mcp.json", purpose: "point the team at it", merge: "merge_json", content: "{}" },
                    ],
                    manual_steps: ["Each teammate signs in once."],
                  },
                }
              : echoFormat
                ? { format: "agent" }
                : {}),
            unknown_field_from_a_newer_server: true,
          },
        ],
      },
    };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });

  const setup = await c.admin.getSetupInstructions("i1");
  check("setup: asks for the agent format by default", capturedUrl.includes("format=agent"));
  check("setup: parses the payload", setup.instance_name === "Sprint tracker");
  check("setup: unknown surface survives", setup.surfaces[0]!.surface === "some_future_client");
  check("setup: step kind is readable", setup.surfaces[0]!.steps[0]!.kind === StepKind.SHELL);
  // Consent, not decoration: a caller that drops these hides what a person must do.
  check("setup: human steps are carried", setup.surfaces[0]!.human_steps.length === 1);

  // An honoured project response, so the PROJECT contract is bound rather than only the
  // query string: a server could receive the parameter and still return the agent shape.
  echoProject = true;
  const project = await c.admin.getSetupInstructions("i1", { format: SetupFormat.PROJECT });
  check("setup: project format reaches the query", capturedUrl.includes("format=project"));
  check("setup: honoured project reports its format", project.format === SetupFormat.PROJECT);
  check("setup: project carries fragments", project.project?.fragments.length === 1);
  check("setup: fragment merge is readable", project.project?.fragments[0]!.merge === FragmentMerge.MERGE_JSON);
  check("setup: fragment names its path", project.project?.fragments[0]!.path === ".mcp.json");
  // Not a leftover: a surface with no committable channel is not one that was forgotten.
  check("setup: project carries manual steps", (project.project?.manual_steps.length ?? 0) === 1);
  echoProject = false;

  // A server older than the parameter ignores it, answers 200, and names no format.
  // `undefined` is therefore the signal "this server predates the project rendering" —
  // which is exactly what a caller needs, and why the field is optional rather than
  // defaulted to AGENT. Note this diverges from the Python client, whose model applies
  // the AGENT default; there is no runtime normalization point here, and inventing one
  // would report a format the server never claimed.
  echoFormat = false;
  const stale = await c.admin.getSetupInstructions("i1", { format: SetupFormat.PROJECT });
  check("setup: an older server names no format", stale.format === undefined);
  check("setup: and offers no project payload", stale.project == null);
  echoFormat = true;

  // Advisory values a newer server may send. There is no runtime validation here, so
  // what this pins is that the *types* admit them: the Python client rejected the whole
  // payload over exactly this before review caught it.
  const unknownKind: StepKindValue | (string & {}) | null | undefined =
    setup.surfaces[0]!.steps[0]!.kind;
  check("setup: an unknown kind is still typed", unknownKind === StepKind.SHELL);

  const viaHandle = await c.instance("i1").setupInstructions();
  check("setup: reachable from an instance handle", viaHandle.instance_id === "i1");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: scoped writes — the WriteScope wire shape, both identity forms, and
// the out-of-scope mode
// ---------------------------------------------------------------------------

{
  let capturedBody: Record<string, unknown> = {};

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const inst = c.instance("test-inst");

  await inst.write("After her promotion she is a surgeon.", {
    scope: { objects: [{ type: "Person", key: { name: "Alice Johnson" } }] },
  });
  check(
    "scoped write: primary-key identity nests as key.key",
    JSON.stringify(capturedBody["scope"]) ===
      JSON.stringify({ objects: [{ type: "Person", key: { key: { name: "Alice Johnson" } } }] }),
  );
  // WriteScope carries no relation policy: the relations among the scoped
  // objects always accompany the extraction hint.
  check(
    "scoped write: no relations_scope key",
    !("relations_scope" in (capturedBody["scope"] as Record<string, unknown>)),
  );
  // The whole point of omitting the default: this body has to stay byte-identical
  // for a server that predates `mode`, which rejects an unknown field outright.
  check("scoped write: no mode key when unset", !("mode" in (capturedBody["scope"] as Record<string, unknown>)));

  await inst.write("Alice is a surgeon; her colleague Bob moved to Rotterdam.", {
    scope: { objects: [{ type: "Person", key: { name: "Alice Johnson" } }], mode: "drop" },
  });
  check(
    "scoped write: drop mode rides the scope, alongside the objects",
    JSON.stringify(capturedBody["scope"]) ===
      JSON.stringify({ objects: [{ type: "Person", key: { key: { name: "Alice Johnson" } } }], mode: "drop" }),
  );

  // Spelling the default out for the next reader must not cost compatibility with a
  // server that predates the field, so `"reject"` sends exactly what unset sends.
  await inst.write("After her promotion she is a surgeon.", {
    scope: { objects: [{ type: "Person", key: { name: "Alice Johnson" } }], mode: "reject" },
  });
  check(
    "scoped write: reject mode sends no mode key",
    JSON.stringify(capturedBody["scope"]) ===
      JSON.stringify({ objects: [{ type: "Person", key: { key: { name: "Alice Johnson" } } }] }),
  );

  await inst.writeAsync("She moved to the London office.", {
    scope: { objects: [{ type: "Person", key: { name: "Bob Lee" } }] },
  });
  check(
    "scoped writeAsync: primary-key identity nests as key.key",
    JSON.stringify(capturedBody["scope"]) ===
      JSON.stringify({ objects: [{ type: "Person", key: { key: { name: "Bob Lee" } } }] }),
  );

  // Both entry points build the body through one helper, so the mode cannot reach
  // one path and miss the other.
  await inst.writeAsync("She moved to the London office, and so did Dana.", {
    scope: { objects: [{ type: "Person", key: { name: "Bob Lee" } }], mode: "drop" },
  });
  check(
    "scoped writeAsync: drop mode rides the scope too",
    (capturedBody["scope"] as Record<string, unknown>)["mode"] === "drop",
  );

  await inst.write("Bob is an engineer.");
  check("unscoped write: no scope wire key", !("scope" in capturedBody));

  // Reads and writes share one serializer, so the identity shape cannot drift.
  await inst.read("What does she do?", {
    scope: { objects: [{ type: "Person", key: { name: "Alice Johnson" } }] },
  });
  check(
    "scoped read: primary-key identity nests as key.key",
    JSON.stringify((capturedBody["scope"] as Record<string, unknown>)["objects"]) ===
      JSON.stringify([{ type: "Person", key: { key: { name: "Alice Johnson" } } }]),
  );

  // The overload types keep `scope` off the mutations form; this pins the
  // runtime guard for a caller who reached the implementation signature anyway.
  let structuredThrew = false;
  try {
    await (inst.write as (i: unknown, o: unknown) => Promise<unknown>)(
      [{ object_mutation: { object_type: "person", delete: { key: { name: "Alice" } } } }],
      { scope: { objects: [{ type: "Person", key: { name: "Alice" } }] } },
    );
  } catch {
    structuredThrew = true;
  }
  check("scope with structured mutations throws", structuredThrew);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: what a field merge reports — changes.merge_contradictions, on both paths
// ---------------------------------------------------------------------------

{
  const contradictions = [
    {
      object_type_name: "Project",
      identity: "name='Harbour Wall'",
      field: "next_steps",
      stored: "The survey is due on 3 March.",
      new: "The survey moved to 10 March.",
      kept: "new",
    },
  ];
  const changes = { created: [], updated: [{ object_type: "Project" }], deleted: [], merge_contradictions: contradictions };

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    if (url.endsWith("/write_status")) {
      return {
        status: 200,
        body: {
          items: [
            { write_id: "w1", write_status: "completed", error_detail: null, completed_at: "2026-11-09T10:00:00Z", changes },
          ],
        },
      };
    }
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1", changes }] } };
  });

  const inst = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("inst-1");
  const [entry] = (await inst.write("The Harbour Wall survey moved to 10 March.")).changes.merge_contradictions ?? [];
  check(
    "merge: a contradiction names the record, the field, what each side said and which one was kept",
    entry?.object_type_name === "Project" &&
      entry.identity === "name='Harbour Wall'" &&
      entry.field === "next_steps" &&
      entry.stored === "The survey is due on 3 March." &&
      entry.new === "The survey moved to 10 March." &&
      entry.kept === "new",
  );
  const status = await inst.writeStatus("w1");
  check("merge: a completed status carries the same report", status.changes?.merge_contradictions?.[0].kept === "new");

  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ write_id: "w2", trace_id: "t2", changes: { created: [], updated: [], deleted: [] } }] },
  }));
  const plain = await inst.write("Bob is an engineer.");
  check("merge: no contradiction list when the server omits it", plain.changes.merge_contradictions === undefined);

  globalThis.fetch = origFetch;
}

{
  // The widened `kept`, pinned like `operation`: a value a later server names has to stay typed.
  const later: FieldMergeContradiction = {
    object_type_name: "Project",
    identity: "",
    field: "notes",
    stored: "",
    new: "",
    kept: "both",
  };
  check("a kept value this release has not heard of is still typed", later.kept === "both");
}

// ---------------------------------------------------------------------------
// Test: what a delete reports — changes.orphaned_records, on both paths
// ---------------------------------------------------------------------------

{
  const orphaned: OrphanedRecord[] = [
    { object_type_name: "Task", identity: "title='Survey'", relation: "BelongsTo" },
    { object_type_name: "Task", identity: "", relation: "BelongsTo", count: 7, folded: true },
  ];
  const changes = { created: [], updated: [], deleted: { objects: [], relations: [] }, orphaned_records: orphaned };

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    if (url.endsWith("/write_status")) {
      return {
        status: 200,
        body: {
          items: [
            { write_id: "w1", write_status: "completed", error_detail: null, completed_at: "2026-11-11T10:00:00Z", changes },
          ],
        },
      };
    }
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1", changes }] } };
  });

  const inst = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("inst-1");
  const [named, folded] = (await inst.write("Remove the Harbour Wall project.")).changes.orphaned_records ?? [];
  check(
    "orphaned: an entry names the record and the relation it has no link of left",
    named?.object_type_name === "Task" && named.identity === "title='Survey'" && named.relation === "BelongsTo",
  );
  check("orphaned: only a folded entry carries folded and a count", named?.folded === undefined && named?.count === undefined);
  check("orphaned: a folded entry stands for its count", folded?.folded === true && folded.count === 7 && folded.identity === "");
  const status = await inst.writeStatus("w1");
  const statusReport = status.changes?.orphaned_records ?? [];
  const statusFolded = statusReport[1];
  check(
    "orphaned: a completed status carries the same report",
    statusReport.length === 2 && statusFolded?.folded === true && statusFolded.count === 7 && statusFolded.identity === "",
  );

  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ write_id: "w2", trace_id: "t2", changes: { created: [], updated: [], deleted: [] } }] },
  }));
  const plain = await inst.write("Bob is an engineer.");
  check("orphaned: no list when the server omits it", plain.changes.orphaned_records === undefined);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: what drop mode reports — changes.skipped_out_of_scope, on both paths
// ---------------------------------------------------------------------------

{
  const skipped = [
    {
      operation: "update",
      object_type_name: "Person",
      // Empty: the scope never named Bob Lee, so the server hands back no key the
      // caller did not supply. The entry still has to arrive.
      identity: "",
      fields: ["city"],
      count: 1,
    },
    {
      operation: "link",
      object_type_name: "employment",
      identity: "full_name='Alice Smith'",
      fields: ["role"],
      count: 2,
    },
  ];
  const changes = {
    created: [],
    updated: [{ object_type: "Person" }],
    deleted: [],
    skipped_out_of_scope: skipped,
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    if (url.endsWith("/write_status")) {
      return {
        status: 200,
        body: {
          items: [
            {
              write_id: "w1",
              write_status: "completed",
              error_detail: null,
              completed_at: "2026-09-23T10:00:00Z",
              changes,
            },
          ],
        },
      };
    }
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1", changes }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const inst = c.instance("inst-1");

  const res = await inst.write("Alice Smith is a surgeon; her colleague Bob Lee moved to Rotterdam.", {
    scope: { objects: [{ type: "Person", key: { full_name: "Alice Smith" } }], mode: "drop" },
  });
  const entries = res.changes.skipped_out_of_scope ?? [];
  check("drop: the skipped list arrives as the server sent it", entries.length === 2);
  check(
    "drop: an entry names the operation, type, fields and how many records it stands for",
    entries[0].operation === "update" &&
      entries[0].object_type_name === "Person" &&
      entries[0].fields[0] === "city" &&
      entries[0].count === 1,
  );
  check("drop: a record the scope did not name has an empty identity", entries[0].identity === "");
  check("drop: a record the scope named is identified by primary key", entries[1].identity === "full_name='Alice Smith'");
  // A relation change is reported under its relation type, not an object type.
  check(
    "drop: link and unlink name the relation type",
    entries[1].operation === "link" && entries[1].object_type_name === "employment",
  );
  // The three groups stay unmodelled; what this pins is that typing the fourth
  // field did not cost the caller the other three.
  check("drop: created / updated / deleted still ride the same object", Object.hasOwn(res.changes, "updated"));

  // Drop mode earns most of its keep on the async path, where the caller has no
  // other view of what the write did with the text it was given.
  const status = await inst.writeStatus("w1");
  check(
    "drop: a completed status carries the same report",
    status.changes?.skipped_out_of_scope?.[0].fields[0] === "city",
  );

  globalThis.fetch = origFetch;
}

{
  // Nothing skipped — which is every write that did not ask for "drop" — and the
  // server omits the key entirely. The client invents neither an empty list nor
  // a thrown error out of that.
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ write_id: "w1", trace_id: "t1", changes: { created: [], updated: [], deleted: [] } }] },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").write("Bob is an engineer.");
  check("no skipped list when the server omits it", res.changes.skipped_out_of_scope === undefined);
  check("and the usual `?? []` walk finds nothing", (res.changes.skipped_out_of_scope ?? []).length === 0);

  globalThis.fetch = origFetch;
}

{
  // The widened `operation`, pinned the way `step.kind` is: an operation a later
  // server names has to stay typed, or an additive server change becomes a
  // breaking one here.
  const later: SkippedOutOfScope = {
    operation: "restore",
    object_type_name: "Person",
    identity: "",
    fields: [],
    count: 1,
  };
  check("an operation this release has not heard of is still typed", later.operation === "restore");
}

{
  // Two reports past the server's 100-entry cap, in excerpt. Their entries come
  // from the API's own folding code, serialized through its write reply. The
  // first (100 entries for 121 updates) kept 99 as they were, the record the
  // scope named first, and folded the rest into one entry per operation and
  // type. The second (100 entries for 230 creates of as many types) had more folded
  // pairs than room, so it kept none as they were and folded the last pairs once
  // more, per operation. Only folded entries carry the key.
  const perType = [
    {
      operation: "update",
      object_type_name: "Person",
      identity: "full_name='Alice Smith'",
      fields: ["role"],
      count: 1,
    },
    {
      operation: "update",
      object_type_name: "Person",
      identity: "",
      fields: ["field_000"],
      count: 1,
    },
    {
      operation: "update",
      object_type_name: "Person",
      identity: "",
      fields: [],
      count: 22,
      folded: true,
    },
  ];
  const perOperation = [
    {
      operation: "create",
      object_type_name: "Type000",
      identity: "",
      fields: [],
      count: 1,
      folded: true,
    },
    {
      operation: "create",
      object_type_name: "",
      identity: "",
      fields: [],
      count: 131,
      folded: true,
    },
  ];
  let skipped: unknown = perType;

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    const changes = { created: [], updated: [], deleted: [], skipped_out_of_scope: skipped };
    if (url.endsWith("/write_status")) {
      return {
        status: 200,
        body: {
          items: [
            {
              write_id: "w1",
              write_status: "completed",
              error_detail: null,
              completed_at: "2026-10-09T10:00:00Z",
              changes,
            },
          ],
        },
      };
    }
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1", changes }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const inst = c.instance("inst-1");
  const scope = { objects: [{ type: "Person", key: { full_name: "Alice Smith" } }], mode: "drop" as const };

  const first = (await inst.write("Alice Smith is a surgeon now.", { scope })).changes.skipped_out_of_scope ?? [];
  check("folded: an entry kept as it was carries no flag", first[0].folded === undefined && first[1].folded === undefined);
  check("folded: the record the scope named is kept first, by name", first[0].identity === "full_name='Alice Smith'");
  check(
    "folded: a per-type fold has no identity and no fields, and sums its count",
    first[2].folded === true &&
      first[2].object_type_name === "Person" &&
      first[2].identity === "" &&
      first[2].fields.length === 0 &&
      first[2].count === 22,
  );

  skipped = perOperation;
  const second = (await inst.write("Alice Smith is a surgeon now.", { scope })).changes.skipped_out_of_scope ?? [];
  check("folded: past 100 folded pairs, every entry is folded", second.every((entry) => entry.folded === true));
  check(
    "folded: a per-operation fold has an empty object type too",
    second[1].operation === "create" && second[1].object_type_name === "" && second[1].count === 131,
  );

  const status = await inst.writeStatus("w1");
  check("folded: a completed status carries the folded entries", status.changes?.skipped_out_of_scope?.[1].folded === true);

  globalThis.fetch = origFetch;
}

{
  // The flag is optional: an entry from a server that predates the cap, without
  // it, is a SkippedOutOfScope, and so is a folded one. `npm test` type-checks
  // this file too (`tsconfig.test.json`), so these lines are checked as types.
  const before: SkippedOutOfScope = { operation: "update", object_type_name: "Person", identity: "", fields: ["city"], count: 1 };
  const folded: SkippedOutOfScope = { ...before, fields: [], count: 40, folded: true };
  check("folded: optional in the type", before.folded === undefined && folded.folded === true);
}

// ---------------------------------------------------------------------------
// Request URLs are composed from the configured base

{
  // Concatenation put the API path inside the query of a base that carried one,
  // and a plain `new URL(path, base)` drops a base path prefix. Both shapes are
  // real: a gateway mounts the API under a prefix, a tenant router uses a query.
  const cases: [string, string][] = [
    ["https://api.example.com", "https://api.example.com/instances/inst-1/read"],
    ["https://api.example.com/", "https://api.example.com/instances/inst-1/read"],
    ["https://gw.example.com/xmemory", "https://gw.example.com/xmemory/instances/inst-1/read"],
    ["https://api.example.com?tenant=acme", "https://api.example.com/instances/inst-1/read?tenant=acme"],
  ];
  for (const [base, expected] of cases) {
    const req = await captureRequest(
      (c) => c.instance("inst-1").read("q"),
      { reader_result: "x", reader_results: [] },
      base,
    );
    check(`request url for base ${base}`, req.url === expected);
  }

  // Request parameters join whatever the base already carries, rather than
  // appending a second `?`.
  const withParams = await captureRequest(
    (c) => c.admin.listInstances({ ids: ["a", "b"] }),
    INSTANCE_ITEM,
    "https://api.example.com?tenant=acme",
  );
  const parsed = new URL(withParams.url);
  check("base query survives request params", parsed.searchParams.get("tenant") === "acme");
  check("request params are added", parsed.searchParams.getAll("ids").join(",") === "a,b");
  check("no second question mark", withParams.url.split("?").length === 2);
}

// Test: every outbound request carries the client header, merged with
// whatever headers the caller already built rather than replacing them
// ---------------------------------------------------------------------------

// The API reads the client name from the token before the first "/" and the release from the three
// dot-separated numbers that follow it, each at most three digits. The whole value is matched, not
// just that prefix: a truncated or garbled tail passes a prefix check while carrying nothing the
// header claims to carry. This is deliberately stricter than what the API tolerates — it pins what
// this client emits, so a release whose version the API could not read a number out of (a
// prerelease suffix, say) fails here rather than going out unattributed.
const IDENTITY_SHAPE = /^xmemory-node\/\d{1,3}\.\d{1,3}\.\d{1,3} \(node [^\s;()]+; [^\s;()]+\)$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

function checkClientHeader(label: string, identity: string | undefined): void {
  check(`client header: ${label} — whole value is in the shape the API parses`, IDENTITY_SHAPE.test(identity ?? ""));
  check(`client header: ${label} — carries the package version`, (identity ?? "").startsWith(`xmemory-node/${VERSION} `));
  check(`client header: ${label} — printable ASCII only`, PRINTABLE_ASCII.test(identity ?? ""));
}

// ---------------------------------------------------------------------------
// Test: host details the header cannot safely carry are replaced, not interpolated
// ---------------------------------------------------------------------------

{
  const identity = (host: { version?: unknown; platform?: unknown } | undefined) => buildClientIdentity(VERSION, host);
  const real = { version: "v24.5.0", platform: "darwin" };

  check("client header: real host details are carried through", identity(real) === `xmemory-node/${VERSION} (node v24.5.0; darwin)`);
  // Passed a version other than this package's, so a hardcoded literal in the builder shows up.
  check("client header: the version it is given is the version it reports", buildClientIdentity("9.8.7", real) === "xmemory-node/9.8.7 (node v24.5.0; darwin)");
  for (const version of ["v24.5.0", "v24.5.0-rc.1", "v25.0.0-nightly202601011234567890"]) {
    check(`client header: the real version shape "${version}" is carried, not replaced`, identity({ version, platform: "linux" }).includes(`(node ${version}; linux)`));
  }
  for (const platform of ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"]) {
    check(`client header: the real platform "${platform}" is carried, not replaced`, identity({ version: "v24.5.0", platform }).endsWith(`; ${platform})`));
  }
  check("client header: absent host falls back", identity(undefined) === `xmemory-node/${VERSION} (node unknown; unknown)`);
  check("client header: partial host falls back", identity({}) === `xmemory-node/${VERSION} (node unknown; unknown)`);
  for (const [label, bad] of [
    ["empty string", ""],
    ["non-string", 24],
    ["non-ASCII", "dárwin"],
    ["embedded newline", "darwin\nX: y"],
    ["embedded space", "dar win"],
    ["embedded semicolon", "dar;win"],
    ["embedded closing parenthesis", "dar)win"],
    ["embedded opening parenthesis", "dar(win"],
    ["far too long to belong in a header", "d".repeat(300)],
  ] as [string, unknown][]) {
    const value = identity({ version: bad, platform: bad });
    check(`client header: ${label} host detail is replaced`, value === `xmemory-node/${VERSION} (node unknown; unknown)`);
    check(`client header: ${label} still yields a parsable header`, IDENTITY_SHAPE.test(value));
  }
}

{
  let capturedHeaders: Record<string, string> = {};
  let capturedSignal: AbortSignal | null | undefined;

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    capturedSignal = init?.signal;
    return { status: 200, body: { items: [{ id: "1" }] } };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  await c.admin.listClusters();
  checkClientHeader("on a _request()-routed call", capturedHeaders[CLIENT_HEADER]);
  // Recomputed from this process rather than compared against the module's own constant, so a
  // client built from the wrong host object — reporting "unknown" on a host that has the details —
  // shows up here instead of passing the shape checks above.
  check(
    "client header: reports this host's details",
    capturedHeaders[CLIENT_HEADER] === buildClientIdentity(VERSION, process),
  );
  check("client header: the request carries an abort signal", capturedSignal instanceof AbortSignal);
  check("client header: Authorization survives the merge", capturedHeaders["Authorization"] === "Bearer t");
  check("client header: Accept survives the merge", capturedHeaders["Accept"] === "application/json");

  // A write carries a body and a method other than GET, and takes a different branch through the
  // request builder, so it is covered separately rather than assumed from the read above.
  capturedHeaders = {};
  await c.instance("inst-1").write("hello");
  checkClientHeader("on a body-bearing write", capturedHeaders[CLIENT_HEADER]);
  check("client header: Authorization survives on a write", capturedHeaders["Authorization"] === "Bearer t");
  check("client header: Content-Type survives on a write", capturedHeaders["Content-Type"] === "application/json");

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: that abort signal is the one that enforces the request timeout
// ---------------------------------------------------------------------------

{
  const origFetch = globalThis.fetch;
  // Settles only when the signal aborts, so the timeout is what ends the request.
  globalThis.fetch = ((_url: unknown, init?: { signal?: AbortSignal }) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as typeof globalThis.fetch;

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t", timeoutMs: 5 });
  // Raced against a bound, so a timeout that never fires reports a failed check rather than hanging.
  // The bound is cleared on the way out, so the suite does not sit waiting for a timer it no longer
  // needs once the request has already ended.
  let bound: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    c.admin.listClusters().then(
      () => false,
      () => true,
    ),
    new Promise<boolean>((resolve) => {
      bound = setTimeout(() => resolve(false), 500);
    }),
  ]);
  clearTimeout(bound);
  check("the abort signal ends a request that outlives its timeout", timedOut);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: the header merge keeps what the caller built and adds the client header
// ---------------------------------------------------------------------------

{
  const caller = { Authorization: "Bearer t", Accept: "application/json" };
  const before = JSON.stringify(caller);
  const merged = withClientHeader(caller);
  check("merge: Authorization is kept", merged["Authorization"] === "Bearer t");
  check("merge: Accept is kept", merged["Accept"] === "application/json");
  check("merge: the client header is added", IDENTITY_SHAPE.test(merged[CLIENT_HEADER] ?? ""));
  // Compared whole, not one key: a merge that scribbled any other key on the caller would pass
  // a check that only looked for the client header.
  check("merge: the caller's own object is left alone", JSON.stringify(caller) === before);
  check("merge: no headers at all still yields the client header", IDENTITY_SHAPE.test(withClientHeader(undefined)[CLIENT_HEADER] ?? ""));
  const empty: Record<string, string> = {};
  withClientHeader(empty);
  check("merge: an empty caller object is left alone too", Object.keys(empty).length === 0);

  // A User-Agent on the way in is carried through untouched: this client does not claim that field,
  // so whatever the runtime or the caller put there is what goes out.
  const withUa = withClientHeader({ "User-Agent": "someone-else/1.0" });
  check("merge: a caller's User-Agent is carried through unchanged", withUa["User-Agent"] === "someone-else/1.0");
  check("merge: and the client header is still added alongside it", IDENTITY_SHAPE.test(withUa[CLIENT_HEADER] ?? ""));

  // An incoming spelling of our own header is dropped, whatever its case. Two keys differing only in
  // case are one field on the wire, and fetch joins them into "first, second" — whose leading token is
  // what the API reads, so a surviving duplicate would let the other value name the client.
  for (const spelling of ["X-Xmemory-Client", "x-xmemory-client", "X-XMEMORY-CLIENT", "x-Xmemory-client"]) {
    const out = withClientHeader({ [spelling]: "someone-else/1.0", Accept: "application/json" });
    const names = Object.keys(out).filter((n) => n.toLowerCase() === CLIENT_HEADER.toLowerCase());
    check(`merge: "${spelling}" leaves exactly one client header`, names.length === 1);
    check(`merge: "${spelling}" from a caller does not win`, IDENTITY_SHAPE.test(out[CLIENT_HEADER] ?? ""));
    check(`merge: "${spelling}" does not disturb other headers`, out["Accept"] === "application/json");
  }
}

// ---------------------------------------------------------------------------
// Test: checkHealth() never calls _headers() but still carries the client header
// ---------------------------------------------------------------------------

{
  let capturedHeaders: Record<string, string> = {};

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((_url, init) => {
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return { status: 200, body: {} };
  });

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  await c.checkHealth();
  checkClientHeader("on checkHealth()", capturedHeaders[CLIENT_HEADER]);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: create() health-checks before it hands back a client, so the first
// request an application makes already identifies itself
// ---------------------------------------------------------------------------

{
  const seen: { url: string; identity: string | undefined }[] = [];

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url, init) => {
    seen.push({ url, identity: ((init?.headers ?? {}) as Record<string, string>)[CLIENT_HEADER] });
    return { status: 200, body: {} };
  });

  await XmemoryClient.create({ url: "http://localhost:1", apiKey: "t" });
  check("create(): health-checks before returning", seen.length === 1 && seen[0]!.url.endsWith("/healthz"));
  checkClientHeader("on the create() health check", seen[0]?.identity);

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: the header name is what the API reads, asserted as a literal
// ---------------------------------------------------------------------------

{
  // Compared against the string itself, not against CLIENT_HEADER, which every other check in this
  // file uses to look the header up. The API names this header in its own source and this package
  // cannot import it, so the two agree only by both being right; a rename here would move all those
  // other checks with it and leave the suite green while this SDK's calls were filed as generic
  // undici traffic — permanently, because an analytics value cannot be reclassified once emitted.
  check("the client header name is pinned to its literal", CLIENT_HEADER === "X-Xmemory-Client");
}

// ---------------------------------------------------------------------------
// Test: related types — asked for on the wire, surfaced as sent, null otherwise
// ---------------------------------------------------------------------------

{
  const asked = await captureRequest((c) =>
    c.instance("inst-1").read("Which courses require an English test?", { includeRelatedTypes: "types" }),
  );
  check("includeRelatedTypes is sent as include_related_types", asked.body["include_related_types"] === "types");

  const plain = await captureRequest((c) => c.instance("inst-1").read("Which courses require an English test?"));
  check("an unset includeRelatedTypes sends no wire key", !("include_related_types" in plain.body));
  check("an unset relatedTypesDepth sends no wire key", !("related_types_depth" in asked.body));

  const deep = await captureRequest((c) =>
    c.instance("inst-1").read("Which courses require an English test?", {
      includeRelatedTypes: "types",
      relatedTypesDepth: 2,
    }),
  );
  check("relatedTypesDepth is sent as related_types_depth", deep.body["related_types_depth"] === 2);
}

// ---------------------------------------------------------------------------
// Test: skipSuggestionCapture — sent only when true
// ---------------------------------------------------------------------------

{
  const skipped = await captureRequest((c) =>
    c.instance("inst-1").read("Which courses require an English test?", { skipSuggestionCapture: true }),
  );
  check("skipSuggestionCapture is sent as skip_suggestion_capture", skipped.body["skip_suggestion_capture"] === true);

  const plain = await captureRequest((c) => c.instance("inst-1").read("Which courses require an English test?"));
  check("an unset skipSuggestionCapture sends no wire key", !("skip_suggestion_capture" in plain.body));

  const judged = await captureRequest((c) =>
    c.instance("inst-1").read("Which courses require an English test?", { skipSuggestionCapture: false }),
  );
  check("skipSuggestionCapture: false sends no wire key", !("skip_suggestion_capture" in judged.body));
}

{
  const relatedTypes = {
    depth: 2,
    touched: [
      {
        object_type: "course",
        fields_not_returned: ["credits", "faculty"],
        related: [
          {
            object_type: "university",
            relation: "offering",
            touched_role: "course",
            related_role: "university",
            cardinality: "many_to_many",
          },
        ],
        omitted_related: 0,
      },
    ],
    objects: {
      course: {
        distance: 0,
        description: "An academic programme",
        primary_key: ["code"],
        fields: ["code", "credits", "faculty", "name"],
        related: [],
        omitted_related: 0,
      },
      university: {
        distance: 1,
        description: null,
        primary_key: ["code"],
        fields: ["city", "code", "name"],
        related: [
          {
            object_type: "event",
            relation: "university_event",
            touched_role: "university",
            related_role: "event",
            cardinality: "unconstrained",
          },
        ],
        omitted_related: 0,
      },
      event: { distance: 2, description: null, primary_key: ["name", "date"], fields: ["date", "name"], related: [], omitted_related: 0 },
    },
    relations: { offering: { description: "A university offers a course" }, university_event: { description: null } },
    omitted_touched: 0,
    omitted_objects: 0,
    truncated: false,
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ trace_id: "r-1", reader_result: "CS101", related_types: relatedTypes }] },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").read("Which courses require an English test?", {
    includeRelatedTypes: "types",
  });
  check("related_types is an own property of the result", Object.hasOwn(res, "related_types"));
  check("related_types arrives as the server sent it", JSON.stringify(res.related_types) === JSON.stringify(relatedTypes));
  check(
    "a touched type names what it withheld and what links to it",
    res.related_types?.touched[0].fields_not_returned[1] === "faculty" &&
      res.related_types?.touched[0].related[0].cardinality === "many_to_many" &&
      res.related_types?.objects["university"].fields.length === 3,
  );
  check(
    "a catalog entry carries its distance and, below the last level, its own edges",
    res.related_types?.depth === 2 &&
      res.related_types?.objects["course"].distance === 0 &&
      res.related_types?.objects["university"].related?.[0]?.object_type === "event" &&
      res.related_types?.objects["event"].distance === 2 &&
      res.related_types?.objects["event"].related?.length === 0,
  );

  globalThis.fetch = origFetch;
}

{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ trace_id: "r-1", reader_result: "CS101" }] },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").read("Which courses require an English test?");
  check("related_types is null when the read did not ask", Object.hasOwn(res, "related_types") && res.related_types === null);
  check("notice is null when the server did not send it", Object.hasOwn(res, "notice") && res.notice === null);

  globalThis.fetch = origFetch;
}

// A read the server could not answer as asked: the same empty value as a no-match, told apart by `notice` alone,
// at the top level even when a sibling answered, and on the part it applies to.
{
  const notice = "This question could not be answered as asked.";
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          trace_id: "r-1",
          reader_result: { columns: [{ name: "name", type: "text" }], rows: [["Ada"]] },
          notice,
          reader_results: [
            { sub_query: "Who works here?", reader_result: { columns: [], rows: [["Ada"]] }, error: null },
            { sub_query: "Whose name contains Najm?", reader_result: { columns: [], rows: [] }, error: null, notice },
          ],
        },
      ],
    },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const res = await c.instance("inst-1").read("Who works here, and whose name contains Najm?", { readMode: "raw-tables" });
  check("the top-level notice arrives as the server sent it", res.notice === notice);
  check(
    "each part carries its own notice as an own property, null where the server sent none",
    res.reader_results.every((part) => Object.hasOwn(part, "notice")) &&
      res.reader_results[0].notice === null &&
      res.reader_results[1].notice === notice,
  );
  check("a part's other fields are untouched", res.reader_results[1].error === null && res.reader_results[1].sub_query === "Whose name contains Najm?");

  globalThis.fetch = origFetch;
}

// A key without the schema permission is refused, and the refusal names the permission.
{
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 403,
    body: {
      errors: [
        {
          code: "FORBIDDEN",
          message:
            "Related types need the instance.get permission for this instance, the same access the schema endpoint needs, " +
            "which this caller does not have. " +
            'Repeat the read without include_related_types (or with "none") to get the answer alone.',
        },
      ],
    },
  }));

  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  try {
    await c.instance("inst-1").read("Which courses require an English test?", { includeRelatedTypes: "types" });
    check("a read refused for related types throws", false);
  } catch (e) {
    const err = e as XmemoryAPIError;
    check("a read refused for related types throws XmemoryAPIError", e instanceof XmemoryAPIError);
    check("a read refused for related types is a 403", err.status === 403);
    check("a read refused for related types carries FORBIDDEN", err.code === "FORBIDDEN");
    check("a read refused for related types names the permission", /\binstance\.get\b(?!_)/.test(err.message));
    check("a read refused for related types does not use the old permission name", !err.message.includes("instance.get_own"));
  }

  globalThis.fetch = origFetch;
}

// ---------------------------------------------------------------------------
// Test: the exported VERSION constant stays in sync with package.json and
// with both version fields the lockfile carries
// ---------------------------------------------------------------------------

{
  // Resolved against this file rather than the process cwd, so the checks report a named failure
  // instead of an ENOENT crash when the suite is started from somewhere other than the package root.
  const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf-8"));

  const pkg = read("package.json") as { version: string };
  check("VERSION matches package.json", pkg.version === VERSION);

  const lock = read("package-lock.json") as {
    version?: string;
    packages?: Record<string, { version?: string } | undefined>;
  };
  check("package-lock.json top-level version matches", lock.version === VERSION);
  check("package-lock.json root package version matches", lock.packages?.[""]?.version === VERSION);

  // The fourth thing this repo requires to move together with a release.
  const changelog = readFileSync(new URL("./CHANGELOG.md", import.meta.url), "utf-8");
  // Split on either line ending, so a checkout that uses CRLF does not fail this on punctuation.
  const heading = changelog.split(/\r?\n/).find((line) => line.startsWith("## "));
  check("CHANGELOG.md leads with this version", heading === `## ${VERSION}`);
}

// ---------------------------------------------------------------------------
// Test: the package exposes its entry point and nothing else
// ---------------------------------------------------------------------------

{
  // Without an exports map every compiled module is deep-importable, which silently publishes
  // internals - the identity builders among them - as API a later release cannot take back.
  // This asserts the map still names exactly the two paths meant to be reachable, so dropping it,
  // or widening it with a "./*" entry, fails here rather than at the next publish.
  const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf-8"));
  const pkg = read("package.json") as { exports?: Record<string, unknown> };
  const paths = Object.keys(pkg.exports ?? {}).sort();

  check("package.json declares an exports map", pkg.exports !== undefined);
  check("exports map exposes only the entry point and package.json", paths.join(",") === ".,./package.json");

  // Dual build: "import" must land on ESM and "require" on CommonJS, never crossed - a consumer
  // that require()s an ESM file gets ERR_REQUIRE_ESM at runtime, which no type-check would catch.
  const entry = (pkg.exports?.["."] ?? {}) as Record<string, Record<string, string>>;
  check("entry point serves both module systems", Object.keys(entry).sort().join(",") === "import,require");
  check("import resolves to the ESM build", entry.import?.default === "./dist/esm/index.js");
  check("require resolves to the CommonJS build", entry.require?.default === "./dist/cjs/index.js");
  // Ahead of "default" in each condition, or a consumer on "moduleResolution": "bundler" gets no types.
  for (const condition of ["import", "require"]) {
    check(`${condition} declares its types first`, Object.keys(entry[condition] ?? {})[0] === "types");
  }
}

// ---------------------------------------------------------------------------
// Test: a read answer with and without extra keys
// ---------------------------------------------------------------------------

{
  // A read answer with or without extra keys parses the same.
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ trace_id: "r-1", reader_result: "An engineer" }] },
  }));
  const c = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" });
  const without = await c.instance("inst-1").read("Who is Bob?");
  check("a read answer without extra keys parses the same", without.reader_result === "An engineer" && without.trace_id === "r-1");

  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [
        {
          trace_id: "r-1",
          reader_result: "An engineer",
          extra_note: null,
          extra_items: [{ name: "first" }],
          extra_steps: [{ step: 1 }],
        },
      ],
    },
  }));
  const shown = await c.instance("inst-1").read("Who is Bob?");
  check("a read answer with extra keys parses the same", shown.reader_result === "An engineer");
  globalThis.fetch = origFetch;

  // The result type asks for none of the extra keys.
  const typed: ReadResult = {
    trace_id: "r-1",
    console_url: null,
    reader_result: "An engineer",
    reader_results: [],
    related_types: null,
    notice: null,
  };
  check("ReadResult needs no extra key", typed.reader_result === "An engineer");
}

// ---------------------------------------------------------------------------
// Test: values a write could not store as given — changes.unstored_field_values, on both paths
// ---------------------------------------------------------------------------

{
  const unstored: UnstoredFieldValue[] = [
    {
      object_type_name: "Order",
      identity: "number='17'",
      field: "quantity",
      reason: "not_a_number",
      given: "about twenty",
      stored: null,
    },
  ];
  const changes = { created: [], updated: [], deleted: { objects: [], relations: [] }, unstored_field_values: unstored };

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch((url) => {
    if (url.endsWith("/write_status")) {
      return {
        status: 200,
        body: {
          items: [
            { write_id: "w1", write_status: "completed", error_detail: null, completed_at: "2026-11-11T10:00:00Z", changes },
          ],
        },
      };
    }
    return { status: 200, body: { items: [{ write_id: "w1", trace_id: "t1", changes }] } };
  });

  const inst = new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("inst-1");
  const [v] = (await inst.write("Order 17 is for about twenty units.")).changes.unstored_field_values ?? [];
  check(
    "unstored: an entry names the record, the field, the reason, the value given and the value stored",
    v?.object_type_name === "Order" &&
      v.identity === "number='17'" &&
      v.field === "quantity" &&
      v.reason === "not_a_number" &&
      v.given === "about twenty" &&
      v.stored === null,
  );
  const status = await inst.writeStatus("w1");
  check("unstored: a completed status carries the same report", status.changes?.unstored_field_values?.length === 1);

  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: { items: [{ write_id: "w2", trace_id: "t2", changes: { created: [], updated: [], deleted: [] } }] },
  }));
  const plain = await inst.write("Bob is an engineer.");
  check("unstored: no list when the server omits it", plain.changes.unstored_field_values === undefined);
  globalThis.fetch = origFetch;

  const later: UnstoredFieldValue = { ...unstored[0]!, reason: "some_future_reason", given: 2.5, stored: 2 };
  check("unstored: a reason this release has not heard of is still typed", later.reason === "some_future_reason");

  // The reasons the union names explicitly, without its `(string & {})` widening: each one is offered for completion,
  // so this line stops compiling if a release drops one of them.
  type NamedReasons<T> = T extends string ? (string extends T ? never : T) : never;
  const named: NamedReasons<UnstoredFieldValue["reason"]>[] = [
    "not_a_number",
    "truncated",
    "not_a_boolean",
    "not_an_allowed_value",
  ];
  check("unstored: each reason this release knows is named in the type", named.length === 4);
}

// ---------------------------------------------------------------------------
// Test: agent installation instructions
// ---------------------------------------------------------------------------

{
  const INSTALL = "Paste this into your agent to connect it to this memory.";

  const update = await captureRequest((c) =>
    c.admin.updateInstanceMetadata("i", "n", "d", {
      agentInstallationInstructions: INSTALL,
      expectedInstallationInstructionsEpoch: 3,
    }),
  );
  check(
    "update sends the installation instructions and their epoch guard",
    JSON.stringify(update.body) ===
      JSON.stringify({
        name: "n",
        description: "d",
        agent_installation_instructions: INSTALL,
        expected_installation_instructions_epoch: 3,
      }),
  );

  const cleared = await captureRequest((c) =>
    c.admin.updateInstanceMetadata("i", "n", "d", { agentInstallationInstructions: null }),
  );
  check("installation instructions cleared only when passed explicitly", cleared.body.agent_installation_instructions === null);

  const patched = await captureRequest((c) => c.admin.patchInstanceMetadata("i", { agentInstallationInstructions: INSTALL }));
  check(
    "patch sends the installation instructions only when named",
    JSON.stringify(patched.body) === JSON.stringify({ agent_installation_instructions: INSTALL }),
  );

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch(() => ({
    status: 200,
    body: {
      items: [{ ...INSTANCE_ITEM, agent_installation_instructions: INSTALL, agent_installation_instructions_epoch: 3 }],
    },
  }));
  const info = await new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).admin.getInstance("i");
  globalThis.fetch = origFetch;
  check("InstanceInfo reads the installation instructions", info.agent_installation_instructions === INSTALL);
  check("InstanceInfo reads their epoch", info.agent_installation_instructions_epoch === 3);

  // PATCH refuses a losing save, as PUT does.
  const guarded = await captureRequest((c) =>
    c.admin.patchInstanceMetadata("i", {
      agentOwnerInstructions: "Prefer updating an existing record.",
      expectedOwnerInstructionsEpoch: 4,
      agentInstallationInstructions: INSTALL,
      expectedInstallationInstructionsEpoch: 3,
    }),
  );
  check(
    "patch sends the epoch guards when given them",
    JSON.stringify(guarded.body) ===
      JSON.stringify({
        agent_owner_instructions: "Prefer updating an existing record.",
        expected_owner_instructions_epoch: 4,
        agent_installation_instructions: INSTALL,
        expected_installation_instructions_epoch: 3,
      }),
  );
  const unguarded = await captureRequest((c) =>
    c.admin.patchInstanceMetadata("i", { agentOwnerInstructions: "Prefer updating an existing record." }),
  );
  check(
    "patch sends no epoch guard unless given one",
    JSON.stringify(unguarded.body) === JSON.stringify({ agent_owner_instructions: "Prefer updating an existing record." }),
  );
}

// ---------------------------------------------------------------------------
// Schema input: XMD written as JSON goes as XMD; JSON Schema goes as before and warns
// ---------------------------------------------------------------------------

{
  const XMD_AS_JSON = JSON.stringify({
    objects: { Gadget: { fields: { label: { type: "str" } }, primary_key: ["label"] } },
    relations: {},
  });
  const JSON_SCHEMA = JSON.stringify({ type: "object", properties: { label: { type: "string" } }, required: ["label"] });
  const DEPRECATED = "JSON Schema input is deprecated: send an XMD schema (SchemaType.YML) instead.";
  const emitted: unknown[][] = [];
  const origEmit = process.emitWarning;
  process.emitWarning = ((...args: unknown[]) => {
    emitted.push(args);
  }) as typeof process.emitWarning;
  try {
    const sent = async (fn: (c: XmemoryClient) => Promise<unknown>) =>
      JSON.stringify((await captureRequest(fn)).body.instance_schema);
    const asXmd = (text: string) => JSON.stringify({ yml: { value: text } });
    const asXmdObject = (text: string) => JSON.stringify({ yml: { value: JSON.parse(text) } });
    const asJsonSchema = (text: string) => JSON.stringify({ json_schema: { value: text } });

    emitted.length = 0;
    check(
      "XMD written as JSON is sent as XMD under SchemaType.JSON, as the parsed object",
      (await sent((c) => c.admin.createInstance("c", "n", XMD_AS_JSON, SchemaType.JSON))) === asXmdObject(XMD_AS_JSON),
    );
    check("XMD written as JSON warns nothing", emitted.length === 0);
    check(
      "text named YML is sent as YML text, whatever it holds",
      (await sent((c) => c.admin.createInstance("c", "n", XMD_AS_JSON, SchemaType.YML))) === asXmd(XMD_AS_JSON),
    );
    check(
      "the schema update sends XMD written as JSON as the parsed object",
      (await sent((c) => c.admin.updateInstanceSchema("i", XMD_AS_JSON, SchemaType.JSON))) ===
        asXmdObject(XMD_AS_JSON),
    );
    check(
      "the dry run sends XMD written as JSON as the parsed object",
      (await sent((c) => c.admin.dryRunMigration("i", XMD_AS_JSON, SchemaType.JSON))) === asXmdObject(XMD_AS_JSON),
    );
    check("none of them warns", emitted.length === 0);

    // Object types that keep their maps but none of them `fields` yet, beside `relations`, are XMD by both its maps;
    // `xmd_version` never excuses a root key no XMD schema has.
    const TWO_MAPS = '{"objects": {"Gadget": {"description": "Fields to come."}}, "relations": {}}';
    emitted.length = 0;
    check(
      "object types without fields beside relations go as XMD, unwarned",
      (await sent((c) => c.admin.createInstance("c", "n", TWO_MAPS, SchemaType.JSON))) === asXmdObject(TWO_MAPS) &&
        emitted.length === 0,
    );
    const VERSIONED =
      '{"xmd_version": "v1", "type": "object", "objects": {"Gadget": {"fields": {"label": {"type": "str"}}}}}';
    emitted.length = 0;
    check(
      "xmd_version beside a JSON Schema root keyword keeps the JSON Schema route and warns",
      (await sent((c) => c.admin.createInstance("c", "n", VERSIONED, SchemaType.JSON))) === asJsonSchema(VERSIONED) &&
        emitted.length === 1,
    );

    // A value YAML would read otherwise: a float default JSON writes with an exponent, and a string default holding a
    // character YAML folds. Both reach the schema as JSON gave them.
    const EXACT = '{"objects": {"Gauge": {"fields": {"reading": {"type": "float", "default": 1e-7}, ' +
      '"note": {"type": "str", "default": "a\u0085b"}}, "primary_key": ["note"]}}, "relations": {}}';
    const exact = (await captureRequest((c) => c.admin.createInstance("c", "n", EXACT, SchemaType.JSON))).body
      .instance_schema as { yml?: { value?: unknown } };
    const value = exact.yml?.value;
    const fields =
      typeof value === "object" && value !== null
        ? (value as { objects: { Gauge: { fields: Record<string, { default: unknown }> } } }).objects.Gauge.fields
        : undefined;
    check("a float default reaches the schema as a number", fields?.reading.default === 1e-7);
    check("a string default reaches the schema unchanged", fields?.note.default === "a\u0085b");

    // Each number reaches the request by the token the text gives it: a float written `1.0` stays a float, and an
    // integer past 2^53 stays exact, which JavaScript's own numbers would not keep.
    const TOKENS =
      '{"objects": {"Gauge": {"fields": {"weight": {"type": "float", "default": 1.0}, ' +
      '"serial": {"type": "int", "default": 9007199254740993}}, "primary_key": ["serial"]}}, "relations": {}}';
    for (const [name, call] of [
      ["createInstance", (c: XmemoryClient) => c.admin.createInstance("c", "n", TOKENS, SchemaType.JSON)],
      ["updateInstanceSchema", (c: XmemoryClient) => c.admin.updateInstanceSchema("i", TOKENS, SchemaType.JSON)],
      ["dryRunMigration", (c: XmemoryClient) => c.admin.dryRunMigration("i", TOKENS, SchemaType.JSON)],
    ] as const) {
      const { raw } = await captureRequest(call);
      check(`${name} sends a float default written 1.0 as 1.0`, raw.includes('"weight": {"type": "float", "default": 1.0}'));
      check(`${name} sends an integer default past 2^53 exactly`, raw.includes('"default": 9007199254740993}'));
    }

    // A JSON Schema may use `objects` as an annotation of its own: its root keywords keep it a JSON Schema, even
    // beside object types shaped as XMD's, and so does an `objects` shaped as no XMD object types are.
    const xmdObjects = (JSON.parse(XMD_AS_JSON) as { objects: Record<string, unknown> }).objects;
    // Each of JSON Schema's root keywords, alone beside object types shaped as XMD's: that keyword alone decides.
    const keywords: [string, unknown][] = [
      ["$schema", "https://json-schema.org/draft/2020-12/schema"],
      ["$id", "https://example.com/gadget.schema.json"],
      ["type", "object"],
      ["properties", { label: { type: "string" } }],
      ["$defs", { gadget: { type: "object" } }],
      ["definitions", { gadget: { type: "object" } }],
      ["allOf", [{ type: "object" }]],
      ["anyOf", [{ type: "object" }]],
      ["oneOf", [{ type: "object" }]],
      ["not", { type: "array" }],
      ["$ref", "#/$defs/gadget"],
      ["if", { required: ["label"] }],
      ["then", { required: ["label"] }],
      ["else", { required: ["label"] }],
      ["required", ["label"]],
      ["additionalProperties", false],
      ["patternProperties", { "^customer_": { type: "object", properties: { email: { type: "string" } } } }],
    ];
    const annotated: [string, Record<string, unknown>][] = [
      [
        "`properties` beside `objects`",
        { type: "object", properties: { label: { type: "string" } }, objects: { source: "CRM" } },
      ],
      [
        "`$schema` and `type` beside `objects`",
        { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", objects: {} },
      ],
      ...keywords.map(([keyword, value]): [string, Record<string, unknown>] => [
        `\`${keyword}\` beside object types shaped as XMD's`,
        { [keyword]: value, objects: xmdObjects },
      ]),
      ["`objects` holding no object types", { objects: { source: "CRM" } }],
      ["`objects` whose types have no `fields`", { objects: { Gadget: { label: "an object without fields" } } }],
      ["an empty `objects`", { objects: {} }],
      ["neither `objects` nor a keyword", { title: "Gadget" }],
      [
        "`objects` mixing an object type and a string beside `relations`",
        { objects: { ...xmdObjects, source: "CRM" }, relations: {} },
      ],
      ["`relations` that is no map beside an empty `objects`", { objects: {}, relations: [] }],
      ["`objects` mixing an object type and a string", { objects: { ...xmdObjects, source: "CRM" } }],
    ];
    for (const [label, document] of annotated) {
      const text = JSON.stringify(document);
      emitted.length = 0;
      check(
        `a JSON Schema with ${label} is sent as json_schema`,
        (await sent((c) => c.admin.createInstance("c", "n", text, SchemaType.JSON))) === asJsonSchema(text),
      );
      check(`a JSON Schema with ${label} warns once`, emitted.length === 1);
    }

    // An `xmd_version` signs XMD, and so does one object type with `fields`: an object still missing its `fields`
    // gets XMD's own error for that object, not the JSON Schema converter's.
    const signed: [string, Record<string, unknown>][] = [
      ["`xmd_version`", { xmd_version: "v1", objects: {} }],
      ["one object type with `fields`", { objects: { ...xmdObjects, Widget: { description: "Fields to come." } } }],
    ];
    for (const [label, document] of signed) {
      const text = JSON.stringify(document);
      emitted.length = 0;
      check(
        `XMD signed by ${label} is sent as XMD, as the parsed object`,
        (await sent((c) => c.admin.createInstance("c", "n", text, SchemaType.JSON))) === asXmdObject(text),
      );
      check(`XMD signed by ${label} warns nothing`, emitted.length === 0);
    }

    emitted.length = 0;
    check(
      "a JSON Schema is still sent as json_schema",
      (await sent((c) => c.admin.createInstance("c", "n", JSON_SCHEMA, SchemaType.JSON))) === asJsonSchema(JSON_SCHEMA),
    );
    check(
      "a JSON Schema warns once, as a DeprecationWarning",
      emitted.length === 1 && emitted[0][0] === DEPRECATED && emitted[0][1] === "DeprecationWarning",
    );

    emitted.length = 0;
    check(
      "text that is not JSON, named JSON, is sent as json_schema as before",
      (await sent((c) => c.admin.createInstance("c", "n", "not json at all", SchemaType.JSON))) ===
        asJsonSchema("not json at all"),
    );
    check("and warns", emitted.length === 1);

    emitted.length = 0;
    check(
      "YML text is sent as before",
      (await sent((c) => c.admin.createInstance("c", "n", "objects: {}", SchemaType.YML))) === asXmd("objects: {}"),
    );
    check("YML text warns nothing", emitted.length === 0);
  } finally {
    process.emitWarning = origEmit;
  }
}

// ---------------------------------------------------------------------------
// A write refused with VALIDATION_ERROR throws WriteRejectedError
// ---------------------------------------------------------------------------

{
  // A rejection object with invented keys and values: the library passes it on as it is.
  const REJECTION = { summary: "An invented summary.", entries: [{ kind: "invented", label: "Gizmo" }] };
  const refusal = (code: string, details?: Record<string, unknown>) => ({
    errors: [{ code, message: "An invented refusal.", ...(details ? { details } : {}) }],
  });
  async function caught(status: number, body: unknown, fn: (c: XmemoryClient) => Promise<unknown>): Promise<unknown> {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch(() => ({ status, body }));
    try {
      await fn(new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }));
      return undefined;
    } catch (e) {
      return e;
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  for (const status of [400, 200]) {
    const e = await caught(status, refusal("VALIDATION_ERROR", { rejection: REJECTION }), (c) =>
      c.instance("i").write("A teal gadget."),
    );
    check(`write refused (${status}): WriteRejectedError`, e instanceof WriteRejectedError);
    check(`write refused (${status}): still an XmemoryAPIError`, e instanceof XmemoryAPIError);
    check(
      `write refused (${status}): code and rejection`,
      e instanceof WriteRejectedError &&
        e.code === "VALIDATION_ERROR" &&
        e.message.includes("An invented refusal.") &&
        JSON.stringify(e.rejection) === JSON.stringify(REJECTION),
    );
  }
  // What a handler of XmemoryAPIError reads is kept: the status, every detail and the wait the server asked for.
  for (const status of [400, 200]) {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch(() => ({
      status,
      body: refusal("VALIDATION_ERROR", { rejection: REJECTION, hint: "x" }),
      headers: { "Retry-After": "7" },
    }));
    let thrown: unknown;
    try {
      await new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }).instance("i").write("A teal gadget.");
    } catch (e) {
      thrown = e;
    } finally {
      globalThis.fetch = origFetch;
    }
    check(
      `write refused (${status}): status, details and retryAfter as XmemoryAPIError gives them`,
      thrown instanceof WriteRejectedError &&
        thrown.status === status &&
        JSON.stringify(thrown.details) === JSON.stringify({ rejection: REJECTION, hint: "x" }) &&
        thrown.retryAfter === 7,
    );
  }
  const listed = await caught(400, refusal("VALIDATION_ERROR", { rejection: [REJECTION] }), (c) =>
    c.instance("i").write("A teal gadget."),
  );
  check(
    "write refused with a rejection that is a list: no rejection object",
    listed instanceof WriteRejectedError && listed.rejection === undefined,
  );
  // A refusal is a write's by the call made, never its path: these look a cluster and an instance up.
  for (const status of [422, 200]) {
    const cluster = await caught(status, refusal("VALIDATION_ERROR"), (c) => c.admin.getCluster("write"));
    check(
      `a lookup of the cluster "write" (${status}) throws what it threw before`,
      cluster instanceof XmemoryAPIError && !(cluster instanceof WriteRejectedError),
    );
    const instance = await caught(status, refusal("VALIDATION_ERROR"), (c) => c.admin.getInstance("write_async"));
    check(
      `a lookup of the instance "write_async" (${status}) throws what it threw before`,
      instance instanceof XmemoryAPIError && !(instance instanceof WriteRejectedError),
    );
  }
  const bare = await caught(400, refusal("VALIDATION_ERROR"), (c) => c.instance("i").write("A teal gadget."));
  check("write refused without a rejection: WriteRejectedError", bare instanceof WriteRejectedError);
  check(
    "write refused without a rejection: rejection undefined",
    bare instanceof WriteRejectedError && bare.rejection === undefined,
  );
  const queued = await caught(400, refusal("VALIDATION_ERROR", { rejection: REJECTION }), (c) =>
    c.instance("i").writeAsync("A teal gadget."),
  );
  check("writeAsync refused: WriteRejectedError", queued instanceof WriteRejectedError);
  check(
    "writeAsync refused: rejection and the error's details kept",
    queued instanceof WriteRejectedError &&
      JSON.stringify(queued.rejection) === JSON.stringify(REJECTION) &&
      JSON.stringify(queued.details) === JSON.stringify({ rejection: REJECTION }),
  );
  // writeStatus answers VALIDATION_ERROR for a malformed write id: no write was refused.
  const polled = await caught(400, refusal("VALIDATION_ERROR"), (c) => c.instance("i").writeStatus("w-malformed"));
  check(
    "a status poll for a malformed write id throws what it threw before",
    polled instanceof XmemoryAPIError && !(polled instanceof WriteRejectedError) && polled.code === "VALIDATION_ERROR",
  );
  const quota = await caught(429, refusal("QUOTA_EXCEEDED"), (c) => c.instance("i").write("A teal gadget."));
  check(
    "a write failing with another code throws what it threw before",
    quota instanceof XmemoryAPIError && !(quota instanceof WriteRejectedError) && quota.code === "QUOTA_EXCEEDED",
  );
  const notWrite = await caught(400, refusal("VALIDATION_ERROR"), (c) =>
    c.admin.createInstance("c", "n", "objects: {}", SchemaType.YML),
  );
  check(
    "VALIDATION_ERROR on a call that is no write throws what it threw before",
    notWrite instanceof XmemoryAPIError && !(notWrite instanceof WriteRejectedError),
  );
}

// ---------------------------------------------------------------------------
// Warnings on write results, and a failed write's error on writeStatus
// ---------------------------------------------------------------------------

{
  const NOTES = [{ code: "NOTE", message: "An invented note.", field: "text" }];
  async function answered<T>(body: unknown, fn: (c: XmemoryClient) => Promise<T>): Promise<T> {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch(() => ({ status: 200, body }));
    try {
      return await fn(new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }));
    } finally {
      globalThis.fetch = origFetch;
    }
  }
  const item = { write_id: "w-1" };
  const written = await answered({ items: [item], warnings: NOTES }, (c) => c.instance("i").write("A teal gadget."));
  check("write carries the response's warnings", JSON.stringify(written.warnings) === JSON.stringify(NOTES));
  const plain = await answered({ items: [item] }, (c) => c.instance("i").write("A teal gadget."));
  check("write carries no warnings when the response has none", Array.isArray(plain.warnings) && plain.warnings.length === 0);
  const queued = await answered({ items: [item], warnings: NOTES }, (c) => c.instance("i").writeAsync("A teal gadget."));
  check("writeAsync carries the response's warnings", JSON.stringify(queued.warnings) === JSON.stringify(NOTES));
  // An item's own warnings are kept over the response's, for each write call.
  const OWN = [{ code: "OWN", message: "An invented note of the item's own." }];
  for (const [name, call] of [
    ["write", (c: XmemoryClient) => c.instance("i").write("A teal gadget.")],
    ["writeAsync", (c: XmemoryClient) => c.instance("i").writeAsync("A teal gadget.")],
  ] as const) {
    const kept = await answered({ items: [{ ...item, warnings: OWN }], warnings: NOTES }, call);
    check(`${name} keeps its item's own warnings over the response's`, JSON.stringify(kept.warnings) === JSON.stringify(OWN));
  }
  const dryRun = await answered(
    { items: [{ instance_id: "i", current_version: 1, warnings: [] }], warnings: NOTES },
    (c) => c.admin.dryRunMigration("i", "objects: {}", SchemaType.YML, { onSchemaNotice: () => {} }),
  );
  // A dry run's own warnings stay its migration's: the server's notes on the schema go to `schema_notices`.
  check("a call that is no write keeps its own warnings", JSON.stringify(dryRun.warnings) === "[]");
  check(
    "a dry run keeps the response's notes as its schema notices",
    JSON.stringify((dryRun as { schema_notices?: unknown[] }).schema_notices) === JSON.stringify(NOTES),
  );

  const statusOf = (extra: Record<string, unknown>) =>
    answered({ items: [{ write_id: "w-1", write_status: "failed", error_detail: "An invented refusal.", ...extra }] }, (c) =>
      c.instance("i").writeStatus("w-1"),
    );
  const withRejection = await statusOf({
    error: { code: "VALIDATION_ERROR", message: "An invented refusal.", details: { rejection: { summary: "An invented summary." } } },
  });
  check(
    "a failed status carries the write's error and its rejection",
    withRejection.error?.code === "VALIDATION_ERROR" &&
      withRejection.error.message === "An invented refusal." &&
      JSON.stringify(withRejection.error.rejection) === JSON.stringify({ summary: "An invented summary." }) &&
      withRejection.error_detail === "An invented refusal.",
  );
  // A rejection that is a list is no record: the status keeps it in the error's details and gives no rejection.
  const listedRejection = await statusOf({
    error: { code: "VALIDATION_ERROR", message: "An invented refusal.", details: { rejection: [{ summary: "An invented summary." }] } },
  });
  check(
    "a failed status whose rejection is a list keeps it in details and gives no rejection",
    listedRejection.error?.rejection === undefined &&
      JSON.stringify(listedRejection.error?.details) === JSON.stringify({ rejection: [{ summary: "An invented summary." }] }),
  );
  // The status's `rejection` comes from `details.rejection` alone, never from a field of that name the error carries.
  const topLevel = await statusOf({
    error: { code: "VALIDATION_ERROR", message: "An invented refusal.", rejection: ["invalid"] },
  });
  check("a failed status's error takes its rejection from details alone", topLevel.error?.rejection === undefined);
  const withoutRejection = await statusOf({ error: { code: "VALIDATION_ERROR", message: "An invented refusal." } });
  check(
    "a failed status without details carries its error, rejection undefined",
    withoutRejection.error?.code === "VALIDATION_ERROR" && withoutRejection.error.rejection === undefined,
  );
  // A failed write the server stored no code for sends no `error`: `error` is null, and `error_detail` says why.
  const detailOnly = await statusOf({});
  check(
    "a failed status with no error has error null and keeps its error_detail",
    detailOnly.error === null && detailOnly.error_detail === "An invented refusal.",
  );
  const completed = await answered({ items: [{ write_id: "w-1", write_status: "completed", warnings: NOTES }] }, (c) =>
    c.instance("i").writeStatus("w-1"),
  );
  check("a completed status has no error", completed.error === null);
  check("writeStatus carries its item's warnings", JSON.stringify(completed.warnings) === JSON.stringify(NOTES));
  const bareStatus = await answered({ items: [{ write_id: "w-1", write_status: "queued" }] }, (c) =>
    c.instance("i").writeStatus("w-1"),
  );
  check(
    "writeStatus carries no warnings when it has none",
    Array.isArray(bareStatus.warnings) && bareStatus.warnings.length === 0,
  );

  // A failed status keeps its error's own fields beside its rejection: a quota failure's kind and resource.
  const quotaFailed = await answered(
    {
      items: [
        {
          write_id: "w-1",
          write_status: "failed",
          error: {
            code: "QUOTA_EXCEEDED",
            message: "An invented quota.",
            details: { kind: "daily" },
            resource_id: "r-1",
          },
        },
      ],
    },
    (c) => c.instance("i").writeStatus("w-1"),
  );
  check("a failed status keeps its error's details", quotaFailed.error?.details?.kind === "daily");
  const plainFailed = await answered(
    {
      items: [
        {
          write_id: "w-1",
          write_status: "failed",
          error: { code: "EXTRACTION_FAILED", message: "An invented failure.", details: null },
        },
      ],
    },
    (c) => c.instance("i").writeStatus("w-1"),
  );
  check(
    "a failed status keeps details the server sent as null",
    plainFailed.error?.details === null && plainFailed.error?.rejection === undefined,
  );
  check("a failed status keeps its error's other fields", quotaFailed.error?.resource_id === "r-1");

  // Envelope warnings reach only the write calls: another call's result gains no `warnings`.
  const cluster = await answered({ items: [{ id: "c", name: "n" }], warnings: NOTES }, (c) => c.admin.getCluster("c"));
  check("another call's result gains no warnings", !("warnings" in (cluster as object)));
}

// Values typed against the shapes before 3.26, with no `warnings` or `error`, still compile.
{
  const legacyQueued: AsyncWriteResult = { write_id: "w-1", trace_id: null, console_url: null };
  const legacyStatus: WriteStatusResult = {
    write_id: "w-1",
    write_status: "queued",
    console_url: null,
    error_detail: null,
    completed_at: null,
  };
  const legacyWritten: Omit<WriteResult, "changes"> = { write_id: "w-1", trace_id: null, console_url: null };
  check("results typed before 3.26 still compile", [legacyQueued, legacyStatus, legacyWritten].length === 3);
}

// ---------------------------------------------------------------------------
// extraction_logic is never sent, whether or not the caller gives extractionLogic
// ---------------------------------------------------------------------------

{
  const sentOf = async (fn: (c: XmemoryClient) => Promise<unknown>) => (await captureRequest(fn, { write_id: "w-1" })).body;
  const write = await sentOf((c) => c.instance("i").write("A teal gadget."));
  check("a default write sends no extraction_logic", !("extraction_logic" in write));
  const queued = await sentOf((c) => c.instance("i").writeAsync("A teal gadget."));
  check("a default writeAsync sends no extraction_logic", !("extraction_logic" in queued));
  // The deprecated option is accepted with either literal and ignored: the body is the one sent without it.
  for (const given of ["deep", "fast"] as const) {
    const options = { extractionLogic: given };
    const written = await sentOf((c) => c.instance("i").write("A teal gadget.", options));
    check(`a write given extractionLogic "${given}" sends no extraction_logic`, !("extraction_logic" in written));
    check(
      `a write given extractionLogic "${given}" sends the default body`,
      JSON.stringify(written) === JSON.stringify(write),
    );
    const queuedGiven = await sentOf((c) => c.instance("i").writeAsync("A teal gadget.", options));
    check(
      `a writeAsync given extractionLogic "${given}" sends no extraction_logic`,
      !("extraction_logic" in queuedGiven),
    );
    check(
      `a writeAsync given extractionLogic "${given}" sends the default body`,
      JSON.stringify(queuedGiven) === JSON.stringify(queued),
    );
  }
}

{
  // A body with no schema is JSON.stringify's, each field read once: a getter in a structured write's values is read
  // once, as before, and its value sent.
  let reads = 0;
  const values = {
    get name(): string {
      reads += 1;
      return "Alice";
    },
  };
  const mutations: WriteMutation[] = [
    { object_mutation: { object_type: "person", create: { key: { email: "a@x.io" }, values } } },
  ];
  const { body } = await captureRequest((c) => c.instance("i").write(mutations), { write_id: "w-1" });
  const sentMutations = body.structured_mutations as { object_mutation: { create: { values: { name: string } } } }[];
  check("a structured write reads a value's getter once", reads === 1);
  check("a structured write sends the getter's value", sentMutations[0]?.object_mutation.create.values.name === "Alice");

  // The schema's text goes at instance_schema's own place, so no field of the body can take it: a name that reads like
  // the placeholder an earlier draft used stays the name.
  const lookalike = "\u0000raw-json-0\u0000";
  const schemaText = '{"objects": {"Gauge": {"fields": {"weight": {"type": "float", "default": 1.0}}}}}';
  const created = await captureRequest((c) => c.admin.createInstance("c", lookalike, schemaText, SchemaType.JSON));
  check("a name that reads like a placeholder stays the name", created.body.name === lookalike);
  check("the schema keeps its own place beside such a name", created.raw.includes('"value":{"objects": {"Gauge"'));

  // The deprecated extraction option is never read: a getter on it is not called, and nothing is sent for it.
  for (const [name, call] of [
    ["write", (c: XmemoryClient, o: WriteOptions) => c.instance("i").write("A teal gadget.", o)],
    ["writeAsync", (c: XmemoryClient, o: WriteOptions) => c.instance("i").writeAsync("A teal gadget.", o)],
  ] as const) {
    let reads = 0;
    const options: WriteOptions = {
      get extractionLogic() {
        reads += 1;
        return "fast" as const;
      },
    };
    const sent = (await captureRequest((c) => call(c, options), { write_id: "w-1" })).body;
    check(`${name} does not read extractionLogic`, reads === 0);
    check(`${name} sends no extraction_logic for a getter`, !("extraction_logic" in sent));
  }

  // A write's other options are read once too, a scope's objects and mode among them, and what each read gave
  // is what is sent.
  for (const [name, call] of [
    ["write", (c: XmemoryClient, o: WriteOptions) => c.instance("i").write("A teal gadget.", o)],
    ["writeAsync", (c: XmemoryClient, o: WriteOptions) => c.instance("i").writeAsync("A teal gadget.", o)],
  ] as const) {
    const reads = { engine: 0, scope: 0, objects: 0, mode: 0 };
    const once = <T>(key: keyof typeof reads, value: T): T | undefined => (++reads[key] === 1 ? value : undefined);
    const scope = {
      get objects() {
        return once("objects", [{ type: "Gadget", key: { label: "teal" } }]) ?? [];
      },
      get mode() {
        return once("mode", "drop" as const);
      },
    };
    const options: WriteOptions = {
      get diffEngine() {
        return once("engine", true);
      },
      get scope() {
        return once("scope", scope);
      },
    };
    const sent = (await captureRequest((c) => call(c, options), { write_id: "w-1" })).body;
    check(
      `${name} reads each of its options once`,
      reads.engine === 1 && reads.scope === 1 && reads.objects === 1 && reads.mode === 1,
    );
    check(
      `${name} sends the values those reads gave`,
      sent.use_diff_engine === true &&
        JSON.stringify(sent.scope) ===
          JSON.stringify({ objects: [{ type: "Gadget", key: { key: { label: "teal" } } }], mode: "drop" }),
    );
  }

  // A schema update or its dry run refuses an XMD schema with no object type before any request, since an instance's
  // schema needs one; a create sends it (below), and the server answers that itself.
  for (const [label, text] of [
    ["both maps empty", '{"objects": {}, "relations": {}}'],
    ["a version alone", '{"xmd_version": "v1"}'],
  ] as const) {
    for (const [name, call] of [
      ["updateInstanceSchema", (c: XmemoryClient) => c.admin.updateInstanceSchema("i", text, SchemaType.JSON)],
      ["dryRunMigration", (c: XmemoryClient) => c.admin.dryRunMigration("i", text, SchemaType.JSON)],
    ] as const) {
      let requests = 0;
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockFetch(() => {
        requests += 1;
        return { status: 200, body: { items: [INSTANCE_ITEM] } };
      });
      let thrown: unknown;
      try {
        await call(new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }));
      } catch (e) {
        thrown = e;
      } finally {
        globalThis.fetch = origFetch;
      }
      check(
        `${name} refuses an XMD schema with no object type (${label}) before any request`,
        thrown instanceof Error && thrown.message.includes("no object type") && requests === 0,
      );
    }
  }

  // An empty schema, both its maps given, is XMD and goes as the object it is.
  const empty = '{"title": "Bootstrap", "objects": {}, "relations": {}}';
  const emptySent = await captureRequest((c) => c.admin.createInstance("c", "n", empty, SchemaType.JSON));
  check("an empty XMD schema with both its maps goes as XMD", emptySent.raw.includes(`"yml":{"value":${empty}}`));

  // A schema holding an unpaired surrogate, as a character or escaped, in a value or a name, is refused before any
  // request, since xmemory cannot take one.
  const unpaired: [string, string][] = [
    [
      "a lone high surrogate",
      '{"objects": {"Gadget": {"fields": {"label": {"type": "str", "default": "a\ud800b"}}}}, "relations": {}}',
    ],
    [
      "an escaped one",
      '{"objects": {"Gadget": {"fields": {"label": {"type": "str", "default": "a\\ud800b"}}}}, "relations": {}}',
    ],
    [
      "a lone low surrogate in a type's name",
      '{"objects": {"Gad\udc00get": {"fields": {"label": {"type": "str"}}}}, "relations": {}}',
    ],
    [
      "an escaped lone surrogate in an enum's values",
      '{"objects": {"Gadget": {"fields": {"label": {"type": "str", "enum": ["teal", "a\\ud800b"]}}}}, "relations": {}}',
    ],
    [
      "an escaped lone surrogate whose root member a later duplicate of its name hides",
      '{"title": "\\ud800", "title": "Valid", "objects": {"Gadget": {"fields": {"label": {"type": "str"}}}}, "relations": {}}',
    ],
    [
      "an escaped lone surrogate whose nested member a later duplicate of its name hides",
      '{"objects": {"Gadget": {"fields": {"label": {"type": "str", "default": "\\ud800", "default": "teal"}}}}, "relations": {}}',
    ],
  ];
  for (const [label, text] of unpaired) {
    for (const [name, call] of [
      ["createInstance", (c: XmemoryClient) => c.admin.createInstance("c", "n", text, SchemaType.JSON)],
      ["updateInstanceSchema", (c: XmemoryClient) => c.admin.updateInstanceSchema("i", text, SchemaType.JSON)],
      ["dryRunMigration", (c: XmemoryClient) => c.admin.dryRunMigration("i", text, SchemaType.JSON)],
    ] as const) {
      let requests = 0;
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockFetch(() => {
        requests += 1;
        return { status: 200, body: { items: [INSTANCE_ITEM] } };
      });
      let thrown: unknown;
      try {
        await call(new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }));
      } catch (e) {
        thrown = e;
      } finally {
        globalThis.fetch = origFetch;
      }
      check(
        `${name} refuses ${label} before any request`,
        thrown instanceof Error && thrown.message.includes("unpaired UTF-16 surrogate") && requests === 0,
      );
    }
  }
  // A surrogate pair is one character, written as it is.
  const pair =
    '{"objects": {"Gadget": {"fields": {"label": {"type": "str", "default": "a\ud83d\ude00b"}}}}, "relations": {}}';
  const pairSent = await captureRequest((c) => c.admin.createInstance("c", "n", pair, SchemaType.JSON));
  check(
    "a surrogate pair goes as the character it is",
    pairSent.raw.includes('"default": "a\ud83d\ude00b"') && !pairSent.raw.includes("\\ud83d"),
  );
  // A pair written half escaped and half as the character decodes to the one character it is, and reaches the server
  // whole: the literal half goes as its escape, since UTF-8 would turn that half alone into U+FFFD.
  for (const [order, half] of [
    ["an escaped high half and a literal low one", "\\ud83d\ude00"],
    ["a literal high half and an escaped low one", "\ud83d\\ude00"],
  ] as const) {
    const text = `{"objects": {"Gadget": {"fields": {"label": {"type": "str", "default": "a${half}b"}}}}, "relations": {}}`;
    for (const [name, call] of [
      ["createInstance", (c: XmemoryClient) => c.admin.createInstance("c", "n", text, SchemaType.JSON)],
      ["updateInstanceSchema", (c: XmemoryClient) => c.admin.updateInstanceSchema("i", text, SchemaType.JSON)],
      ["dryRunMigration", (c: XmemoryClient) => c.admin.dryRunMigration("i", text, SchemaType.JSON)],
    ] as const) {
      const { raw } = await captureRequest(call);
      const encoded = await new Request("http://localhost:1", { method: "POST", body: raw }).text();
      const label = JSON.parse(encoded).instance_schema.yml.value.objects.Gadget.fields.label;
      check(`${name} sends a pair of ${order} as the one character`, label.default === "a\ud83d\ude00b");
    }
  }
  // The package ships its regular expressions as they are written, and Safari before 16.4 cannot parse a lookbehind.
  const lookbehinds = readdirSync(new URL("./src/", import.meta.url)).filter(
    (file) => file.endsWith(".ts") && /\(\?<[!=]/.test(readFileSync(new URL(`./src/${file}`, import.meta.url), "utf-8")),
  );
  check("no source file uses a lookbehind", lookbehinds.length === 0);

  // A schema update's and its dry run's migration options ride beside the schema's own text.
  const plan = { ops: [] };
  const raw = '{"objects": {"Gauge": {"fields": {"weight": {"type": "float", "default": 1.0}}}}, "relations": {}}';
  for (const [name, call] of [
    [
      "updateInstanceSchema",
      (c: XmemoryClient) =>
        c.admin.updateInstanceSchema("i", raw, SchemaType.JSON, { migrationPlan: plan, confirmDestructive: true }),
    ],
    [
      "dryRunMigration",
      (c: XmemoryClient) =>
        c.admin.dryRunMigration("i", raw, SchemaType.JSON, { migrationPlan: plan, confirmDestructive: true }),
    ],
  ] as const) {
    const sent = await captureRequest(call);
    check(
      `${name} sends its migration options beside the schema's own text`,
      JSON.stringify(sent.body.migration_plan) === JSON.stringify(plan) &&
        sent.body.confirm_destructive === true &&
        sent.raw.includes('"weight": {"type": "float", "default": 1.0}'),
    );
  }

  // `details` takes the null the server sends for a failed write with none.
  const noDetails: WriteError["details"] = null;
  check("a WriteError's details can be null", noDetails === null);
}

// ---------------------------------------------------------------------------
// The handle's methods and errors keep their 3.25.1 shapes
// ---------------------------------------------------------------------------

// A subclass typed against 3.25.1's results compiles: the methods keep those signatures.
class LegacyHandle extends InstanceHandle {
  override async write(text: string, options?: WriteOptions): Promise<WriteResult>;
  override async write(mutations: readonly WriteMutation[], options?: RequestOptions): Promise<WriteResult>;
  override async write(input: string | readonly WriteMutation[], options?: WriteOptions): Promise<WriteResult> {
    return typeof input === "string" ? super.write(input, options) : super.write(input, options);
  }

  override async writeAsync(text: string, options?: WriteOptions): Promise<AsyncWriteResult>;
  override async writeAsync(mutations: readonly WriteMutation[], options?: RequestOptions): Promise<AsyncWriteResult>;
  override async writeAsync(input: string | readonly WriteMutation[], options?: WriteOptions): Promise<AsyncWriteResult> {
    return typeof input === "string" ? super.writeAsync(input, options) : super.writeAsync(input, options);
  }

  override async writeStatus(writeId: string, options?: RequestOptions): Promise<WriteStatusResult> {
    return super.writeStatus(writeId, options);
  }
}

{
  // A request adapter of the caller's own that leaves `warnings` out: the methods still set them, empty.
  const adapter = (async () => ({ write_id: "w-1" })) as unknown as ConstructorParameters<typeof InstanceHandle>[1];
  const handle = new LegacyHandle("i", adapter);
  const written = await handle.write("A teal gadget.");
  check("a write through a caller's own adapter has its warnings set", written.warnings?.length === 0);
  const queued = await handle.writeAsync("A teal gadget.");
  check("a writeAsync through a caller's own adapter has its warnings set", queued.warnings?.length === 0);
  // Code that tells this SDK's errors by name, as across its CommonJS and ES module builds, still tells this one.
  const refused = new WriteRejectedError("Refused.", 400, "VALIDATION_ERROR");
  check("a refused write's error keeps XmemoryAPIError's name", refused.name === "XmemoryAPIError");
}

// ---------------------------------------------------------------------------
// A schema change keeps the server's notes, and a refused schema throws SchemaRejectedError
// ---------------------------------------------------------------------------

{
  const NOTE = {
    code: KEY_FIELDS_MADE_REQUIRED,
    message: "Every key field is required, so the key fields of object 'Gadget' the schema left unrequired ('label') are stored as required.",
    field: "objects.Gadget.primary_key",
  };
  const SCHEMA = "objects:\n  Gadget:\n    fields:\n      label: {type: str}\n    primary_key: [label]\n";
  const INSTANCE = { id: "i", cluster_id: "c", name: "inst", description: null, data_schema: null };
  const DRY_RUN = { status: "ok", instance_id: "i", current_version: 3, statements: [], warnings: ["a migration note"] };
  const KEYLESS = { error_code: SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY, field_path: "objects.Gadget.primary_key" };
  const ok = (item: unknown, notes?: unknown[]) => ({ ids: ["x"], items: [item], errors: [], ...(notes ? { warnings: notes } : {}) });
  async function answered<T>(status: number, body: unknown, fn: (c: XmemoryClient) => Promise<T>): Promise<T | unknown> {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch(() => ({ status, body }));
    try {
      return await fn(new XmemoryClient({ url: "http://localhost:1", apiKey: "t" }));
    } catch (e) {
      return e;
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  const seen: SchemaNotice[] = [];
  const onSchemaNotice = (notice: SchemaNotice) => seen.push(notice);
  await answered(201, ok(INSTANCE, [NOTE]), (c) =>
    c.admin.createInstance("c", "inst", SCHEMA, SchemaType.YML, { onSchemaNotice }),
  );
  check("a create hands each note to onSchemaNotice", JSON.stringify(seen) === JSON.stringify([NOTE]));

  // A supplied onSchemaNotice is the only destination: no process warning goes out beside it.
  const warnedBeside: string[] = [];
  const origEmitWarning = process.emitWarning;
  process.emitWarning = ((message: string | Error) => {
    warnedBeside.push(String(message));
  }) as typeof process.emitWarning;
  try {
    seen.length = 0;
    await answered(201, ok(INSTANCE, [NOTE]), (c) =>
      c.admin.createInstance("c", "inst", SCHEMA, SchemaType.YML, { onSchemaNotice }),
    );
  } finally {
    process.emitWarning = origEmitWarning;
  }
  check("a supplied onSchemaNotice is the only destination of a note", warnedBeside.length === 0 && seen.length === 1);

  // The server's JSON Schema deprecation note stays in schema_notices, and where the SDK has warned of the JSON
  // Schema input itself (a DeprecationWarning, where process.emitWarning exists) it is not handed on again: one notice
  // in Node.
  const DEPRECATED = {
    code: "JSON_SCHEMA_DEPRECATED",
    message: "JSON Schema input is deprecated: send an XMD schema instead.",
    field: "json_schema",
  };
  const JSON_SCHEMA_INPUT = '{"type": "object", "properties": {"label": {"type": "string"}}}';
  const nodeWarned: unknown[][] = [];
  const keptEmit = process.emitWarning;
  seen.length = 0;
  process.emitWarning = ((...args: unknown[]) => nodeWarned.push(args)) as typeof process.emitWarning;
  let deprecatedUpdate: { schema_notices?: unknown[] } = {};
  try {
    deprecatedUpdate = (await answered(200, ok(INSTANCE, [DEPRECATED]), (c) =>
      c.admin.updateInstanceSchema("i", JSON_SCHEMA_INPUT, SchemaType.JSON, { onSchemaNotice }),
    )) as { schema_notices?: unknown[] };
  } finally {
    process.emitWarning = keptEmit;
  }
  check(
    "the server's JSON Schema deprecation stays in schema_notices and is not reported again where the SDK warned",
    JSON.stringify(deprecatedUpdate.schema_notices) === JSON.stringify([DEPRECATED]) &&
      seen.length === 0 &&
      nodeWarned.length === 1 &&
      nodeWarned[0][1] === "DeprecationWarning",
  );

  // Where process.emitWarning is absent, as in a browser, the SDK cannot warn, so the server's note reaches the
  // handler: a create returns a handle, with no schema_notices to read.
  const processGlobal = process as { emitWarning?: unknown };
  seen.length = 0;
  processGlobal.emitWarning = undefined;
  try {
    await answered(201, ok(INSTANCE, [DEPRECATED]), (c) =>
      c.admin.createInstance("c", "inst", JSON_SCHEMA_INPUT, SchemaType.JSON, { onSchemaNotice }),
    );
  } finally {
    process.emitWarning = keptEmit;
  }
  check(
    "without process.emitWarning the server's JSON Schema deprecation reaches onSchemaNotice",
    seen.length === 1 && seen[0].code === "JSON_SCHEMA_DEPRECATED",
  );

  seen.length = 0;
  const updated = (await answered(200, ok(INSTANCE, [NOTE]), (c) =>
    c.admin.updateInstanceSchema("i", SCHEMA, SchemaType.YML, { onSchemaNotice }),
  )) as { schema_notices?: unknown[] };
  check(
    "an update keeps its notes and hands them on",
    JSON.stringify(updated.schema_notices) === JSON.stringify([NOTE]) && seen.length === 1,
  );

  const planned = (await answered(200, ok(DRY_RUN, [NOTE]), (c) =>
    c.admin.dryRunMigration("i", SCHEMA, SchemaType.YML, { onSchemaNotice: () => {} }),
  )) as { schema_notices?: unknown[]; warnings?: string[] };
  check(
    "a dry run keeps its notes beside its own warnings",
    JSON.stringify(planned.schema_notices) === JSON.stringify([NOTE]) &&
      JSON.stringify(planned.warnings) === JSON.stringify(["a migration note"]),
  );

  // Without a handler a note is a Node process warning, so a create reports every note.
  const origEmit = process.emitWarning;
  const emitted: unknown[][] = [];
  process.emitWarning = ((...args: unknown[]) => emitted.push(args)) as typeof process.emitWarning;
  try {
    await answered(201, ok(INSTANCE, [NOTE]), (c) => c.admin.createInstance("c", "inst", SCHEMA, SchemaType.YML));
  } finally {
    process.emitWarning = origEmit;
  }
  check(
    "a note with no handler is a process warning of type XmemorySchemaNotice",
    emitted.length === 1 &&
      emitted[0][0] === NOTE.message &&
      JSON.stringify(emitted[0][1]) === JSON.stringify({ type: "XmemorySchemaNotice", code: KEY_FIELDS_MADE_REQUIRED }),
  );

  // Nor is the server's JSON Schema deprecation note a process warning without a handler: the SDK's own
  // DeprecationWarning is the one notice.
  const deprecatedEmitted: unknown[][] = [];
  process.emitWarning = ((...args: unknown[]) => deprecatedEmitted.push(args)) as typeof process.emitWarning;
  try {
    await answered(201, ok(INSTANCE, [DEPRECATED]), (c) =>
      c.admin.createInstance("c", "inst", JSON_SCHEMA_INPUT, SchemaType.JSON),
    );
  } finally {
    process.emitWarning = origEmit;
  }
  check(
    "with no handler the server's JSON Schema deprecation is no XmemorySchemaNotice process warning",
    deprecatedEmitted.length === 1 && deprecatedEmitted[0][1] === "DeprecationWarning",
  );

  const none = (await answered(200, ok(INSTANCE), (c) =>
    c.admin.updateInstanceSchema("i", SCHEMA, SchemaType.YML, { onSchemaNotice }),
  )) as { schema_notices?: unknown[] };
  check("a change with no notes keeps none", none.schema_notices?.length === 0);

  const odd: SchemaNotice[] = [];
  const oddUpdate = (await answered(200, ok(INSTANCE, [null, "plain text"]), (c) =>
    c.admin.updateInstanceSchema("i", SCHEMA, SchemaType.YML, { onSchemaNotice: (n) => odd.push(n) }),
  )) as { schema_notices?: unknown[] };
  check(
    "a note that is no object is handed on, and kept, as its text",
    JSON.stringify(odd) === JSON.stringify([{ message: "" }, { message: "plain text" }]) &&
      JSON.stringify(oddUpdate.schema_notices) === JSON.stringify(odd),
  );

  // A code that is no string would make emitWarning throw after the change is made: it is left out.
  const oddCodes: unknown[][] = [];
  process.emitWarning = ((...args: unknown[]) => {
    const options = args[1] as { code?: unknown };
    if (options.code !== undefined && typeof options.code !== "string") throw new TypeError("ERR_INVALID_ARG_TYPE");
    oddCodes.push(args);
  }) as typeof process.emitWarning;
  let oddCreate: unknown;
  try {
    oddCreate = await answered(201, ok(INSTANCE, [{ code: 7, message: "A note." }]), (c) =>
      c.admin.createInstance("c", "inst", SCHEMA, SchemaType.YML),
    );
  } finally {
    process.emitWarning = origEmit;
  }
  check(
    "a note whose code is no string is a process warning without the code, and the create returns",
    !(oddCreate instanceof Error) &&
      oddCodes.length === 1 &&
      JSON.stringify(oddCodes[0][1]) === JSON.stringify({ type: "XmemorySchemaNotice" }),
  );

  const invalidInput = { errors: [{ code: "INVALID_INPUT", message: "No key.", details: KEYLESS }] };
  const created = await answered(422, invalidInput, (c) => c.admin.createInstance("c", "inst", SCHEMA, SchemaType.YML));
  check(
    "a create refused for an object with no key throws SchemaRejectedError",
    created instanceof SchemaRejectedError &&
      created instanceof XmemoryAPIError &&
      created.schemaCode === SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY &&
      created.code === "INVALID_INPUT" &&
      created.name === "XmemoryAPIError",
  );

  const refusal = { status: "error", error_type: "invalid_schema_references", error_message: "No key.", details: KEYLESS };
  for (const status of [422, 200]) {
    const update = await answered(status, refusal, (c) => c.admin.updateInstanceSchema("i", SCHEMA, SchemaType.YML));
    const dryRun = await answered(status, refusal, (c) => c.admin.dryRunMigration("i", SCHEMA, SchemaType.YML));
    check(
      `an update and a dry run refused (${status}) throw SchemaRejectedError`,
      update instanceof SchemaRejectedError &&
        dryRun instanceof SchemaRejectedError &&
        update.schemaCode === SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY &&
        update.code === "invalid_schema_references",
    );
  }

  const unnamed = await answered(422, { ...refusal, details: { apply_error: "x" } }, (c) =>
    c.admin.updateInstanceSchema("i", SCHEMA, SchemaType.YML),
  );
  check(
    "a schema failure naming no schema problem throws what it threw before",
    unnamed instanceof XmemoryAPIError && !(unnamed instanceof SchemaRejectedError),
  );
  const read = await answered(422, invalidInput, (c) => c.admin.getInstance("i"));
  check(
    "a call that sends no schema throws what it threw before",
    read instanceof XmemoryAPIError && !(read instanceof SchemaRejectedError),
  );
}

// ---------------------------------------------------------------------------

if (errors.length > 0) {
  console.error("FAIL:", errors.join(", "));
  process.exit(1);
} else {
  console.log("OK: all checks passed");
}
