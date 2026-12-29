# Changelog

All notable changes to the `xmemory` npm package are documented here.

## 4.2.1

### Changed

- Docs: the README and the `deleted` and orphaned-record doc comments say that
  the `on_delete` of the role the deleted record holds in each link decides what
  happens to that link: `cascade` removes it, `nullify` clears the deleted
  record's end of it, and either way the two records are no longer linked. A
  role without one reads as `nullify`. Deleting a scoped record removes or
  clears its links, not only removes them.

## 4.2.0

### Added

- `WriteScope.relationEnds` decides which links a scoped write may add,
  change, move or remove, and is sent as the API's `relations_scope`. `"all_ends"` (the
  default) allows it only when every record a link joins is in the scope or
  created by the write. `"any_end"` needs one such record, so a scoped record
  can be linked to, unlinked from or moved off a record outside the scope.
  Exported type: `WriteRelationEnds`.
- It is not named `relationsScope` like `ReadScope`'s setting, so one scope
  object still serves both a read and a write, and a read's `relationsScope` is
  never sent with a write.
- The default is not sent, so a write that keeps it reaches an older server
  unchanged; `"any_end"` needs a server that knows the setting.
- A write scope whose `relationsScope` or `relations_scope` holds a write value
  (`"all_ends"` or `"any_end"`) makes the write throw instead of running as
  `"all_ends"`.
- The `SkippedOutOfScope` docs say a skipped `"update"` can be to a link's own
  fields, and then `object_type_name` holds the relation type.

## 4.1.2

### Changed

- Docs: the `RelationCreatePayload`, `RelationUpdatePayload` and
  `RelationDeletePayload` doc comments and the README say how `key` names one of
  several links between the same records on a relation with a key that names its
  own fields, and that a `create` of a key such a link already holds is refused.

## 4.1.1

Docs: a relation's own fields are set by text writes too.

### Changed

- The README's "Fields on a relation" says text writes set a relation's own
  fields too, and that such a field may be `required`; `AddRelation.fields`
  no longer says none may be `required`.
- It also says that from text a link's number field takes only a number the
  text writes in digits, so a number with a percent, per mille or per ten
  thousand sign, a scale word, spaced digit groups, words, or a value a
  description computes goes in a relation mutation; and that a declared default
  does not give a new link a required field's value. The error-handling section
  scopes taking a default to an object's field.

## 4.1.0

Every key field required: the notes a schema change gets, and the schema refused
for an object it adds with no key.

### Added

- `SchemaRejectedError`, a subclass of `XmemoryAPIError`, thrown by
  `createInstance`, `updateInstanceSchema` and `dryRunMigration` when the server
  refuses the schema and names the problem; `schemaCode` holds the server's code,
  as `SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY` for an object it adds with no primary key,
  or a key it empties. It keeps `XmemoryAPIError`'s `name`.
- `onSchemaNotice` on those three calls, and `schema_notices` on the results of
  `updateInstanceSchema` and `dryRunMigration`: the notes the server attached to
  the schema, as sent, as `KEY_FIELDS_MADE_REQUIRED` when a key field the schema
  left optional is stored as required. Without `onSchemaNotice` a note is a Node
  process warning of type `XmemorySchemaNotice`. The server's note that JSON
  Schema input is deprecated is kept in `schema_notices`, and neither handed on
  nor emitted where the call has already emitted a `DeprecationWarning`; where
  it could not, as without `process.emitWarning`, it is handed on like any
  other.

## 4.0.0

The instance API no longer has an extract-only call. **Breaking:** `inst.extract`
is removed.

### Removed

- `inst.extract`, with its options type `ExtractOptions` and its result type
  `ExtractResult`. A text write extracts and stores in one call. To check a
  schema, run the XMD validator (`xmemcli xmd validate <schema-file>`); the
  API's errors name what it does not accept.

### Changed

- `describe()` leaves out the extract tool a server may still list, so
  `asText()`, `asAnthropicTools()` and `asOpenaiTools()` offer only calls this
  SDK has.

## 3.29.0

The values a write could not store as given name one more reason.

### Added

- `UnstoredFieldValue.reason` types `"not_an_allowed_value"`: a value given for
  a field with allowed values that names none of them, which the write does not
  store, so the field keeps what it held. A value that names one of them in
  another case, accents or surrounding spaces is stored as that value and is not
  listed. A rename the write left out because its new key names none of the
  allowed values is listed under the record's current key. The README says so,
  and notes that a structured write giving such a value fails with a 400 naming
  the allowed values.

## 3.28.0

The SDK no longer sends an extraction mode.

### Changed

- `write`, `writeAsync` and `extract` never send `extraction_logic`, whether
  or not you pass `extractionLogic`. The server runs one extraction pipeline
  for every write and extract, so the mode has no effect there, and a request
  that sent `"fast"` came back with a warning. A self-hosted server from before
  that change runs its own default for a write that sends no mode.

### Deprecated

- `extractionLogic` in `WriteOptions` and `ExtractOptions`, and the
  `ExtractionLogic` type, are marked deprecated, so editors show them struck
  through. Their types are unchanged: every call that type-checked against
  3.27.0 still does, and passing `extractionLogic` is accepted and ignored.

## 3.27.0

The write options mark an option kept for the server's own use as deprecated.

### Deprecated

- `WriteOptions`, which `write` and `writeAsync` take, marks an option kept for
  the server's own use as deprecated, so editors show it struck through. Its
  type is unchanged: every call that type-checked against 3.26.0 still does,
  and every write sends the request body it sent before.

