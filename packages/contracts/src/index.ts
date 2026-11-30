/**
 * `@sdris/contracts`: public exchange contracts (S0-07, unstable `0.x`). Types only: this entrypoint exports no value,
 * so importing it adds no runtime code. Nothing here validates, serializes, maps or serves anything.
 */
export type { WireId, WireTimestamp, WireVersion } from './primitives';
export type {
  AccessErrorCode,
  ConcurrencyConflictRepositoryDetails,
  ConcurrencyConflictServiceDetails,
  ErrorDetailsByCode,
  ExchangeError,
  ExchangeFailure,
  ExchangeResult,
  ExchangeSuccess,
  InvestigationErrorCode,
  ValueTypeTag,
} from './errors';
export type {
  CaseTestAttemptLinkDto,
  CommandErrorCode,
  GetCaseRequest,
  GetCaseResponse,
  GetTestAttemptRequest,
  GetTestAttemptResponse,
  GetUutRequest,
  GetUutResponse,
  InvestigationCaseDto,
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
} from './investigation';
