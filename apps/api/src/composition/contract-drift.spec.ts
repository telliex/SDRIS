import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  AccessErrorCode,
  CaseTestAttemptLinkDto,
  CommandErrorCode,
  ConcurrencyConflictRepositoryDetails,
  ConcurrencyConflictServiceDetails,
  ErrorDetailsByCode,
  ExchangeError,
  GetCaseRequest,
  GetCaseResponse,
  GetTestAttemptRequest,
  GetTestAttemptResponse,
  GetUutRequest,
  GetUutResponse,
  InvestigationCaseDto,
  InvestigationErrorCode,
  LinkAttemptRequest,
  LinkAttemptResponse,
  LinkResultDto,
  LinkRoleName,
  OpenCaseRequest,
  OpenCaseResponse,
  ReadErrorCode,
  RegisterTestAttemptRequest,
  RegisterTestAttemptResponse,
  RegisterUutRequest,
  RegisterUutResponse,
  TestAttemptDto,
  TestStageName,
  UutDto,
  UutRefDto,
} from '@sdris/contracts';
import type {
  AccessError,
  CaseTestAttemptLink,
  InvestigationCase,
  InvestigationService,
  InvestigationServiceError,
  LinkResult,
  LinkRole,
  TestAttempt,
  TestStage,
  Uut,
  UutRef,
} from '@sdris/investigation';

/**
 * Contract drift checks (S0-07, specification section 8), at application level: `apps/api` may see both the public
 * Investigation types and `@sdris/contracts`, and the dependency direction is not changed.
 *
 * Almost everything here is a TYPE assertion, enforced by `pnpm typecheck` (a failing assertion is a compile error, so
 * the drift cannot be merged while typecheck is green). The runtime tests only exercise the small guards that exist at
 * runtime in this file. **None of this is runtime validation of the contracts or evidence of wire conformance.**
 */

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The members of an error union whose `code` type includes `C` (some members carry a union of codes). */
type ErrorsWithCode<E, C extends string> = E extends { readonly code: infer K }
  ? [C] extends [K]
    ? E
    : never
  : never;
type SourceDetails<C extends InvestigationErrorCode> = NonNullable<
  ErrorsWithCode<InvestigationServiceError, C> extends infer E
    ? E extends { readonly details?: infer D }
      ? D
      : never
    : never
>;
type ContractDetails<C extends InvestigationErrorCode> = NonNullable<ErrorDetailsByCode[C]>;

/**
 * Keys that the shared source typing declares but the code does not emit. `invalid_link_role` and `uut_mismatch` share
 * `InvestigationDomainError` (`expected?` and `actual?`), and the repository's `uut_mismatch` and `*_already_exists` share
 * one loose details type (`expectedVersion?`, `actualVersion?`) with `concurrency_conflict`. The allowlist names what is emitted.
 */
type SourceTypingSlack = {
  'investigation.invalid_link_role': 'expected';
  'investigation.uut_mismatch': 'expectedVersion' | 'actualVersion';
  'investigation.case_already_exists': 'expectedVersion' | 'actualVersion';
  'investigation.uut_already_exists': 'expectedVersion' | 'actualVersion';
  'investigation.attempt_already_exists': 'expectedVersion' | 'actualVersion';
};
type Slack<C extends InvestigationErrorCode> = C extends keyof SourceTypingSlack
  ? SourceTypingSlack[C]
  : never;

// ---- 1. The error catalogue equals the published codes (15), both ways ---------------------------------------------
export type CatalogueEqualsServiceCodes = Expect<
  Equal<InvestigationErrorCode, InvestigationServiceError['code']>
>;
export type CommandCodesEqualServiceCodes = Expect<
  Equal<CommandErrorCode, InvestigationServiceError['code']>
>;
export type AccessCodesEqualAccessErrorCodes = Expect<Equal<AccessErrorCode, AccessError['code']>>;
export type ReadCodesEqualAccessErrorCodes = Expect<Equal<ReadErrorCode, AccessError['code']>>;

// ---- 2. The public details allowlist drifts from neither side --------------------------------------------------------
type DetailsAreProducible = {
  [C in InvestigationErrorCode]: [ContractDetails<C>] extends [SourceDetails<C>] ? true : false;
};
export type EveryAllowlistedDetailIsProducible = Expect<
  Equal<DetailsAreProducible[InvestigationErrorCode], true>
>;
type UndocumentedSourceKeys = {
  [C in InvestigationErrorCode]: Exclude<
    KeysOfUnion<SourceDetails<C>>,
    KeysOfUnion<ContractDetails<C>> | Slack<C>
  >;
};
export type NoSourceKeyIsMissingFromTheAllowlist = Expect<
  Equal<UndocumentedSourceKeys[InvestigationErrorCode], never>
>;
type NonProducibleContractKeys = {
  [C in InvestigationErrorCode]: Exclude<
    KeysOfUnion<ContractDetails<C>>,
    KeysOfUnion<SourceDetails<C>>
  >;
};
export type NoAllowlistKeyIsOutsideTheSource = Expect<
  Equal<NonProducibleContractKeys[InvestigationErrorCode], never>
