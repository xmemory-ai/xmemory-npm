# xmemory

TypeScript/JavaScript client library for the [xmemory](https://xmemory.ai) API.

## Installation

```bash
npm install xmemory
```

The package ships both ESM and CommonJS builds. `import` and `require` both
work, and TypeScript resolves the matching declarations either way.

## Quick start

```typescript
import { XmemoryClient } from "xmemory";

const xm = new XmemoryClient({
  url: "https://api.xmemory.ai",  // or set XMEM_API_URL env var
  apiKey: "<your-api-key>",       // or set XMEM_API_KEY env var
});

// Write and read from an existing instance
const inst = xm.instance("<your-instance-id>");

await inst.write("Alice is a software engineer who loves TypeScript.");
const result = await inst.read("What does Alice do?");
console.log(result.reader_result);
```

## Configuration

| Parameter   | Env var          | Default                   | Description                             |
|-------------|------------------|---------------------------|-----------------------------------------|
| `url`       | `XMEM_API_URL`   | `https://api.xmemory.ai`  | Base URL of the xmemory API             |
| `apiKey`    | `XMEM_API_KEY`   | `undefined`               | Bearer API key for authentication       |
| `timeoutMs` | —                | `60000`                   | Default request timeout in milliseconds |

The legacy `token` option and `XMEM_AUTH_TOKEN` env var are still accepted for backwards compatibility but are deprecated and will be removed in a future release. Using them prints a deprecation warning. If both the new and legacy values are set, the new ones win.

## Creating a client

```typescript
import { XmemoryClient, xmemoryInstance } from "xmemory";

// Option 1: constructor (no health check)
const xm1 = new XmemoryClient({ apiKey: "..." });

// Option 2: factory with health check
const xm2 = await XmemoryClient.create({ apiKey: "..." });

// Option 3: convenience function (same as Option 2)
const xm3 = await xmemoryInstance({ apiKey: "..." });
```

## Admin operations

All cluster and instance management lives under `client.admin`.

### Clusters

```typescript
const clusters = await xm.admin.listClusters();
const cluster = await xm.admin.getCluster(clusterId);
```

### Create an instance

```typescript
import { SchemaType } from "xmemory";

const inst = await xm.admin.createInstance(
  clusterId,
  "my-instance",
  schemaYml,
  SchemaType.YML,
  { description: "User profiles" },
);

// inst is an InstanceHandle — use it directly for data operations
await inst.write("Alice joined the team.");
```

### List and get instances

```typescript
const instances = await xm.admin.listInstances();
const info = await xm.admin.getInstance(instanceId);
```

### Schema operations

```typescript
const schema = await xm.admin.getInstanceSchema(instanceId);
await xm.admin.updateInstanceSchema(instanceId, newYml, SchemaType.YML);
```

Schema text is XMD, as YAML or as JSON with the same keys. `createInstance`,
`updateInstanceSchema` and `dryRunMigration` send text passed as
`SchemaType.JSON` as XMD when its top level is a JSON object whose every key
is one an XMD schema has (`xmd_version`, `title`, `description`, `objects`,
`relations`), with an `xmd_version` key, with `objects` whose values are
objects, at least one of them with `fields`, or with both `objects` and
`relations` given as objects, empty ones included, every value of `objects` an
object. That text goes into the request as it
is, so every value reaches the schema as JSON gave it, each number by its own
token: `1.0` stays a float, and an integer past 2^53 stays exact. A schema
whose names or strings hold an unpaired UTF-16 surrogate is refused with an
error before any request, since xmemory cannot take one, and
`updateInstanceSchema` and `dryRunMigration` refuse one with no object type
before any request too, since an instance's schema needs one. Text passed as
`SchemaType.YML` is sent unchanged, for the server to read as YAML, which
refuses JSON indented with tabs: pass XMD written as JSON as `SchemaType.JSON`.
Any other text passed as `SchemaType.JSON` is sent as JSON Schema, which is
deprecated: the call emits a `DeprecationWarning` (in Node), and you should send
an XMD schema instead.

### Keys

Every object needs a `primary_key`: the fields that tell one of its records from
another, such as a name or a code the text states. Every key field is required,
so mark it `required: true`.

- A key field the schema leaves optional is stored as required.
  `createInstance`, `updateInstanceSchema` and `dryRunMigration` hand each note
  the server attaches to `onSchemaNotice`, and its `code` is
  `KEY_FIELDS_MADE_REQUIRED`; the results of the last two carry the same notes
  in `schema_notices`. Without `onSchemaNotice`, a note is a Node process
  warning of type `XmemorySchemaNotice`. Nothing needs fixing; marking the field
  required stops the note.
- A schema that adds an object with no `primary_key`, or a change that empties
  an object's key, is refused with a `SchemaRejectedError` (an
  `XmemoryAPIError`) whose `schemaCode` is
  `SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY`. The message names the object: give it
  a key and send the schema again.

```typescript
import { SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY, SchemaRejectedError } from "xmemory";

try {
  await xm.admin.updateInstanceSchema(instanceId, newYml, SchemaType.YML);
} catch (e) {
  if (e instanceof SchemaRejectedError && e.schemaCode === SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY) {
    console.error(e.message); // names the object to give a primary_key, then send the schema again
  }
  throw e;
}
```

### Generate schema

```typescript
const result = await xm.admin.generateSchema(clusterId, "Track user profiles and preferences");
console.log(result.data_schema);
```

### Update metadata and delete

```typescript
await xm.admin.updateInstanceMetadata(instanceId, "new-name", "new description");

// Change one field and leave the rest alone
await xm.admin.patchInstanceMetadata(instanceId, { description: "a new description" });

const deletedIds = await xm.admin.deleteInstance(instanceId);
```

### Agent-facing instance metadata

An instance can carry metadata that shapes how agents connect to it and what
they do with it. `patchInstanceMetadata` is the way to set the advisory hints:
every option is independent, **omitting one leaves the stored value
untouched**, and passing `null` clears it.

```typescript
import { AgentSurface, BindingTier } from "xmemory";

await xm.admin.patchInstanceMetadata(instanceId, {
  // Advisory hints — they seed what a connect flow proposes, and grant nothing.
  agentSurfaces: [AgentSurface.CLAUDE_CODE, AgentSurface.CODEX],
  agentDefaultBindingTier: BindingTier.AUTOLOAD,
  agentEngagementHints: ["a convention is learned or corrected"],
});
```

Concurrent edits to these three are last-writer-wins by design: they only seed
what a connect flow proposes, so the loser of a race re-applies a suggestion.
`agentOwnerInstructions` is not like that — see below.

Reading it back:

