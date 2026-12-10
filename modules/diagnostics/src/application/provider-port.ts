export type ProviderKind = 'REAL' | 'DETERMINISTIC_TEST';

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

export interface ProviderUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly totalTokens: number | null;
}

export const NO_USAGE: ProviderUsage = {
  inputTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  totalTokens: null,
};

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

export type ProviderFailureCategory =
  | 'TIMEOUT'
  | 'NETWORK'
  | 'ABORTED'
  | 'RATE_LIMITED'
  | 'QUOTA_EXHAUSTED'
  | 'UNAVAILABLE'
  | 'AUTH'
  | 'REJECTED_REQUEST'
  | 'MALFORMED_RESPONSE';

/**
 * What is known about whether the provider processed (and may have billed) the request:
 *  - DEFINITE_NOT_PROCESSED: the provider answered with a rejection (HTTP 4xx including 429); nothing was processed.
 *  - UNKNOWN: a timeout, a lost connection, an abort or a 5xx; the request may or may not have been processed.
 *  - PROCESSED: a successful response arrived but could not be used.
 */
export type ProviderOutcomeCertainty = 'DEFINITE_NOT_PROCESSED' | 'UNKNOWN' | 'PROCESSED';

export class ProviderError extends Error {
  constructor(
    readonly category: ProviderFailureCategory,
    readonly certainty: ProviderOutcomeCertainty,
    /** Safe, short text: a category and an HTTP status at most. Never a response body, a header or a key. */
    detail: string,
    readonly options: { readonly httpStatus?: number; readonly retryAfterMs?: number } = {},
  ) {
    super(detail);
    this.name = 'ProviderError';
  }
  get retryable(): boolean {
    return (
      this.category === 'TIMEOUT' ||
      this.category === 'NETWORK' ||
      this.category === 'RATE_LIMITED' ||
      this.category === 'UNAVAILABLE'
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