## 3.26.0

Schema text sent as XMD when it is XMD, and typed write refusals.

### Added

- `WriteRejectedError`, a subclass of `XmemoryAPIError`, thrown by `write` and
  `writeAsync` when the server answers with `VALIDATION_ERROR`. Its `rejection` holds the server's structured details of
  the refused write when the response carries them, as a plain object, and is
  `undefined` otherwise. It keeps `XmemoryAPIError`'s `name`.
- `warnings` on `WriteResult`, `AsyncWriteResult` and `WriteStatusResult`: the
  notes the server attached to the write, empty when it sent none.
- `WriteStatusResult.error`, a `WriteError`: a failed write's `code` and
  `message`, and in `rejection` the server's details when it sends them.
  `null` while the write has not failed, and on a failed write the server
  stored no code for; `error_detail` is unchanged.

### Changed

- An XMD schema written as JSON (a JSON object whose every top-level key is
  one an XMD schema has: `xmd_version`, `title`, `description`, `objects`,
  `relations`, with an `xmd_version` key, with `objects` whose values are
  objects, at least one of them with `fields`, or with both `objects` and
  `relations` given as objects, empty ones included, every value of `objects` an
  object) passed as `SchemaType.JSON` is sent as
  XMD by `createInstance`, `updateInstanceSchema` and `dryRunMigration`, as the
  object it is, its text written into the request as it is, so every value
  reaches the schema as JSON gave it, each number by its own token. One whose
  names or strings hold an unpaired UTF-16 surrogate is refused with an error
  before any request, since xmemory cannot take one; a pair written half
  escaped and half as the character reaches the server as that character.
  `updateInstanceSchema` and `dryRunMigration` refuse an XMD schema written as
  JSON with no object type with an error before any request, since an
  instance's schema needs one.
  Text passed as `SchemaType.YML` is sent as YML text, as before.
- `WriteResult.warnings`, `AsyncWriteResult.warnings`, `WriteStatusResult.error`
  and `WriteStatusResult.warnings` are optional in the types, and `write`,
  `writeAsync` and `writeStatus` keep their signatures, so values and subclasses
  typed against earlier versions still compile; the three always set them, a
  request adapter of the caller's own included.
- A failed `writeStatus`'s `error` keeps every field the server sent, such as a
  quota failure's `details.kind` and `resource_id`, beside its `rejection`.
- `write`, `writeAsync` and `extract` send `extraction_logic` only when you pass
  `extractionLogic`, where they sent `"fast"` by default before.

### Deprecated

- JSON Schema input: any other text passed as `SchemaType.JSON` is still sent as
  JSON Schema, and the call emits a `DeprecationWarning` in Node. Send an XMD
  schema (`SchemaType.YML`) instead.

## 3.25.1

Wording only. No change to the library's code or types.

### Changed

- The README says `agent_installation_instructions` is free text from anyone
  with edit permission on the instance, not xmemory's own setup directions:
  review it before pasting the setup prompt into an agent, and say where it
  came from wherever you show it. `InstanceInfo`'s comment says the same.
- The changelog and tests are reworded.

## 3.25.0

Agent installation instructions, and the values a write could not store as given.

### Added

- `UnstoredFieldValue` and `WriteChanges.unstored_field_values`: each value a
  write could not store as given in its field, with the record, the field, a
  `reason` (`"not_a_number"`, `"truncated"`, `"not_a_boolean"`, or a newer
  reason as a plain string), the value `given` and the value `stored`. Omitted
  when there is none. On `write` and on a completed `writeStatus`.
- `InstanceInfo.agent_installation_instructions` and
  `agent_installation_instructions_epoch`: guidance the instance's editors add
  to the setup prompt a person pastes into an agent, and which edit of it the
  response describes.
- `agentInstallationInstructions` and `expectedInstallationInstructionsEpoch`
  on `updateInstanceMetadata` and `patchInstanceMetadata`. Each is sent only
  when named; `null` clears it.
- `expectedOwnerInstructionsEpoch` on `patchInstanceMetadata`: a partial
  update of the standing instructions can now be guarded against a concurrent
  edit, as `updateInstanceMetadata` always could.

### Changed

- The docs no longer say a partial update can't carry the instructions' epoch
  guard: the API accepts it there, and `patchInstanceMetadata` now sends it.

## 3.24.0

Types naming a record of a type without a primary key in structured writes.

### Added

- `match` and `allow_bulk` on an object `update` and `delete`
  (`ObjectUpdatePayload`, `ObjectDeletePayload`), and `match` on
  `RelationEndpoint`: for a type declared with `primary_key: []`, `match` names
  the record by field values it holds, compared as keys are, with an empty
  `key`. It must single out one record unless `allow_bulk: true`, which acts on
  every record it matches, up to 100 records per request.
- `write` and `writeAsync` refuse, when they build the request and before
  sending it, a record named by both a `key` and a `match` that hold values (an
  update, a delete or a relation endpoint), and `allow_bulk` without `match`. A
  value left `undefined` does not count, since the request leaves it out. The
  check runs then, not at compile time: the new keys are optional and `key`
  stays required, so code written for 3.23.0 compiles as before. A structured
  mutation that is not an object is refused with a clear message.

### Changed

- The README shows an update and a delete by `match`, and says how a record of
  such a type is created: an empty `key` and at least one non-null value.
  `ObjectCreatePayload`'s doc says the same.

