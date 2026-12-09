/**
 * XmemoryClient — main entry point for the xmemory API.
 */

import { InstanceHandle } from "./instance.js";
import { isRecord, serializeBody } from "./rawJson.js";
import {
  type AgentSetupResult,
  type ApiError,
  type ClusterInfo,
  type CreateInstanceOptions,
  type DryRunMigrationOptions,
  type DryRunResult,
  type EnhanceSchemaResult,
  type GenerateSchemaOptions,
  type GenerateSchemaResult,
  type GetMigrationOptions,
  type GetMigrationResult,
  type InstanceInfo,
  type InstanceSchemaInfo,
  type InternalRequestOptions,
  type ListMigrationsOptions,
  type ListMigrationsResult,
  type MigrationRecord,
  type PatchInstanceMetadataOptions,
  type RawApiResponse,
  type RequestOptions,
  type SchemaNotice,
  type SchemaNoticeHandler,
  SchemaRejectedError,
  type SchemaTypeValue,
  SetupFormat,
  type SetupFormatValue,
  type UpdateInstanceMetadataOptions,
  type UpdateInstanceSchemaOptions,
  type XmemoryClientOptions,
  WriteRejectedError,
  XmemoryAPIError,
  XmemoryHealthCheckError,
  buildInstanceSchema,
} from "./types.js";
import { VERSION } from "./version.js";

/**
 * The `init` `_fetch` accepts — deliberately narrower than `RequestInit`, whose `headers` also
 * admits a `Headers` instance and a `[string, string][]`. Neither survives the `Object.entries()`
 * walk the header merge below relies on: a `Headers` yields no own entries because they live behind
 * methods, and a tuple array yields numeric keys holding arrays. Either way every header it
 * carried, `Authorization` included, would vanish from the request while the header-free health
 * check kept succeeding. Requiring a plain record makes any other shape a compile error at the call site.
 */
type FetchInit = Omit<RequestInit, "headers"> & { headers?: Record<string, string> };

const DEFAULT_BASE_URL = "https://api.xmemory.ai";

/**
 * An *own* property of a decoded response, or `undefined`.
 *
 * A decoded body is a plain object, so a field the server omitted is answered by
 * `Object.prototype`. Reading the envelope that way let a polluted prototype supply
 * an `items` array — and a 200 with an empty body then came back as a genuine
 * result. Every read of a server-controlled envelope goes through here.
 */
function own(source: unknown, key: string): unknown {
  return typeof source === "object" && source !== null && Object.hasOwn(source, key)
    ? (source as Record<string, unknown>)[key]
    : undefined;
}

/** An own array field, or an empty one. Never the prototype's. */
function ownArray(source: unknown, key: string): unknown[] {
  const value = own(source, key);
  return Array.isArray(value) ? value : [];
}

/**
 * The error to throw for a failed call: a {@link WriteRejectedError} for a
 * `write` call (`write`, `writeAsync`) the server answered with
 * `VALIDATION_ERROR`, carrying `details.rejection` when that is an object; a
 * {@link SchemaRejectedError} for a `schema` call whose error names its schema
 * problem in `details.error_code`; an {@link XmemoryAPIError} otherwise. Not `writeStatus`: it answers
 * `VALIDATION_ERROR` for a malformed write id, and reports a failed write in the
 * status's `error`.
 */
function apiError(
  message: string,
  write: boolean,
  status: number,
  code: string | undefined,
  details: Record<string, unknown> | null | undefined,
  retryAfter: number | undefined,
  schema = false,
): XmemoryAPIError {
  const schemaCode = own(details, "error_code");
  if (schema && typeof schemaCode === "string") {
    return new SchemaRejectedError(message, status, code, details, retryAfter, schemaCode);
  }
  if (code === "VALIDATION_ERROR" && write) {
    const rejection = own(details, "rejection");
    return new WriteRejectedError(
      message,
      status,
      code,
      details,
      retryAfter,
      isRecord(rejection) ? rejection : undefined,
    );
  }
  return new XmemoryAPIError(message, status, code, details, retryAfter);
}
/** A note as the server sent it: an entry that is no object becomes a note holding its text. */
function asSchemaNotice(entry: unknown): SchemaNotice {
  return isRecord(entry) ? (entry as SchemaNotice) : { message: String(entry ?? "") };
}

