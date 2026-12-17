/**
 * Types, enums, and error classes for the xmemory API.
 */

import { RawJson, holdsLoneSurrogate, isRecord } from "./rawJson.js";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const SchemaType = { YML: 0, JSON: 1 } as const;
export type SchemaTypeValue = (typeof SchemaType)[keyof typeof SchemaType];

/**
 * @deprecated The server runs one extraction pipeline for every text write,
 * so there is no mode to choose; the SDK no longer sends it.
 */
export type ExtractionLogic = "fast" | "deep";
export type ReadMode = "single-answer" | "raw-tables" | "xresponse";

/**
 * What a read says about the schema around its answer. `"types"` adds
 * {@link ReadResult.related_types} to the result; `"none"` (the server default)
 * leaves it out. Asking for it needs the `instance.get` permission on the
 * API key, the same one the schema endpoints need, on top of `data.read`: a key
 * without it gets a 403 whose message names the permission, and the plain read
 * is unaffected.
 */
export type RelatedTypesMode = "none" | "types";

/**
 * Cardinality of a relation seen from the touched type's role, derived from the
 * relation's unique keys: `"one_to_many"` means one touched record links to many
 * neighbours and each neighbour to at most one touched record; `"many_to_one"`
 * is the reverse; `"unconstrained"` means the schema declares no uniqueness rule
 * for the relation.
 */
export type RelationCardinality = "one_to_one" | "one_to_many" | "many_to_one" | "many_to_many" | "unconstrained";

/**
 * One concrete object a scoped read or a scoped write may touch. Identify it by
 * `type` (PascalCase class name or snake_case table name) plus its user-defined
 * primary `key`, with one entry per primary-key field. Only objects of a type
 * that has a user-defined primary key can be scoped.
 */
export interface ScopeObject {
  type: string;
  key: Record<string, string | number | boolean>;
}

/** Which relations a scoped read may traverse. */
export type RelationsScope = "no_relations" | "all_relations";

/**
 * A read's scope: the concrete `objects` it may touch, plus relation policy.
 * `relationsScope` is `no_relations` (objects only) by default; `all_relations`
 * also exposes the relations among the in-scope `objects`.
 */
export interface ReadScope {
  objects: ScopeObject[];
  relationsScope?: RelationsScope;
}

/**
 * What a scoped write does with a change that falls outside its scope.
 *
 * `"reject"` — the server's default — is all-or-nothing: a plan that would
 * touch anything outside the scope fails the whole write, and nothing applies.
 *
 * `"drop"` applies the rest. The write runs the plan it would have run
 * unscoped, minus every out-of-scope change and every change that depended on
 * one, and reports what it left out as
 * {@link WriteChanges.skipped_out_of_scope}. It only ever removes changes: it
 * never adds one and never re-targets one at a scoped record, so `"drop"`
 * narrows a write rather than redirecting it.
 *
 * Two further differences from `"reject"`. A scoped record need not be stored
 * yet — `"drop"` may create a record whose primary key the scope names, which
 * is what makes "create or update exactly this record" expressible, while
 * `"reject"` requires every scoped record to exist already. And a type that
 * declares no user-defined primary key is never created under `"drop"`, since
 * a scope has no way to name such a record.
 */
export type WriteScopeMode = "reject" | "drop";

/**
 * A write's scope: the concrete `objects` the write is anchored to, and what to
 * do with a change that falls outside them. The write is confined to them — it
 * may only modify or delete the scoped objects and create new objects and
 * relations anchored to them. Extraction is unchanged by a scope: it runs on
 * the text alone, so the text still names the objects it means.
 *
 * Unlike `ReadScope`, the second field is not a relation policy: relation
 * changes follow the confinement rule, and there is nothing to choose. It is
 * the out-of-scope `mode`, which decides whether the write fails or reports
 * what it skipped.
 */
export interface WriteScope {
  objects: ScopeObject[];
  /**
   * `"reject"` by default. Left unset — or set to `"reject"` — nothing is sent,
   * so naming the default for the reader's sake still leaves the request
   * byte-identical for a server that predates the field. See
   * {@link WriteScopeMode}.
   */
  mode?: WriteScopeMode;
}

export type WriteQueueStatus =
  | "queued"
  | "processing"
  // Two-phase pipeline in-progress states (server returns these when the
  // parallel-extraction path is enabled). All non-terminal — keep polling.
  | "extracting"
  | "extracted"
  | "applying"
  | "completed"
  | "failed"
  | "not_found";

// ---------------------------------------------------------------------------
// Error classes
// ---------------------------------------------------------------------------

export class XmemoryAPIError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    /**
     * Structured error code when the server returned one. **Branch on this,
     * not on the bare HTTP `status`** — the same status can mean different
     * things. HTTP 402 carries `"QUOTA_EXCEEDED"` (plan/usage allowance
     * exhausted — non-retryable); HTTP 429 carries `"RATE_LIMITED"` (genuine
     * velocity limit — retryable with backoff, honour `retryAfter`). For the
     * schema-evolution endpoints this is the `error_type` discriminator
     * (e.g. `"stale_proposal_version"`, `"destructive_confirmation_required"`).
     * Pattern match on this instead of parsing the message.
     */
    public readonly code?: string,
    /**
     * Optional structured `details` payload attached to some errors. For
     * `"QUOTA_EXCEEDED"` this carries `kind`
     * (`"daily_quota_exceeded"` | `"monthly_quota_exceeded"`) and
     * `retry_after_seconds` (`number | null`).
     */
    public readonly details?: Record<string, unknown> | null,
    /**
     * The HTTP `Retry-After` response header, in seconds, when the server sent
     * one — e.g. on `429 RATE_LIMITED`, or a resettable `402 QUOTA_EXCEEDED`.
     * This is the transport-level header value; for quota errors the same hint
     * may also appear as `details.retry_after_seconds`. Surfaced for callers
     * that implement their own backoff — the client does not retry on its own.
     */
    public readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "XmemoryAPIError";
  }
}

/**
 * Thrown when the server answers a write (`write` or `writeAsync`) with
 * `VALIDATION_ERROR`. It is an {@link XmemoryAPIError}, so
 * `instanceof XmemoryAPIError` still holds, and keeps its `name`,
 * `"XmemoryAPIError"`, so code that tells this SDK's errors by name, as across
 * its CommonJS and ES module builds, still does. Tell it apart by
 * `instanceof WriteRejectedError`.
 */
export class WriteRejectedError extends XmemoryAPIError {
  constructor(
    message: string,
    status?: number,
    code?: string,
    details?: Record<string, unknown> | null,
    retryAfter?: number,
    /**
     * The server's structured details of the refused write when the response
     * carries them, as a plain object; `undefined` otherwise.
     */
    public readonly rejection?: Record<string, unknown>,
  ) {
    super(message, status, code, details, retryAfter);
  }
}

/**
 * The `schemaCode` of a schema refused because it adds an object with no primary key, or because the change would
 * empty one an object has: every object needs a `primary_key`.
 */
export const SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY = "xmd_object_primary_key_empty";

/**
 * Thrown when the server refuses a schema it was sent, in `createInstance`, `updateInstanceSchema` or
 * `dryRunMigration`, and names the problem. It is an {@link XmemoryAPIError}, so `instanceof XmemoryAPIError` still
 * holds, and keeps its `name`, `"XmemoryAPIError"`, as {@link WriteRejectedError} does. `schemaCode` is the server's
 * code for the problem, as {@link SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY} is for an object with no primary key; the
 * message says which part of the schema to fix.
 */
export class SchemaRejectedError extends XmemoryAPIError {
  constructor(
    message: string,
    status: number | undefined,
    code: string | undefined,
    details: Record<string, unknown> | null | undefined,
    retryAfter: number | undefined,
    /** The server's code for what is wrong with the schema. */
    public readonly schemaCode: string,
  ) {
    super(message, status, code, details, retryAfter);
  }
}

/**
 * The code of the note the server attaches to a schema change when a key field the schema left optional is or would
 * be stored as required (a dry run says what would be stored): every key field is required.
 */
export const KEY_FIELDS_MADE_REQUIRED = "KEY_FIELDS_MADE_REQUIRED";

/** A note the server attached to a schema change, as it sent it. */
export interface SchemaNotice {
  readonly code?: string;
  readonly message?: string;
  /** The part of the schema the note is about, when the server names one, as `objects.Ticket.primary_key`. */
  readonly field?: string | null;
}

export class XmemoryHealthCheckError extends XmemoryAPIError {
  constructor(message: string, status?: number) {
    super(message, status);
    this.name = "XmemoryHealthCheckError";
  }
}