## 3.23.0

Types a field's format and the labels on fields and objects in migration plans.

### Added

- `FieldSpec.format` and `field_kind`, `AddField.format` and `field_kind`,
  `ChangeField.new_format`, `clear_format` and `new_field_kind`,
  `AddObject.interval` and `ChangeObject.new_interval`, with the `FieldFormat`
  and `FieldKind` types: the keys a migration plan the server returns may carry
  for a field's declared format and for the labels on fields and objects. Plans
  already carried them through at runtime; the types now name them.

### Changed

- The README gains "Labels": what the labels on fields and objects are, hints
  xmemory sets, kept when you state one that fits, with a link to the XMD guide
  for what each value means.

## 3.22.0

Types a relation's own fields in migration plans.

### Added

- `AddRelation.fields?: FieldSpec[]` — the relation's own fields: values that
  belong to one link, such as a person's title at a company. A plan the server
  returns already carried them through at runtime; the type now names them, so
  an `add_relation` op can state them and a caller can read them.

### Changed

- The README gains "Fields on a relation": how a relation declares them, what
  such a field may not be, and that they are set when the relation is added.
  The structured write example sets one with a relation `create`, and changes
  it with an `update` in a later write. `FieldSpec`'s doc says it describes a
  relation's field too.
- The structured mutation docs (`RelationEndpoint`, `ObjectCreatePayload`,
  `ObjectUpdatePayload`, `ObjectDeletePayload`, `RelationUpdatePayload`,
  `RelationDeletePayload`) name an object by its primary-key fields and a link
  by its endpoints.

## 3.21.2

Documentation-only release: the write docs describe merges and drop mode as
they apply to every text write. No API or behavior change.

### Changed

- The README, the `write` docs and `WriteScopeMode` describe merges and drop
  mode for every text write.

## 3.21.1

Documentation-only release: names the permission related types need as the
server now calls it, and points the Mastra example at the public MCP endpoint.
No API or behavior change.

### Changed

- The permission a read with `includeRelatedTypes: "types"` needs is named
  `instance.get`, as the server now calls it (it was `instance.get_own`), in the
  README and in the `ReadOptions` and `RelatedTypesMode` docs.

- The README's Mastra example connects to the public MCP endpoint,
  `https://mcp.xmemory.ai`.

## 3.21.0

Types the records a delete leaves without a link.

### Added

- `OrphanedRecord`, exported, and `WriteChanges.orphaned_records`: one entry per
  stored record and relation a delete in the write left with no link of, with
  `object_type_name`, `identity` and `relation`. Advisory: delete or
  relink such a record if it no longer belongs. Past 100 entries of one type and
  relation, the rest arrive as one entry marked `folded`, with an empty
  `identity` and their `count`. Omitted when there is none, and by a server that
  predates the report; a missing key proves nothing when `relationship_outcomes`
  reports the write's summary unavailable.
- `WriteChanges.deleted` says that a record delete's links are listed under
  `deleted.relations`, folded the same way past 100 of one relation, and the
  README gains "Records a delete left without a link".

## 3.20.0

Types what a field merge reports on a write.

### Added

- `FieldMergeContradiction`, exported, and `WriteChanges.merge_contradictions`:
  one entry per contradiction a text field's merge reported for a field the write
  changed, with `object_type_name`, `identity`, `field`, `stored`, `new` and
  `kept` (`"stored"` or `"new"`, widened with `(string & {})`). Advisory: the
  write landed either way. Omitted when there is none, and by a server that
  predates field merges; an absent key does not prove the texts agreed.
- The README gains "Mergeable text fields": a `str` field may declare a `merge`
  (`rules` and a required `max_length`), so a later text write merges its value
  into the stored text instead of replacing it.

## 3.19.0

Enhances an instance's schema on the instance's own route.

### Added

- `admin.enhanceInstanceSchema(instanceId, schemaDescription, currentYmlSchema)`
  — evolves an instance's schema and returns the new schema and a migration
  plan, like `enhanceSchema`, but on the model the instance is configured to
  use. It calls `POST /instances/{instanceId}/schema/enhance`, with the same
  body, result and `instance.generate_schema` permission as `enhanceSchema`.
  `enhanceSchema(clusterId, …)` stays for a schema not tied to an instance, on
  the cluster's model. The README's direct migration flow and
  `examples/directRename.ts` now use the instance's route.

## 3.17.0

Tells a read the server could not answer as asked apart from one that matched
nothing.

### Added

- `ReadResult.notice` and `TaggedReaderResult.notice` — set when the server
  could not run a query that answers the question as asked, so the empty result
  beside it does not mean nothing is stored; rephrase the question instead of
  treating the data as absent. On a composite read the top level carries it when
  any sub-query was affected, and that sub-query carries it too. Always an own
  property: `null` on every other read, and on a response from a server that
  predates it.

## 3.16.1

Documentation-only release: describes the order in which writes are applied. No
API or behavior change.

### Changed

- The README gains a "Write ordering" section, and the `write` / `writeAsync`
  docs say the same: every write to an instance — `write` and `writeAsync`,
  text and `WriteMutation[]` — joins one queue. Queued writes are processed in
  parallel but applied one at a time, in the order they were queued, so a sync
  `write` never jumps ahead of an async write queued before it. The order is
  the order the server receives the writes.

## 3.16.0

Types the flag that marks a folded entry of a drop-mode write's skip report.

### Added