/**
 * Each note the server attached to a schema change, handed to `onSchemaNotice`; without one, emitted as a Node process
 * warning of type `XmemorySchemaNotice` where `process.emitWarning` exists, so every note on `createInstance` reaches
 * the caller. The server's note that JSON Schema input is deprecated stays in `schema_notices` and is not reported
 * again where the SDK warned of the JSON Schema it sent itself (`sdkWarnedOfJsonSchema`); where it could not, as in a
 * runtime without `process.emitWarning`, the note is reported like any other.
 */
function reportSchemaNotices(
  notices: SchemaNotice[],
  onSchemaNotice: SchemaNoticeHandler | undefined,
  sdkWarned: boolean,
): void {
  for (const notice of notices) {
    if (sdkWarned && notice.code === SERVER_JSON_SCHEMA_DEPRECATED) {
      continue;
    }
    if (onSchemaNotice) {
      onSchemaNotice(notice);
      continue;
    }
    const emit = (globalThis as { process?: { emitWarning?: (message: string, options: object) => void } }).process
      ?.emitWarning;
    // `emitWarning` throws on a `code` that is no string, after the change is made: such a code is left out.
    const code = typeof notice.code === "string" ? { code: notice.code } : {};
    emit?.(String(notice.message ?? ""), { type: "XmemorySchemaNotice", ...code });
  }
}

/** The code of the server's note that a JSON Schema submission is deprecated. */
const SERVER_JSON_SCHEMA_DEPRECATED = "JSON_SCHEMA_DEPRECATED";

/**
 * Whether the SDK warned of the JSON Schema in `instanceSchema` itself: `buildInstanceSchema` emits a Node
 * `DeprecationWarning` when it sends JSON Schema, where `process.emitWarning` exists.
 */
function sdkWarnedOfJsonSchema(instanceSchema: Record<string, unknown>): boolean {
  const emit = (globalThis as { process?: { emitWarning?: unknown } }).process?.emitWarning;
  return Object.hasOwn(instanceSchema, "json_schema") && typeof emit === "function";
}

const DEFAULT_TIMEOUT_MS = 60_000;

const HOST_FIELD_MAX = 64;

/** One host detail, reduced to something a header value may safely carry. */
const hostField = (value: unknown): string =>
  typeof value === "string" &&
  value.length <= HOST_FIELD_MAX &&
  /^[\x21-\x7e]+$/.test(value) &&
  !/[;()]/.test(value)
    ? value
    : "unknown";

/**
 * The identity this client sends in `X-Xmemory-Client`. A host detail is admitted only as a short,
 * non-empty run of printable ASCII carrying no space, semicolon or parenthesis, and becomes
 * `unknown` otherwise.
 * The reasons differ by character. A bundler shim routinely supplies a partial `process`, whose
 * missing fields would write the word "undefined" into the header. A control character such as NUL
 * or a newline makes `fetch` reject the request outright, and a character above `\xff` cannot be
 * converted to a header value at all. The rest — a byte outside ASCII, a tab, a space, a semicolon,
 * a parenthesis — is carried fine, but would blur the boundaries of the parenthetical this builds.
 * The length cap is there because nothing else bounds what a host may report into a header this
 * sends on every request. Not re-exported from `index.ts` — exported here so the tests can cover
 * those substitutions directly.
 */
export function buildClientIdentity(
  version: string,
  host: { version?: unknown; platform?: unknown } | undefined,
): string {
  return `xmemory-node/${version} (node ${hostField(host?.version)}; ${hostField(host?.platform)})`;
}