// ---------------------------------------------------------------------------
// Public response interfaces
// ---------------------------------------------------------------------------

export interface ClusterInfo {
  readonly id: string;
  readonly org_id: string;
  readonly name: string;
  readonly description: string | null;
}

export interface InstanceInfo {
  readonly id: string;
  readonly cluster_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly data_schema: Record<string, unknown> | null;
  // Agent-integration metadata. `null` means "not set" throughout — never "off".
  //
  // The first three are advisory hints that seed what a connect flow proposes.
  // They are typed as plain strings rather than `AgentSurface` / `BindingTier`
  // on purpose: the server tolerates a stored value this release has never heard
  // of, and a narrow union here would make such an instance unreadable.
  readonly agent_surfaces?: string[] | null;
  readonly agent_default_binding_tier?: string | null;
  readonly agent_engagement_hints?: string[] | null;
  // Authoritative rather than advisory: it outranks generated text and is meant
  // to be rendered verbatim wherever it is shown. Not a verified claim about
  // authorship — "owner" is the wire field's name, and anyone holding edit
  // permission on the instance can set it, including an agent asked to.
  readonly agent_owner_instructions?: string | null;
  // Which edit of the instructions above this response describes. Pass it back as
  // `expectedOwnerInstructionsEpoch` when saving an edit composed from it, and a
  // save that raced someone else's is refused instead of silently overwriting.
  readonly agent_owner_instructions_epoch?: number;
  // Guidance the instance's editors add to the setup prompt a person pastes into
  // an agent: the prompt is xmemory's own setup text, followed by this when it is
  // set. Free text from anyone with edit permission, not xmemory's own directions:
  // review it before pasting, and label where it came from wherever you show it.
  // Setup-time guidance, separate from the standing instructions above.
  // Absent from a server that predates it.
  readonly agent_installation_instructions?: string | null;
  // Which edit of the installation instructions this response describes. Pass it
  // back as `expectedInstallationInstructionsEpoch`, as for the field above.
  readonly agent_installation_instructions_epoch?: number;
  // Schema-evolution fields — present only on `updateInstanceSchema` responses
  // when the call ran a (non-no-op) migration.
  readonly migration_id?: string | null;
  readonly prior_version?: number | null;
  readonly new_version?: number | null;
  readonly migration_warnings?: string[] | null;
  // The notes the server attached to the schema `updateInstanceSchema` sent, as it sent them, as
  // `KEY_FIELDS_MADE_REQUIRED`; empty when it sent none. Absent from other calls' instance info.
  readonly schema_notices?: SchemaNotice[];
}

/**
 * An agent surface an instance is expected to be used from.
 *
 * Advisory: it seeds what a connect flow leads with, and grants nothing. Offered
 * for writing the hint; reads stay plain strings so a surface added to the server
 * after this release is returned rather than rejected.
 */
export const AgentSurface = {
  CLAUDE_CODE: "claude_code",
  CODEX: "codex",
  CLAUDE_DESKTOP: "claude_desktop",
  CHATGPT: "chatgpt",
} as const;

export type AgentSurfaceValue = (typeof AgentSurface)[keyof typeof AgentSurface];

/**
 * How prominently a bound instance should participate in an agent session.
 *
 * `AUTOLOAD` proposes injecting the instance's context at session start;
 * `AVAILABLE` proposes a one-line mention an agent can act on when relevant.
 * A default for a binding only — the client-side binding is authoritative.
 */
export const BindingTier = {
  AUTOLOAD: "autoload",
  AVAILABLE: "available",
} as const;

export type BindingTierValue = (typeof BindingTier)[keyof typeof BindingTier];

export interface InstanceSchemaInfo {
  readonly data_schema: Record<string, unknown>;
}

/**
 * One sub-query and its own answer, in the requested read mode. Appears in
 * {@link ReadResult.reader_results} when the server decomposed a composite query
 * into independent sub-queries.
 *
 * `reader_result` gives one of the five answers described on
 * {@link ReadResult.reader_result}, with one more case: a sub-query whose SQL
 * failed carries the empty result *and* `error`, while the other sub-queries
 * are answered regardless. Its bytes then equal those of a sub-query that
 * matched nothing, so read `error` before `reader_result`.
 */
export interface TaggedReaderResult {
  readonly sub_query: string;
  readonly reader_result: unknown;
  /**
   * A user-safe message set when this sub-query's SQL could not be executed;
   * `null` otherwise. In `"raw-tables"` / `"xresponse"` mode a read where every
   * sub-query failed does not return at all: it throws {@link XmemoryAPIError}
   * with `status` 422 and `code` `"INVALID_INPUT"`.
   */
  readonly error: string | null;
  /**
   * Set when this sub-query could not be answered as asked (see
   * {@link ReadResult.notice}); its empty `reader_result` is then not a
   * no-match. `null` otherwise.
   */
  readonly notice: string | null;
}

// `console_url` appears on every result below. It is the deep link to that operation's
// trace in the xmemory console — per operation, not per record — and it is `null` when
// the server has no console configured. The wire omits the field entirely in that case;
// each method normalizes the absence so callers never have to tell `undefined` from
// `null`.

/**
 * One relation edge from the entry's own type to a neighbouring type;
 * {@link RelatedTypes.objects} describes both ends. The entry is a touched type
 * (under `touched`) or, at a `relatedTypesDepth` above 1, a catalog entry
 * (under `objects`); `touched_role` is the role the entry's own type plays
 * either way.
 */
export interface RelatedTypesLink {
  /** The neighbouring object type, described once under `objects`. */
  readonly object_type: string;
  /** The relation that links the two, described once under `relations`. */
  readonly relation: string;
  /** The relation role the entry's own type plays in this edge. */
  readonly touched_role: string;
  /** The relation role the neighbouring type plays in this edge. */
  readonly related_role: string;
  readonly cardinality: RelationCardinality;
}

/** One object type the read touched, with what it withheld and what it is linked to. */
export interface RelatedTypesTouched {
  /** Object type name as declared in the schema, described under `objects`. */
  readonly object_type: string;
  /**
   * Fields of this type the read did not project. Ask for one by name to see it;
   * an expression the reader could not attribute to a field counts here rather
   * than as returned.
   */
  readonly fields_not_returned: readonly string[];
  /** Relation edges to neighbouring types, sorted by relation then type. A self-relation lists one edge per role. */
  readonly related: readonly RelatedTypesLink[];
  /** Edges dropped from `related` to stay within the server's payload budget. */
  readonly omitted_related: number;
}

/** Catalog entry for an object type named in {@link RelatedTypes.touched} or reached through `relatedTypesDepth`. */
export interface RelatedTypesObjectType {
  /**
   * Listed edges from the nearest touched type: 0 for a touched type, 1 for a
   * type a touched type's listed edge names, and so on up to
   * {@link RelatedTypes.depth}. A route through an edge the server's budget cut
   * is not followed, so this can exceed the schema's own hop count; the cutting
   * entry's `omitted_related` says when. Absent on a one-level read: the server
   * then serves the payload it always did, without the depth keys.
   */
  readonly distance?: number;
  readonly description: string | null;
  /** Declared primary-key fields, in declared order. */
  readonly primary_key: readonly string[];
  /** Every field of the object type, by name. */
  readonly fields: readonly string[];
  /**
   * This type's own relation edges, for an entry whose `distance` is at least 1
   * and below `depth`. Empty for a touched type (its edges are on its `touched`
   * entry), at the last level, and once the server's shared edge budget is spent
   * (then `omitted_related` counts every edge the type has). Absent on a
   * one-level read.
   */
  readonly related?: readonly RelatedTypesLink[];
  /**
   * Edges of this type the server did not list: cut by its per-type cap, by the
   * edge budget shared with the touched entries, or dropped with a level for its
   * byte budget. Absent on a one-level read.
   */
  readonly omitted_related?: number;
}

/** Catalog entry for a relation named by any edge. */
export interface RelatedTypesRelation {
  readonly description: string | null;
}

/**
 * What else the memory could answer about, for a read that asked with
 * `includeRelatedTypes: "types"`: the object types the read touched, each with
 * the fields it did not return and its relation edges, plus a catalog that
 * describes every named type and relation exactly once. It is derived from the
 * instance schema and the statements the read executed — no extra rows are
 * read and no model is called — so an agent can phrase a deliberate follow-up
 * read instead of guessing. With a `relatedTypesDepth` above 1 the catalog
 * follows the listed edges further: each entry carries its `distance` from the
 * touched types and, below the last level, its own edges. The server caps the
 * payload; whatever it dropped is counted — an edge on the entry it was dropped
 * from, a type the catalog could not list on `omitted_objects` — and `truncated`
 * says that something was. A one-level read is served in the shape that
 * predates the depth, so `depth`, `omitted_objects` and the catalog entries'
 * depth fields are then absent.
 */
