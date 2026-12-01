import type { ExchangeResult, AccessErrorCode, InvestigationErrorCode } from './errors';
import type { WireId, WireTimestamp, WireVersion } from './primitives';

/**
 * Exchange contracts of the seven Investigation operations (S0-07, unstable 0.x).
 *
 * The Investigation application and domain contracts (`InvestigationService` and the types of `@sdris/investigation`)
 * remain authoritative for what each operation does; these types only describe what crosses a boundary. The request
 * context and the correlation label are transport metadata and are not fields of any request type, and no actor
 * handle, credential or permission appears here.
 *
 * These are TypeScript types. They are not runtime validation, and no mapper, serializer or HTTP binding exists.
 */

/** The closed vocabularies of the responses. The requests accept any string, because the service validates them. */
export type LinkRoleName = 'INITIAL_FAILURE' | 'RETEST' | 'SUPPORTING' | 'CONTEXT';
export type TestStageName = 'IST' | 'SAT';

export interface UutRefDto {
  readonly entityType: 'UUT';
  readonly id: WireId;
}

/** An absent optional property is omitted. */
export interface UutDto {
  readonly id: WireId;
  readonly serialNumber?: string;
  readonly hostname?: string;
  readonly createdAt: WireTimestamp;
}

export interface TestAttemptDto {
  readonly id: WireId;
  readonly uut: UutRefDto;
  readonly stage: TestStageName;
  readonly externalExecutionReference?: string;
  readonly registeredAt: WireTimestamp;
}

export interface CaseTestAttemptLinkDto {
  readonly caseId: WireId;
  readonly attemptId: WireId;
  readonly uut: UutRefDto;
  readonly role: LinkRoleName;
  readonly linkedAt: WireTimestamp;
}

export interface InvestigationCaseDto {
  readonly id: WireId;
  readonly uut: UutRefDto;
  readonly openedAt: WireTimestamp;
  readonly version: WireVersion;
  /** In the service's retrieval order. */
  readonly links: readonly CaseTestAttemptLinkDto[];
}

export interface LinkResultDto {
  /** The case version after the operation; unchanged for an idempotent duplicate. */
  readonly version: WireVersion;
  readonly link: CaseTestAttemptLinkDto;
  /** False when an identical link already existed: nothing was written. */
  readonly created: boolean;
}

/** Errors a read can answer with: the access guard only. Absence is a success, never an error. */
export type ReadErrorCode = AccessErrorCode;
/** Errors a command can answer with: the 15 published codes (the service types them as one union). */
export type CommandErrorCode = InvestigationErrorCode;

/** Needs `investigation.uut.register`. */
export interface RegisterUutRequest {
  readonly serialNumber?: string;
  readonly hostname?: string;
}
export type RegisterUutResponse = ExchangeResult<UutDto, CommandErrorCode>;

/** Needs `investigation.read`. */
export interface GetUutRequest {
  readonly id: WireId;
}
/** An absent UUT is `ok(null)`. */
export type GetUutResponse = ExchangeResult<UutDto | null, ReadErrorCode>;

/** Needs `investigation.attempt.register`. `stage` is validated by the service (`IST` or `SAT`). */
export interface RegisterTestAttemptRequest {
  readonly uutId: WireId;
  readonly stage: string;
  readonly externalExecutionReference?: string;
}
export type RegisterTestAttemptResponse = ExchangeResult<TestAttemptDto, CommandErrorCode>;

/** Needs `investigation.read`. */
export interface GetTestAttemptRequest {
  readonly id: WireId;
}
/** An absent attempt is `ok(null)`. */
export type GetTestAttemptResponse = ExchangeResult<TestAttemptDto | null, ReadErrorCode>;

/** Needs `investigation.case.open`. */
export interface OpenCaseRequest {
  readonly uut: UutRefDto;
}
export type OpenCaseResponse = ExchangeResult<InvestigationCaseDto, CommandErrorCode>;

/** Needs `investigation.read`. */
export interface GetCaseRequest {
  readonly id: WireId;
}
/** An absent case is `ok(null)`. */
export type GetCaseResponse = ExchangeResult<InvestigationCaseDto | null, ReadErrorCode>;

/**
 * Needs `investigation.case.link_attempt`. `role` is validated by the service. `expectedVersion` is required and is
 * validated at runtime by the service (`invalid_expected_version`); this type does not duplicate that check.
 */
export interface LinkAttemptRequest {
  readonly caseId: WireId;
  readonly attemptId: WireId;
  readonly role: string;
  readonly expectedVersion: WireVersion;
}
export type LinkAttemptResponse = ExchangeResult<LinkResultDto, CommandErrorCode>;