/**
 * The header this client identifies itself in. A dedicated field rather than `User-Agent`: that one
 * belongs to whoever built the request — the runtime, or the caller — and in a browser `fetch`
 * treats it as forbidden and drops it silently. Nothing else on the wire claims this name.
 */
export const CLIENT_HEADER = "X-Xmemory-Client";

// `process` is absent in a browser and partial under some bundler shims, so the fields are read
// defensively and each one falls back to `unknown`.
const CLIENT_IDENTITY = buildClientIdentity(VERSION, typeof process !== "undefined" ? process : undefined);

/**
 * The headers a request goes out with: everything the caller built, in a new object so the
 * caller's own is left untouched, plus this client's identity. Any existing spelling of the identity
 * header is dropped first — header names are case-insensitive on the wire, so leaving one behind
 * would put two values under one name, and `fetch` joins those into a single comma-separated value
 * whose first token is the one the API reads. `User-Agent` and everything else pass through
 * untouched. No public entry point lets a caller supply request headers today — `_fetch` only ever
 * sees what `_headers()` built — so the drop is defensive against a future call site that does, not
 * a live collision. Not re-exported from `index.ts`; exported here so the tests can cover the merge
 * directly.
 */
export function withClientHeader(existing: Record<string, string> | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(existing ?? {})) {
    if (name.toLowerCase() !== CLIENT_HEADER.toLowerCase()) headers[name] = value;
  }
  headers[CLIENT_HEADER] = CLIENT_IDENTITY;
  return headers;
}

const ORANGE = "\x1b[38;5;208m";
const RESET = "\x1b[0m";

function deprecationWarning(message: string): void {
  console.warn(`${ORANGE}[xmemory] DEPRECATION: ${message}${RESET}`);
}

/**
 * Pull a structured error out of an error body. Handles the schema-evolution
 * shape (`{status: "error", error_type, error_message, details}`, where
 * `error_type` is the code) and the standard `{errors: [{code, message}]}`
 * envelope.
 */
function extractStructuredError(payload: unknown): {
  code?: string;
  message?: string;
  details?: Record<string, unknown> | null;
} {
  if (typeof payload !== "object" || payload === null) return {};
  const p = payload as Record<string, unknown>;
  if (p.status === "error" && typeof p.error_type === "string") {
    return {
      code: p.error_type,
      message: typeof p.error_message === "string" ? p.error_message : undefined,
      details: (p.details ?? null) as Record<string, unknown> | null,
    };
  }
  const errors = own(p, "errors");
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === "object" && errors[0] !== null) {
    const first = errors[0] as Record<string, unknown>;
    return {
      code: typeof first.code === "string" ? first.code : undefined,
      message: typeof first.message === "string" ? first.message : undefined,
      details: (first.details ?? null) as Record<string, unknown> | null,
    };
  }
  return {};
}

/**
 * Parse the HTTP `Retry-After` response header into a number of seconds, or
 * `undefined` when the header is absent or unparseable. Supports both the
 * delta-seconds form (`Retry-After: 30`) and the HTTP-date form; HTTP-dates
 * are converted to a non-negative second offset from now.
 */
function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get("Retry-After");
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, Math.round((dateMs - Date.now()) / 1000));
}

// ---------------------------------------------------------------------------
// Admin namespace type (plain object, not a class)
// ---------------------------------------------------------------------------