>;
/** Codes with no details in the allowlist must have none in the source either. */
type CodesWithoutDetails = {
  [C in InvestigationErrorCode]: [ErrorDetailsByCode[C]] extends [undefined] ? C : never;
}[InvestigationErrorCode];
export type DetailLessCodesAreExactlyTheExpectedFour = Expect<
  Equal<
    CodesWithoutDetails,
    | 'investigation.unauthenticated'
    | 'investigation.case_already_exists'
    | 'investigation.uut_already_exists'
    | 'investigation.attempt_already_exists'
  >
>;
/** Both `concurrency_conflict` variants are present and distinguishable by `actualVersion`. */
type ConflictDetails = NonNullable<ExchangeError<'investigation.concurrency_conflict'>['details']>;
type ServiceVariant = Extract<ConflictDetails, { readonly actualVersion: number }>;
type RepositoryVariant = Exclude<ConflictDetails, ServiceVariant>;
export type ServiceConflictVariantExists = Expect<
  Equal<ServiceVariant, ConcurrencyConflictServiceDetails>
>;
export type RepositoryConflictVariantExists = Expect<
  Equal<RepositoryVariant, ConcurrencyConflictRepositoryDetails>
>;

// ---- 3. Entity shapes: same keys, same optionality, and the source is assignable to the wire shape -----------------
type SameShape<Source, Dto> =
  Equal<keyof Source, keyof Dto> extends true
    ? Equal<OptionalKeys<Source>, OptionalKeys<Dto>> extends true
      ? [Source] extends [Dto]
        ? true
        : false
      : false
    : false;
export type UutShape = Expect<SameShape<Uut, UutDto>>;
export type TestAttemptShape = Expect<SameShape<TestAttempt, TestAttemptDto>>;
export type LinkShape = Expect<SameShape<CaseTestAttemptLink, CaseTestAttemptLinkDto>>;
export type CaseShape = Expect<SameShape<InvestigationCase, InvestigationCaseDto>>;
export type LinkResultShape = Expect<SameShape<LinkResult, LinkResultDto>>;
export type UutRefShape = Expect<SameShape<UutRef, UutRefDto>>;
export type RoleVocabulary = Expect<Equal<LinkRole, LinkRoleName>>;
export type StageVocabulary = Expect<Equal<TestStage, TestStageName>>;

// ---- 4. Requests: the service command, minus identity, is the request -----------------------------------------------
type CommandOf<M extends keyof InvestigationService> = Parameters<InvestigationService[M]>[1];
type ShapeOfCommand<Command, Request> = SameShape<Mutable<Command>, Mutable<Request>>;
export type RegisterUutRequestShape = Expect<
  ShapeOfCommand<CommandOf<'registerUut'>, RegisterUutRequest>
>;
export type RegisterTestAttemptRequestShape = Expect<
  ShapeOfCommand<CommandOf<'registerTestAttempt'>, RegisterTestAttemptRequest>
>;
export type OpenCaseRequestShape = Expect<ShapeOfCommand<CommandOf<'openCase'>, OpenCaseRequest>>;
export type LinkAttemptRequestShape = Expect<
  ShapeOfCommand<CommandOf<'linkAttempt'>, LinkAttemptRequest>
>;
export type GetUutRequestShape = Expect<
  [CommandOf<'getUut'>] extends [GetUutRequest['id']] ? true : false
>;
export type GetTestAttemptRequestShape = Expect<
  [CommandOf<'getTestAttempt'>] extends [GetTestAttemptRequest['id']] ? true : false
>;
export type GetCaseRequestShape = Expect<
  [CommandOf<'getCase'>] extends [GetCaseRequest['id']] ? true : false
>;
export type RequestsCarryNoIdentity = Expect<
  Equal<
    Extract<
      | keyof RegisterUutRequest
      | keyof RegisterTestAttemptRequest
      | keyof OpenCaseRequest
      | keyof LinkAttemptRequest,
      'actor' | 'context' | 'correlationId'
    >,
    never
  >
>;

// ---- 5. Responses: the value, the absence rule and the error codes of every operation --------------------------------
type ResultOf<M extends keyof InvestigationService> = Awaited<ReturnType<InvestigationService[M]>>;
type ValueOf<R> = R extends { readonly ok: true; readonly value: infer V } ? V : never;
type ErrorCodeOf<R> = R extends { readonly ok: false; readonly error: infer E }
  ? E extends { readonly code: infer K }
    ? K
    : never
  : never;
/** A read answers `ok(undefined)` in process and `ok(null)` in the exchange contract; nothing else differs. */
type Absent<V> = V extends undefined ? null : V;
type HasNull<V> = null extends V ? true : false;
type Operation<S, W> = [Absent<ValueOf<S>>] extends [ValueOf<W>]
  ? Equal<HasNull<Absent<ValueOf<S>>>, HasNull<ValueOf<W>>> extends true
    ? Equal<ErrorCodeOf<S>, ErrorCodeOf<W>>
    : false
  : false;
