/**
 * xmemory — TypeScript client for the xmemory API.
 */

// Client
export { XmemoryClient, xmemoryInstance } from "./client.js";
export type { AdminNamespace } from "./client.js";

// Instance handle
export { DescribeResult, InstanceHandle } from "./instance.js";

// Error classes
export {
  KEY_FIELDS_MADE_REQUIRED,
  SCHEMA_ERROR_OBJECT_PRIMARY_KEY_EMPTY,
  SchemaRejectedError,
  WriteRejectedError,
  XmemoryAPIError,
  XmemoryHealthCheckError,
} from "./types.js";

// Enums
export { SchemaType } from "./types.js";
export { AgentSurface, BindingTier, FragmentMerge, SetupFormat, StepKind } from "./types.js";
export type {
  AgentSetupResult,
  AgentSetupStep,
  AgentSetupSurface,
  AgentSurfaceValue,
  FragmentMergeValue,
  ProjectFragment,
  ProjectSetup,
  SetupFormatValue,
  StepKindValue,
  BindingTierValue,
  SchemaTypeValue,
  ExtractionLogic,
  ReadMode,
  RelatedTypesMode,
  RelationCardinality,
  WriteQueueStatus,
  FieldType,
  OnDelete,
  CastStrategy,
  DecisionKind,
  MigrationSource,
} from "./types.js";

// Schema notices
export type { SchemaNotice, SchemaNoticeHandler } from "./types.js";

// Scope
export type { ScopeObject, ReadScope, WriteScope, RelationsScope, WriteScopeMode } from "./types.js";

// Options
export type {
  XmemoryClientOptions,
  RequestOptions,
  ReadOptions,
  WriteOptions,
  WriteContextOptions,
  StructuredWriteOptions,
  CreateInstanceOptions,
  GenerateSchemaOptions,
  UpdateInstanceMetadataOptions,
  PatchInstanceMetadataOptions,
  UpdateInstanceSchemaOptions,
  DryRunMigrationOptions,
  ListMigrationsOptions,
  GetMigrationOptions,
  SuggestionRequestOptions,
} from "./types.js";

// Response models
export type {
  ClusterInfo,
  InstanceInfo,
  InstanceSchemaInfo,
  ReadResult,
  TaggedReaderResult,
  RelatedTypes,
  RelatedTypesTouched,
  RelatedTypesLink,
  RelatedTypesObjectType,
  RelatedTypesRelation,
  WriteResult,
  WriteChanges,
  SkippedOutOfScope,
  FieldMergeContradiction,
  OrphanedRecord,
  UnstoredFieldValue,
  AsyncWriteResult,
  WriteError,
  WriteStatusResult,
  GenerateSchemaResult,
  ToolDescription,
  ToolParameterDescription,
  RawDescribeResult,
} from "./types.js";

// Structured write mutations
export type {
  WriteMutation,
  ObjectMutationBody,
  ObjectCreatePayload,
  ObjectUpdatePayload,
  ObjectDeletePayload,
  RelationMutationBody,
  RelationCreatePayload,
  RelationUpdatePayload,
  RelationDeletePayload,
  RelationEndpoint,
} from "./types.js";

// Schema evolution — migration ops
export type {
  MigrationPlan,
  MigrationOp,
  FieldSpec,
  AddObject,
  RemoveObject,
  RenameObject,
  ChangeObject,
  AddField,
  RemoveField,
  RenameField,
  ChangeField,
  AddRelation,
  RemoveRelation,
  RenameRelation,
  ChangeRelation,
  DefaultValue,
  EnumValues,
  FieldFormat,
  FieldKind,
} from "./types.js";

// Schema evolution — results
export type {
  EnhanceSchemaResult,
  PlanSummary,
  DryRunResult,
  MigrationRecord,
  ListMigrationsResult,
  GetMigrationResult,
  ConsolidatedProposal,
  ProposalItem,
  ReviewSuggestionsResult,
  DecisionInput,
  RecordedDecision,
  DependencyWarning,
  DecideSuggestionsResult,
  ApplyPendingDecisionsResult,
} from "./types.js";
