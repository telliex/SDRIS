import type {
  GetCaseRequest,
  GetTestAttemptRequest,
  GetUutRequest,
  InvestigationErrorCode,
  LinkAttemptRequest,
  OpenCaseRequest,
  RegisterTestAttemptRequest,
  RegisterUutRequest,
} from '@sdris/contracts';

/**
 * Types of the S0-08 synthetic fixtures. Everything here is test data: a scenario is a declared input with an
 * expected outcome class, not verified runtime behavior, and nothing in this package validates anything at runtime
 * on behalf of production code. Principals are named by key only; no credential, handle or permission appears.
 */

export type EntityKind = 'UUT' | 'TestAttempt' | 'InvestigationCase';

/** Symbolic references of entities that exist in the fixture registry (specification 4.3). */
export type FixtureEntityRef =
  | 'uut.A'
  | 'uut.B'
  | 'uut.C'
  | 'attempt.A1'
  | 'attempt.A2'
  | 'attempt.B1'
  | 'case.A'
  | 'case.A.after_A1'
  | 'case.A.linked'
  | 'link.A1'
  | 'link.A2';

/** Symbolic references of ids that name entities which must not exist. */
export type MissingEntityRef = 'missing.uut' | 'missing.attempt' | 'missing.case';

export type EntityRef = FixtureEntityRef | MissingEntityRef;

/** A link has no id of its own (it is identified by its case and attempt), so it has no entry in the id map. */
export type IdentifiedEntityRef = Exclude<EntityRef, 'link.A1' | 'link.A2'>;

export type PrincipalKey = 'fixture-engineer' | 'fixture-reader' | 'fixture-automation';

export type Operation =
  | 'registerUut'
  | 'getUut'
  | 'registerTestAttempt'
  | 'getTestAttempt'
  | 'openCase'
  | 'getCase'
  | 'linkAttempt';

export type ScenarioClass =
  | 'valid'
  | 'invalid_input'
  | 'access'
  | 'missing_entity'
  | 'duplicate'
  | 'conflict'
  | 'cross_uut'
  | 'exhaustion';

/** The committed audit action categories; `investigation.<category>` is the public audit action. */
export type AuditActionCategory =
  'uut_registered' | 'test_attempt_registered' | 'case_opened' | 'attempt_linked';

/** Setup a scenario needs that S0-08 declares but does not execute (specification 6.1). */
export type ScenarioRequirement = 'id_collision' | 'version_at_maximum' | 'concurrent_race';

export type ScenarioOutcome =
  { readonly kind: 'success' } | { readonly kind: 'error'; readonly code: InvestigationErrorCode };

export interface RequestByOperation {
  readonly registerUut: RegisterUutRequest;
  readonly getUut: GetUutRequest;
  readonly registerTestAttempt: RegisterTestAttemptRequest;
  readonly getTestAttempt: GetTestAttemptRequest;
  readonly openCase: OpenCaseRequest;
  readonly getCase: GetCaseRequest;
  readonly linkAttempt: LinkAttemptRequest;
}

export type RequestOf<TOperation extends Operation> = RequestByOperation[TOperation];

interface ScenarioBase<TOperation extends Operation> {
  /** For example `RU-01`. */
  readonly id: string;
  readonly operation: TOperation;
  readonly class: ScenarioClass;
  readonly description: string;
  /** `none` means no actor handle is presented. */
  readonly principal: PrincipalKey | 'none';
  /** `invalid` means a free-text correlation label that the request context rejects. */
  readonly correlation: 'valid' | 'invalid';
  readonly givenEntities: readonly EntityRef[];
  readonly outcome: ScenarioOutcome;
  /** Committed audit action categories expected; empty otherwise. */
  readonly audit: readonly AuditActionCategory[];
  readonly requires?: ScenarioRequirement;
}

/** An ordinary scenario: the request is the unmodified S0-07 request type of its operation, without a cast. */
export interface OrdinaryScenario<
  TOperation extends Operation = Operation,
> extends ScenarioBase<TOperation> {
  readonly request: RequestOf<TOperation>;
  readonly inputKind?: undefined;
}

/**
 * The only inputs the S0-07 request types cannot express (F11): `expectedVersion` omitted or not a number.
 * Test data, not production validation. Limited to LA-07a and LA-07b.
 */
export interface InvalidByTypeLinkRequest {
  readonly caseId: string;
  readonly attemptId: string;
  readonly role: string;
  readonly expectedVersion?: unknown;
}

export interface InvalidByTypeScenario extends ScenarioBase<'linkAttempt'> {
  readonly inputKind: 'invalid_by_type';
  readonly request: InvalidByTypeLinkRequest;
}

/** A `concurrent_race` scenario: an ordered pair of requests of the operation's type. */
export interface RaceScenario extends ScenarioBase<'linkAttempt'> {
  readonly requires: 'concurrent_race';
  readonly request: readonly [LinkAttemptRequest, LinkAttemptRequest];
  readonly inputKind?: undefined;
}

export type Scenario =
  | OrdinaryScenario<'registerUut'>
  | OrdinaryScenario<'getUut'>
  | OrdinaryScenario<'registerTestAttempt'>
  | OrdinaryScenario<'getTestAttempt'>
  | OrdinaryScenario<'openCase'>
  | OrdinaryScenario<'getCase'>
  | OrdinaryScenario<'linkAttempt'>
  | InvalidByTypeScenario
  | RaceScenario;