```typescript
const info = await xm.admin.getInstance(instanceId);
info.agent_owner_instructions;
info.agent_surfaces;                  // e.g. ["claude_code", "codex"]
info.agent_default_binding_tier;      // e.g. "autoload"
info.agent_engagement_hints;
```

These read as plain strings rather than a narrow union, so a value your server
knows and this release does not is returned rather than making the instance
unreadable.

**Setting the standing instructions.** `agentOwnerInstructions` is rendered to
agents verbatim, and a second writer edits it from the same screen, so a
silently lost edit is a rule that stops being enforced. When you edit it, pass
the epoch you read the value at as `expectedOwnerInstructionsEpoch`, and the
server refuses the losing save instead of applying it. Both
`updateInstanceMetadata` and `patchInstanceMetadata` take it;
`patchInstanceMetadata` sets the field without restating the name:

```typescript
const info = await xm.admin.getInstance(instanceId);
await xm.admin.updateInstanceMetadata(instanceId, info.name, info.description ?? "", {
  agentOwnerInstructions: `${info.agent_owner_instructions ?? ""}\nAlso: never paraphrase a rule.`,
  expectedOwnerInstructionsEpoch: info.agent_owner_instructions_epoch,
});
```

**Setting the installation instructions.** `agent_installation_instructions` is
guidance the instance's editors add to the setup prompt a person pastes into an
agent: the prompt is xmemory's own setup text, followed by these instructions
when they are set. They are set and guarded the same way as the standing
instructions, with their own epoch:

```typescript
const info = await xm.admin.getInstance(instanceId);
await xm.admin.updateInstanceMetadata(instanceId, info.name, info.description ?? "", {
  agentInstallationInstructions: "Connect to this memory before you plan a task.",
  expectedInstallationInstructionsEpoch: info.agent_installation_instructions_epoch,
});
```

Like the standing instructions, they are free text set by anyone holding edit
permission on the instance, not xmemory's own setup directions. The setup prompt
labels them as the instance's guidance and fences them off from xmemory's text;
that label states provenance, it is not a security boundary. Review them before
you paste the prompt into an agent: you are still handing it text you do not
control, and wherever you show them, say where they came from.

## Instance data operations

Get a handle to an instance and use it for reads and writes; a text write extracts what it stores.

```typescript
const inst = xm.instance("<instance-id>");
```

### `inst.write(text | mutations, options?)` → `WriteResult`

Extract and store structured objects from text:

```typescript
const result = await inst.write("Bob is a designer based in Berlin.");
console.log(result.write_id, result.trace_id);
console.log(result.changes); // what the write created / updated / deleted
console.log(result.console_url); // this operation's trace in the console, or null
```

Every data operation — `read`, `write`, `writeAsync`, `writeStatus` — carries
`console_url`, the deep link to that call's trace. It is per operation rather than per
record, and `null` when the server has no console configured.

