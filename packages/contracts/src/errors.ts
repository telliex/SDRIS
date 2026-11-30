import type { WireVersion } from './primitives';

/**
 * The exchange error contract (S0-07 specification section 6): a type-only catalogue of the 15 existing Investigation
 * error codes, the public `details` allowlist of each, and a transport-independent envelope.
 *
 * What this is not: it does not validate, sanitize or serialize anything, and it does not authorize exposing a raw
 * runtime error object over HTTP or another external transport. Runtime sanitization, input-size limits and the
 * permission-disclosure policy are deferred to future separately authorized API work. A consumer must tolerate error
 * codes and `details` keys that are not listed here; they are not producer contract fields.
 *
 * Never part of any error: an `ActorHandle` or issuer capability, credentials or tokens, internal authorization state,
 * stack traces, arbitrary internal error objects, security-log events, or infrastructure diagnostics.
 */

/** The codes of the access guard (specification S0-06 2.9): returned before any business processing. */
export type AccessErrorCode =
  | 'investigation.unauthenticated'
  | 'investigation.invalid_request_context'
  | 'investigation.permission_denied';

/** Every code a command can answer with: the 15 published codes. Published code strings never change. */
export type InvestigationErrorCode =
  | AccessErrorCode
  | 'investigation.invalid_link_role'
  | 'investigation.invalid_test_stage'
  | 'investigation.invalid_expected_version'
  | 'investigation.uut_mismatch'
  | 'investigation.case_not_found'
  | 'investigation.uut_not_found'
  | 'investigation.attempt_not_found'
  | 'investigation.case_already_exists'
  | 'investigation.uut_already_exists'
  | 'investigation.attempt_already_exists'
  | 'investigation.concurrency_conflict'
  | 'investigation.version_exhausted';

/** The `typeof` tag reported by `invalid_expected_version`; `null` is reported as `'null'`. */
export type ValueTypeTag =
  | 'number'
  | 'string'
  | 'bigint'
  | 'boolean'
  | 'object'
  | 'undefined'
  | 'symbol'
  | 'function'
  | 'null';

/**
 * `concurrency_conflict` has two documented variants and a consumer must not assume `actualVersion` is present.
 * - From the service's version comparison: both versions.
 * - From the repository's atomic compare-and-save race: the expected version only.
 */
export interface ConcurrencyConflictServiceDetails {
  readonly expectedVersion: WireVersion;
  readonly actualVersion: WireVersion;
}
export interface ConcurrencyConflictRepositoryDetails {
  readonly expectedVersion: WireVersion;
  readonly actualVersion?: never;
}

/**
 * The public details allowlist: exactly these keys per code, and nothing else. `undefined` means the code carries no
 * `details`. This is the current exchange contract; it is **not** enforced at runtime.
 */
export interface ErrorDetailsByCode {
  'investigation.unauthenticated': undefined;
  'investigation.invalid_request_context': { readonly field: 'context' | 'correlationId' };
  'investigation.permission_denied': { readonly requiredPermission: string };
  /** The caller's string, or the `typeof` tag of a non-string. Existing behavior, documented, not changed. */
  'investigation.invalid_link_role': { readonly actual: string };
  /** The caller's string, or the `typeof` tag of a non-string. Existing behavior, documented, not changed. */
  'investigation.invalid_test_stage': { readonly actual?: string };
  'investigation.invalid_expected_version': {
    readonly reason: 'not_a_number' | 'not_a_safe_integer' | 'out_of_range';
    readonly minimum: 1;
    readonly maximum: 2147483647;
    readonly actualType: ValueTypeTag;
  };
  /** The domain check carries both ids; the repository check carries no details. */
  'investigation.uut_mismatch': { readonly expected: string; readonly actual: string };
  /** `actual` is the id that was asked for. */
  'investigation.case_not_found': { readonly actual: string };
  'investigation.uut_not_found': { readonly actual: string };
  'investigation.attempt_not_found': { readonly actual: string };
  'investigation.case_already_exists': undefined;
  'investigation.uut_already_exists': undefined;
  'investigation.attempt_already_exists': undefined;
  'investigation.concurrency_conflict':
    ConcurrencyConflictServiceDetails | ConcurrencyConflictRepositoryDetails;
  'investigation.version_exhausted': {
    readonly actualVersion: 2147483647;
    readonly maximumVersion: 2147483647;
  };
}

/** One error of the exchange contract. `message` is for humans and may be reworded; `code` and `details` are contractual. */
export type ExchangeError<TCode extends InvestigationErrorCode = InvestigationErrorCode> =
  TCode extends InvestigationErrorCode
    ? {
        readonly code: TCode;
        readonly message: string;
        readonly details?: ErrorDetailsByCode[TCode];
        /** Only when a producer sets it; the Investigation module does not set it today. */
        readonly correlationId?: string;
      }
    : never;

/** The success half of the transport-independent envelope. It mirrors `Result`'s `ok` arm. */
export interface ExchangeSuccess<TValue> {
  readonly ok: true;
  readonly value: TValue;
}

/** The failure half of the envelope. It mirrors `Result`'s `err` arm. */
export interface ExchangeFailure<TCode extends InvestigationErrorCode = InvestigationErrorCode> {
  readonly ok: false;
  readonly error: ExchangeError<TCode>;
}

/** The transport-independent success or error envelope. It names no HTTP status, header or body format. */
export type ExchangeResult<TValue, TCode extends InvestigationErrorCode = InvestigationErrorCode> =
  ExchangeSuccess<TValue> | ExchangeFailure<TCode>;
