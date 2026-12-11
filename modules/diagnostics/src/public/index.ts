/**
 * Public contract boundary for diagnostics (MVP v1.1, AI-01): the evidence-grounded AI analysis core. Types and pure or
 * application-level functions only. No persistence, no HTTP and no composition entrypoint exist yet (AI-02).
 */
export type {
  EvidenceSnapshot,
  SnapshotConfidence,
  SnapshotFinding,
  SnapshotIdentityStatus,
  SnapshotLog,
  SnapshotSeverity,
  SnapshotTestResult,
  SnapshotUnparsedSection,
} from '../domain/evidence-snapshot';
export { assessSufficiency, createScreenedManifest } from '../domain/input-manifest';
export type {
  InputManifest,
  ScreenedManifest,
  ScreenedManifestResult,
  ManifestItem,
  EvidenceClass,
  ManifestItemKind,
  MissingEvidenceCategory,
  SufficiencyAssessment,
} from '../domain/input-manifest';
export { DEFAULT_ANALYSIS_LIMITS } from '../domain/limits';
export type { AnalysisLimits } from '../domain/limits';
export { OUTPUT_JSON_SCHEMA, parseAnalysisOutput } from '../domain/output';
export type {
  AnalysisOutput,
  ComponentClass,
  IssueClass,
  IssueLevel,
  ValidationIssue,
} from '../domain/output';
export { PROMPT_INSTRUCTIONS, buildPromptFromScreened } from '../domain/prompt';
export { FAILURE_CATEGORIES } from '../domain/result';
export type {
  AcceptedFields,
  AnalysisRecord,
  ApprovedCheck,
  AuthorityStatement,
  AnalysisStatus,
  BlockReason,
  FailureCategory,
  FailureRecord,
  RejectedFields,
  RejectedOutput,
  ResolvedCitation,
  RetryStoppedBy,
  UnvalidatedFields,
} from '../domain/result';
export {
  MANIFEST_REVISION,
  OUTPUT_SCHEMA_REVISION,
  PROMPT_REVISION,
  RESULT_SCHEMA_REVISION,
  VALIDATION_RULES_REVISION,
} from '../domain/revisions';
export { screenSensitiveContent } from '../domain/screening';
export type { ScreeningResult, SensitiveCategory, SensitiveHit } from '../domain/screening';
export { validateModelText, validateOutput } from '../domain/validation';
export type { ValidationResult, ValidationStatus } from '../domain/validation';
export { ProviderError } from '../application/provider-port';
export { ACTION_CATALOG, ACTION_IDS } from '../domain/actions';
export type { ActionId, ApprovedAction } from '../domain/actions';
export { CostLedger, costOf } from '../domain/cost';
export type { CostRecord, UsageTotals } from '../domain/cost';
export { SnapshotValidationError, validateEvidenceSnapshot } from '../domain/snapshot-validation';
export type { SnapshotIssue } from '../domain/snapshot-validation';
export type {
  AIAnalysisProvider,
  CancellationOrigin,
  ProviderFailureCategory,
  ProviderKind,
  ProviderOutcomeCertainty,
  ProviderRequest,
  ProviderResult,
  ProviderUsage,
} from '../application/provider-port';
export { createAnalysisRunner, runAnalysis } from '../application/run-analysis';
export type {
  AnalysisPricing,
  AnalysisRunner,
  AnalysisRunnerConfig,
  ConfigIssue,
  ExecutionIntent,
  RunRequest,
} from '../application/run-analysis';
export { AnalysisConfigError } from '../application/run-analysis';
