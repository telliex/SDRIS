import type { InvestigationErrorCode, LinkAttemptRequest } from '@sdris/contracts';
import { entityId } from './entities';
import type {
  AuditActionCategory,
  EntityRef,
  IdentifiedEntityRef,
  InvalidByTypeLinkRequest,
  InvalidByTypeScenario,
  Operation,
  OrdinaryScenario,
  PrincipalKey,
  RaceScenario,
  RequestOf,
  Scenario,
  ScenarioClass,
  ScenarioOutcome,
  ScenarioRequirement,
} from './types';

/**
 * The 46 declared scenarios of the S0-08 specification (section 5). A scenario is an input with an expected
 * outcome class: it has not been executed by S0-08 and is not a golden answer. Execution, replay and comparison
 * belong to S0-09. Ids are fixed through the symbolic registry; reads of `missing.*` ids name nothing.
 */
const E: PrincipalKey = 'fixture-engineer';
const R: PrincipalKey = 'fixture-reader';
const A: PrincipalKey = 'fixture-automation';
const NONE = 'none';

/** A new object on every call: scenarios never share an outcome. */
const success = (): ScenarioOutcome => ({ kind: 'success' });
const error = (code: InvestigationErrorCode): ScenarioOutcome => ({ kind: 'error', code });
const id = (ref: IdentifiedEntityRef): string => entityId(ref);

interface Common {
  readonly principal: PrincipalKey | 'none';
  readonly class: ScenarioClass;
  readonly given?: readonly EntityRef[];
  readonly outcome?: ScenarioOutcome;
  readonly audit?: readonly AuditActionCategory[];
  readonly requires?: ScenarioRequirement;
  readonly correlation?: 'valid' | 'invalid';
}

function make<TOperation extends Operation>(
  scenarioId: string,
  operation: TOperation,
  description: string,
  common: Common,
  request: RequestOf<TOperation>,
): OrdinaryScenario<TOperation> {
  return {
    id: scenarioId,
    operation,
    class: common.class,
    description,
    principal: common.principal,
    correlation: common.correlation ?? 'valid',
    givenEntities: common.given ?? [],
    request,
    outcome: common.outcome ?? success(),
    audit: common.audit ?? [],
    ...(common.requires === undefined ? {} : { requires: common.requires }),
  };
}

const link = (
  caseRef: IdentifiedEntityRef,
  attemptRef: IdentifiedEntityRef,
  role: string,
  expectedVersion: number,
): LinkAttemptRequest => ({
  caseId: id(caseRef),
  attemptId: id(attemptRef),
  role,
  expectedVersion,
});

function invalidByType(
  scenarioId: string,
  description: string,
  request: InvalidByTypeLinkRequest,
): InvalidByTypeScenario {
  return {
    id: scenarioId,
    operation: 'linkAttempt',
    class: 'invalid_input',
    description,
    principal: E,
    correlation: 'valid',
    givenEntities: ['case.A', 'attempt.A1'],
    request,
    inputKind: 'invalid_by_type',
    outcome: error('investigation.invalid_expected_version'),
    audit: [],
  };
}

