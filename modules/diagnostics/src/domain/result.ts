import type {
  ProviderFailureCategory,
  ProviderKind,
  ProviderOutcomeCertainty,
} from '../application/provider-port';
import type { InputManifest, MissingEvidenceCategory } from './input-manifest';
import type { AnalysisOutput } from './output';
import type { SensitiveHit } from './screening';
import type { ValidationResult, ValidationStatus } from './validation';

export type AnalysisStatus = 'COMPLETED' | 'INSUFFICIENT_EVIDENCE' | 'BLOCKED' | 'FAILED';

export type BlockReason =
  | 'SYNTHETIC_DECLARATION_MISSING'
  | 'SENSITIVE_CONTENT_BLOCKED'
  | 'INPUT_TOKEN_BUDGET_EXCEEDED'
  | 'COST_BUDGET_EXCEEDED'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'INVALID_CONFIGURATION';

export type FailureCategory =
  | ProviderFailureCategory
  | 'PROVIDER_REFUSAL'
  | 'OUTPUT_INCOMPLETE'
  | 'DEADLINE_EXCEEDED'
  | 'INTERNAL';

export interface ResolvedCitation {
  readonly key: string;
  readonly kind: string;
  readonly refs: Readonly<Record<string, string | number | null>>;
  readonly lines: readonly [number, number] | null;
}

/**
 * The versioned in-memory result of one analysis (`sdris.ai-analysis-record/1`). It is the contract an independent validation
 * project will read once a protected API exposes it. It is advisory by construction and never an engineer decision.
 */
export interface AnalysisRecord {
  readonly schemaVersion: string;
  readonly analysisId: string;
  readonly batchId: string;
  readonly createdAt: string;
  readonly status: AnalysisStatus;
  /** Independent of `status`: a COMPLETED run may still be REJECTED by validation. */
  readonly validationStatus: ValidationStatus;
  readonly advisory: true;
  readonly inference: {
    /** `LIVE_PROVIDER` only when a real provider returned a response; a scripted test double is `DETERMINISTIC_TEST`. */
    readonly mode: 'LIVE_PROVIDER' | 'DETERMINISTIC_TEST' | 'NONE';
    readonly liveInference: boolean;
    readonly providerCalls: number;
    readonly notice: string;
  };
  readonly provider: {
    readonly name: string;
    readonly kind: ProviderKind;
    readonly modelRequested: string;
    readonly modelResolved: string | null;
    readonly responseId: string | null;
    readonly store: false;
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
  readonly evidenceSnapshotFingerprint: string;
  readonly input: {
    readonly manifestFingerprint: string;
    readonly truncated: boolean;
    readonly itemCount: number;
    readonly estimatedInputTokens: number;
    readonly manifest: InputManifest;
  };
  /** The validated output, or null when the run did not produce one that passed shape validation. */
  readonly output: AnalysisOutput | null;
  /** Bounded raw model text kept for inspection only when the output failed shape validation. */
  readonly rejectedOutputText: string | null;
  readonly resolvedCitations: readonly ResolvedCitation[];
  readonly validation: ValidationResult | null;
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
  readonly failure: {
    readonly category: FailureCategory;
    readonly certainty: ProviderOutcomeCertainty | 'NOT_APPLICABLE';
    readonly detail: string;
    readonly httpStatus: number | null;
  } | null;
  /** Limitations added by the application, whatever the model said. */
  readonly applicationLimitations: readonly string[];
  readonly usage: {
    readonly attempts: number;
    readonly reported: boolean;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly reasoningTokens: number | null;
    readonly totalTokens: number | null;
    readonly estimatedCostUsd: number | null;
  };
  readonly latencyMs: number;
  readonly syntheticDataDeclared: boolean;
}