- `SkippedOutOfScope.folded` — the server lists at most 100 entries in
  `changes.skipped_out_of_scope`. Past that, entries are kept as they are while
  there is room, those that name a record first, and the rest arrive folded: one
  entry per `operation` and `object_type_name`, marked `folded: true`, with an
  empty `identity`, no `fields` and the summed `count`. When even those would be
  more than 100, none is kept as it was, and the last folded entries are folded
  once more per `operation`, with an empty `object_type_name` too. Summing
  `count` per operation still gives the true totals. Optional: an entry without
  the flag is not folded, and a server that predates the cap never sends it. The
  entries already reached callers untouched; reading `.folded` no longer needs a
  cast.

### Changed

- The README's drop-mode section and the `SkippedOutOfScope` docs describe the
  cap and folded entries.

## 3.15.0

Types the flag that says which suggestions can be applied together, and keeps
the structured code on every schema-evolution error.

### Added

- `ProposalItem.apply_blocked` — the review endpoint marks each proposal item
  that cannot be applied as proposed, for example a field that another item in
  the same proposal already adds as part of a new object. Accepting such an
  item fails the whole apply, and `rationale` says why; the items not flagged
  apply together. Optional: a server that predates the flag sends no key; treat
  that as not flagged.

### Changed

- The README's suggestion-engine flow and `examples/suggestionEngineFlow.ts`
  leave blocked items out of the bulk accept.

### Fixed

- A schema-evolution error that arrives on a 2xx response now throws with its
  `code` and `details`. A long-running review, decide or apply call answers 200
  before it finishes, so its error payload can follow a 200; it threw "Expected
  one item …, got none" with no `code`, which a caller retrying on
  `stale_proposal_version` could not match.
- An `errors` envelope on a 2xx response now carries its `details` and
  `retryAfter` on the thrown error, as a non-2xx response already did.

### Notes

The flag is re-derived on every review, so read it from the latest
`reviewSuggestions()` rather than caching it across reviews.

## 3.14.0

A scoped write can now drop what falls outside the scope instead of failing over
it. Until now a scope was all-or-nothing: one sentence about a record you did
not name cost you the whole write, which made a scope hard to point at free text
a person actually wrote. Pass `mode: "drop"` and the write applies the plan it
would have run unscoped, minus every out-of-scope change and every change that
depended on one, and tells you what it left out.

That report is the second half of the feature, so this release types it. A
dropped write succeeds, so nothing throws and nothing in the result said what
was skipped; `changes.skipped_out_of_scope` now does, on the sync result and on
a completed `writeStatus` alike — the async path had no typed view of it at all.

### Added

- `mode` on `WriteScope` (`WriteScopeMode`, `"reject"` | `"drop"`). It is sent
  as `mode` only when it changes something: unset and `"reject"` both put no
  `mode` on the wire, so the request stays byte-identical for a server that
  predates the field.
- `WriteChanges` and `SkippedOutOfScope`, exported. Each skipped entry names the
  `operation`, the `object_type_name` (the relation type for `link` / `unlink`),
  an `identity` rendered `field='value'`, the `fields` it would have written,
  and the `count` of records it stands for. `operation` is widened with
  `(string & {})` like the other server-supplied values here, so one added after
  this release stays typed.
- `changes` on `WriteStatusResult`, the same `WriteChanges` the sync write
  returns. Optional: a queued, in-progress, failed or unknown write carries none.

### Changed

- `WriteResult.changes` is `WriteChanges` rather than `unknown`. Only
  `skipped_out_of_scope` is modelled — `created` / `updated` / `deleted` stay
  `unknown`, as they have always been, so nothing that reads them changes.

### Notes

`identity` is empty unless the scope itself named that record. The server
identifies a skipped record only when the caller already knew of it, so an empty
string means "some other record of this type", not "a record with no key". The
list is omitted when nothing was skipped, so treat `undefined` and `[]` alike.

Two `"drop"`-only rules come from the server. It creates a record whose primary
key the scope names even if that record is not stored yet — which is what makes
"create or update exactly this record" expressible, where `"reject"` requires
every scoped record to exist already — and it never creates a record of a type
that declares no user-defined primary key, because a scope cannot name one.

## 3.13.0

A read can stay out of the suggestion engine. Pass `skipSuggestionCapture: true`
and the server skips the post-read completeness judge: the read proposes no
schema change and costs no judge model call, and the answer is unchanged. Use it
for programmatic reads whose question does not reflect what a person wants from
the memory. Left unset, nothing is sent and the read is judged as before.

### Added

- `skipSuggestionCapture` on `ReadOptions`, sent as `skip_suggestion_capture`
  only when `true`.

## 3.12.0

A read can follow the relations further than the touched types' own edges. Pass
`relatedTypesDepth: 2` (or 3) alongside `includeRelatedTypes: "types"` and every
entry under `related_types.objects` carries its `distance` from the touched
types and, between the touched types and the last level, its own `related`
edges; the payload echoes the depth asked for as `depth` and counts what the
server's budgets kept out of the catalog on `omitted_objects`. Left unset,
nothing is sent and the server serves one level in the shape it always had.
Requires a server that accepts the field.

### Added

- `relatedTypesDepth` on `ReadOptions`, sent as `related_types_depth` only when
  set.
- `RelatedTypesObjectType.distance`, `.related` and `.omitted_related`;
  `RelatedTypes.depth` and `.omitted_objects` — all optional, absent on a
  one-level read.

## 3.11.0

