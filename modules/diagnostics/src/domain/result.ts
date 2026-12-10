import type { ActionId } from './actions';
import type { CostRecord, UsageTotals } from './cost';
import type { InputManifest, MissingEvidenceCategory } from './input-manifest';
import type { AnalysisOutput } from './output';
import type {
  CancellationOrigin,
  ProviderFailureCategory,
  ProviderKind,
  ProviderOutcomeCertainty,
} from './provider-types';
import type { SensitiveHit } from './screening';
import type { ValidationResult } from './validation';

export type AnalysisStatus = 'COMPLETED' | 'INSUFFICIENT_EVIDENCE' | 'BLOCKED' | 'FAILED';

export type BlockReason =
  | 'SYNTHETIC_DECLARATION_MISSING'
  | 'SENSITIVE_CONTENT_BLOCKED'
  | 'INPUT_TOKEN_BUDGET_EXCEEDED'
  | 'COST_BUDGET_EXCEEDED'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'UNKNOWN_OUTCOME_UNRESOLVED'
  | 'RE_EXECUTION_NOT_APPLICABLE'
  | 'ANALYSIS_ALREADY_IN_PROGRESS'
  | 'INVALID_REQUEST'
  | 'INVALID_CONFIGURATION';

export type FailureCategory =
  | ProviderFailureCategory
  | 'PROVIDER_REFUSAL'
  | 'OUTPUT_INCOMPLETE'
  | 'RETRY_AFTER_EXCEEDS_DEADLINE';

/** The closed list of failure categories (a stable vocabulary for a future persisted column). */
export const FAILURE_CATEGORIES: readonly FailureCategory[] = [
  'CALLER_CANCELLED',
  'ATTEMPT_TIMEOUT',
  'DEADLINE_EXCEEDED',
  'CONNECTION_FAILED',
  'NETWORK',
  'RATE_LIMITED',
  'QUOTA_EXHAUSTED',
  'UNAVAILABLE',
  'AUTH',
  'REJECTED_REQUEST',
  'MALFORMED_RESPONSE',
  'PROVIDER_CANCELLED',
  'PROVIDER_REFUSAL',
  'OUTPUT_INCOMPLETE',
  'RETRY_AFTER_EXCEEDS_DEADLINE',
  'INTERNAL',
];

export type RetryStoppedBy =
  | 'UNKNOWN_OUTCOME'
  | 'NOT_RETRYABLE'
  | 'ATTEMPTS_EXHAUSTED'
  | 'BUDGET'
  | 'DEADLINE'
  | 'RETRY_AFTER_EXCEEDS_DEADLINE'
  | 'CANCELLED';

export interface ResolvedCitation {
  readonly key: string;
  readonly kind: string;
  readonly evidenceClass: string;
  readonly refs: Readonly<Record<string, string | number | null>>;
  readonly lines: readonly [number, number] | null;
}

export interface FailureRecord {
  readonly category: FailureCategory;
  readonly certainty: ProviderOutcomeCertainty;
  readonly detail: string;
  readonly httpStatus: number | null;
  /** Who ended the call, when it was cancelled. */
  readonly cancellationOrigin: CancellationOrigin | null;
  readonly retryAfterMs: number | null;
  /** Why no further automatic attempt was made. */
  readonly retryStoppedBy: RetryStoppedBy | null;
}

/**
 * Model material that failed validation, kept only for audit. It is untrusted text, never a parsed structure, and is withheld
 * entirely when it would carry sensitive content. A normal consumer reads `output`, which is null for a rejected run.
 */
export interface RejectedOutput {
  readonly untrusted: true;
  readonly sha256: string;
  readonly length: number;
  readonly untrustedText: string | null;
  readonly withheld: 'SENSITIVE_CONTENT' | null;
}

/** A recommended check that passed the approved read-only catalog. The wording comes from the catalog; `purpose` is untrusted advisory prose. */
export interface ApprovedCheck {
  readonly actionId: ActionId;
  readonly safety: 'READ_ONLY';
  readonly summary: string;
  readonly target: string | null;
  readonly purpose: string;
  readonly hypothesisIndexes: readonly number[];
}

/** What an AI result can and cannot be. Constant: it is part of the contract, not a computed claim. */
export interface AuthorityStatement {
  readonly level: 'OBSERVATIONS_AND_HYPOTHESES_ONLY';
  readonly confirmedDiagnosis: false;
  readonly engineerApprovedRca: false;
  /** Citation keys and token checks do not verify that evidence semantically supports a claim. */
  readonly semanticSupportVerified: false;
}