export interface RelatedTypes {
  /**
   * Relation levels asked for (`relatedTypesDepth`). Never lowered by the server:
   * what its budgets kept the walk from listing is counted on `omitted_objects`
   * and on each entry's `omitted_related`. Absent on a one-level read.
   */
  readonly depth?: number;
  /** Object types the read touched, sorted by name. Empty when the read executed nothing. */
  readonly touched: readonly RelatedTypesTouched[];
  /** Every object type a listed edge names — touched, or reached through the listed edges within `depth` levels — once. */
  readonly objects: Readonly<Record<string, RelatedTypesObjectType>>;
  /** Every relation named by an edge, once. */
  readonly relations: Readonly<Record<string, RelatedTypesRelation>>;
  /** Touched types dropped to stay within the budget. */
  readonly omitted_touched: number;
  /**
   * Object types within `depth` relation levels of the touched types in the
   * schema that the catalog does not list: the route to them ran through an edge
   * the server's budget cut, or their level was dropped for its byte budget.
   * Absent on a one-level read.
   */
  readonly omitted_objects?: number;
  /** `true` when any type, edge or level was dropped for the budget. */
  readonly truncated: boolean;
}

export interface ReadResult {
  readonly trace_id: string | null;
  /** Deep link to this read's trace in the console; `null` if no console is configured. */
  readonly console_url: string | null;
  /**
   * The answer, shaped by `readMode`. In `"single-answer"` mode it is always the
   * prose answer, never `null`. In `"raw-tables"` / `"xresponse"` mode its value
   * says which of five answers the read gave:
   *
   * - rows — answered;
   * - exactly `{ columns: [], rows: [] }` (`"raw-tables"`) or
   *   `{ objects: [], relations: [] }` (`"xresponse"`) with `notice` null —
   *   the query executed and matched nothing: every table and column it used
   *   exists, so the data is absent;
   * - the same empty value with `notice` set — the server could not run a query
   *   that answers the question as asked, so the empty value says nothing about
   *   what is stored. Rephrase the question (for example, name the exact value
   *   to look up) rather than treating the data as absent. In
   *   `"single-answer"` mode the answer is then the notice text itself;
   * - `null` — the schema provably cannot represent the concept. An answer in
   *   its own right, not a variant of the empty one: this memory cannot hold
   *   it, so a better-matching instance is worth trying;
   * - no result at all — every sub-query's SQL failed, so nothing was
   *   answered. The read throws {@link XmemoryAPIError} with `status` 422 and
   *   `code` `"INVALID_INPUT"` rather than reporting an empty result.
   *
   * For a composite query this is the combined answer, folded from the parts:
   * rows if any sub-query answered; else the empty result if any executed and
   * matched nothing, or could not be answered as asked; else `null`.
   * `reader_results` carries each part's own answer.
   */
  readonly reader_result: unknown;
  /**
   * Per-sub-query answers when the server decomposed the query into independent
   * sub-queries — one entry per sub-query, so a single-intent query decomposes
   * to exactly one. `reader_result` above stays the combined back-compat value.
   * Always an array: a server without question decomposition (or with it
   * disabled) omits the field on the wire and the client normalizes it to `[]`,
   * so the array is empty regardless of how many questions the query held.
   */
  readonly reader_results: readonly TaggedReaderResult[];
  /**
   * The schema around the answer, when the read asked for it with
   * `includeRelatedTypes: "types"`; `null` otherwise. The wire omits the field
   * unless it was requested, and a server that predates the option never sends
   * it; the client normalizes both to `null`, so `null` means "not asked for" and
   * a requested read that executed nothing arrives with `touched: []` instead.
   */
  readonly related_types: RelatedTypes | null;
  /**
   * Set when the read, or one of its sub-queries, could not be answered as
   * asked: the empty result beside it does not mean nothing is stored, so
   * rephrase the question rather than treating the data as absent. On a
   * composite read it is set when any part was affected, even if another part
   * answered, and that part's entry in `reader_results` carries it too. `null`
   * otherwise: the server omits the field on every other read, and a server
   * that predates it never sends it; the client normalizes both to `null`.
   */
  readonly notice: string | null;
}

/**
 * One bundle of changes a `"drop"`-mode scoped write left out instead of
 * applying: one operation on one type (any type, for an entry folded per
 * operation), standing for `count` records.
 *
 * The server lists at most 100 entries. Past that, it folds entries into ones
 * marked {@link SkippedOutOfScope.folded}, so the counts per operation still add
 * up (and per type too, unless the entries were folded a second time, per
 * operation).
 */
export interface SkippedOutOfScope {
  /**
   * What the skipped changes would have done. `"link"` / `"unlink"` are
   * relation changes, the rest object ones.
   *
   * Widened with `(string & {})` like the advisory values further down this
   * file, so an operation named by a server newer than this release is still
   * typed rather than rejected. One you do not recognise still means the same
   * thing — something was skipped — so report it rather than dropping the entry.
   */
  readonly operation: "create" | "update" | "delete" | "merge" | "link" | "unlink" | (string & {});
  /**
   * The object type, or the relation type for `"link"` / `"unlink"`. Empty on
   * an entry folded per operation (see {@link SkippedOutOfScope.folded}).
   */
  readonly object_type_name: string;
  /**
   * The skipped record's primary key, rendered `field='value'` — and **empty
   * unless the scope itself named that record**. The server identifies a record
   * here only when the caller already knew of it, so an empty string reads as
   * "some other record of this type", not as "a record with no key". Always
   * empty on a folded entry.
   */
  readonly identity: string;
  /** The field names the skipped changes would have written; empty on a folded entry. */
  readonly fields: readonly string[];
  /** How many records this entry stands for; on a folded entry, the summed `count` of the entries folded into it. */
  readonly count: number;
  /**
   * `true` on an entry that stands for one or more left-out entries folded
   * together; absent on every other entry, so an entry without it keeps the
   * meaning above.
   *
   * The server lists at most 100 entries. Past that, it keeps entries as they
   * are while there is room, those that name a record first, and folds the rest
   * into one entry per `operation` and `object_type_name`, with an empty
   * `identity`, no `fields` and the summed `count`. Unnamed entries are folded
   * before named ones, but a record the scope named can still end up inside a
   * folded entry. When even the folded entries would be more than 100, none is
   * kept as it was, and the last folded entries are folded once more, into one
   * entry per `operation` whose `object_type_name` is empty too. Either way,
   * summing `count` per operation gives the true totals.
   *
   * Optional: a server that predates the cap never sends it, and never folds.
   */
  readonly folded?: boolean;
}

/**
 * One contradiction a text field's merge resolved: what the stored value said,
 * what the write's value said, and which of the two the merged value keeps.
 *
 * Only a `str` field whose schema declares a `merge` produces these. A later
 * text write merges its value into the stored text instead of replacing it,
 * and where the two disagreed about the same thing, the merge kept one.
 */
export interface FieldMergeContradiction {
  /** The object type of the record whose field merged. */
  readonly object_type_name: string;
  /**
   * The record's primary key, rendered `field='value'` (a composite key's parts
   * comma-separated); empty for a record that has no key or is missing part of
   * it.
   */
  readonly identity: string;
  /** The field that merged. */
  readonly field: string;
  /** What the stored value said, as the merge quoted it, cut to 300 characters. */
  readonly stored: string;
  /**
   * What the write's value said (or that of a record the write merged into
   * this one), as the merge quoted it, cut to 300 characters.
   */
  readonly new: string;
  /**
   * Which of the two the merged value keeps. Widened with `(string & {})` like
   * {@link SkippedOutOfScope.operation}, so a value named by a server newer
   * than this release is still typed rather than rejected.
   */
  readonly kept: "stored" | "new" | (string & {});
}

/**
 * A stored record a delete in the write left with no link of a relation it had
 * one of: the deleted record was its last link of that relation.
 *
 * Deleting a record never deletes the records linked to it. Its links are
 * removed or cleared, as the relation's `on_delete` says, and listed under
 * `deleted.relations`; a link the same write also states may be reported under
 * `relationship_outcomes` as well, or instead. A record left without any link
 * of a relation is listed here, so the caller can decide whether it still
 * belongs.
 */
