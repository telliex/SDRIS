/** Provider-facing vocabulary shared by the domain result contract and the application port (kept in the domain so it does not depend upward). */
export type ProviderKind = 'REAL' | 'DETERMINISTIC_TEST';

/** Who or what ended a call: the caller, the per-attempt timeout, or the overall execution deadline. */
export type CancellationOrigin = 'CALLER' | 'ATTEMPT_TIMEOUT' | 'EXECUTION_DEADLINE';

export type ProviderFailureCategory =
  | 'CALLER_CANCELLED'
  | 'ATTEMPT_TIMEOUT'
  | 'DEADLINE_EXCEEDED'
  | 'CONNECTION_FAILED'
  | 'NETWORK'
  | 'RATE_LIMITED'
  | 'QUOTA_EXHAUSTED'
  | 'UNAVAILABLE'
  | 'AUTH'
  | 'REJECTED_REQUEST'
  | 'MALFORMED_RESPONSE'
  | 'PROVIDER_CANCELLED'
  | 'INTERNAL';

/**
 * What is known about whether the provider processed (and may have billed) the request:
 *  - DEFINITE_NOT_PROCESSED: established that nothing was processed (an explicit HTTP 4xx rejection including 429, a failure
 *    before any byte was sent such as a refused connection, or a cancellation before the call started).
 *  - UNKNOWN: anything else that may have reached the provider (timeout, reset, cancellation in flight, 5xx, ambiguous error).
 *    If non-processing cannot be demonstrated, the outcome is UNKNOWN.
 *  - PROCESSED: a successful response arrived but could not be used.
 */
export type ProviderOutcomeCertainty = 'DEFINITE_NOT_PROCESSED' | 'UNKNOWN' | 'PROCESSED';

/** The reason carried by an `AbortSignal` so an adapter can tell why a call was cancelled. */
export class CancellationReason extends Error {
  constructor(readonly origin: CancellationOrigin) {
    super(`The call was cancelled (${origin}).`);
    this.name = 'CancellationReason';
  }
}

export const cancellationOriginOf = (signal: AbortSignal): CancellationOrigin =>
  signal.reason instanceof CancellationReason ? signal.reason.origin : 'CALLER';

export const categoryForCancellation = (origin: CancellationOrigin): ProviderFailureCategory =>
  origin === 'CALLER'
    ? 'CALLER_CANCELLED'
    : origin === 'ATTEMPT_TIMEOUT'
      ? 'ATTEMPT_TIMEOUT'
      : 'DEADLINE_EXCEEDED';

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