export type RegisterUutResponseShape = Expect<
  Operation<ResultOf<'registerUut'>, RegisterUutResponse>
>;
export type GetUutResponseShape = Expect<Operation<ResultOf<'getUut'>, GetUutResponse>>;
export type RegisterTestAttemptResponseShape = Expect<
  Operation<ResultOf<'registerTestAttempt'>, RegisterTestAttemptResponse>
>;
export type GetTestAttemptResponseShape = Expect<
  Operation<ResultOf<'getTestAttempt'>, GetTestAttemptResponse>
>;
export type OpenCaseResponseShape = Expect<Operation<ResultOf<'openCase'>, OpenCaseResponse>>;
export type GetCaseResponseShape = Expect<Operation<ResultOf<'getCase'>, GetCaseResponse>>;
export type LinkAttemptResponseShape = Expect<
  Operation<ResultOf<'linkAttempt'>, LinkAttemptResponse>
>;

// ---- 6. Forbidden fields never appear anywhere in a contract type ---------------------------------------------------
type DeepKeys<T> = T extends readonly (infer U)[]
  ? DeepKeys<U>
  : T extends object
    ? { [K in keyof T & string]: K | DeepKeys<T[K]> }[keyof T & string]
    : never;
type ForbiddenKey =
  | 'actor'
  | 'actorHandle'
  | 'handle'
  | 'credential'
  | 'credentials'
  | 'token'
  | 'tokens'
  | 'permissions'
  | 'claims'
  | 'stack'
  | 'stackTrace'
  | 'cause'
  | 'secret'
  | 'password';
type EveryContractShape =
  | UutDto
  | TestAttemptDto
  | InvestigationCaseDto
  | LinkResultDto
  | RegisterUutRequest
  | GetUutRequest
  | RegisterTestAttemptRequest
  | GetTestAttemptRequest
  | OpenCaseRequest
  | GetCaseRequest
  | LinkAttemptRequest
  | RegisterUutResponse
  | GetUutResponse
  | RegisterTestAttemptResponse
  | GetTestAttemptResponse
  | OpenCaseResponse
  | GetCaseResponse
  | LinkAttemptResponse
  | ExchangeError;
export type NoForbiddenFieldAnywhere = Expect<
  Equal<Extract<DeepKeys<EveryContractShape>, ForbiddenKey>, never>
>;

// ---- Runtime: the guards that exist in this file --------------------------------------------------------------------
/** The catalogue as data, tied to the type: a missing or extra code is a compile error. */
export const CATALOGUE = {
  'investigation.unauthenticated': true,
  'investigation.invalid_request_context': true,
  'investigation.permission_denied': true,
  'investigation.invalid_link_role': true,
  'investigation.invalid_test_stage': true,
  'investigation.invalid_expected_version': true,
  'investigation.uut_mismatch': true,
  'investigation.case_not_found': true,
  'investigation.uut_not_found': true,
  'investigation.attempt_not_found': true,
  'investigation.case_already_exists': true,
  'investigation.uut_already_exists': true,
  'investigation.attempt_already_exists': true,
  'investigation.concurrency_conflict': true,
  'investigation.version_exhausted': true,
} as const satisfies Record<InvestigationErrorCode, true>;

const FORBIDDEN_KEYS: readonly ForbiddenKey[] = [
  'actor',
  'actorHandle',
  'handle',
  'credential',
  'credentials',
  'token',
  'tokens',
  'permissions',
  'claims',
  'stack',
  'stackTrace',
  'cause',
  'secret',
  'password',
];
/** Test-local scan used by the integration conformance test too. */
export const findForbiddenKeys = (value: unknown, path = '$'): string[] => {
  if (Array.isArray(value)) return value.flatMap((v, i) => findForbiddenKeys(v, `${path}[${i}]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...((FORBIDDEN_KEYS as readonly string[]).includes(key) ? [`${path}.${key}`] : []),
    ...findForbiddenKeys(child, `${path}.${key}`),
  ]);
};

describe('contract drift guards (runtime part)', () => {
  it('the catalogue lists exactly the 15 published error codes, all in the investigation namespace', () => {
    const codes = Object.keys(CATALOGUE);
    assert.equal(codes.length, 15);
    assert.equal(new Set(codes).size, 15);
    assert.ok(codes.every((c) => /^investigation\.[a-z_]+$/.test(c)));
  });

  it('the forbidden-field scan finds a handle, a permission list or a stack anywhere in a payload', () => {
    assert.deepEqual(findForbiddenKeys({ ok: true, value: { id: 'x' } }), []);
    assert.deepEqual(
      findForbiddenKeys({ ok: false, error: { code: 'c', details: { actor: {} } } }),
      ['$.error.details.actor'],
    );
    assert.deepEqual(findForbiddenKeys({ links: [{ permissions: [] }, { ok: 1 }] }), [
      '$.links[0].permissions',
    ]);
    assert.deepEqual(findForbiddenKeys({ error: { stack: 's', token: 't' } }), [
      '$.error.stack',
      '$.error.token',
    ]);
  });
});