interface RecordCommon {
  readonly schemaVersion: string;
  readonly analysisId: string;
  readonly batchId: string;
  readonly createdAt: string;
  readonly status: AnalysisStatus;
  readonly advisory: true;
  readonly inference: {
    /**
     * `LIVE_PROVIDER` only when the production adapter attested its own transport (no overridden fetch or endpoint) AND a
     * response was received. Anything else that produced a response is `SIMULATED`, whatever the provider claims about itself.
     */
    readonly mode: 'LIVE_PROVIDER' | 'SIMULATED' | 'NONE';
    readonly liveInference: boolean;
    /** Requests handed to the provider adapter (including ones whose outcome is unknown). */
    readonly providerCalls: number;
    readonly notice: string;
  };
  readonly provider: {
    readonly name: string;
    /** What the provider object DECLARES about itself. Not trusted: see `provenance`. */
    readonly claimedKind: ProviderKind;
    readonly modelRequested: string;
    readonly modelResolved: string | null;
    readonly responseId: string | null;
    readonly store: false;
  };
  /** Separates the configured identity, the trusted execution mode and the observed transport. */
  readonly provenance: {
    readonly executionMode: 'SIMULATED' | 'REAL_ATTESTED_TRANSPORT';
    readonly transportAttested: boolean;
    readonly note: string;
  };
  readonly revisions: {
    readonly record: string;
    readonly prompt: string;
    readonly outputSchema: string;
    readonly validationRules: string;
    readonly manifest: string;
    readonly parser: readonly string[];
    readonly pricing: string;
  };
  /** Null when the evidence did not pass screening: a hash of sensitive content is not published either. */
  readonly evidenceSnapshotFingerprint: string | null;
  readonly input: {
    readonly manifestFingerprint: string | null;
    readonly truncated: boolean;
    readonly itemCount: number;
    readonly estimatedInputTokens: number;
    /** Null when the input was blocked as sensitive: rejected content is never carried in a record. */
    readonly manifest: InputManifest | null;
  };
  readonly insufficiency: {
    readonly source: 'PRE_CHECK' | 'MODEL';
    readonly missingCategories: readonly MissingEvidenceCategory[];
    readonly detail: string;
  } | null;
  readonly blocked: {
    readonly reason: BlockReason;
    readonly detail: string;
    readonly hits: readonly SensitiveHit[];
  } | null;
  readonly failure: FailureRecord | null;
  /** Limitations added by the application, whatever the model said. */
  readonly applicationLimitations: readonly string[];
  readonly usage: UsageTotals & { readonly attempts: number; readonly complete: boolean };
  /** Cumulative over the whole execution; unknown cost is never reported as zero. */
  readonly cost: CostRecord;
  readonly latencyMs: number;
  readonly syntheticDataDeclared: boolean;
  readonly authority: AuthorityStatement;
  /** Approved read-only catalog checks of an accepted output; empty for every other record. */
  readonly approvedChecks: readonly ApprovedCheck[];
}

/** VALID and VALID_WITH_WARNINGS: the only variants that expose an accepted analysis. */
export interface AcceptedFields {
  readonly validationStatus: 'VALID' | 'VALID_WITH_WARNINGS';
  readonly output: AnalysisOutput;
  readonly rejectedOutput: null;
  readonly validation: ValidationResult;
  readonly resolvedCitations: readonly ResolvedCitation[];
}
/** REJECTED: no accepted output; the untrusted material, if any, is isolated in `rejectedOutput`. */
export interface RejectedFields {
  readonly validationStatus: 'REJECTED';
  readonly output: null;
  readonly rejectedOutput: RejectedOutput;
  readonly validation: ValidationResult;
  readonly resolvedCitations: readonly [];
}
/** Nothing was validated (blocked, failed or insufficient before any model output existed). */
export interface UnvalidatedFields {
  readonly validationStatus: 'NOT_VALIDATED';
  readonly output: null;
  readonly rejectedOutput: null;
  readonly validation: null;
  readonly resolvedCitations: readonly [];
}

/**
 * The versioned in-memory result of one analysis (`sdris.ai-analysis-record/3`), discriminated by `validationStatus`.
 * It is advisory by construction and never an engineer decision.
 */
export type AnalysisRecord = RecordCommon & (AcceptedFields | RejectedFields | UnvalidatedFields);