The `related_types` catalog of object types is now `objects` (was `types`), so
the two catalogs read as a pair, `objects` and `relations`. `RelatedTypes.objects`
replaces `RelatedTypes.types`; nothing else changes. Requires a server that
serves the renamed key.

## 3.10.0

A read can now say what else the memory could answer about. Pass
`includeRelatedTypes: "types"` and the result carries `related_types`: the
object types the read touched, each with the fields it did not return and the
object types a declared relation links it to, plus a catalog that describes
every named type and relation once. It is derived from the instance schema and
the statements the read executed, so it costs no extra rows and no model call,
and an agent can phrase a deliberate follow-up read instead of guessing.

### Added

- `ReadOptions.includeRelatedTypes` (`"none"` | `"types"`), sent as
  `include_related_types` only when set, and `ReadResult.related_types`, `null`
  unless the read asked for it. The `RelatedTypes` shape and its parts —
  `RelatedTypesTouched`, `RelatedTypesLink`, `RelatedTypesObjectType`,
  `RelatedTypesRelation`, `RelationCardinality` — are exported.
- `403 FORBIDDEN` joins the error table: the option needs the `instance.get_own`
  permission on the API key, the same one the schema endpoints need, and the
  server names it in the message.

### Notes

The server caps the payload and says so: `truncated`, `omitted_touched` and each
touched type's `omitted_related` count what was dropped. A server that predates
the option ignores nothing — it rejects the unknown body field — so only send
`includeRelatedTypes` to a server that carries it.

## 3.9.1

Documents what a read answers with, now that the API says it the same way for a
single question and a composite one. A read gives one of four answers, and in
the `"raw-tables"` and `"xresponse"` modes the value of `reader_result` says
which: rows; the empty result, exactly `{ columns: [], rows: [] }` or
`{ objects: [], relations: [] }`, when the query executed and matched nothing;
`null` when the schema provably cannot represent the concept; and no result at
all when every sub-query's SQL failed — that read throws `XmemoryAPIError` with
`status` 422 and `code` `"INVALID_INPUT"` instead of arriving as an empty table
or a server error. The same values appear per sub-query in `reader_results`,
where a failed sub-query carries the empty result with `error` set, so read
`error` first.

### Changed

- `ReadResult.reader_result` and `TaggedReaderResult` say which of the four
  answers each value is, and the README's *What comes back* section says what
  to do with each. `422 INVALID_INPUT` joins the error table.

### Notes

No behavior change in the client: every one of these values already passed
through untouched, and this release pins that with tests. Against a server
without the API change, a read that matched nothing came back as `null` at the
top level and as a column-bearing empty table under `reader_results`; the
shapes above are what a server carrying it sends.

## 3.9.0

Identifies this client to the API, so traffic from it is no longer indistinguishable
from any other program calling the same endpoints.

### Added

- Every outbound request now sends an `X-Xmemory-Client` header naming the package and
  its release, followed by the host — on macOS under Node 24.5.0 this release sends
  `xmemory-node/3.9.0 (node v24.5.0; darwin)`. The parenthetical reports
  `process.version` and `process.platform`, and says `unknown` for either one a host
  leaves out, or reports as something this header should not carry. Every request
  is covered, including the health check `XmemoryClient.create()` runs before it hands
  back a client — the first request an application makes.
- Adding the header leaves every other header on the request untouched,
  `Authorization` and `User-Agent` among them. The one exception is the identity header
  itself: a pre-existing `X-Xmemory-Client`, in whatever capitalisation, is replaced rather
  than joined, so exactly one goes out.

### Notes

The identity travels in a dedicated header rather than in `User-Agent`. That field
belongs to the runtime, and in a browser `fetch` treats it as forbidden and drops it
silently, so it could never carry this reliably. Nothing else on the wire claims
`X-Xmemory-Client`.

Two different things can go wrong with a custom header, and they are worth keeping
apart:

- **A proxy that strips unknown `X-` headers** mis-buckets the call. The request still
  goes through and still carries the runtime's own `User-Agent`, so it is counted as a
  generic caller rather than as this SDK.
- **A browser preflights the call.** Browsers are not a supported target for this package
  and this release does not change that: it authenticates with a bearer API key, which a
  browser cannot hold safely, and the hosted API serves no CORS to browser origins, so a
  browser could not reach it before this release either. Nothing supported regresses here,
  which is why this is a minor release. If you run this SDK behind a gateway of your own
  that does serve CORS, note that `X-Xmemory-Client` is not a CORS-safelisted request
  header: it makes the request preflighted, and the gateway must name it in
  `Access-Control-Allow-Headers` or the actual request is never sent.

## 3.8.3

Request URLs are composed from the configured base rather than concatenated with
it. A base carrying a query string sent the API path into that query — a read
against `https://host?tenant=acme` requested `/` — and request parameters appended a
second `?`. A base path prefix, as a gateway deployment uses, keeps working.

### Fixed

- `url` may carry a path prefix and a query string. Both survive: the API path is
  appended to the prefix, and request parameters join the existing query.

## 3.8.2

The response envelope is read as own properties too. 3.8.1 fixed the fields inside
a result; the wrapper around them — `items`, `ids`, `errors` — was still read
through the prototype chain, so a polluted prototype could supply an `items` array
and an empty `200 {}` came back as a genuine result.

### Fixed

- `items`, `ids` and `errors` are read as own properties and required to be arrays.
  A response that carries none of them is an error, as it was before.

## 3.8.1