export interface AdminNamespace {
  listClusters(options?: RequestOptions & { ids?: string[] }): Promise<ClusterInfo[]>;
  getCluster(clusterId: string, options?: RequestOptions): Promise<ClusterInfo>;
  createInstance(
    clusterId: string,
    name: string,
    schemaText: string,
    schemaType: SchemaTypeValue,
    options?: CreateInstanceOptions,
  ): Promise<InstanceHandle>;
  listInstances(options?: RequestOptions & { ids?: string[] }): Promise<InstanceInfo[]>;
  getInstance(instanceId: string, options?: RequestOptions): Promise<InstanceInfo>;
  /**
   * How to connect this instance on an agent surface, most likely first.
   *
   * Answers "how do I also reach this memory somewhere else" — a desktop client,
   * another editor, a teammate's machine — rather than how to reach it from here.
   *
   * **Carries no credential.** The steps tell a reader to sign in themselves, out of
   * band, so an instance id stays an identifier rather than a key.
   *
   * `format: SetupFormat.PROJECT` additionally returns the files a customer commits so
   * a whole team gets this instance. Check `format` on the result: a server older than
   * that parameter ignores it and still answers 200, so asking is not receiving.
   */
  getSetupInstructions(
    instanceId: string,
    options?: RequestOptions & { format?: SetupFormatValue },
  ): Promise<AgentSetupResult>;
  deleteInstance(instanceId: string, options?: RequestOptions): Promise<string[]>;
  getInstanceSchema(instanceId: string, options?: RequestOptions): Promise<InstanceSchemaInfo>;
  updateInstanceSchema(
    instanceId: string,
    schemaText: string,
    schemaType: SchemaTypeValue,
    options?: UpdateInstanceSchemaOptions,
  ): Promise<InstanceInfo>;
  updateInstanceMetadata(
    instanceId: string,
    name: string,
    description: string,
    options?: UpdateInstanceMetadataOptions,
  ): Promise<InstanceInfo>;
  /**
   * Change some of an instance's metadata, leaving the rest alone.
   *
   * Prefer this over `updateInstanceMetadata` when changing an agent hint: it
   * does not require restating the name, and it is the only call that accepts
   * `agentSurfaces`, `agentDefaultBindingTier` and `agentEngagementHints`.
   */
  patchInstanceMetadata(
    instanceId: string,
    options?: PatchInstanceMetadataOptions,
  ): Promise<InstanceInfo>;
  generateSchema(
    clusterId: string,
    schemaDescription: string,
    options?: GenerateSchemaOptions,
  ): Promise<GenerateSchemaResult>;
  /**
   * Evolve a schema not tied to an instance, on the cluster's model. To evolve
   * an instance's schema, use `enhanceInstanceSchema`.
   */
  enhanceSchema(
    clusterId: string,
    schemaDescription: string,
    currentYmlSchema: string,
    options?: RequestOptions,
  ): Promise<EnhanceSchemaResult>;
  /**
   * Evolve an instance's schema, returning the new schema and a migration plan.
   *
   * Pass the instance's current YAML schema plus a description of the change
   * you want; nothing is applied. It runs on the model the instance is
   * configured to use. The result's `migration_plan` is executor-ready: hand it
   * to `dryRunMigration` to preview the DDL, then to `updateInstanceSchema` to
   * apply it.
   */
  enhanceInstanceSchema(
    instanceId: string,
    schemaDescription: string,
    currentYmlSchema: string,
    options?: RequestOptions,
  ): Promise<EnhanceSchemaResult>;
  dryRunMigration(
    instanceId: string,
    schemaText: string,
    schemaType: SchemaTypeValue,
    options?: DryRunMigrationOptions,
  ): Promise<DryRunResult>;
  listMigrations(instanceId: string, options?: ListMigrationsOptions): Promise<ListMigrationsResult>;
  getMigration(instanceId: string, migrationId: string, options?: GetMigrationOptions): Promise<MigrationRecord>;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class XmemoryClient {
  private readonly _baseUrl: string;
  private readonly _timeoutMs: number;
  private readonly _apiKey: string | undefined;

  readonly admin: AdminNamespace;

  constructor(options: XmemoryClientOptions = {}) {
    const env = typeof process !== "undefined" ? process.env : undefined;
    this._baseUrl = (options.url ?? env?.XMEM_API_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this._apiKey = XmemoryClient._resolveApiKey(options, env);
    this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.admin = this._buildAdmin();
  }

  private static _resolveApiKey(
    options: XmemoryClientOptions,
    env: NodeJS.ProcessEnv | undefined,
  ): string | undefined {
    if (options.apiKey != null) return options.apiKey;
    if (options.token != null) {
      deprecationWarning(
        "The `token` constructor option is deprecated and will be removed soon. Use `apiKey` instead.",
      );
      return options.token;
    }
    if (env?.XMEM_API_KEY) return env.XMEM_API_KEY;
    if (env?.XMEM_AUTH_TOKEN) {
      deprecationWarning(
        "The `XMEM_AUTH_TOKEN` environment variable is deprecated and will be removed soon. Use `XMEM_API_KEY` instead.",
      );
      return env.XMEM_AUTH_TOKEN;
    }
    return undefined;
  }

  /** Factory that performs a health check before returning the client. */
  static async create(options: XmemoryClientOptions = {}): Promise<XmemoryClient> {
    const client = new XmemoryClient(options);
    await client.checkHealth();
    return client;
  }

  /** Return an InstanceHandle scoped to the given instance ID. */
  instance(instanceId: string): InstanceHandle {
    return new InstanceHandle(instanceId, this._requestOne.bind(this));
  }

  /** GET /healthz — throws XmemoryHealthCheckError on failure. */
  async checkHealth(): Promise<void> {
    const url = `${this._baseUrl}/healthz`;
    try {
      const res = await this._fetch(url, { method: "GET" }, this._timeoutMs);
      if (!res.ok) {
        throw new XmemoryHealthCheckError(`Health check failed: HTTP ${res.status} at ${url}`, res.status);
      }
    } catch (err) {
      if (err instanceof XmemoryHealthCheckError) throw err;
      throw new XmemoryHealthCheckError(
        `Health check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // -----------------------------------------------------------------------
  // Private: HTTP layer
  // -----------------------------------------------------------------------

  private async _fetch(url: string, init: FetchInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...init,
        headers: withClientHeader(init.headers),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private _headers(hasBody: boolean = false): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/json",
    };
    if (hasBody) h["Content-Type"] = "application/json";
    if (this._apiKey) h["Authorization"] = `Bearer ${this._apiKey}`;
    return h;
  }

  /**
   * The request URL for `path`, honouring whatever the configured base carries.
   *
   * Composed through `URL` rather than concatenated. Concatenation put the API path
   * inside the query of a base that had one (`https://host?tenant=x` requested `/`),
   * and appended a second `?` for request parameters. A plain `new URL(path, base)`
   * is not the fix either: it drops a base path prefix, so a gateway base like
   * `https://gw.example/xmemory` would lose `/xmemory`.
   */
  private _requestUrl(path: string, params?: Record<string, string | string[]>): string {
    const url = new URL(this._baseUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
    for (const [key, val] of Object.entries(params ?? {})) {
      if (Array.isArray(val)) {
        for (const v of val) url.searchParams.append(key, v);
      } else {
        url.searchParams.append(key, val);
      }
    }
    return url.toString();
  }

  /** Core request — returns the raw API wrapper `{ids, items, errors}`. */
  private async _request(
    method: string,
    path: string,
    options?: InternalRequestOptions,
  ): Promise<RawApiResponse> {
    const url = this._requestUrl(path, options?.params);

    const timeoutMs = options?.timeoutMs ?? this._timeoutMs;
    const hasBody = !!(options?.body && method !== "GET");
    const init: FetchInit = { method, headers: this._headers(hasBody) };
    if (hasBody) {
      init.body = serializeBody(options!.body);
    }

    const res = await this._fetch(url, init, timeoutMs);
    const raw = await res.text();

    let payload: unknown;
    try {
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      throw new XmemoryAPIError(`Invalid JSON from server (${res.status}): ${raw.slice(0, 200)}`, res.status);
    }

    if (!res.ok) {
      const structured = extractStructuredError(payload);
      const msg =
        structured.message ??
        (typeof payload === "object" && payload !== null && "message" in payload
          ? String((payload as { message: string }).message)
          : raw.slice(0, 200));
      throw apiError(
        `HTTP ${res.status}: ${msg}`,
        options?.write === true,
        res.status,
        structured.code,
        structured.details,
        parseRetryAfter(res),
        options?.schema === true,
      );
    }

    // The schema-evolution endpoints answer an error as a bare
    // `{status: "error", error_type, ...}` payload. A long-running call answers
    // 200 before it finishes, so that payload can arrive on a 2xx response; it
    // is thrown here with its code and details, exactly as on a non-2xx one.
    if (own(payload, "status") === "error" && typeof own(payload, "error_type") === "string") {
      const structured = extractStructuredError(payload);
      throw apiError(
        `HTTP ${res.status}: ${structured.message ?? structured.code}`,
        false,
        res.status,
        structured.code,
        structured.details,
        parseRetryAfter(res),
        options?.schema === true,
      );
    }

    const response = payload as RawApiResponse;

    const responseErrors = ownArray(response, "errors");
    if (responseErrors.length > 0) {
      const first = responseErrors[0] as ApiError;
      throw apiError(
        `API error: ${first.message} (${first.code})`,
        options?.write === true,
        res.status,
        first.code,
        first.details ?? null,
        parseRetryAfter(res),
        options?.schema === true,
      );
    }

    return response;
  }

  private async _requestOne<T>(method: string, path: string, options?: InternalRequestOptions): Promise<T> {
    const response = await this._request(method, path, options);
    const items = ownArray(response, "items");
    if (items.length === 0) {
      throw new XmemoryAPIError(`Expected one item from ${method} ${path}, got none`);
    }
    if (items.length > 1) {
      throw new XmemoryAPIError(`Expected one item from ${method} ${path}, got ${items.length}`);
    }
    const item = items[0];
    if (options?.write && typeof item === "object" && item !== null && !Object.hasOwn(item, "warnings")) {
      // A write's notes ride the response, beside its one item.
      return { ...item, warnings: ownArray(response, "warnings") } as T;
    }
    if (options?.schema && typeof item === "object" && item !== null && !Object.hasOwn(item, "schema_notices")) {
      // The notes on a schema it was sent ride the response, beside its one item.
      return { ...item, schema_notices: ownArray(response, "warnings").map(asSchemaNotice) } as T;
    }
    return item as T;
  }

  private async _requestList<T>(method: string, path: string, options?: InternalRequestOptions): Promise<T[]> {
    const response = await this._request(method, path, options);
    return ownArray(response, "items") as T[];
  }

  private async _requestIds(method: string, path: string, options?: InternalRequestOptions): Promise<string[]> {
    const response = await this._request(method, path, options);
    return ownArray(response, "ids") as string[];
  }

  // -----------------------------------------------------------------------
  // Private: build admin namespace
  // -----------------------------------------------------------------------

  private _buildAdmin(): AdminNamespace {
    return {
      listClusters: async (options?) => {
        const params = options?.ids ? { ids: options.ids } : undefined;
        return this._requestList<ClusterInfo>("GET", "/clusters", { params, timeoutMs: options?.timeoutMs });
      },

      getCluster: async (clusterId, options?) => {
        return this._requestOne<ClusterInfo>("GET", `/clusters/${clusterId}`, {
          timeoutMs: options?.timeoutMs,
        });
      },

      createInstance: async (clusterId, name, schemaText, schemaType, options?) => {
        const instanceSchema = buildInstanceSchema(schemaText, schemaType);
        const body: Record<string, unknown> = { name, instance_schema: instanceSchema };
        if (options?.description != null) body.description = options.description;
        if (options?.schemaDescription != null) body.schema_description = options.schemaDescription;
        const info = await this._requestOne<InstanceInfo>("POST", `/clusters/${clusterId}/instances`, {
          body,
          timeoutMs: options?.timeoutMs,
          schema: true,
        });
        reportSchemaNotices(info.schema_notices ?? [], options?.onSchemaNotice, sdkWarnedOfJsonSchema(instanceSchema));
        return this.instance(info.id);
      },

      listInstances: async (options?) => {
        const params = options?.ids ? { ids: options.ids } : undefined;
        return this._requestList<InstanceInfo>("GET", "/instances", { params, timeoutMs: options?.timeoutMs });
      },

      getInstance: async (instanceId, options?) => {
        return this._requestOne<InstanceInfo>("GET", `/instances/${instanceId}`, {
          timeoutMs: options?.timeoutMs,
        });
      },

      getSetupInstructions: async (instanceId, options?) => {
        return this._requestOne<AgentSetupResult>("GET", `/instances/${instanceId}/agent_setup`, {
          params: { format: options?.format ?? SetupFormat.AGENT },
          timeoutMs: options?.timeoutMs,
        });
      },

      deleteInstance: async (instanceId, options?) => {
        return this._requestIds("DELETE", `/instances/${instanceId}`, {
          timeoutMs: options?.timeoutMs,
        });
      },

      getInstanceSchema: async (instanceId, options?) => {
        return this._requestOne<InstanceSchemaInfo>("GET", `/instances/${instanceId}/schema`, {
          timeoutMs: options?.timeoutMs,
        });
      },

      updateInstanceSchema: async (instanceId, schemaText, schemaType, options?) => {
        const instanceSchema = buildInstanceSchema(schemaText, schemaType, { replacing: true });
        const body: Record<string, unknown> = { instance_schema: instanceSchema };
        if (options?.migrationPlan != null) body.migration_plan = options.migrationPlan;
        if (options?.confirmDestructive != null) body.confirm_destructive = options.confirmDestructive;
        const info = await this._requestOne<InstanceInfo>("PUT", `/instances/${instanceId}/schema`, {
          body,
          timeoutMs: options?.timeoutMs,
          schema: true,
        });
        reportSchemaNotices(info.schema_notices ?? [], options?.onSchemaNotice, sdkWarnedOfJsonSchema(instanceSchema));
        return info;
      },

      updateInstanceMetadata: async (instanceId, name, description, options?) => {
        // Only the fields the caller named are sent. The endpoint treats a field
        // present in the body as a field to set, so serializing
        // `agent_owner_instructions` unasked would wipe an owner's standing rule
        // as a side effect of a rename.
        const body: Record<string, unknown> = { name, description };
        if (options?.agentOwnerInstructions !== undefined) {
          body.agent_owner_instructions = options.agentOwnerInstructions;
        }
        if (options?.expectedOwnerInstructionsEpoch !== undefined) {
          body.expected_owner_instructions_epoch = options.expectedOwnerInstructionsEpoch;
        }
        if (options?.agentInstallationInstructions !== undefined) {
          body.agent_installation_instructions = options.agentInstallationInstructions;
        }
        if (options?.expectedInstallationInstructionsEpoch !== undefined) {
          body.expected_installation_instructions_epoch = options.expectedInstallationInstructionsEpoch;
        }
        return this._requestOne<InstanceInfo>("PUT", `/instances/${instanceId}`, {
          body,
          timeoutMs: options?.timeoutMs,
        });
      },

      patchInstanceMetadata: async (instanceId, options?) => {
        // Same rule as above, applied to every field: absent means "leave it as
        // it is", an explicit null means "clear it".
        const body: Record<string, unknown> = {};
        if (options?.name !== undefined) body.name = options.name;
        if (options?.description !== undefined) body.description = options.description;
        if (options?.agentSurfaces !== undefined) {
          // Copied so a caller mutating their array afterwards cannot change what
          // a retry sends.
          body.agent_surfaces = options.agentSurfaces && [...options.agentSurfaces];
        }
        if (options?.agentDefaultBindingTier !== undefined) {
          body.agent_default_binding_tier = options.agentDefaultBindingTier;
        }
        if (options?.agentEngagementHints !== undefined) {
          body.agent_engagement_hints = options.agentEngagementHints && [...options.agentEngagementHints];
        }
        if (options?.agentOwnerInstructions !== undefined) {
          body.agent_owner_instructions = options.agentOwnerInstructions;
        }
        if (options?.expectedOwnerInstructionsEpoch !== undefined) {
          body.expected_owner_instructions_epoch = options.expectedOwnerInstructionsEpoch;
        }
        if (options?.agentInstallationInstructions !== undefined) {
          body.agent_installation_instructions = options.agentInstallationInstructions;
        }
        if (options?.expectedInstallationInstructionsEpoch !== undefined) {
          body.expected_installation_instructions_epoch = options.expectedInstallationInstructionsEpoch;
        }
        return this._requestOne<InstanceInfo>("PATCH", `/instances/${instanceId}`, {
          body,
          timeoutMs: options?.timeoutMs,
        });
      },

      generateSchema: async (clusterId, schemaDescription, options?) => {
        const body: Record<string, unknown> = { schema_description: schemaDescription };
        if (options?.currentYmlSchema != null) body.current_yml_schema = options.currentYmlSchema;
        return this._requestOne<GenerateSchemaResult>(
          "POST",
          `/clusters/${clusterId}/instances/generate_schema`,
          { body, timeoutMs: options?.timeoutMs },
        );
      },

      enhanceSchema: async (clusterId, schemaDescription, currentYmlSchema, options?) => {
        return this._requestOne<EnhanceSchemaResult>(
          "POST",
          `/clusters/${clusterId}/instances/generate_schema`,
          {
            body: { schema_description: schemaDescription, current_yml_schema: currentYmlSchema },
            timeoutMs: options?.timeoutMs,
          },
        );
      },

      enhanceInstanceSchema: async (instanceId, schemaDescription, currentYmlSchema, options?) => {
        return this._requestOne<EnhanceSchemaResult>("POST", `/instances/${instanceId}/schema/enhance`, {
          body: { schema_description: schemaDescription, current_yml_schema: currentYmlSchema },
          timeoutMs: options?.timeoutMs,
        });
      },

      dryRunMigration: async (instanceId, schemaText, schemaType, options?) => {
        const instanceSchema = buildInstanceSchema(schemaText, schemaType, { replacing: true });
        const body: Record<string, unknown> = { instance_schema: instanceSchema };
        if (options?.migrationPlan != null) body.migration_plan = options.migrationPlan;
        if (options?.confirmDestructive != null) body.confirm_destructive = options.confirmDestructive;
        const planned = await this._requestOne<DryRunResult>("POST", `/instances/${instanceId}/migrations/dry_run`, {
          body,
          timeoutMs: options?.timeoutMs,
          schema: true,
        });
        reportSchemaNotices(
          planned.schema_notices ?? [],
          options?.onSchemaNotice,
          sdkWarnedOfJsonSchema(instanceSchema),
        );
        return planned;
      },

      listMigrations: async (instanceId, options?) => {
        const params: Record<string, string> = {
          limit: String(options?.limit ?? 50),
          include_yaml: String(options?.includeYaml ?? false),
        };
        if (options?.beforeId != null) params.before_id = options.beforeId;
        return this._requestOne<ListMigrationsResult>("GET", `/instances/${instanceId}/migrations`, {
          params,
          timeoutMs: options?.timeoutMs,
        });
      },

      getMigration: async (instanceId, migrationId, options?) => {
        const result = await this._requestOne<GetMigrationResult>(
          "GET",
          `/instances/${instanceId}/migrations/${migrationId}`,
          { params: { include_yaml: String(options?.includeYaml ?? false) }, timeoutMs: options?.timeoutMs },
        );
        return result.record;
      },
    };
  }
}

/** Convenience factory — creates a client with a health check. */
export async function xmemoryInstance(options: XmemoryClientOptions = {}): Promise<XmemoryClient> {
  return XmemoryClient.create(options);
}