export interface OrphanedRecord {
  /** The object type of the record left without a link. */
  readonly object_type_name: string;
  /**
   * The record as the write's other entries name it: by the write's own
   * identifier when the write names it, otherwise by its primary key, rendered
   * `field='value'` (a composite key's parts comma-separated). Empty for a type
   * without a key, for a key missing a part, and on a folded entry.
   */
  readonly identity: string;
  /**
   * The relation the record no longer has a link of, by its class name: an XMD
   * relation `works_at` comes back as `WorksAt`.
   */
  readonly relation: string;
  /** On a folded entry, how many records it stands for. */
  readonly count?: number;
  /**
   * `true` on an entry that stands for the records past the first 100 of one
   * type and relation, with an empty `identity` and their `count`.
   */
  readonly folded?: boolean;
}

/**
 * A value the text gave that its field could not hold as given. In a field
 * with no declared format, the write stored what the field holds for it; in a
 * field with allowed values, a value that names none of them is not stored.
 * This entry says so.
 */
export interface UnstoredFieldValue {
  /** The object type of the record the value was given for. */
  readonly object_type_name: string;
  /** The record, named as the write's other entries name it. */
  readonly identity: string;
  /** The field the value was given for. */
  readonly field: string;
  /**
   * Why it could not be stored as given: `"not_a_number"` (a number field left
   * empty), `"truncated"` (a whole-number field given a fraction),
   * `"not_a_boolean"` (a yes/no field given anything else, holding a yes or a
   * no the text did not state) or `"not_an_allowed_value"` (a field with
   * allowed values given a value that names none of them, which is not stored,
   * so the field keeps what it held). Widened with `(string & {})` like
   * {@link FieldMergeContradiction.kept}, so a reason a newer server adds is
   * still typed rather than rejected.
   */
  readonly reason: "not_a_number" | "truncated" | "not_a_boolean" | "not_an_allowed_value" | (string & {});
  /**
   * The value as the text gave it, or, for a value the write itself left out,
   * the value the write proposed, such as the merged value of two records; text
   * cut to 300 characters.
   */
  readonly given: unknown;
  /** What the field holds for it; `null` when nothing was stored. */
  readonly stored: unknown;
}

/**
 * What a write did, grouped into `created` / `updated` / `deleted`, plus what a
 * `"drop"`-mode scope left out, the contradictions a field merge resolved, the
 * values a field could not store as given and the records a delete left without
 * a link.
 *
 * The three groups stay `unknown`: their shape is the server's to evolve and
 * this client has never modelled it. `skipped_out_of_scope` is typed because it
 * is the one part a caller has to branch on — a `"drop"`-mode write succeeds
 * whether or not it skipped anything, so this list is the only report that some
 * of what the text said was not applied. `merge_contradictions` is typed because
 * it is the only report of what a merge chose between, and `orphaned_records`
 * because it is the only report of a record a delete left without a link.
 */
export interface WriteChanges {
  readonly created: unknown;
  readonly updated: unknown;
  /**
   * What the write deleted, as `{ objects, relations }`. A record delete's
   * links, removed or cleared as the relation's `on_delete` says, are listed
   * under `relations`; a link the same write also states may be reported
   * under `relationship_outcomes` as well, or instead. Past 100 links of one
   * relation, the rest arrive as one entry with that relation's `name`, empty
   * `endpoints` and `fields`, `folded: true` and their `count`.
   */
  readonly deleted: unknown;
  /**
   * Omitted by the server when nothing was skipped — which is every write that
   * did not ask for `"drop"` — so `undefined` and `[]` both mean "nothing left
   * out". Branch on whether there are entries, not on whether the key is there.
   *
   * At most 100 entries; past that, the rest arrive folded (see
   * {@link SkippedOutOfScope.folded}).
   */
  readonly skipped_out_of_scope?: readonly SkippedOutOfScope[];
  /**
   * The contradictions a merge reported for a field the write changed.
   * Advisory: the write landed either way. Omitted by the server when there is
   * none, and by a server that predates field merges, so `undefined` and `[]`
   * both mean "none reported" — not that the texts agreed: a merge that failed,
   * appended, or left the stored text unchanged reports none.
   */
  readonly merge_contradictions?: readonly FieldMergeContradiction[];
  /**
   * The stored records a delete in this write left with no link of a relation
   * they had one of. Advisory: delete or relink such a record if it no longer
   * belongs. A record the write deleted, or that still has a link of that
   * relation when the write completes, is not listed. Omitted by the server
   * when there is none, and by a server that predates the report, so
   * `undefined` and `[]` both mean "none reported" — and nothing at all when
   * `relationship_outcomes` reports the write's summary unavailable (an entry
   * with `status: "unavailable"`). Past 100 entries of one type and relation,
   * the rest arrive folded into one entry (see {@link OrphanedRecord.folded}).
   */
  readonly orphaned_records?: readonly OrphanedRecord[];
  /**
   * The values the text gave that their field could not hold as given: one its
   * type cannot hold, or one that names none of its allowed values. One entry
   * each, for the records the write wrote, and for a value the write itself
   * left out, such as a rename's new key or the merged value of two records
   * merged into one, under the record it kept (see {@link UnstoredFieldValue}).
   * Advisory: the write stored what it stored either way. Omitted by the server
   * when there is none, and by a server that predates the report, so
   * `undefined` and `[]` both mean "none reported".
   */
  readonly unstored_field_values?: readonly UnstoredFieldValue[];
}

export interface WriteResult {
  readonly write_id: string;
  readonly trace_id: string | null;
  /** Deep link to this write's trace in the console; `null` if no console is configured. */
  readonly console_url: string | null;
  /**
   * What the write did, grouped into `created` / `updated` / `deleted`; for a
   * scoped write in `"drop"` mode, what it skipped instead of applying; what a
   * field merge chose between (`merge_contradictions`); the records a delete
   * left without a link (`orphaned_records`); and the values a field could not
   * store as given (`unstored_field_values`).
   */
  readonly changes: WriteChanges;
  /**
   * The notes the server attached to the write, as it sent them; empty when it sent none. Always set on what `write`
   * returns.
   */
  readonly warnings?: readonly unknown[];
}

export interface AsyncWriteResult {
  readonly write_id: string;
  /** Trace id for the queued write, echoed by the server; `null` if it sent none. */
  readonly trace_id: string | null;
  /** Deep link to this write's trace in the console; `null` if no console is configured. */
  readonly console_url: string | null;
  /**
   * The notes the server attached to the write, as it sent them; empty when it sent none. Always set on what
   * `writeAsync` returns.
   */
  readonly warnings?: readonly unknown[];
}

/** Why a write failed, as {@link WriteStatusResult.error} reports it. */
export interface WriteError {
  /** The failed write's code, or `null` if the server sent none. */
  readonly code: string | null;
  /** The failed write's message, or `null` if the server sent none. */
  readonly message: string | null;
  /** The server's structured details of the failed write when it sends them, as a plain object; `undefined` otherwise. */
  readonly rejection?: Record<string, unknown>;
  /** The error's `details` as the server sent them, such as a quota failure's `kind`; `null` when it sent none. */
  readonly details?: Record<string, unknown> | null;
  /** Every other field of the error, as the server sent it, such as a quota failure's `resource_id`. */
  readonly [field: string]: unknown;
}

export interface WriteStatusResult {
  readonly write_id: string;
  readonly write_status: WriteQueueStatus;
  /** Deep link to the underlying write's trace; `null` if no console is configured. */
  readonly console_url: string | null;
  readonly error_detail: string | null;
  readonly completed_at: string | null;
  /**
   * What the finished write did, in the same shape {@link WriteResult.changes}
   * carries — and the async caller's only view of it, since `writeAsync`
   * returns before the write has done anything. It is therefore where a
   * `"drop"`-mode scope reports what it skipped, a field merge what it chose
   * between, and a delete the records it left without a link.
   *
   * Optional because a status is not always about a finished write: a queued,
   * in-progress, failed or unknown `write_id` carries none. Read it once
   * `write_status` is `"completed"`.
   */
  readonly changes?: WriteChanges;
  /**
   * Why the write failed, when it did; `null` otherwise, and on a failed write the server stored no code for, where
   * `error_detail` says why. `error_detail` is unchanged. Always set on what `writeStatus` returns.
   */
  readonly error?: WriteError | null;
  /**
   * The notes the server attached to the write, as it sent them; empty when it sent none. Always set on what
   * `writeStatus` returns.
   */
  readonly warnings?: readonly unknown[];
}