Response normalization no longer trusts inherited properties. A decoded response is
a plain object, so a field the server omitted is answered by `Object.prototype`, and
normalizing with `result.field ?? default` wrote that inherited value back as an own
property — where nothing downstream could tell it apart from something the server
sent. With a polluted prototype, a read could return fabricated sub-answers.

### Fixed

- `reader_results`, `trace_id` and `console_url` are read as own properties and
  type-checked before they are normalized. A server that omits them still gets the
  documented defaults (`[]`, `null`, `null`).

## 3.8.0

Adds a CommonJS build alongside the ESM one. The package was ESM-only with no
`exports` map, so a CommonJS consumer had no `require` condition to resolve:
under `moduleResolution: node16` a value import failed with TS1479 and a type
import in a `.d.ts` with TS1541. Only runtime worked, and only because Node
22.12 and later can `require()` an ES module.

### Added

- A CommonJS build at `dist/cjs` next to the ESM build at `dist/esm`, selected
  by an `exports` map: `import` resolves to ESM, `require` to CommonJS. Each
  ships its own declarations.

### Changed

- `main`, `module` and `types` point into the new directories. The import path
  and the API are unchanged.

## 3.7.0

Adds scoped writes. A write was previously all-or-nothing about what it could
touch: the extractor saw only the text, and whatever it produced was reconciled
against the whole instance — so a note about someone the instance already knows
could just as easily land as a second, near-identical record. A scope names the
records the write is about, which both tells the extractor what to fold the new
information into and confines the result to those records.

### Added

- `scope` on `WriteOptions`, so `write` and `writeAsync` can take a `WriteScope`
  of concrete existing objects. Their current values are shown to the extractor
  so the write updates them instead of creating duplicates, and the write is
  then confined to the scope: it may only modify or delete the scoped objects
  and create new objects and relations anchored to them. Anything else fails the
  write. The confinement is checked against the resulting plan rather than
  requested of the extractor, so it holds however the extraction turned out.
- `WriteScope`. It carries only `objects` — unlike `ReadScope` there is no
  relation policy, because the relations among the scoped objects always
  accompany the hint.
### Notes

A scope names its objects by user-defined primary key, so only types that
declare one can be scoped. That is deliberate: it keeps a scope expressed in the
same identity the rest of your schema uses, rather than in server-generated ids.

Scope applies to text writes only, and the type system says so: the
`WriteMutation[]` overload takes `RequestOptions`, so passing a scope alongside
structured mutations does not compile. Everything else stays a server-side
decision and surfaces as an `XmemoryAPIError` — including the extraction logic a
scope may be used with and the cap on how many objects one scope may name, both
of which are deployment configuration this client should not be second-guessing
or silently working around.

One thing worth knowing before granting it: a scoped write additionally requires
**read** permission on the instance. The scoped records' current field values
ride the extraction prompt, so a scope is not merely a restriction — it is also
a read of those rows, and a write-only caller is refused it.

## 3.6.0

Surfaces the console link the API has always sent with every data operation and this
client dropped.

### Added

- `console_url` on `ReadResult`, `WriteResult`, `AsyncWriteResult`, `WriteStatusResult`
  and `ExtractResult` — the deep link to that operation's trace in the xmemory console.
  `AsyncWriteResult` gains `trace_id` in the same pass: the fire-and-forget path this
  client recommends for writes was the one with no way to point at what it did.

### Notes

The link is per operation, not per record, and it is `null` when the server has no
console configured. The wire omits the field entirely in that case, so each method
normalizes the absence — a caller comparing against `null` would otherwise be reading
`undefined` on exactly the deployments that have no link.

Why it matters beyond convenience: the one instruction xmemory ships about how an agent
should talk about recalled data asks it to name the record an answer rests on and link
the read that produced it. Through this client that was not followable without
rebuilding the URL from a trace id and a hostname the library never disclosed.

## 3.5.0

Adds the connect instructions for an instance — how to reach the same memory from
another agent surface — which the API, the MCP tools and `xmemcli instance setup`
already served and the SDKs did not.

### Added

- `admin.getSetupInstructions(instanceId)` and `instance.setupInstructions()`. On both
  because the MCP instance connection serves the same tool, so a caller holding an
  instance handle should not have to reach through `admin`.
- `format: SetupFormat.PROJECT` additionally returns the files a customer commits so a
  whole team gets an instance without each person running the steps by hand. Read
  `format` on the result: a server older than that parameter ignores it and still
  answers 200, so asking is not the same as receiving.
- New exports: `AgentSetupResult`, `AgentSetupSurface`, `AgentSetupStep`, `ProjectSetup`,
  `ProjectFragment`, `SetupFormat`, `StepKind`, `FragmentMerge`, and their value types.

### Notes

Nothing returned carries a credential: the steps tell a reader to sign in themselves,
out of band, so an instance id remains an identifier rather than a key.

Advisory values tolerate what this release has not heard of: `AgentSetupSurface.surface`
is a plain `string`, and `AgentSetupStep.kind`, `ProjectFragment.merge` and `format` are
widened so a value added to the server later is still typed. A `kind` you do not
recognise is not executable.

An omitted `format` stays `undefined` rather than defaulting to `AGENT`: that is the
signal a server predates the project rendering. This differs deliberately from the Python
client, which applies the default in its model — there is no runtime normalization point
here, and inventing one would report a format the server never claimed.

## 3.4.0

