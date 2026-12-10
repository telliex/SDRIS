import type {
  CancellationOrigin,
  ProviderFailureCategory,
  ProviderKind,
  ProviderOutcomeCertainty,
  ProviderUsage,
} from '../domain/provider-types';
import { NO_USAGE } from '../domain/provider-types';

export { NO_USAGE };

export type {
  ProviderUsage,
  CancellationOrigin,
  ProviderFailureCategory,
  ProviderKind,
  ProviderOutcomeCertainty,
} from '../domain/provider-types';

export interface ProviderRequest {
  readonly model: string;
  readonly instructions: string;
  readonly input: string;
  readonly outputSchema: {
    readonly name: string;
    readonly schema: Readonly<Record<string, unknown>>;
  };
  readonly maxOutputTokens: number;
}

interface ResultBase {
  readonly modelResolved: string | null;
  readonly responseId: string | null;
  readonly usage: ProviderUsage;
}
/** The provider returned content. It is untrusted text until validated. */
export interface ProviderCompleted extends ResultBase {
  readonly kind: 'COMPLETED';
  readonly outputText: string;
}
/** The model declined to answer. There is no structured output. */
export interface ProviderRefused extends ResultBase {
  readonly kind: 'REFUSED';
  readonly refusalText: string;
}
/** The provider stopped before finishing (for example the output-token limit). Any partial text is never parsed. */
export interface ProviderIncomplete extends ResultBase {
  readonly kind: 'INCOMPLETE';
  readonly reason: string | null;
}
export type ProviderResult = ProviderCompleted | ProviderRefused | ProviderIncomplete;

export class ProviderError extends Error {
  constructor(
    readonly category: ProviderFailureCategory,
    readonly certainty: ProviderOutcomeCertainty,
    /** Safe, short text: a category and an HTTP status at most. Never a response body, a header or a key. */
    detail: string,
    readonly options: {
      readonly httpStatus?: number;
      readonly retryAfterMs?: number;
      readonly cancellationOrigin?: CancellationOrigin;
    } = {},
  ) {
    super(detail);
    this.name = 'ProviderError';
  }
  /**
   * Automatic retry is permitted only when the request is DEFINITELY known not to have been processed (an explicit
   * rate-limit response, or a connection that failed before anything was sent). An unknown outcome is never retried.
   */
  get retryable(): boolean {
    return (
      this.certainty === 'DEFINITE_NOT_PROCESSED' &&
      (this.category === 'RATE_LIMITED' || this.category === 'CONNECTION_FAILED')
    );
  }
}

/**
 * Port for one model call (a single attempt). Retries, deadlines and budgets belong to the runner so that every provider is
 * governed identically; an adapter only translates one request and classifies its failure.
 */
export interface AIAnalysisProvider {
  readonly name: string;
  /** `REAL` for a network provider; `DETERMINISTIC_TEST` for a scripted test double. Recorded in every result. */
  readonly kind: ProviderKind;
  analyze(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult>;
}