export interface GenerateSchemaResult {
  readonly data_schema: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Structured write mutations
//
// Field names are snake_case to match the wire format exactly — a
// `WriteMutation[]` is sent to the server untransformed. Each mutation is
// tagged `object_mutation` / `relation_mutation` and carries exactly one of
// `create` / `update` / `delete` (enforced at compile time via `never`).
// ---------------------------------------------------------------------------

export interface RelationEndpoint {
  /** Relation role name from the instance schema. */
  object_name: string;
  /** Endpoint identity: user primary-key fields (field -> value). */
  key?: Record<string, unknown>;
  /** For an endpoint of a type without a primary key, in place of `key`: field
   * values the record holds, which must single out one record. The client refuses
   * an endpoint whose `key` and `match` both hold values. */
  match?: Record<string, unknown>;
}

/** Create an object: `key` holds the user primary-key fields, `values` the
 * remaining field values. For a type without a primary key, `key` is empty,
 * `values` holds at least one non-null value, and each create adds a new record. */
export interface ObjectCreatePayload {
  key?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

/** Update an object identified by `key` (its primary-key fields), or, for a type
 * without a primary key, by `match` with an empty `key`: field values the record
 * holds, compared as keys are. `match` must single out one record unless
 * `allow_bulk: true` acts on every record it matches, up to 100 records per
 * request. A `null` value in `values` clears that field. The client refuses a
 * non-empty `key` with `match`, and `allow_bulk` without `match`, when it builds
 * the request. */
export interface ObjectUpdatePayload {
  key: Record<string, unknown>;
  match?: Record<string, unknown>;
  allow_bulk?: boolean;
  values: Record<string, unknown>;
}

/** Delete the object identified by `key` (its primary-key fields), or, for a type
 * without a primary key, by `match` with an empty `key`, as for an update. */
export interface ObjectDeletePayload {
  key: Record<string, unknown>;
  match?: Record<string, unknown>;
  allow_bulk?: boolean;
}

/** Create a link between the `endpoints`, with the relation's own-field
 * `values`. On a relation with a key that names its own fields, `values` gives
 * each own field that any of its keys names, and a create of a key that a link
 * between the same records already holds is refused: update that link instead.
 */
export interface RelationCreatePayload {
  endpoints: RelationEndpoint[];
  values?: Record<string, unknown>;
}

/** Update a relation's own fields on one link, named by its `endpoints` (one per
 * relation role); endpoints that match several links are refused. On a relation
 * with a key that names its own fields, `key` holds the link's value of each
 * own field that any of its keys names, beside every endpoint, to name one of
 * the links between the same records; a key field in `values` changes that
 * link's key. A `null` value in `values` clears that field, never a key field.
 */
export interface RelationUpdatePayload {
  key?: Record<string, unknown>;
  endpoints?: RelationEndpoint[];
  values: Record<string, unknown>;
}

/** Delete the links matched by `endpoints` (a subset is allowed), or, on a
 * relation with a key that names its own fields, the one link named by every
 * endpoint and, in `key`, its value of each own field that any of its keys
 * names. Deleting more than one matched link requires
 * `allow_bulk_delete: true`. */
export interface RelationDeletePayload {
  key?: Record<string, unknown>;
  endpoints?: RelationEndpoint[];
  allow_bulk_delete?: boolean;
}

export type ObjectMutationBody = { object_type: string } & (
  | { create: ObjectCreatePayload; update?: never; delete?: never }
  | { update: ObjectUpdatePayload; create?: never; delete?: never }
  | { delete: ObjectDeletePayload; create?: never; update?: never }
);

export type RelationMutationBody = { relation_type: string } & (
  | { create: RelationCreatePayload; update?: never; delete?: never }
  | { update: RelationUpdatePayload; create?: never; delete?: never }
  | { delete: RelationDeletePayload; create?: never; update?: never }
);

export type WriteMutation =
  | { object_mutation: ObjectMutationBody; relation_mutation?: never }
  | { relation_mutation: RelationMutationBody; object_mutation?: never };

// ---------------------------------------------------------------------------
// Schema evolution — migration ops (discriminated union on `op_type`)
//
// Field names are snake_case to match the wire format exactly, so a plan
// returned by `enhanceInstanceSchema` or `enhanceSchema` can be passed straight back into
// `updateInstanceSchema` / `dryRunMigration` with no transformation.
// ---------------------------------------------------------------------------

export type FieldType = "str" | "string" | "int" | "integer" | "float" | "bool" | "boolean";
export type OnDelete = "nullify" | "cascade";
export type CastStrategy = "safe_implicit" | "explicit_using" | "lossy";
export type DecisionKind = "accept" | "reject" | "defer";
export type MigrationSource = "direct" | "suggestion_engine";
export type DefaultValue = string | number | boolean | null;
export type EnumValues = Array<string | number | boolean> | null;
/** A field's declared format, as the server holds it. Kept open so a value a newer
 * server adds, or a caller's own interface for one, still type-checks (`unknown`
 * values would refuse an interface without an index signature). */
export type FieldFormat = Record<string, any>;
/** A field's label, as the server holds it. */
export type FieldKind = string;

/** An object's or a relation's field, as a migration op adds it. */
export interface FieldSpec {
  name: string;
  type: FieldType;
  required?: boolean;
  description?: string | null;
  default?: DefaultValue;
  enum?: EnumValues;
  format?: FieldFormat;
  field_kind?: FieldKind;
}

export interface AddObject {
  op_type: "add_object";
  name: string;
  description?: string | null;
  primary_key: string[];
  fields: FieldSpec[];
  should_backfill?: boolean;
  /** The object's label. */
  interval?: boolean;
}

export interface RemoveObject {
  op_type: "remove_object";
  name: string;
}

export interface RenameObject {
  op_type: "rename_object";
  old_name: string;
  new_name: string;
}

export interface ChangeObject {
  op_type: "change_object";
  name: string;
  new_primary_key?: string[] | null;
  new_description?: string | null;
  /** Sets the object's label. */
  new_interval?: boolean;
}

export interface AddField {
  op_type: "add_field";
  object_name: string;
  field_name: string;
  field_type: FieldType;
  required?: boolean;
  description?: string | null;
  default?: DefaultValue;
  enum?: EnumValues;
  should_backfill?: boolean;
  format?: FieldFormat;
  field_kind?: FieldKind;
}

export interface RemoveField {
  op_type: "remove_field";
  object_name: string;
  field_name: string;
}

export interface RenameField {
  op_type: "rename_field";
  object_name: string;
  old_name: string;
  new_name: string;
}

export interface ChangeField {
  op_type: "change_field";
  object_name: string;
  field_name: string;
  new_type?: FieldType | null;
  new_required?: boolean | null;
  new_description?: string | null;
  new_default?: DefaultValue;
  new_enum?: EnumValues;
  clear_default?: boolean;
  clear_enum?: boolean;
  cast_strategy?: CastStrategy | null;
  using_expression?: string | null;
  confirm_data_loss?: boolean;
  /** Sets or replaces the field's declared format; `clear_format: true` removes it.
   * Never both in one op. */
  new_format?: FieldFormat;
  clear_format?: boolean;
  /** Sets the field's label. */
  new_field_kind?: FieldKind;
}

export interface AddRelation {
  op_type: "add_relation";
  name: string;
  description?: string | null;
  objects: Record<string, string>;
  keys?: Record<string, string[]> | null;
  on_delete?: Record<string, OnDelete> | null;
  /** The relation's own fields: values that belong to one link, such as a
   * person's title at a company. They are set when the relation is added; no
   * migration op changes them later. One may declare a `number` format, as an
   * object's field may; any other format `kind` is refused. Leave the key out
   * for a relation without fields of its own. */
  fields?: FieldSpec[];
  should_backfill?: boolean;
}

export interface RemoveRelation {
  op_type: "remove_relation";
  name: string;
}

export interface RenameRelation {
  op_type: "rename_relation";
  old_name: string;
  new_name: string;
}

export interface ChangeRelation {
  op_type: "change_relation";
  name: string;
  new_keys?: Record<string, string[]> | null;
  new_on_delete?: Record<string, OnDelete> | null;
  new_description?: string | null;
}

export type MigrationOp =
  | AddObject
  | RemoveObject
  | RenameObject
  | ChangeObject
  | AddField
  | RemoveField
  | RenameField
  | ChangeField
  | AddRelation
  | RemoveRelation
  | RenameRelation
  | ChangeRelation;

export interface MigrationPlan {
  ops: MigrationOp[];
}

// ---------------------------------------------------------------------------
// Schema evolution — results
// ---------------------------------------------------------------------------

export interface EnhanceSchemaResult {
  readonly data_schema: Record<string, unknown>;
  readonly migration_plan: MigrationPlan | null;
  readonly summary: string | null;
  readonly warnings: Record<string, unknown>[];
  readonly repair_log: Record<string, unknown>[];
}

export interface PlanSummary {
  readonly count_by_op_type: Record<string, number>;
  readonly total: number;
}

export interface DryRunResult {
  readonly status: "ok";
  readonly instance_id: string;
  readonly current_version: number;
  readonly statements: string[];
  readonly warnings: string[];
  readonly plan_summary: PlanSummary;
  readonly requires_metadata_sync: boolean;
  /** The notes the server attached to the schema it was sent, as it sent them; empty when it sent none. */
  readonly schema_notices?: SchemaNotice[];
}

export interface MigrationRecord {
  readonly id: string;
  readonly applied_at: string;
  readonly source: MigrationSource;
  readonly decided_by: string | null;
  readonly prior_version: number;
  readonly new_version: number;
  readonly ops: Record<string, unknown>[];
  readonly ops_summary: PlanSummary;
  readonly notes: string | null;
  readonly yaml_before: string | null;
  readonly yaml_after: string | null;
}

export interface ListMigrationsResult {
  readonly status: "ok";
  readonly instance_id: string;
  readonly items: MigrationRecord[];
  readonly next_before_id: string | null;
  readonly has_more: boolean;
}

export interface GetMigrationResult {
  readonly status: "ok";
  readonly instance_id: string;
  readonly record: MigrationRecord;
}

// ---------------------------------------------------------------------------
// Schema evolution — suggestion engine
// ---------------------------------------------------------------------------

export interface ProposalItem {
  readonly item_fingerprint: string;
  /** Raw op dict (forward-compatible). Cast to `MigrationOp` when needed. */
  readonly op: Record<string, unknown>;
  readonly evidence_feedback_ids: string[];
  readonly evidence_query_samples: string[];
  readonly frequency: number;
  readonly depends_on: string[];
  readonly current_decision: string | null;
  readonly rationale: string;
  /**
   * `true` when the change cannot be applied as proposed — for example a field
   * that another item in the same proposal already adds as part of a new
   * object. Accepting it fails the whole apply, and `rationale` says why, so
   * leave it out of a bulk accept: the items not flagged apply together. The
   * server re-derives the flag on every review. Absent on a server that
   * predates it; treat that as not flagged.
   */
  readonly apply_blocked?: boolean;
}

export interface ConsolidatedProposal {
  readonly instance_id: string;
  readonly proposal_version: string;
  readonly schema_version: number;
  readonly items: ProposalItem[];
  readonly generated_at: string;
  readonly notes: string[];
}

export interface ReviewSuggestionsResult {
  readonly status: "ok" | "evolution_in_progress";
  readonly instance_id: string;
  readonly proposal: ConsolidatedProposal | null;
  readonly retry_after_seconds: number | null;
}

export interface DecisionInput {
  item_fingerprint: string;
  decision: DecisionKind;
  edits?: Record<string, unknown> | null;
}

export interface RecordedDecision {
  readonly item_fingerprint: string;
  readonly decision_id: string;
}

export interface DependencyWarning {
  readonly kind: string;
  readonly item_fingerprint: string;
  readonly related_fingerprints: string[];
  readonly related_summaries: string[];
  readonly guidance: string;
}

export interface DecideSuggestionsResult {
  readonly status: "ok";
  readonly instance_id: string;
  readonly decisions_recorded: RecordedDecision[];
  readonly warnings: DependencyWarning[];
  readonly next_proposal_version: string;
}

export interface ApplyPendingDecisionsResult {
  readonly status: "ok" | "nothing_to_apply";
  readonly instance_id: string;
  readonly migration_id: string | null;
  readonly prior_version: number;
  readonly new_version: number;
  readonly applied_items: string[];
  readonly summary: string;
  readonly warnings: string[];
  readonly notes: string[];
}

// ---------------------------------------------------------------------------
// Describe types
// ---------------------------------------------------------------------------

export interface ToolParameterDescription {
  readonly name: string;
  readonly type: string;
  readonly description: string;
  readonly required: boolean;
  readonly enum?: string[];
  readonly default?: string;
}

export interface ToolDescription {
  readonly name: string;
  readonly description: string;
  readonly when_to_use: string;
  readonly parameters: ToolParameterDescription[];
  readonly http_method: string;
  readonly http_path: string;
}

export interface RawDescribeResult {
  readonly instance_id: string;
  readonly instance_name: string;
  readonly about?: string;
  readonly schema_summary: string;
  readonly tools: ToolDescription[];
  /**
   * What this memory is for. This is the instance's description, under the name
   * the agent-facing surfaces give it.
   */
  readonly purpose?: string | null;
  /**
   * The standing preference set for this memory. Rendered verbatim — never
   * paraphrased or summarized — so a rule survives exactly as written. "owner"
   * is the wire field's name, not a verified claim about authorship.
   */
  readonly owner_instructions?: string | null;
  /**
   * The server-generated counterpart to `purpose`: how this instance is actually
   * used, derived from its schema. Absent until it has been generated, and
   * cleared again by a schema change, so treat its absence as ordinary.
   */
  readonly usage_brief?: string | null;
}

// ---------------------------------------------------------------------------
// Options interfaces
// ---------------------------------------------------------------------------

export interface XmemoryClientOptions {
  url?: string;
  apiKey?: string;
  /** @deprecated Use `apiKey` instead. Will be removed in a future release. */
  token?: string;
  timeoutMs?: number;
}

export interface RequestOptions {
  timeoutMs?: number;
}

export interface ReadOptions {
  readMode?: ReadMode;
  /** Restrict the read to a set of concrete objects (plus optional relation traversal). */
  scope?: ReadScope;
  /**
   * `"types"` asks for {@link ReadResult.related_types}: the object types the read
   * touched, the fields it did not return, and the object types a declared
   * relation links them to. Left unset, nothing is sent and the server default
   * (`"none"`) applies. Needs `instance.get` on the API key; see
   * {@link RelatedTypesMode}.
   */
  includeRelatedTypes?: RelatedTypesMode;
  /**
   * With `includeRelatedTypes: "types"`, how many relation levels the catalog
   * follows out from the touched types, 1 to 3. Every entry under
   * {@link RelatedTypes.objects} then carries its `distance` and, below the last
   * level, its own `related` edges. Left unset, nothing is sent and the server
   * serves one level; a value out of range is a 422.
   */
  relatedTypesDepth?: number;
  /**
   * `true` keeps this read out of the suggestion engine: the server skips the
   * post-read completeness judge, so the read proposes no schema change and costs
   * no judge model call. Meant for programmatic reads — high-volume polling,
   * read-your-write checks — whose question does not reflect what a person
   * wants from the memory. Left unset, nothing is sent and the read is judged.
   */
  skipSuggestionCapture?: boolean;
  traceId?: string;
  timeoutMs?: number;
}

/**
 * When and where a write's text was written: the `writeContext` option of a text
 * write and a structured one alike. Each is sent only when given and not empty; a
 * write with no `writeContext` sends what it sent before, whatever else its
 * options object holds. The locale and the zone fill in only what the schema
 * leaves open in values given to a field that declares a matching `format`; a
 * field that declares none reads its values as before, and values already
 * stored are never read in either.
 */
export interface WriteContextOptions {
  /**
   * The day the text was written, `YYYY-MM-DD`. A date the text gives without a
   * year, or counts from when it was written ("tomorrow", "next week"), is
   * resolved from it, unless the text states its own date. It reads a text
   * write only: mutations give their dates in full. Left unset, a text write is
   * dated by the day it arrives in `timezone`, else in UTC.
   */
  referenceDate?: string;
  /**
   * The locale the text was written in, a BCP 47 tag such as `"en-GB"` or
   * `"de-DE"`, in any case. It fills in what the schema leaves open in the values
   * this write gives to a field that declares a `format`: an all-digit date's
   * order (`03/04/2026`) on a `date` or `datetime` format, the decimal mark on a
   * `number` format, and the country of a phone number written without one on a
   * `phone` format. The field's own format decides first, then, for an all-digit
   * date's order only, what its description writes (such as `DD/MM/YYYY`), then
   * the schema's locale; this locale settles only what none of them says. A
   * description never sets the decimal mark or a phone number's country. A bare
   * language such as `"en"`, or a tag the server does not accept, is refused
   * before anything is written: the call throws `WriteRejectedError` with
   * `status` 422, whose message lists the accepted tags.
   */
  locale?: string;
  /**
   * The time zone the text's times are in, an IANA name such as
   * `"Europe/Paris"`. It is the zone of the dates and times this write gives to
   * a field with a `datetime` or `time` format, where neither the value nor the
   * schema states one: a zone or offset the value states comes first, then the
   * field's format, then the schema's zone. An unknown or wrongly cased name is
   * refused as a locale is.
   */
  timezone?: string;
}

/** Options of a structured write (`WriteMutation[]`): no extraction options apply. */
export interface StructuredWriteOptions extends RequestOptions {
  /** When and where the mutations' values were written; see {@link WriteContextOptions}. */
  writeContext?: WriteContextOptions;
}

export interface WriteOptions {
  /**
   * @deprecated Ignored: the server runs one extraction pipeline for every
   * text write. The SDK accepts it and does not send it.
   */
  extractionLogic?: ExtractionLogic;
  /**
   * @deprecated Kept for the server's own use; leave it unset. A write that
   * sets it still sends it.
   */
  diffEngine?: boolean;
  /**
   * Anchor a text write to a set of concrete existing objects, confining it to
   * them. Text writes only — the `WriteMutation[]` overload takes
   * `StructuredWriteOptions`, so the combination the server rejects will not
   * compile.
   */
  scope?: WriteScope;
  timeoutMs?: number;
  /** When and where the text was written; see {@link WriteContextOptions}. */
  writeContext?: WriteContextOptions;
}

export interface CreateInstanceOptions {
  description?: string;
  schemaDescription?: string;
  timeoutMs?: number;
  /** Called with each note the server attached to the schema; see {@link SchemaNotice}. */
  onSchemaNotice?: SchemaNoticeHandler;
}

export interface GenerateSchemaOptions {
  currentYmlSchema?: string;
  timeoutMs?: number;
}

/**
 * Extra fields for `updateInstanceMetadata`.
 *
 * Omitting a field leaves the stored value exactly as it is; passing `null`
 * clears it. The endpoint treats a field present in the body as a field to set,
 * so nothing you do not name is ever sent.
 */
export interface UpdateInstanceMetadataOptions {
  /**
   * The standing preference for how agents should use this instance, set by
   * anyone holding edit permission on it. Rendered verbatim. Max 2000
   * characters. Send `expectedOwnerInstructionsEpoch` with an edit.
   */
  agentOwnerInstructions?: string | null;
  /**
   * The `agent_owner_instructions_epoch` your edit was composed from. Send it and
   * a save that raced someone else's edit is refused rather than overwriting it.
   */
  expectedOwnerInstructionsEpoch?: number;
  /**
   * Guidance added to the setup prompt a person pastes into an agent for this
   * instance, after xmemory's own setup text. Send the epoch guard below with an
   * edit.
   */
  agentInstallationInstructions?: string | null;
  /**
   * The `agent_installation_instructions_epoch` your edit was composed from. Send
   * it and a save that raced someone else's edit is refused rather than
   * overwriting it.
   */
  expectedInstallationInstructionsEpoch?: number;
  timeoutMs?: number;
}

/**
 * Fields for `patchInstanceMetadata`. Every one is optional and independent:
 * omit it and the stored value is untouched, pass `null` to clear it.
 */
export interface PatchInstanceMetadataOptions {
  name?: string;
  description?: string | null;
  /** Advisory: seeds what a connect flow leads with, and grants nothing. */
  agentSurfaces?: readonly string[] | null;
  agentDefaultBindingTier?: string | null;
  /**
   * Short routing phrases ("a convention is learned or corrected"). The server
   * caps them at 16 of at most 200 characters each.
   */
  agentEngagementHints?: readonly string[] | null;
  /**
   * Authoritative rather than advisory — it outranks generated text and is
   * rendered verbatim wherever it is shown, not that its authorship is
   * verified: anyone holding edit permission can set it, including an agent
   * asked to. Max 2000 characters.
   *
   * When editing it, send `expectedOwnerInstructionsEpoch` below. The three
   * hints above take no such guard and are last-writer-wins by design — a lost
   * update there only re-proposes a suggestion — but a lost instruction is a
   * rule that stops being enforced.
   */
  agentOwnerInstructions?: string | null;
  /**
   * The `agent_owner_instructions_epoch` your edit was composed from. Send it and
   * a save that raced someone else's edit is refused rather than overwriting it.
   */
  expectedOwnerInstructionsEpoch?: number;
  /**
   * Guidance added to the setup prompt a person pastes into an agent for this
   * instance, after xmemory's own setup text.
   */
  agentInstallationInstructions?: string | null;
  /**
   * The `agent_installation_instructions_epoch` your edit was composed from,
   * guarding it as `expectedOwnerInstructionsEpoch` guards the field above.
   */
  expectedInstallationInstructionsEpoch?: number;
  timeoutMs?: number;
}

export interface UpdateInstanceSchemaOptions {
  /** Serialized migration plan from `enhanceInstanceSchema` or `enhanceSchema`; required for non-additive changes. */
  migrationPlan?: MigrationPlan | Record<string, unknown>;
  /** Authorise ops that drop data (remove object/field, lossy type cast). */
  confirmDestructive?: boolean;
  timeoutMs?: number;
  /** Called with each note the server attached to the schema; see {@link SchemaNotice}. */
  onSchemaNotice?: SchemaNoticeHandler;
}

export interface DryRunMigrationOptions {
  migrationPlan?: MigrationPlan | Record<string, unknown>;
  confirmDestructive?: boolean;
  timeoutMs?: number;
  /** Called with each note the server attached to the schema; see {@link SchemaNotice}. */
  onSchemaNotice?: SchemaNoticeHandler;
}

/**
 * Receives each note the server attaches to a schema change. Without one, a note is emitted as a Node process warning
 * of type `XmemorySchemaNotice` where `process.emitWarning` exists, so `createInstance`, which returns an instance
 * handle, still reports every note. It runs after the server answers and before the call returns, a dry run
 * included, and an error it throws comes out of the call, so it should not throw.
 */
export type SchemaNoticeHandler = (notice: SchemaNotice) => void;

export interface ListMigrationsOptions {
  limit?: number;
  beforeId?: string;
  includeYaml?: boolean;
  timeoutMs?: number;
}

export interface GetMigrationOptions {
  includeYaml?: boolean;
  timeoutMs?: number;
}

export interface SuggestionRequestOptions {
  /** Optional free-form session ID for end-to-end tracing. */
  sessionId?: string;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Internal types (not re-exported from index.ts)
// ---------------------------------------------------------------------------

export interface ApiError {
  readonly code: string;
  readonly message: string;
  readonly field?: string;
  readonly resource_id?: string;
  readonly details?: Record<string, unknown> | null;
}

export interface RawApiResponse {
  readonly ids?: string[];
  readonly items?: unknown[];
  readonly errors?: ApiError[];
  readonly warnings?: unknown[];
}

export interface InternalRequestOptions {
  body?: Record<string, unknown>;
  params?: Record<string, string | string[]>;
  timeoutMs?: number;
  /**
   * A write call (`write`, `writeAsync`), so said by the call and never by its path, which an id can end like: its
   * `VALIDATION_ERROR` throws a {@link WriteRejectedError}, and its one item gets the response's `warnings` when it
   * carries none of its own.
   */
  write?: boolean;
  /**
   * A call that sends a schema (`createInstance`, `updateInstanceSchema`, `dryRunMigration`): an error naming its
   * schema problem in `details.error_code` throws a {@link SchemaRejectedError}, and its one item gets the
   * response's `warnings` as `schema_notices`.
   */
  schema?: boolean;
}

export type RequestOneFn = <T>(method: string, path: string, options?: InternalRequestOptions) => Promise<T>;
export type RequestListFn = <T>(method: string, path: string, options?: InternalRequestOptions) => Promise<T[]>;
export type RequestIdsFn = (method: string, path: string, options?: InternalRequestOptions) => Promise<string[]>;

const JSON_SCHEMA_DEPRECATED = "JSON Schema input is deprecated: send an XMD schema (SchemaType.YML) instead.";

/**
 * The root keys an XMD schema has, and the server's XMD model takes no other: a document with any other root key, a
 * JSON Schema's keywords among them, is no XMD schema.
 */
const XMD_ROOT_KEYS: ReadonlySet<string> = new Set(["xmd_version", "title", "description", "objects", "relations"]);


/**
 * Whether `objects` is shaped as XMD's object types: a mapping of mappings, at
 * least one with `fields`. One is enough, so a schema with an object missing its
 * `fields` reaches XMD's own error for that object.
 */
function isXmdObjects(objects: unknown): boolean {
  if (!isRecord(objects)) {
    return false;
  }
  const types = Object.values(objects);
  return types.every(isRecord) && types.some((type) => Object.hasOwn(type as object, "fields"));
}

/**
 * `schemaText` parsed, when it is an XMD schema written as JSON: a JSON object
 * whose every root key is one an XMD schema has, with an `xmd_version`,
 * `objects` shaped as XMD's object types, or both `objects` and `relations` as
 * maps, empty ones included. `null` otherwise.
 */
function xmdJsonObject(schemaText: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaText);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const document = parsed;
  if (!Object.keys(document).every((key) => XMD_ROOT_KEYS.has(key))) {
    return null;
  }
  const objects = Object.hasOwn(document, "objects") ? document["objects"] : undefined;
  const relations = Object.hasOwn(document, "relations") ? document["relations"] : undefined;
  // An empty schema is XMD too, by both its maps: `objects` alone, empty, can be a JSON Schema's annotation.
  const maps = isRecord(objects) && isRecord(relations) && Object.values(objects).every(isRecord);
  return Object.hasOwn(document, "xmd_version") || isXmdObjects(objects) || maps ? document : null;
}

/**
 * Why an XMD schema written as JSON with a lone surrogate is refused before any request: xmemory cannot take one.
 */
const LONE_SURROGATE_REFUSED =
  "The schema holds an unpaired UTF-16 surrogate in a name or a string, which xmemory cannot take, so nothing was " +
  "sent. Remove it, or write the whole character.";

/** Why an XMD schema written as JSON with no object type is refused as a schema update's or a dry run's target. */
const NO_OBJECT_TYPE_REFUSED =
  "The schema has no object type, which an instance's schema needs, so nothing was sent. Give it at least one object " +
  "type.";

/**
 * The schema payload for `schemaText`. YML text goes as XMD text. An XMD schema
 * written as JSON goes as XMD too, as the object it is, written into the request
 * as its own text, so every value reaches the schema as JSON gave it, each number
 * by its own token; one holding an unpaired surrogate is refused before any
 * request, and so is one with no object type when it is `replacing` an instance's
 * schema (a schema update or a dry run of one). Any other text goes as JSON
 * Schema, which is deprecated.
 */
export function buildInstanceSchema(
  schemaText: string,
  schemaType: SchemaTypeValue,
  { replacing = false }: { replacing?: boolean } = {},
): Record<string, unknown> {
  if (schemaType === SchemaType.YML) {
    return { yml: { value: schemaText } };
  }
  const xmd = xmdJsonObject(schemaText);
  if (xmd !== null) {
    if (holdsLoneSurrogate(schemaText)) {
      throw new Error(LONE_SURROGATE_REFUSED);
    }
    const objects = Object.hasOwn(xmd, "objects") ? xmd["objects"] : undefined;
    if (replacing && !(isRecord(objects) && Object.keys(objects).length > 0)) {
      throw new Error(NO_OBJECT_TYPE_REFUSED);
    }
    return { yml: { value: new RawJson(schemaText, xmd) } };
  }
  if (typeof process !== "undefined" && typeof process.emitWarning === "function") {
    process.emitWarning(JSON_SCHEMA_DEPRECATED, "DeprecationWarning");
  }
  return { json_schema: { value: schemaText } };
}

/**
 * Which rendering of an instance's setup to ask for.
 *
 * `AGENT` answers "what do I run right now, here". `PROJECT` answers "what do I
 * commit so my team does not each run it by hand" — the same instance, but the
 * output is files rather than steps.
 */
export const SetupFormat = {
  AGENT: "agent",
  PROJECT: "project",
} as const;

export type SetupFormatValue = (typeof SetupFormat)[keyof typeof SetupFormat];

/**
 * What kind of thing `AgentSetupStep.command` is.
 *
 * The field carries three different things — a shell command, an in-session slash
 * command, and a bare URL — so a caller that runs all of them in a shell will try to
 * execute a connector URL. Check this before running anything.
 */
export const StepKind = {
  SHELL: "shell",
  SLASH: "slash",
  URL: "url",
} as const;

export type StepKindValue = (typeof StepKind)[keyof typeof StepKind];

/**
 * How a fragment combines with a file the repository may already have.
 *
 * Every fragment is a merge, never a file to overwrite: a repository that already has
 * a `.claude/settings.json` has permissions, hooks and directory trust in it, and
 * replacing it wholesale to add two keys destroys that. Both merges are idempotent —
 * applying a fragment twice must leave the file as one application would, so an
 * applier that *appends* is implementing neither.
 */
export const FragmentMerge = {
  MERGE_JSON: "merge_json",
  MERGE_TOML: "merge_toml",
} as const;

export type FragmentMergeValue = (typeof FragmentMerge)[keyof typeof FragmentMerge];

/** One action, with the command that performs it where there is one. */
export interface AgentSetupStep {
  readonly description: string;
  readonly command?: string | null;
  /**
   * Absent rather than guessed where the server names no kind, which is also what an
   * older server sends. Read the absence as "not known to be a shell command".
   *
   * Widened with `(string & {})` so a kind added after this release is still typed,
   * while the known values keep their autocomplete. A kind you do not recognise is not
   * executable: this field exists because the command may be a slash command or a bare
   * URL, so running an unknown kind in a shell is the mistake it prevents.
   */
  readonly kind?: StepKindValue | (string & {}) | null;
}

/** How to connect this instance from one agent surface. */
export interface AgentSetupSurface {
  /**
   * Deliberately a plain string rather than `AgentSurfaceValue`: a server newer than
   * this release can name a surface it has never heard of, and narrowing the type here
   * would make every new surface a breaking change for every older client.
   */
  readonly surface: string;
  readonly label: string;
  readonly steps: AgentSetupStep[];
  /**
   * What a person still has to do themselves — approve a command, complete a browser
   * sign-in, trust a hook. Relay these: they are the consent the flow depends on.
   */
  readonly human_steps: string[];
}

/** One file a customer commits so their teammates do not each set this up. */
export interface ProjectFragment {
  readonly path: string;
  readonly purpose: string;
  /**
   * Widened like `AgentSetupStep.kind`: a merge strategy added after this release is
   * still typed. One you do not recognise cannot be applied safely — leave the file
   * alone and surface the fragment as a manual step.
   */
  readonly merge: FragmentMergeValue | (string & {});
  readonly content: string;
}

/**
 * The committable half of an instance's setup.
 *
 * `manual_steps` is not a leftover: a surface with no committable channel is not the
 * same as one that was forgotten, and a payload that silently omitted it would read as
 * the latter.
 */
export interface ProjectSetup {
  readonly fragments: ProjectFragment[];
  readonly manual_steps: string[];
}

/**
 * How to connect one instance, ordered for where it is likely to be used.
 *
 * The same payload the server's create response carries, the `get_setup_instructions`
 * MCP tools serve and `xmemcli instance setup` prints. (This client's
 * `admin.createInstance()` returns an `InstanceHandle` rather than that payload — call
 * one of the setup methods for it.)
 *
 * **Carries no credential.** The steps tell a reader to sign in themselves, out of
 * band, precisely so a key never lands in a transcript.
 */
export interface AgentSetupResult {
  readonly instance_id: string;
  readonly instance_name: string;
  readonly install_page_url: string;
  /**
   * Ordered most-likely-first, never filtered: a hint about where an instance will be
   * used is not a restriction on where it may be.
   */
  readonly surfaces: AgentSetupSurface[];
  /** One line to paste into an agent instead of running anything by hand. */
  readonly paste_to_agent: string;
  /**
   * What the server actually rendered, which is not always what was asked for: a
   * server older than the `format` parameter ignores it and still answers 200, so a
   * caller asking for `PROJECT` can receive the agent payload with no error at all.
   * Compare this against what you requested rather than inferring from `project`
   * being absent.
   *
   * Optional rather than defaulted, because those older servers name no format at all
   * and `undefined` is the useful signal: *this deployment predates the project
   * rendering*. Defaulting it to `AGENT` here would report a format the server never
   * claimed, and hide the one case a caller has to branch on.
   */
  readonly format?: SetupFormatValue | (string & {});
  /** Present only when `format=project` was both requested and honoured. */
  readonly project?: ProjectSetup | null;
}