Surfaces the agent-facing instance metadata the API already returns: what a
memory is *for*, the standing preference set for how agents should use it, and
the advisory hints that seed a connect flow.

Nothing here is required. Older versions keep working against the same server —
they simply do not see these fields.

### Added

- `DescribeResult.purpose`, `.ownerInstructions` and `.usageBrief` (and the
  matching snake_case fields on `RawDescribeResult`). `asText()` now includes
  the first two — the purpose under the instance line, the standing preference
  above the schema summary so a long schema cannot bury it. Each is labelled with
  where it came from rather than as this library's own words, because anyone
  holding edit permission on an instance can set either one, so a label naming an
  author would claim something no response can verify. `usageBrief` is exposed as
  a property but deliberately left out of `asText()`, because it restates the
  schema summary already in there.
- Agent metadata on `InstanceInfo`: `agent_surfaces`,
  `agent_default_binding_tier`, `agent_engagement_hints`,
  `agent_owner_instructions` and `agent_owner_instructions_epoch`. Typed as
  plain strings rather than narrow unions so a value added to the server after
  this release is read rather than making the instance unreadable.
- `admin.patchInstanceMetadata(instanceId, options)` — `PATCH /instances/{id}`.
  Every option is independent: omit one and the stored value is untouched, pass
  `null` to clear it. This is the only call that accepts `agentSurfaces`,
  `agentDefaultBindingTier` and `agentEngagementHints`.
- `AgentSurface` and `BindingTier` constants (with `AgentSurfaceValue` /
  `BindingTierValue` types) for the accepted hint values. Plain strings are
  accepted wherever a constant is, so a newer server can be driven without
  waiting for a release here.
- `admin.updateInstanceMetadata` gained an options object with
  `agentOwnerInstructions` and `expectedOwnerInstructionsEpoch`. Pass the epoch
  from the response you composed your edit from and a save that raced someone
  else's edit is refused rather than overwriting it.
- `UpdateInstanceMetadataOptions` and `PatchInstanceMetadataOptions` are
  exported.

## 3.3.0

Structured writes: `write` and `writeAsync` now also accept a
`WriteMutation[]` — an ordered list of deterministic, LLM-free
create/update/delete mutations of objects and relations — instead of free
text. Mutations are wire-shaped (`{ object_mutation: { object_type, create |
update | delete } }` / `{ relation_mutation: ... }`) and sent untransformed;
exactly one op per mutation is enforced at compile time, and a `null` value
inside a mutation's `values` clears that field. Text writes are unchanged on
the wire.

Requires a server with structured-writes support (`structured_mutations` on
`/write` and `/write_async`); older servers reject the new request field.

### Added

- `write(mutations, options?)` / `writeAsync(mutations, options?)` overloads
  (an empty mutations array throws).
- Exported mutation types: `WriteMutation`, `ObjectMutationBody`,
  `ObjectCreatePayload`, `ObjectUpdatePayload`, `ObjectDeletePayload`,
  `RelationMutationBody`, `RelationCreatePayload`, `RelationUpdatePayload`,
  `RelationDeletePayload`, `RelationEndpoint`.

## 3.2.2

Maintenance release.

## 3.2.1

Documentation-only release: removes `402 TRIAL_ENDED` from the documented error
contract. The server no longer emits it — trials were removed end-to-end — so
`402 Payment Required` now means `QUOTA_EXCEEDED` only. No API or behavior
change: `XmemoryAPIError.code` was always a passthrough of whatever the server
sent, so nothing in the client ever special-cased `TRIAL_ENDED`. Callers still
branch on `code`, not the bare status. (The 3.1.0 note below stands as a record
of the old contract.)

## 3.2.0

Surfaces per-sub-query answers from the reader's question decomposition. When
the server splits a composite query (several independent questions in one
`read`) into sub-queries, the response now carries one answer per sub-query
alongside the existing combined answer. Purely additive — existing callers that
only read `reader_result` are unaffected.

### Added

- `ReadResult.reader_results` — an array of `TaggedReaderResult`, one entry per
  sub-query the server decomposed the query into (so a single-intent query
  decomposes to one entry). `reader_result` stays the combined back-compat value
  (for `single-answer` mode, a labelled multi-part string). Always an array — a
  server without question decomposition (or with it disabled) omits the field on
  the wire and the client normalizes it to `[]`, so it is empty regardless of
  how many questions the query held.
- `TaggedReaderResult` — carries `sub_query` (the sub-question), `reader_result`
  (its answer, in the requested read mode), and `error` (a user-safe message set
  when that one sub-query could not be answered while the others still were;
  `null` otherwise). Exported from the package root.

## 3.1.1

Documentation-only release: rebrands the package name casing from `Xmemory` to
`xmemory` across the README and `AGENTS.md`. No API or behavior changes.

## 3.1.0

Surfaces the HTTP `Retry-After` response header and documents the new accounts
error contract. This release is purely additive — existing callers are
unaffected.

### Added

- `XmemoryAPIError.retryAfter` — the `Retry-After` response header, parsed into
  a number of seconds, when the server sent one (e.g. on `429 RATE_LIMITED`, or
  a resettable `402 QUOTA_EXCEEDED`). Both the delta-seconds and HTTP-date forms
  are accepted. Surfaced only; the client does **not** retry on its own.

### Changed (backwards-compatible)

- The structured-error extractor now passes `details` through for the
  `{"errors":[{"code","message","details"}]}` envelope too (previously only the
  schema-evolution error shape carried `details`). This makes `XmemoryAPIError.details`
  available for the accounts errors below.