Options: `{ scope?, writeContext?, timeoutMs? }`. A structured write, below,
does no extraction. See [Scoped writes](#scoped-writes) for `scope` and its
`mode`, and [When and where the text was written](#when-and-where-the-text-was-written)
for `writeContext`.

Or pass a `WriteMutation[]` for **structured writes** — deterministic, LLM-free
create/update/delete mutations applied in array order (later mutations may
reference objects created earlier in the batch; a `null` value in `values`
clears that field):

```typescript
const result = await inst.write([
  {
    object_mutation: {
      object_type: "person",
      create: { key: { name: "Bob" }, values: { role: "designer" } },
    },
  },
  {
    object_mutation: {
      object_type: "person",
      update: { key: { name: "Bob" }, values: { role: null } }, // null clears
    },
  },
]);
```

A field with allowed values takes one of them: a value naming one in another
case, accents or surrounding spaces is stored as that value, and any other value
of the field's type that the write would store, a new record's key included,
fails the write with a 400
whose message names the allowed values. A `null` still clears the field, a value
of another type fails as it always has, and a key or `match` that only finds a
stored record is not checked.

Continuing the example above, where Bob was created: a relation mutation sets the
relation's own fields (see [Fields on a relation](#fields-on-a-relation)) in
`values`. An `update` names one
link by every endpoint, in a later write than the one that created it: a request
that creates a link cannot also change it. Here `person` and `company` declare
`primary_key: [name]`, which addressing them by `key` needs:

```typescript
const bobAtAcme = [
  { object_name: "person", key: { name: "Bob" } },
  { object_name: "company", key: { name: "Acme" } },
];
await inst.write([
  { object_mutation: { object_type: "company", create: { key: { name: "Acme" } } } },
  { relation_mutation: { relation_type: "employment", create: { endpoints: bobAtAcme, values: { title: "designer" } } } },
]);
await inst.write([
  { relation_mutation: { relation_type: "employment", update: { endpoints: bobAtAcme, values: { title: "lead designer" } } } },
]);
```

A type declared with `primary_key: []` has no key. A `create` takes an empty
`key` and at least one non-null value. An `update` or `delete` names the record
by `match` with an empty `key`: field values the record holds, compared as keys
are. `match` must single out one record unless `allow_bulk: true` acts on every
record it matches, up to 100 records per request. A relation endpoint of such a
type takes `match` in place of `key` too. When it builds the request, the client
refuses a record named by both a `key` and a `match` that hold values (an update,
a delete or a relation endpoint), and `allow_bulk` without `match`:

```typescript
await inst.write([
  { object_mutation: { object_type: "item", update: { key: {}, match: { label: "A" }, values: { status: "done" } } } },
  { object_mutation: { object_type: "item", delete: { key: {}, match: { status: "void" }, allow_bulk: true } } },
]);
```

Options for the mutations form: `{ writeContext?, timeoutMs? }` (extraction
options don't apply).

#### When and where the text was written

The `writeContext` option, `{ referenceDate?, locale?, timezone? }`, says when
and where a write's text was written. Each is sent only when given and not
empty, and a write without it runs as before: only `writeContext` is read for
them, so settings an app shares between calls never change how a write reads its
values. Below, the field that holds the contract's start declares a `datetime`
format with no date order or zone of its own, its description writes no date
order, and the schema sets no locale or zone, so `locale` and `timezone` read
the date and the time:

```typescript
await inst.write("Bob's contract starts 03/04/2026 at 9:30.", {
  writeContext: {
    referenceDate: "2026-03-01",
    locale: "en-GB",
    timezone: "Europe/London",
  },
});
```

- `referenceDate`, a `YYYY-MM-DD` string, is the day the text was written. A
  date the text gives without a year, or counts from when it was written
  ("tomorrow", "next week"), is resolved from it, unless the text states its own
  date. It reads a text write only: mutations give their dates in full. Left
  out, a text write is dated by the day it arrives in `timezone`, else in UTC.
- `locale`, a BCP 47 tag such as `"en-GB"`, `"en-US"` or `"de-DE"`, in any case,
  fills in what the schema leaves open in the values this write gives to a
  field that declares a `format`: an all-digit date's order on a `date` or
  `datetime` format (`03/04/2026` is 3 April in `en-GB` and March 4 in
  `en-US`), the decimal mark on a `number` format, and the country of a phone
  number written without one on a `phone` format. The field's own format
  decides first, then, for an all-digit date's order only, what its description
  writes (such as `DD/MM/YYYY`), then the schema's locale; the write's locale
  settles only what none of them says. A description never sets the decimal
  mark or a phone number's country.
- `timezone`, an IANA name such as `"Europe/Paris"`, is the zone of the dates
  and times this write gives to a field with a `datetime` or `time` format,
  where neither the value nor the schema states one: a zone or offset the value
  states comes first, then the field's format, then the schema's zone.

A field that declares no `format` reads the values it is given as before, and
values already stored are never read in either. A bare language such as `"en"`,
a tag the server does not accept, or an unknown or wrongly cased zone name is
refused before anything is written: the call throws `WriteRejectedError` (see
[Error handling](#error-handling)) with status 422, and a refused locale's
message lists the accepted tags.

### `inst.writeAsync(text | mutations, options?)` → `AsyncWriteResult`

Start an asynchronous write (same text / `WriteMutation[]` dual input and the
same options as `inst.write`, `scope` included). Returns a `write_id` for
tracking; under the default `"reject"` mode a scope violation is reported by
`inst.writeStatus` as a failed write, while under `"drop"` the write completes
and `inst.writeStatus` carries what it skipped.

```typescript
const { write_id } = await inst.writeAsync("Carol manages the London office.");
```

### `inst.writeStatus(writeId, options?)` → `WriteStatusResult`

Poll the status of an async write.

```typescript
const status = await inst.writeStatus(write_id);
console.log(status.write_status); // "queued" | "processing" | "completed" | "failed" | "not_found"
if (status.write_status === "completed") {
  console.log(status.changes); // the same report inst.write returns inline
}
```

A finished write carries `changes`, the async path's only view of what the write
did — and where a [scoped write](#scoped-writes) in `"drop"` mode reports what it
left out, a [field merge](#mergeable-text-fields) what it chose between, and a
[delete](#records-a-delete-left-without-a-link) the records it left without a link.
A status for a write that has not finished carries none, so the field is optional.

A failed write's status carries `error`, a `WriteError`: its `code` and
`message` are the failed write's, and its `rejection` holds the server's
details when it sends them (`undefined` otherwise). `error` is `null` while the
write has not failed, and can be `null` on a failed write the server stored no
code for: read `error_detail` then, which is unchanged.

### Warnings on a write

`write` and `writeAsync` results, and `writeStatus`, carry `warnings`: the
notes the server attached to the write, each an object with `code` and
`message` as the server sent it. The array is empty when it sent none. A note
the server sends with a `writeAsync` submission is in that result's
`warnings`, not in a later `writeStatus`, which carries the status's own notes.

### Write ordering

Every write to an instance goes into one queue for that instance: `write` and
`writeAsync`, text and `WriteMutation[]` alike. Queued writes are processed in
parallel, but applied to the instance one at a time, in the order they were
queued (FIFO). A write is never applied ahead of an older one, even when its own
processing finished first.

- `writeAsync` resolves once the write is queued. `writeStatus` reports
  `"queued"` until processing starts, and `"extracted"` while a processed write
  waits for older writes to be applied.
- `write` waits in the same queue and resolves once its own write is applied.
  It does not jump ahead of async writes queued before it.
- The order is the order the server receives the writes. Two writes sent at
  the same time have no defined order between them, so when one must apply
  after another, await the first call (`writeAsync` resolving with its
  `write_id` is enough) before sending the second.
- Reads are not queued: a read sees only writes that have completed.

```typescript
await inst.writeAsync("Bob joined the team as a designer.");
await inst.writeAsync("Bob moved to the London office.");
// Applied after both writes above, in order.
await inst.write([
  {
    object_mutation: {
      object_type: "person",
      update: { key: { name: "Bob" }, values: { role: "lead designer" } },
    },
  },
]);
```

### Labels

Fields and objects may also carry labels that xmemory sets: `field_kind` on a
field (`free_text`, `state` or `value`) and `interval` on an object (`true` or
`false`). They are hints about the data that help xmemory handle writes, not
identifiers or constraints. A label you state is kept, as long as it fits the
field's other settings; one you leave out keeps its current value. See the XMD
guide's [Labels](https://xmemory.ai/xmd/#labels) section for what each value
means.

### Fields on a relation

A relation can declare fields of its own in the schema: values that belong to
one link rather than to either record, such as a person's title at a company.
Text writes and relation mutations both set them. They are shaped like an
object's fields:

```yaml
relations:
  employment:
    objects:
      person:
        type: person
        on_delete: cascade
      company:
        type: company
        on_delete: cascade
    keys:
      one_link_per_pair: [person, company]
    fields:
      title:
        type: str
        description: the person's job title at this company
      started_on:
        type: str
        description: the day the person started at this company, as YYYY-MM-DD
    description: person works at company
```

- A relation's field may be `required`: a write that creates a link without its
  value, or clears it, is refused whole. A declared default does not give a new
  link that value, so every new link must state it. A relation's field takes no
  `merge`, takes no `format` but a `number` one (below), and it cannot share a
  name with one of the relation's roles or with a name the server reserves. A
  schema that breaks this is refused: an `XmemoryAPIError` with
  status 422, code `INVALID_INPUT` and `details.error_code` set to
  `"xmd_relation_field_invalid"` (a field that is not well formed gets its own
  validation error instead).
- A relation's fields are declared when the relation is added, in the schema; a
  migration plan's `add_relation` op carries the same fields. On a relation that
  already exists, a schema update that adds or removes a field, or changes its
  type, enum or default, is refused; its description can change.
- A relation `create` takes their values in `values`, and an `update` names one
  link by every endpoint and sets them (see the example under `inst.write`). A
  key over the relation's roles, as above, keeps the same two records to one
  link, so an `update` by their endpoints never finds more than one. A key that
  names some of the relation's fields too, declared in place of that one, lets
  the same records share several links, one per value of those fields: an
  `update` or `delete` names one by every endpoint and, in `key`, its value of
  each relation field that any of the relation's keys names, and a `create` of a
  key that a link between them already holds is refused.
- A link's number field may declare a `number` format, with the options an
  object's number field takes; it reads the number a text gives as it does
  there. With a `percent` scale, a text's percent is read on that scale: under
  `percent: "0-100"` the text's `15%` stores `15`, and under `"0-1"`, `0.15`.

  ```yaml
      fields:
        share:
          type: float
          description: the person's share of the company, in percent
          format:
            kind: number
            percent: "0-100"
  ```

- From text, a link's number field takes only a number the text writes in
  digits, such as `3000000` or `3,000,000`, unless its declared format reads
  it, as above: otherwise a number with a percent, per mille or per ten thousand
  sign (`15%`), a scale word (`3 million`), digits in spaced groups (`1 500`), a
  number in words, or a value a description computes is not read into it, so
  send that value in a relation mutation.

### Mergeable text fields

By default a write replaces a field's stored value. A `str` field that is not
part of the primary key can instead declare a `merge` in the schema, so a later
text write merges its value into the text already stored. A server from before
field merges keeps the block but ignores it, and replaces the value as before:

```yaml
next_steps:
  type: str
  description: what is still to be done on the project, one step per line
  merge:
    rules:
      - Keep every step that is still open.
      - Drop a step the text says is done.
    max_length: 400
```

- `max_length` is required, a whole number from 1 to 20,000: the length the
  merge keeps the text within. `rules` is optional: up to 50 non-empty lines of
  at most 1,000 characters each. `merge` takes no other key, and a schema that
  breaks any of this is refused.
- With `rules`, the server merges the new value into the stored one by those
  rules, within the cap.
- Without `rules`, the new value is appended on its own line, leaving out lines
  whose facts are already stated; past the cap, the text is shortened, keeping
  every fact.
- If a merge cannot be made, the new value is appended, even past the cap, and
  nothing stored is cut.
- Only text writes merge. `WriteMutation[]` writes replace the value as the
  server checks it: a value that names an allowed value in another case, with
  accents, or with spaces around it is stored as that value.
- Adding, changing or removing a `merge` is a metadata-only schema change.

Where a merge that changed the field found the new value contradicting the
stored one, `changes.merge_contradictions` says what each said and which one it
kept (`FieldMergeContradiction`):

```typescript
const result = await inst.write("The Harbour Wall survey moved to 10 March.");
for (const c of result.changes.merge_contradictions ?? []) {
  console.log(c.object_type_name, c.identity, c.field, c.stored, "->", c.new, "kept:", c.kept);
}
```

The key is omitted when there is no such entry. An absent key does not prove the
texts agreed: a merge that failed, fell back to appending, or left the stored
text unchanged reports none.

### Records a delete left without a link

Deleting a record never deletes the records linked to it. The relation's
`on_delete` removes or clears each link, and the write lists those links under
`changes.deleted.relations`; a link the same write also states may be reported
under `relationship_outcomes` as well, or instead. A record whose last link of a
relation was the deleted one is listed in `changes.orphaned_records`
(`OrphanedRecord`), so you can decide whether it still belongs. `relation` is
the relation's class name: an XMD relation `works_at` comes back as `WorksAt`:

```typescript
const result = await inst.write("Remove the Harbour Wall project.");
for (const r of result.changes.orphaned_records ?? []) {
  console.log(r.object_type_name, r.folded ? `${r.count} more` : r.identity, "has no", r.relation, "link left");
}
```

The key is omitted when there is no such record and by a server from before this
report, so a missing key means none reported. It means nothing at all when
`relationship_outcomes` reports the write's summary unavailable (an entry with
`status: "unavailable"`). A record the write deleted, or that still has a link
of that relation when the write completes, is not listed. Past 100 entries of
one type and relation, the rest arrive as one entry marked `folded: true`, with
an empty `identity` and their `count`. `deleted.relations` folds a delete's
links past 100 of one relation into one entry with that relation's `name`, empty
`endpoints` and `fields`, `folded: true` and their `count`.

### Values a write could not store as given

A value the text gave that its field cannot hold as given is written the way the
field holds it, or not at all, and the write says so in
`changes.unstored_field_values` (`UnstoredFieldValue`): a number field given a
value it can't read as a number is left empty (`"not_a_number"`), a whole-number
field given a fraction keeps the whole part (`"truncated"`), a yes/no field
given anything else holds a yes or a no the text didn't state
(`"not_a_boolean"`), and a field with allowed values given a value that names
none of them is not written, so it keeps what it held
(`"not_an_allowed_value"`). A value that names one of them in another case,
accents or surrounding spaces is stored as that value and is not listed. Each
entry names the record as the write's other entries do, plus `field`, `reason`,
`given` (the value as given, or, for a value the write itself left out, the
value the write proposed, such as the merged value of two records; text cut to
300 characters) and `stored` (`null` when nothing was stored):

```typescript
const result = await inst.write("Order 17 is for about twenty units.");
for (const v of result.changes.unstored_field_values ?? []) {
  console.log(v.object_type_name, v.identity, v.field, v.reason, v.given, "->", v.stored);
}
```

A value the text gave is listed only for a record the write wrote, and one a
field with a declared format cannot hold is not listed. A value the write itself
left out because it names none of the allowed values, such as a rename's new key
or the merged value of two records merged into one, is listed under the record
it kept, with the value the field keeps in `stored`. The key is omitted when
there is none and by a server that predates the report. A `reason` a newer
server adds is still typed, as a plain string.

### `inst.read(query, options?)` → `ReadResult`

Query the instance.

```typescript
const result = await inst.read("Who is on the team?");
console.log(result.reader_result);
```

Options: `{ readMode?, scope?, includeRelatedTypes?, relatedTypesDepth?, skipSuggestionCapture?, traceId?, timeoutMs? }` — `readMode` defaults to `"single-answer"`.

#### What comes back

In `"single-answer"` mode `reader_result` is always the prose answer. In
`"raw-tables"` and `"xresponse"` mode its value says which of five answers the
read gave:

| `reader_result` | Meaning | What to do |
| --- | --- | --- |
| rows | Answered. | Use them. |
| exactly `{ columns: [], rows: [] }` / `{ objects: [], relations: [] }`, `notice` is `null` | The query executed and matched nothing — every table and column it used exists, so the data is absent. | Trust the empty result. |
| the same empty value, `notice` set | The server could not run a query that answers the question as asked, so the empty value says nothing about what is stored. | Rephrase the question, for example by naming the exact value to look up. Do not treat the data as absent. |
| `null` | The schema provably cannot represent the concept. An answer, not a variant of the empty one. | Try a better-matching instance; this memory cannot hold it. |
| *(throws)* | Every sub-query's SQL failed, so nothing was answered. | Catch `XmemoryAPIError` with `status` 422 and `code` `"INVALID_INPUT"`. It is the same answer for the same input, so do not retry it. |

```typescript
const result = await inst.read("Which invoices are overdue?", { readMode: "raw-tables" });
if (result.reader_result === null) {
  // Not a concept this memory holds — try another instance.
} else if (result.notice !== null) {
  // Not answered as asked — rephrase; the data may well be stored.
} else {
  const { rows } = result.reader_result as { columns: string[]; rows: unknown[][] };
  // rows.length === 0 means the data is absent, not that the read failed.
}
```

#### Composite queries

When a query bundles several independent questions, the server may decompose it
into sub-queries and answer each one. `reader_result` is still the combined
answer (for `"single-answer"` mode, a labelled multi-part string); `reader_results`
holds one `TaggedReaderResult` (`{ sub_query, reader_result, error, notice }`) per
sub-query so you can read each answer unambiguously — a single-intent query
decomposes to one entry. `reader_results` is always an array: a server without
question decomposition omits the field on the wire and the client normalizes it
to `[]`, so it is empty regardless of how many questions the query held.

```typescript
const result = await inst.read("Who leads sales, and where is HQ?");
for (const part of result.reader_results) {
  console.log(part.sub_query, "→", part.error ?? part.reader_result);
}
```

Each part's `reader_result` uses the same five answers as above, with one more
case: a sub-query whose SQL failed carries the empty result *and* a user-safe
`error`, while the others are answered regardless. Its bytes then equal those
of a sub-query that matched nothing, so read `error` before `reader_result`, as
the loop above does. The combined `reader_result` folds the parts: rows if any
sub-query answered; else the empty result if any executed and matched nothing,
or could not be answered as asked; else `null`. The top-level `notice` is set
when any part could not be answered as asked, even if another part answered,
so check it before trusting an empty part. In the tabular modes a read where
*every* sub-query failed throws the 422 above instead.

#### Scoped reads

By default a read may draw on the whole instance. Pass a `scope` to restrict it
to a set of concrete objects — useful for grounding an answer in exactly the
records you care about, or for keeping a per-user / per-entity read from leaking
into unrelated data.

Each object in the scope is identified by its `type` (the PascalCase class name
or snake_case table name) plus its user-defined primary `key`, a mapping of
primary-key field name to value. Only objects of a type that has a user-defined
primary key can be scoped:

```typescript
const result = await inst.read("What do we know about these people?", {
  scope: {
    objects: [
      { type: "Person", key: { full_name: "Alice Smith" } },
      { type: "Person", key: { full_name: "Bob Jones" } },
    ],
    relationsScope: "all_relations", // default: "no_relations"
  },
});
```

`relationsScope` controls relation traversal: `"no_relations"` (the default)
restricts the read to the listed objects only, while `"all_relations"` also
exposes the relations among the in-scope objects.

#### Related types

A read can also say what else the memory could answer about. Pass
`includeRelatedTypes: "types"` and `related_types` on the result names the
object types the read touched, each with the fields it did not return and the
object types a declared relation links it to (the relation, both roles, and its
cardinality seen from the touched type), plus a catalog that describes every
named type (description, primary key, field names) and relation once. It is
derived from the instance schema and the statements the read executed — no
extra rows, no model call — so an agent can ask a deliberate follow-up instead
of guessing what the store holds.

```typescript
const result = await inst.read("Which courses require an English test?", {
  includeRelatedTypes: "types",
});
for (const touched of result.related_types?.touched ?? []) {
  console.log(touched.object_type, "did not return", touched.fields_not_returned);
  for (const link of touched.related) {
    const neighbour = result.related_types!.objects[link.object_type];
    console.log("  linked to", link.object_type, "via", link.relation, neighbour.fields);
  }
}
```

`related_types` is `null` unless the read asked for it. A requested read that
executed nothing arrives with `touched: []`. The server caps the payload;
`truncated` says when it did, and `omitted_touched` and each entry's
`omitted_related` count what was dropped.

To follow the relations further, add `relatedTypesDepth: 2` (up to 3). Every
entry under `related_types.objects` then carries its `distance` from the touched
types (0 for a touched type) and, between the touched types and the last level,
its own `related` edges, so the walk can be continued from the catalog:

```typescript
const result = await inst.read("Which courses require an English test?", {
  includeRelatedTypes: "types",
  relatedTypesDepth: 2,
});
for (const [name, entry] of Object.entries(result.related_types?.objects ?? {})) {
  console.log(name, "at distance", entry.distance);
  for (const link of entry.related) {
    console.log("  linked to", link.object_type, "via", link.relation);
  }
}
```

`related_types.depth` echoes the depth asked for. `distance` counts listed edges
from the nearest touched type, and `omitted_objects` counts the types within that
many relation levels that the server's budgets kept out of the catalog; `truncated`
says something was cut. Left unset, nothing is sent and the server serves one
level in the shape it always had: `depth`, `omitted_objects` and the catalog
entries' `distance`, `related` and `omitted_related` are then absent. A value
outside 1 to 3 is a 422 whose `code` is `VALIDATION_ERROR`. Asking for related
types needs the
`instance.get` permission on the API key, the same one the schema
endpoints need, on top of `data.read`: a key without it gets a 403 whose
message names the permission, and the plain read is unaffected.

#### Keeping a read out of schema suggestions

Every read feeds the [suggestion engine](#suggestion-engine-flow-review--decide--apply):
after answering, the server asks a model whether the schema could fully answer
the question, and a gap becomes a proposed schema change. For programmatic reads
— high-volume polling, read-your-write checks — whose question does not reflect
what a person wants from the memory, pass `skipSuggestionCapture: true`. The
answer is the same; the read proposes nothing and costs no judge call.

```typescript
const result = await inst.read("Does invoice INV-42 exist?", { skipSuggestionCapture: true });
```

#### Scoped writes

A write is normally free to touch anything in the instance: the extractor sees
the text alone, and whatever it produces is reconciled against the whole
instance. Pass a `scope` to anchor a text write to a set of concrete objects
instead — the same `ScopeObject` shape as a scoped read:

```typescript
const result = await inst.write(
  "After her promotion she is a surgeon, and her desk phone is +1-555-0100.",
  { scope: { objects: [{ type: "Person", key: { full_name: "Alice Smith" } }] } },
);
```

The write is **confined** to the scope: it may only modify or delete the scoped
objects, and create new objects and relations anchored to them. That
confinement is checked against the resulting plan, so it holds regardless of
what the extractor produced. Extraction itself is unchanged by a scope — it
runs on the text alone, so the text still names the objects it means.

A write scope takes the same `ScopeObject`s as a read scope, identified the same
way. Unlike a read scope there is no `relationsScope`: the relations among the
scoped objects always accompany the extraction hint.

**What becomes of a change that falls outside the scope is the scope's `mode`.**
By default (`mode: "reject"`) a write that would touch any other existing object
fails with a validation error rather than applying partially — the write is
all-or-nothing, and one stray sentence in the text costs you the whole thing.

Pass `mode: "drop"` and it applies anyway. The write runs the plan it would have
run unscoped, minus every out-of-scope change and every change that depended on
one, and reports what it left out on `changes.skipped_out_of_scope`:

```typescript
const result = await inst.write(
  "Alice Smith is a surgeon now, and her colleague Bob Lee moved to Rotterdam.",
  {
    scope: {
      objects: [{ type: "Person", key: { full_name: "Alice Smith" } }],
      mode: "drop",
    },
  },
);

for (const skipped of result.changes.skipped_out_of_scope ?? []) {
  console.log(skipped.operation, skipped.object_type_name, skipped.identity, skipped.fields, skipped.count);
  // "update" "Person" "" ["city"] 1
  //                   ^ empty: the scope never named Bob Lee
}
```

Dropping only ever *removes* changes. The write never gains a change it would
not otherwise have made, and never re-points one at a scoped record instead —
so `"drop"` narrows a write, it does not redirect it. Each entry stands for
`count` records of one `operation` (`"create"`, `"update"`, `"delete"`,
`"merge"`, `"link"` or `"unlink"`) on one type, and `identity` renders the
record's primary key as `field='value'` **only when the scope itself named that
record**; otherwise it is empty, meaning "some other record of this type". The
list is omitted when nothing was skipped, so treat `undefined` and `[]` alike.

The list holds at most 100 entries. Past that, entries are kept as they are
while there is room, those that name a record first, and the rest arrive folded:
one entry per `operation` and type, marked `folded: true`, with an empty
`identity`, no `fields` and the summed `count`. When even those would be more
than 100, none is kept as it was, and the last folded entries are folded once
more, into one entry per `operation` whose `object_type_name` is empty too.
Unnamed entries are folded before named ones, but a record the scope named can
still end up inside a folded entry. Summing `count` per `operation` still gives
the true totals, and an entry without `folded` means what it always did.

Because a dropped write succeeds, this is also the mode that makes "create or
update exactly this record" expressible: under `"drop"` a scoped record need not
be stored yet, and the write creates it if it is missing. Under `"reject"` every
scoped record must already exist.

Things to know before reaching for it:

- Scope applies to **text writes only**. The `WriteMutation[]` overload takes
  `{ timeoutMs? }`, so passing a scope alongside structured mutations does not
  compile — those bypass extraction entirely and leave a scope nothing to
  anchor to.
- Only objects of a type with a **user-defined primary key** can be scoped. A
  scope names records by that key, so a type declared `primary_key: []` has
  nothing to name its records by — and `"drop"` never creates a record of such a
  type, for the same reason.
- The server caps the number of scoped objects per write, and can have scoped
  writes disabled entirely. Both are server-side rules, so they surface as an
  `XmemoryAPIError`.
- A scoped write additionally requires **read** permission on the instance: the
  response carries the previous value of every field the write changed,
  resolving a scope answers whether each named object is stored, and a
  drop-mode report says what the skipped changes would have written. An API key
  with write access alone is refused.
- `mode` is sent only when it changes something: leaving it unset and setting it
  to `"reject"` both put no `mode` on the wire, so naming the default for the
  next reader keeps working against a server that predates the field. A server
  that predates it rejects an unknown body field, so only send `"drop"` to one
  that carries it.

### `inst.getSchema(options?)` → `InstanceSchemaInfo`

```typescript
const schema = await inst.getSchema();
console.log(schema.data_schema);
```

### `inst.describe(options?)` → `DescribeResult`

Get the agent-facing tool descriptions for an instance, with its schema in `schemaSummary`.

```typescript
const desc = await inst.describe();
console.log(desc.asText());              // plain text for system prompts
const tools = desc.asAnthropicTools();   // Anthropic tool-use format
const tools = desc.asOpenaiTools();      // OpenAI function-calling format

desc.purpose;                            // what the memory is for (the instance description)
desc.ownerInstructions;                  // the standing preference set for it, verbatim
desc.usageBrief;                         // generated from the schema; null until generated
```

`asText()` includes `purpose` and `ownerInstructions` when the instance has
them. `usageBrief` is left out of it — it restates the schema summary that is
already there — so read the property if you want it.

Both fields are free text set by anyone holding edit permission on the instance,
so `asText()` labels each with where it came from rather than presenting it as
the library's own words. Those labels state provenance; they are not a security
boundary. If you inject this into a system prompt you are still handling text you
do not control.

Results are cached for 5 minutes. Call `inst.clearDescribeCache()` to force a refresh.

## Schema evolution

Schemas can change after creation. xmemory supports **safe, data-preserving
migrations** (rename / remove / type change) driven by structured migration
ops, plus a **suggestion engine** that proposes improvements from real read
traffic. This is purely additive — existing methods are unchanged.

See the [Schema evolution section of the API reference](https://xmemory.ai/api/#schema-evolution)
for the conceptual model, and the [TypeScript guide](https://xmemory.ai/typescript/)
for full walkthroughs.

### Suggestion-engine flow (review → decide → apply)

The engine surfaces a single rolling proposal per instance. The minimum flow is
three calls — review, decide (in bulk), apply:

```typescript
import { XmemoryClient, type DecisionInput } from "xmemory";

const xm = new XmemoryClient({ apiKey: "..." });
const inst = xm.instance("<instance-id>");

// 1. Review — get the proposal + its concurrency token.
const review = await inst.reviewSuggestions();
if (review.status === "evolution_in_progress") {
  console.log(`A migration is in flight; retry in ${review.retry_after_seconds}s`);
} else if (review.proposal) {
  const proposal = review.proposal;
  for (const item of proposal.items) {
    console.log(item.item_fingerprint, item.rationale, item.op);
  }

  // 2. Decide — accept / reject / defer per item, in one batch. Leave out
  //    items flagged apply_blocked: accepting one fails the whole apply.
  const decisions: DecisionInput[] = proposal.items
    .filter((item) => !item.apply_blocked)
    .map((item) => ({
      item_fingerprint: item.item_fingerprint,
      decision: "accept",
    }));
  if (decisions.length > 0) {
    const decided = await inst.decideSuggestions(proposal.proposal_version, decisions);

    // 3. Apply — commit accepted decisions as one migration.
    const applied = await inst.applyPendingDecisions(decided.next_proposal_version);
    console.log(applied.status, applied.summary); // e.g. "ok" "added 1 field"
  }
}
```

When `status === "evolution_in_progress"`, back off for `retry_after_seconds`
and retry instead of blocking.

An item with `apply_blocked: true` cannot be applied as proposed — for example
a field that another item in the same proposal already adds as part of a new
object — and its `rationale` says why. Accepting it fails the whole apply, so a
bulk accept should skip it; the remaining items apply together. When every item
is flagged there is nothing to accept: skip the decide call, which refuses an
empty batch with `invalid_decision_input`.

### Direct migration flow (enhance → dry-run → update)

Drive a migration yourself — ask the server to *enhance* the current schema,
preview the DDL, then apply it:

```typescript
import { XmemoryClient, SchemaType } from "xmemory";
import yaml from "js-yaml";

const xm = new XmemoryClient({ apiKey: "..." });
const current = (await xm.admin.getInstanceSchema("<instance-id>")).data_schema;

// 1. Enhance — new schema + an executor-ready migration plan.
const enhanced = await xm.admin.enhanceInstanceSchema(
  "<instance-id>",
  "Rename Person.mail to Person.email.",
  yaml.dump(current),
);
console.log(enhanced.summary, enhanced.migration_plan?.ops);

const newYaml = yaml.dump(enhanced.data_schema);

// 2. Dry-run — preview the DDL without applying anything.
const preview = await xm.admin.dryRunMigration("<instance-id>", newYaml, SchemaType.YML, {
  migrationPlan: enhanced.migration_plan ?? undefined,
});
console.log(preview.statements);

// 3. Update — apply. confirmDestructive is required for ops that drop data.
const info = await xm.admin.updateInstanceSchema("<instance-id>", newYaml, SchemaType.YML, {
  migrationPlan: enhanced.migration_plan ?? undefined,
  confirmDestructive: false,
});
console.log(info.migration_id, info.prior_version, "->", info.new_version);
```

`enhanceInstanceSchema` runs on the model the instance is configured to use. To
enhance a schema not tied to an instance, call
`xm.admin.enhanceSchema("<cluster-id>", description, currentYaml)`, which runs
on the cluster's model.

### Migration history

```typescript
const page = await xm.admin.listMigrations("<instance-id>", { limit: 20 });
for (const record of page.items) {
  console.log(record.id, record.source, record.prior_version, "->", record.new_version);
}

const detail = await xm.admin.getMigration("<instance-id>", "<migration-id>", { includeYaml: true });
console.log(detail.yaml_before, detail.yaml_after);
```

Migration ops are exported as discriminated-union types (`MigrationPlan`,
`MigrationOp`, `AddField`, `RenameField`, `RemoveObject`, …) keyed on `op_type`.
`ProposalItem.op` and `MigrationRecord.ops` are raw dicts for forward
compatibility — narrow them to `MigrationOp` when needed.

Runnable end-to-end examples live in [`examples/`](examples/).

## Connecting an instance elsewhere

`admin.getSetupInstructions(instanceId)` and `instance.setupInstructions()` both return an
`AgentSetupResult`: how to reach the same memory from another agent surface, ordered
most-likely-first. Available on either handle, because the MCP instance connection serves
the same tool.

```ts
const setup = await inst.setupInstructions();
for (const surface of setup.surfaces) {
  console.log(surface.label);
  for (const step of surface.steps) console.log(" ", step.description, step.command ?? "");
}
```

Two formats. The default, `SetupFormat.AGENT`, answers *what do I run right now, here*.
`SetupFormat.PROJECT` also returns the files a team commits once, so nobody sets the
instance up by hand:

```ts
const setup = await inst.setupInstructions({ format: SetupFormat.PROJECT });
if (setup.format === SetupFormat.PROJECT) {
  for (const f of setup.project?.fragments ?? []) {
    console.log(f.path, f.merge); // a merge, never a file to overwrite
  }
}
```

**Read `setup.format` rather than assuming.** A server older than that parameter ignores
it, answers 200, and names no format at all — so `undefined` means *this deployment
predates the project rendering*. That is a deliberate difference from the Python client,
whose model applies an `AGENT` default; there is no runtime normalization point here, and
inventing one would report a format the server never claimed.

Nothing returned carries a credential: the steps tell a reader to sign in themselves, out
of band, so an instance id stays an identifier rather than a key.

Advisory values — `step.kind`, `fragment.merge`, `format` — are widened to accept a value
added to the server after this release, so an additive change does not become a breaking
one. A `step.kind` you do not recognise is not something to execute.

## Request identification

Every request this client issues carries an `X-Xmemory-Client` header naming the package and its
release, followed by the host — for example `xmemory-node/3.9.0 (node v24.5.0; darwin)`. The
parenthetical reports `process.version` and `process.platform`, says `unknown` for either one a host
does not supply, and never carries a hostname. The API uses it to tell its own clients apart.

The identity travels in a dedicated header rather than in `User-Agent`, which belongs to the runtime:
your `User-Agent` is neither read nor written, and every other header on the request is left alone. A
proxy that strips unknown `X-` headers costs the attribution but not the request — the call still goes
through, counted as a generic caller.

## Error handling

Every failure an API response gives throws `XmemoryAPIError`. Health check failures throw
`XmemoryHealthCheckError` (a subclass). An XMD schema written as JSON that holds an unpaired UTF-16 surrogate is
refused before any request with a plain `Error`, since no response was given, and so is a schema update's or a
dry run's XMD schema written as JSON with no object type, which an instance's schema needs.
A write the server answers with `VALIDATION_ERROR` throws `WriteRejectedError`
(a subclass too) from `write` and `writeAsync`. It keeps `XmemoryAPIError`'s
`name`, so code that tells this SDK's errors by name still does: tell it apart by
`instanceof WriteRejectedError`. Its `rejection`
holds the server's structured details of the refused write when the response
carries them, as a plain object, and is `undefined` otherwise:

```typescript
import { WriteRejectedError } from "xmemory";

try {
  await inst.write("Order 17 is for twenty units.");
} catch (e) {
  if (e instanceof WriteRejectedError) {
    console.error(e.code, e.message, e.rejection);
  }
}
```

A write is refused with a `rejection` when a record it names leaves out part of
its key, a record it creates has no usable value for a required field (neither
its own nor the field's declared default), or an update would clear a required
field. A null, or a blank that is not one of the field's allowed values, is no
value: to take an object field's default, leave the field out, since a create
that sends a null or such a blank for a required field is refused even when the
field has a default; a link's required field takes no default. Nothing of it
is stored. In a drop-mode
scoped write, a record its scope does not name is left out instead; the rest of
the write must still meet these rules, or all of it is refused. The message
gives one line per incomplete record with its fix, and `rejection` holds the
same facts as fields (`records`, each with what is `missing` and its `fix`). Fix
each record, stating what is missing or leaving the record out, and send the
whole write again; the same write sent unchanged is refused again. A structured
write refused this way is refused when it is submitted: `writeAsync` rejects with
`WriteRejectedError` and its `rejection`, before there is a write to poll. A text
write refused after it is queued reports `failed` from `writeStatus`, with the
same `rejection` on its `error`.

```typescript
import { XmemoryClient, XmemoryAPIError, XmemoryHealthCheckError } from "xmemory";

try {
  const xm = await XmemoryClient.create({ apiKey: "..." });
} catch (e) {
  if (e instanceof XmemoryHealthCheckError) {
    console.error("Server unreachable:", e.message);
  }
}

try {
  await inst.read("query");
} catch (e) {
  if (e instanceof XmemoryAPIError) {
    console.error(`API error (HTTP ${e.status}): ${e.message}`);
  }
}
```

`XmemoryAPIError` carries `status` (HTTP status), `code` (structured error code,
when the server returned one), `details` (an optional structured payload), and
`retryAfter` (the `Retry-After` header in seconds, when the server sent one).

**Branch on `code`, not on the bare HTTP status** — the same status can mean
different things:

| HTTP | `code`            | Meaning                                              | Retryable?                         |
| ---- | ----------------- | ---------------------------------------------------- | ---------------------------------- |
| 402  | `QUOTA_EXCEEDED`  | Tenant exhausted its plan/usage allowance (a daily or monthly token quota). | **No.** Wait for the window to reset. |
| 429  | `RATE_LIMITED`    | Genuine velocity / rate limit.                       | **Yes**, with backoff.             |
| 422  | `INVALID_INPUT`   | A read that answered nothing: in `"raw-tables"` / `"xresponse"` mode every sub-query's SQL failed, or the model provider declined the input. See [What comes back](#what-comes-back). | **No.** Same input, same answer. |
| 403  | `FORBIDDEN`       | The API key lacks a permission the call needs — for a read with `includeRelatedTypes: "types"`, `instance.get` (servers from before the permission rename call it `instance.get_own`); the message names it. See [Related types](#related-types). | **No.** Repeat without the option, or use a key that holds it. |

For `QUOTA_EXCEEDED`, `details` carries `kind`
(`"daily_quota_exceeded"` | `"monthly_quota_exceeded"`) and
`retry_after_seconds` (`number | null`); when the window is resettable the
server also sends a `Retry-After` header, surfaced as `retryAfter` (seconds).
`RATE_LIMITED` is retryable — honour `retryAfter` (or `Retry-After`) for backoff.
The client never retries on its own; it only surfaces the value.

```typescript
try {
  await inst.write("...");
} catch (e) {
  if (!(e instanceof XmemoryAPIError)) throw e;
  switch (e.code) {
    case "QUOTA_EXCEEDED": {
      // Non-retryable: plan/usage allowance exhausted.
      const kind = (e.details as { kind?: string } | null)?.kind; // daily_ | monthly_quota_exceeded
      console.error(`Quota exhausted (${kind}); resets in ${e.retryAfter ?? "?"}s`);
      break;
    }
    case "RATE_LIMITED":
      // Retryable: back off and retry, honouring Retry-After.
      console.error(`Rate limited; retry after ${e.retryAfter ?? "a short delay"}s`);
      break;
    default:
      console.error(`API error (HTTP ${e.status}, code ${e.code}): ${e.message}`);
  }
}
```

The schema-evolution endpoints return codes you can pattern match on via `.code`
the same way — for example `stale_proposal_version`, `dependency_closure_failed`,
`destructive_confirmation_required`, `non_additive_change_requires_plan`,
`stale_schema_version`, `migration_not_found`, `instance_not_initialised`:

```typescript
try {
  await inst.applyPendingDecisions(token);
} catch (e) {
  if (e instanceof XmemoryAPIError && e.code === "stale_proposal_version") {
    const review = await inst.reviewSuggestions(); // re-review and retry
  }
}
```

## All timeouts are per-request

Every method accepts an optional `timeoutMs` in its options bag, overriding the client default.

```typescript
const result = await inst.read("query", { timeoutMs: 120_000 });
```

---

## Mastra integration

You can also use `xmemory` as an MCP server within [Mastra.ai](https://mastra.ai).

First, create a local Mastra instance:

```
npm create mastra@latest mastra-with-xmemory
```

From within this example `mastra-with-xmemory` directory, first give it some LLM key:

```
echo "export ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY_FOR_MASTRA" >>.env
```

Then you may want to add MCP support to Mastra first, for its hot reload to pick up `xmemory` right away.

```
npm i @mastra/mcp
```

Then fire up the AI-assisted IDE of your choice and give it this prompt.

```
We need to integrate the `xmemory` MCP server with the Mastra instance running from this directory.

To do this we need to add the `xmemory` Agent, alongside the Weather Agent, and the `xmemory` MCP server to use the Tools from it.

The `xmemory` Agent setup is straightforward, just clone what the Weather Agent has, with `xmemory`-specific instructions. Use the following instructions:

~ ~ ~

> You are the xmemory assistant. You help users manage and query their xmemory instance:
> - Create and configure new instances, generate or enhance schemas, connect and disconnect from instances.
> - Use the xmemory_admin_* tools to perform administrative and schema operations as requested.
> - Be concise and confirm what you did after each action.

~ ~ ~

For the MCP server, you need to add `@mastra/mcp` into `package.json` if it's not already there.

And then make changes along these lines:

new file mode 100644
--- /dev/null
+++ b/src/mastra/mcp-clients.ts
@@ -0,0 +1,19 @@
+import { MCPClient } from '@mastra/mcp';
+
+if (!process.env.XMEM_MCP_BEARER_TOKEN) {
+  throw new Error('XMEM_MCP_BEARER_TOKEN environment variable is required');
+}
+
+export const xmemoryMcp = new MCPClient({
+  id: 'xmemory',
+  servers: {
+    xmemory: {
+      url: new URL('https://mcp.xmemory.ai'),
+      requestInit: {
+        headers: {
+          Authorization: `Bearer ${process.env.XMEM_MCP_BEARER_TOKEN}`,
+        },
+      },
+    },
+  },
+});


new file mode 100644
--- /dev/null
+++ b/src/mastra/xmemory-tools.ts
@@ -0,0 +1,10 @@
+import { xmemoryMcp } from './mcp-clients';
+
+let xmemoryTools: Record<string, any> = {};
+try {
+  xmemoryTools = await xmemoryMcp.listTools();
+} catch (err) {
+  console.error('Failed to load xmemory MCP tools:', err);
+}
+
+export { xmemoryTools };

~ ~ ~

Commit the above as "Added `xmemory` to Mastra."
```