/** Builds the catalogue anew on every call; nothing is shared or mutable between calls. */
export function buildScenarios(): readonly Scenario[] {
  const uutRef = (ref: 'uut.A' | 'missing.uut') => ({ entityType: 'UUT' as const, id: id(ref) });
  const invalidVersion = (scenarioId: string, description: string, expectedVersion: number) =>
    make(
      scenarioId,
      'linkAttempt',
      description,
      {
        principal: E,
        class: 'invalid_input',
        given: ['case.A', 'attempt.A1'],
        outcome: error('investigation.invalid_expected_version'),
      },
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', expectedVersion),
    );
  const race: RaceScenario = {
    id: 'LA-12',
    operation: 'linkAttempt',
    class: 'conflict',
    description:
      'Two new links to one case at the same version run concurrently: one succeeds and one answers a repository concurrency conflict.',
    principal: E,
    correlation: 'valid',
    givenEntities: ['case.A', 'attempt.A1', 'attempt.A2'],
    request: [
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', 1),
      link('case.A', 'attempt.A2', 'RETEST', 1),
    ],
    outcome: error('investigation.concurrency_conflict'),
    audit: ['attempt_linked'],
    requires: 'concurrent_race',
  };
  return [
    make(
      'RU-01',
      'registerUut',
      'Register a UUT with a marked serial number and host name.',
      { principal: E, class: 'valid', audit: ['uut_registered'] },
      { serialNumber: 'SYNTH-SN-0001', hostname: 'synth-host-01' },
    ),
    make(
      'RU-02',
      'registerUut',
      'Register a UUT without optional fields.',
      { principal: E, class: 'valid', audit: ['uut_registered'] },
      {},
    ),
    make(
      'RU-03',
      'registerUut',
      'Register a UUT with the documented empty serial number, which differs from absent.',
      { principal: E, class: 'valid', audit: ['uut_registered'] },
      { serialNumber: '' },
    ),
    make(
      'RU-04',
      'registerUut',
      'A reader may not register a UUT.',
      { principal: R, class: 'access', outcome: error('investigation.permission_denied') },
      {},
    ),
    make(
      'RU-05',
      'registerUut',
      'No handle is presented.',
      { principal: NONE, class: 'access', outcome: error('investigation.unauthenticated') },
      {},
    ),
    make(
      'RU-06',
      'registerUut',
      'The correlation label is free text that the request context rejects.',
      {
        principal: E,
        class: 'access',
        correlation: 'invalid',
        outcome: error('investigation.invalid_request_context'),
      },
      {},
    ),
    make(
      'RU-07',
      'registerUut',
      'A second registration reuses the id of the first call.',
      {
        principal: E,
        class: 'duplicate',
        outcome: error('investigation.uut_already_exists'),
        requires: 'id_collision',
      },
      {},
    ),
    make(
      'GU-01',
      'getUut',
      'Read an existing UUT as an engineer.',
      { principal: E, class: 'valid', given: ['uut.A'] },
      { id: id('uut.A') },
    ),
    make(
      'GU-02',
      'getUut',
      'Read a UUT that does not exist: an absent read is a success.',
      { principal: E, class: 'missing_entity' },
      { id: id('missing.uut') },
    ),
    make(
      'GU-03',
      'getUut',
      'A reader may read a UUT.',
      { principal: R, class: 'valid', given: ['uut.A'] },
      { id: id('uut.A') },
    ),
    make(
      'GU-04',
      'getUut',
      'No handle is presented.',
      { principal: NONE, class: 'access', outcome: error('investigation.unauthenticated') },
      { id: id('uut.A') },
    ),
    make(
      'GA-01',
      'getTestAttempt',
      'Read an existing attempt.',
      { principal: E, class: 'valid', given: ['attempt.A1'] },
      { id: id('attempt.A1') },
    ),
    make(
      'GA-02',
      'getTestAttempt',
      'Read an attempt that does not exist: an absent read is a success.',
      { principal: E, class: 'missing_entity' },
      { id: id('missing.attempt') },
    ),
    make(
      'GC-01',
      'getCase',
      'Read an existing case without links.',
      { principal: E, class: 'valid', given: ['case.A'] },
      { id: id('case.A') },
    ),
    make(
      'GC-02',
      'getCase',
      'Read a case that does not exist: an absent read is a success.',
      { principal: E, class: 'missing_entity' },
      { id: id('missing.case') },
    ),
    make(
      'GC-03',
      'getCase',
      'A reader reads a case in the linked state.',
      {
        principal: R,
        class: 'valid',
        given: ['case.A.linked', 'uut.A', 'attempt.A1', 'attempt.A2'],
      },
      { id: id('case.A') },
    ),
    make(
      'RA-01',
      'registerTestAttempt',
      'Register an IST attempt.',
      { principal: E, class: 'valid', given: ['uut.A'], audit: ['test_attempt_registered'] },
      { uutId: id('uut.A'), stage: 'IST' },
    ),
    make(
      'RA-02',
      'registerTestAttempt',
      'Register a SAT attempt with a marked execution reference.',
      { principal: E, class: 'valid', given: ['uut.A'], audit: ['test_attempt_registered'] },
      { uutId: id('uut.A'), stage: 'SAT', externalExecutionReference: 'SYNTH-RUN-0002' },
    ),
    make(
      'RA-03',
      'registerTestAttempt',
      'The automation principal may register an attempt.',
      { principal: A, class: 'valid', given: ['uut.A'], audit: ['test_attempt_registered'] },
      { uutId: id('uut.A'), stage: 'IST' },
    ),
    make(
      'RA-04',
      'registerTestAttempt',
      'An unknown stage value is rejected.',
      {
        principal: E,
        class: 'invalid_input',
        given: ['uut.A'],
        outcome: error('investigation.invalid_test_stage'),
      },
      { uutId: id('uut.A'), stage: 'FCT' },
    ),
    make(
      'RA-05',
      'registerTestAttempt',
      'The stage match is case-sensitive.',
      {
        principal: E,
        class: 'invalid_input',
        given: ['uut.A'],
        outcome: error('investigation.invalid_test_stage'),
      },
      { uutId: id('uut.A'), stage: 'ist' },
    ),
    make(
      'RA-06',
      'registerTestAttempt',
      'The UUT does not exist.',
      { principal: E, class: 'missing_entity', outcome: error('investigation.uut_not_found') },
      { uutId: id('missing.uut'), stage: 'IST' },
    ),
    make(
      'RA-07',
      'registerTestAttempt',
      'A reader may not register an attempt.',
      {
        principal: R,
        class: 'access',
        given: ['uut.A'],
        outcome: error('investigation.permission_denied'),
      },
      { uutId: id('uut.A'), stage: 'IST' },
    ),
    make(
      'RA-08',
      'registerTestAttempt',
      'A second registration reuses the id of the first call.',
      {
        principal: E,
        class: 'duplicate',
        given: ['uut.A'],
        outcome: error('investigation.attempt_already_exists'),
        requires: 'id_collision',
      },
      { uutId: id('uut.A'), stage: 'IST' },
    ),
    make(
      'OC-01',
      'openCase',
      'Open a case for an existing UUT.',
      { principal: E, class: 'valid', given: ['uut.A'], audit: ['case_opened'] },
      { uut: uutRef('uut.A') },
    ),
    make(
      'OC-02',
      'openCase',
      'The UUT does not exist.',
      { principal: E, class: 'missing_entity', outcome: error('investigation.uut_not_found') },
      { uut: uutRef('missing.uut') },
    ),
    make(
      'OC-03',
      'openCase',
      'The automation principal may not open a case.',
      {
        principal: A,
        class: 'access',
        given: ['uut.A'],
        outcome: error('investigation.permission_denied'),
      },
      { uut: uutRef('uut.A') },
    ),
    make(
      'OC-04',
      'openCase',
      'A second case opening reuses the id of the first call.',
      {
        principal: E,
        class: 'duplicate',
        given: ['uut.A'],
        outcome: error('investigation.case_already_exists'),
        requires: 'id_collision',
      },
      { uut: uutRef('uut.A') },
    ),
    make(
      'LA-01',
      'linkAttempt',
      'Link the first attempt to a fresh case.',
      { principal: E, class: 'valid', given: ['case.A', 'attempt.A1'], audit: ['attempt_linked'] },
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', 1),
    ),
    make(
      'LA-02',
      'linkAttempt',
      'Link a second attempt to a case that holds the first link.',
      {
        principal: E,
        class: 'valid',
        given: ['case.A.after_A1', 'attempt.A1', 'attempt.A2'],
        audit: ['attempt_linked'],
      },
      link('case.A', 'attempt.A2', 'RETEST', 2),
    ),
    make(
      'LA-03',
      'linkAttempt',
      'The identical link is repeated at the current version: an idempotent duplicate that writes nothing.',
      { principal: E, class: 'valid', given: ['case.A.linked', 'attempt.A1', 'attempt.A2'] },
      link('case.A', 'attempt.A2', 'RETEST', 3),
    ),
    make(
      'LA-04',
      'linkAttempt',
      'A new link with a version that differs from the current one is a service concurrency conflict.',
      {
        principal: E,
        class: 'conflict',
        given: ['case.A', 'attempt.A1'],
        outcome: error('investigation.concurrency_conflict'),
      },
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', 7),
    ),
    make(
      'LA-05',
      'linkAttempt',
      'The identical link with a stale version: the version check takes precedence over idempotency.',
      {
        principal: E,
        class: 'conflict',
        given: ['case.A.linked', 'attempt.A1', 'attempt.A2'],
        outcome: error('investigation.concurrency_conflict'),
      },
      link('case.A', 'attempt.A2', 'RETEST', 1),
    ),
    make(
      'LA-06',
      'linkAttempt',
      'An unknown link role is rejected.',
      {
        principal: E,
        class: 'invalid_input',
        given: ['case.A', 'attempt.A1'],
        outcome: error('investigation.invalid_link_role'),
      },
      link('case.A', 'attempt.A1', 'ROOT_CAUSE', 1),
    ),
    invalidByType(
      'LA-07a',
      'The expected version is omitted; a typed request cannot express this.',
      {
        caseId: id('case.A'),
        attemptId: id('attempt.A1'),
        role: 'INITIAL_FAILURE',
      },
    ),
    invalidByType(
      'LA-07b',
      'The expected version is a string; a typed request cannot express this.',
      {
        caseId: id('case.A'),
        attemptId: id('attempt.A1'),
        role: 'INITIAL_FAILURE',
        expectedVersion: '1',
      },
    ),
    invalidVersion('LA-07c', 'The expected version is not an integer.', 1.5),
    invalidVersion('LA-07d', 'The expected version is below the range.', 0),
    invalidVersion('LA-07e', 'The expected version is above the range.', 2147483648),
    make(
      'LA-08',
      'linkAttempt',
      'The case does not exist.',
      {
        principal: E,
        class: 'missing_entity',
        given: ['attempt.A1'],
        outcome: error('investigation.case_not_found'),
      },
      link('missing.case', 'attempt.A1', 'INITIAL_FAILURE', 1),
    ),
    make(
      'LA-09',
      'linkAttempt',
      'The attempt does not exist.',
      {
        principal: E,
        class: 'missing_entity',
        given: ['case.A'],
        outcome: error('investigation.attempt_not_found'),
      },
      link('case.A', 'missing.attempt', 'INITIAL_FAILURE', 1),
    ),
    make(
      'LA-10',
      'linkAttempt',
      'The attempt belongs to a different UUT than the case.',
      {
        principal: E,
        class: 'cross_uut',
        given: ['case.A', 'attempt.B1'],
        outcome: error('investigation.uut_mismatch'),
      },
      link('case.A', 'attempt.B1', 'INITIAL_FAILURE', 1),
    ),
    make(
      'LA-11',
      'linkAttempt',
      'The case version is set to the maximum first, so a new link cannot raise it.',
      {
        principal: E,
        class: 'exhaustion',
        given: ['case.A', 'attempt.A1'],
        outcome: error('investigation.version_exhausted'),
        requires: 'version_at_maximum',
      },
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', 2147483647),
    ),
    race,
    make(
      'LA-13',
      'linkAttempt',
      'A reader may not link an attempt.',
      {
        principal: R,
        class: 'access',
        given: ['case.A', 'attempt.A1'],
        outcome: error('investigation.permission_denied'),
      },
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', 1),
    ),
    make(
      'LA-14',
      'linkAttempt',
      'No handle is presented.',
      {
        principal: NONE,
        class: 'access',
        given: ['case.A', 'attempt.A1'],
        outcome: error('investigation.unauthenticated'),
      },
      link('case.A', 'attempt.A1', 'INITIAL_FAILURE', 1),
    ),
  ];
}