- Documented the new accounts error contract in the README and on
  `XmemoryAPIError.code`/`.details`: **branch on `code`, not the bare HTTP
  status.** HTTP `402` is overloaded — `QUOTA_EXCEEDED` (plan/usage allowance
  exhausted; non-retryable; `details.kind` is
  `daily_quota_exceeded`|`monthly_quota_exceeded` with `retry_after_seconds`)
  vs `TRIAL_ENDED` (trial over / subscription lapsed; non-retryable). HTTP `429`
  `RATE_LIMITED` is the genuine, retryable velocity limit (honour `retryAfter`).

## 3.0.0

Replaces the legacy `cleaned_objects` echo on the write response with the new
`changes` summary. **Breaking:** `WriteResult.cleaned_objects` is removed.

### Added

- `WriteResult.changes` — the write response's summary of what the write did,
  grouped into `created` / `updated` / `deleted`.

### Removed

- `WriteResult.cleaned_objects` — superseded by `changes`. The server still
  returns the field to direct/SDK callers, but it is no longer typed or
  surfaced; read `changes` instead.
- `"regular"` from the `ExtractionLogic` type — the server no longer supports
  the regular extraction mode. `ExtractionLogic` is now `"fast" | "deep"`, and
  `extractionLogic` continues to default to `"fast"`.

## 2.3.1

### Added

- `DescribeResult.about` — the describe endpoint's first-party-positioning
  string is now parsed and exposed, and surfaced in `asText()`. Defaults to
  `""` when an older server omits it.

## 2.3.0

Adds **scoped reads**. This release is purely additive — existing methods are
unchanged and older callers keep working.

### Added — instance (`xm.instance(id)`)

- `read(query, options?)` now accepts an optional `scope` that restricts the
  read to a set of concrete objects. Each `ScopeObject` is identified by its
  `type` (PascalCase class name / snake_case table name) plus its user-defined
  primary `key`. `relationsScope` controls relation traversal —
  `"no_relations"` (default, objects only) or `"all_relations"` (also exposes
  the relations among the in-scope objects).

### Added — types (exported from `xmemory`)

- `ReadScope`, `ScopeObject`, and `RelationsScope`.

## 2.2.1

### Fixed

- `WriteQueueStatus` now includes the two-phase write-pipeline statuses
  `extracting`, `extracted`, and `applying`, which the server returns when the
  parallel-extraction pipeline is enabled. They are non-terminal (in-progress)
  states — keep polling until `completed` / `failed`.

## 2.2.0

Adds the **schema-evolution** surface. This release is purely additive —
existing methods are unchanged and older callers keep working.

### Added — admin (`xm.admin`)

- `enhanceSchema(clusterId, schemaDescription, currentYmlSchema, options?)` →
  `EnhanceSchemaResult`. Evolves an existing schema and returns an
  executor-ready `migration_plan`.
- `dryRunMigration(instanceId, schemaText, schemaType, options?)` → `DryRunResult`.
  Previews the planned DDL without applying it.
- `listMigrations(instanceId, options?)` → `ListMigrationsResult`.
- `getMigration(instanceId, migrationId, options?)` → `MigrationRecord`.

### Added — instance (`xm.instance(id)`)

- `reviewSuggestions(options?)` → `ReviewSuggestionsResult` (the rolling proposal).
- `decideSuggestions(proposalVersion, decisions, options?)` → `DecideSuggestionsResult`.
- `applyPendingDecisions(proposalVersion, options?)` → `ApplyPendingDecisionsResult`.

### Changed (backwards-compatible)

- `updateInstanceSchema(...)` accepts an options bag with `migrationPlan` and
  `confirmDestructive`. Calls without them keep the legacy additive-only
  behaviour. The returned `InstanceInfo` now also carries `migration_id`,
  `prior_version`, `new_version`, and `migration_warnings` when a migration ran.
- `XmemoryAPIError` gained `code` (structured error code, e.g.
  `stale_proposal_version`) and `details`. Existing `status` usage is unchanged.

### Added — types (exported from `xmemory`)

- Migration ops (discriminated union on `op_type`): `MigrationPlan`,
  `MigrationOp`, `FieldSpec`, `AddObject`, `RemoveObject`, `RenameObject`,
  `ChangeObject`, `AddField`, `RemoveField`, `RenameField`, `ChangeField`,
  `AddRelation`, `RemoveRelation`, `RenameRelation`, `ChangeRelation`, plus
  `FieldType`, `OnDelete`, `CastStrategy`, `DecisionKind`, `MigrationSource`.
- Results: `EnhanceSchemaResult`, `DryRunResult`, `PlanSummary`,
  `MigrationRecord`, `ListMigrationsResult`, `GetMigrationResult`,
  `ConsolidatedProposal`, `ProposalItem`, `ReviewSuggestionsResult`,
  `DecisionInput`, `RecordedDecision`, `DependencyWarning`,
  `DecideSuggestionsResult`, `ApplyPendingDecisionsResult`.
- Options: `UpdateInstanceSchemaOptions`, `DryRunMigrationOptions`,
  `ListMigrationsOptions`, `GetMigrationOptions`, `SuggestionRequestOptions`.

See `examples/suggestionEngineFlow.ts` and `examples/directRename.ts`, and the
[TypeScript guide](https://xmemory.ai/typescript/) /
[API reference](https://xmemory.ai/api/#schema-evolution).
