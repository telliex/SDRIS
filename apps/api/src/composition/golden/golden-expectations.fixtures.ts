import type { InvestigationErrorCode } from '@sdris/contracts';
import type {
  AuditRow,
  GoldenExpectation,
  LinkRaceExpectation,
} from './golden-expectation-types.fixtures';

/**
 * S0-09 WP-C1: independently authored Golden Expectations for six representative Tier-D scenarios. Every value
 * below is written by hand from the accepted specifications (S0-05 to S0-09) and the S0-08 declarations; none is
 * copied from a service run. Ids and timestamps are literals, so a change to the S0-08 builders cannot silently move
 * an expectation. A reviewer changes an expectation deliberately, never by accepting actual output.
 *
 * The id and clock scripts follow the consumption the G1 characterization observed (specification 7): that is
 * observed, non-contractual behavior, and the comparison fails if it changes.
 */

/** The S0-08 scenarios this slice covers. */
export const WPC1_SCENARIO_IDS = ['RU-01', 'GU-01', 'GU-02', 'RU-04', 'OC-01', 'LA-01'] as const;

/** One fixed canonical correlation id per scenario: the service must echo it into the audit row. */
export const WPC1_CORRELATION: Readonly<Record<(typeof WPC1_SCENARIO_IDS)[number], string>> = {
  'RU-01': '0190a5b2-0000-4000-8000-000000000001',
  'GU-01': '0190a5b2-0000-4000-8000-000000000002',
  'GU-02': '0190a5b2-0000-4000-8000-000000000003',
  'RU-04': '0190a5b2-0000-4000-8000-000000000004',
  'OC-01': '0190a5b2-0000-4000-8000-000000000005',
  'LA-01': '0190a5b2-0000-4000-8000-000000000006',
};

// ---- literals (the S0-08 registry ids and timestamps, and the fixture principal) ------------------------------------

const UUT_A = '0190a5b1-0000-7000-8000-100000000001';
const ATTEMPT_A1 = '0190a5b1-0000-7000-8000-200000000001';
const CASE_A = '0190a5b1-0000-7000-8000-300000000001';
/** Ids the scripted source hands out to the entities and audit rows the scenarios create. */
const NEW_UUT = '0190a5b1-0000-7000-8000-100000000100';
const NEW_CASE = '0190a5b1-0000-7000-8000-300000000100';
const AUDIT_1 = '0190a5b1-0000-7000-8000-100000000101';
/** `fixture-engineer` (a human). */
const ENGINEER = '0190a5b0-0000-7000-8000-00000000f001';
/** The scripted clock reading of the service: 100 seconds after the synthetic epoch (2026-01-01T00:00:00.000Z). */
const T100 = '2026-01-01T00:01:40.000Z';
/** The timestamp S0-08 gives `link.A1`, which LA-01's link takes as its clock reading. */
const T30 = '2026-01-01T00:00:30.000Z';
const T1 = '2026-01-01T00:00:01.000Z';

const NO_STATE = {
  uutCount: 0,
  attemptCount: 0,
  caseCount: 0,
  linkCount: 0,
  caseVersions: {},
  links: [],
  auditTotal: 0,
} as const;

const auditRow = (
  scenario: keyof typeof WPC1_CORRELATION,
  row: Pick<AuditRow, 'auditId' | 'action' | 'subject' | 'caseId' | 'occurredAt' | 'details'>,
): AuditRow => ({
  ...row,
  actor: { entityType: 'Actor', id: ENGINEER },
  actorKind: 'HUMAN',
  correlationId: WPC1_CORRELATION[scenario],
  causationId: null,
  source: 'test',
  schemaVersion: 1,
});

export const WPC1_EXPECTATIONS: readonly GoldenExpectation[] = [
  {
    // Register a UUT with a marked serial number and host name. Two ids (UUT, audit), one clock reading.
    id: 'RU-01',
    setup: [],
    script: { ids: [NEW_UUT, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: NEW_UUT,
          serialNumber: 'SYNTH-SN-0001',
          hostname: 'synth-host-01',
          createdAt: T100,
        },
        audit: [
          auditRow('RU-01', {
            auditId: AUDIT_1,
            action: 'investigation.uut_registered',
            subject: { entityType: 'UUT', id: NEW_UUT },
            caseId: null,
            occurredAt: T100,
            details: null,
          }),
        ],
        securityEvents: 0,
      },
    ],
    persisted: { ...NO_STATE, uutCount: 1, auditTotal: 1 },
  },
  {
    // Read an existing UUT as an engineer: the S0-08 `uut.A` fixture, exactly. No id, no clock reading, no audit.
    id: 'GU-01',
    setup: ['uut.A'],
    script: { ids: [], clock: [] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: UUT_A,
          serialNumber: 'SYNTH-SN-0001',
          hostname: 'synth-host-01',
          createdAt: T1,
        },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...NO_STATE, uutCount: 1 },
  },
  {
    // Read a UUT that does not exist: an absent read is a success.
    id: 'GU-02',
    setup: [],
    script: { ids: [], clock: [] },
    steps: [{ outcome: 'success', payload: { absent: true }, audit: [], securityEvents: 0 }],
    persisted: { ...NO_STATE },
  },
  {
    // A reader may not register a UUT: refused before any transaction. One clock reading (the security event).
    id: 'RU-04',
    setup: [],
    script: { ids: [], clock: [T100] },
    steps: [
      {
        outcome: { error: 'investigation.permission_denied' },
        payload: { requiredPermission: 'investigation.uut.register' },
        audit: [],
        securityEvents: 1,
      },
    ],
    persisted: { ...NO_STATE },
  },
  {
    // Open a case for an existing UUT. Two ids (case, audit), one clock reading; the case starts at version 1.
    id: 'OC-01',
    setup: ['uut.A'],
    script: { ids: [NEW_CASE, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: NEW_CASE,
          uut: { entityType: 'UUT', id: UUT_A },
          openedAt: T100,
          version: 1,
          links: [],
        },
        audit: [
          auditRow('OC-01', {
            auditId: AUDIT_1,
            action: 'investigation.case_opened',
            subject: { entityType: 'InvestigationCase', id: NEW_CASE },
            caseId: NEW_CASE,
            occurredAt: T100,
            details: { uutId: UUT_A },
          }),
        ],
        securityEvents: 0,
      },
    ],
    persisted: {
      ...NO_STATE,
      uutCount: 1,
      caseCount: 1,
      caseVersions: { [NEW_CASE]: 1 },
      auditTotal: 1,
    },
  },
  {
    // Link the first attempt to a fresh case at version 1: the case moves to version 2 and one link exists.
    // One id (the audit row), one clock reading, which is also the link's `linkedAt` and the audit `occurredAt`.
    id: 'LA-01',
    setup: ['case.A', 'attempt.A1'],
    script: { ids: [AUDIT_1], clock: [T30] },
    steps: [
      {
        outcome: 'success',
        payload: {
          version: 2,
          created: true,
          link: {
            caseId: CASE_A,
            attemptId: ATTEMPT_A1,
            uut: { entityType: 'UUT', id: UUT_A },
            role: 'INITIAL_FAILURE',
            linkedAt: T30,
          },
        },
        audit: [
          auditRow('LA-01', {
            auditId: AUDIT_1,
            action: 'investigation.attempt_linked',
            subject: { entityType: 'InvestigationCase', id: CASE_A },
            caseId: CASE_A,
            occurredAt: T30,
            details: {
              attemptId: ATTEMPT_A1,
              role: 'INITIAL_FAILURE',
              versionBefore: 1,
              versionAfter: 2,
            },
          }),
        ],
        securityEvents: 0,
      },
    ],
    persisted: {
      uutCount: 1,
      attemptCount: 1,
      caseCount: 1,
      linkCount: 1,
      caseVersions: { [CASE_A]: 2 },
      links: [
        {
          caseId: CASE_A,
          attemptId: ATTEMPT_A1,
          uutId: UUT_A,
          role: 'INITIAL_FAILURE',
          linkedAt: T30,
        },
      ],
      auditTotal: 1,
    },
  },
];

// ---- WP-C2a: registration, reads and the access and validation failures --------------------------------------------------
//
// Fifteen more Tier-D scenarios, authored the same way: by hand from the accepted specifications, the S0-08
// declarations and the source of the error constructors (the error `details` shapes are read from the `createError`
// calls and are confirmed or refuted by the run; none is copied from a run).

export const WPC2A_SCENARIO_IDS = [
  'RU-02',
  'RU-03',
  'RU-05',
  'RU-06',
  'GU-03',
  'GU-04',
  'GA-01',
  'GA-02',
  'RA-01',
  'RA-02',
  'RA-03',
  'RA-04',
  'RA-05',
  'RA-06',
  'RA-07',
] as const;

export const WPC2A_CORRELATION: Readonly<Record<(typeof WPC2A_SCENARIO_IDS)[number], string>> = {
  'RU-02': '0190a5b2-0000-4000-8000-000000000007',
  'RU-03': '0190a5b2-0000-4000-8000-000000000008',
  'RU-05': '0190a5b2-0000-4000-8000-000000000009',
  'RU-06': '0190a5b2-0000-4000-8000-00000000000a',
  'GU-03': '0190a5b2-0000-4000-8000-00000000000b',
  'GU-04': '0190a5b2-0000-4000-8000-00000000000c',
  'GA-01': '0190a5b2-0000-4000-8000-00000000000d',
  'GA-02': '0190a5b2-0000-4000-8000-00000000000e',
  'RA-01': '0190a5b2-0000-4000-8000-00000000000f',
  'RA-02': '0190a5b2-0000-4000-8000-000000000010',
  'RA-03': '0190a5b2-0000-4000-8000-000000000011',
  'RA-04': '0190a5b2-0000-4000-8000-000000000012',
  'RA-05': '0190a5b2-0000-4000-8000-000000000013',
  'RA-06': '0190a5b2-0000-4000-8000-000000000014',
  'RA-07': '0190a5b2-0000-4000-8000-000000000015',
};

/** `fixture-automation` (a system principal). */
const AUTOMATION = '0190a5b0-0000-7000-8000-00000000f002';
const T10 = '2026-01-01T00:00:10.000Z';
const NEW_ATTEMPT = '0190a5b1-0000-7000-8000-200000000100';
const MISSING_UUT = '0190a5b1-0000-7000-8000-100000000900';

const uutRegisteredRow = (correlationId: string, subjectId: string): AuditRow => ({
  auditId: AUDIT_1,
  action: 'investigation.uut_registered',
  actor: { entityType: 'Actor', id: ENGINEER },
  actorKind: 'HUMAN',
  subject: { entityType: 'UUT', id: subjectId },
  caseId: null,
  occurredAt: T100,
  correlationId,
  causationId: null,
  source: 'test',
  schemaVersion: 1,
  details: null,
});

const attemptRegisteredRow = (
  correlationId: string,
  stage: string,
  actor: { id: string; kind: string },
): AuditRow => ({
  auditId: AUDIT_1,
  action: 'investigation.test_attempt_registered',
  actor: { entityType: 'Actor', id: actor.id },
  actorKind: actor.kind,
  subject: { entityType: 'TestAttempt', id: NEW_ATTEMPT },
  caseId: null,
  occurredAt: T100,
  correlationId,
  causationId: null,
  source: 'test',
  schemaVersion: 1,
  details: { uutId: UUT_A, stage },
});

const registeredAttempt = (stage: string, externalExecutionReference?: string) => ({
  id: NEW_ATTEMPT,
  uut: { entityType: 'UUT', id: UUT_A },
  stage,
  ...(externalExecutionReference === undefined ? {} : { externalExecutionReference }),
  registeredAt: T100,
});

const UUT_A_DTO = {
  id: UUT_A,
  serialNumber: 'SYNTH-SN-0001',
  hostname: 'synth-host-01',
  createdAt: T1,
} as const;

/** A refusal before any business processing: no id, one clock reading (the security-event stamp), nothing written. */
const refused = (
  id: GoldenExpectation['id'],
  setup: readonly string[],
  outcome: InvestigationErrorCode,
  payload: GoldenExpectation['steps'][number]['payload'],
  persisted: GoldenExpectation['persisted'],
): GoldenExpectation => ({
  id,
  setup,
  script: { ids: [], clock: [T100] },
  steps: [
    {
      outcome: { error: outcome },
      ...(payload === undefined ? {} : { payload }),
      audit: [],
      securityEvents: 1,
    },
  ],
  persisted,
});

/** A failure before the transaction or inside it, before any id or clock reading: nothing is written. */
const rejected = (
  id: GoldenExpectation['id'],
  setup: readonly string[],
  outcome: InvestigationErrorCode,
  payload: GoldenExpectation['steps'][number]['payload'],
  persisted: GoldenExpectation['persisted'],
): GoldenExpectation => ({
  id,
  setup,
  script: { ids: [], clock: [] },
  steps: [
    {
      outcome: { error: outcome },
      ...(payload === undefined ? {} : { payload }),
      audit: [],
      securityEvents: 0,
    },
  ],
  persisted,
});

const UUT_ONLY = { ...NO_STATE, uutCount: 1 };

export const WPC2A_EXPECTATIONS: readonly GoldenExpectation[] = [
  {
    // Register a UUT without the optional fields: the absent properties stay absent, not null.
    id: 'RU-02',
    setup: [],
    script: { ids: [NEW_UUT, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: { id: NEW_UUT, createdAt: T100 },
        audit: [uutRegisteredRow(WPC2A_CORRELATION['RU-02'], NEW_UUT)],
        securityEvents: 0,
      },
    ],
    persisted: { ...NO_STATE, uutCount: 1, auditTotal: 1 },
  },
  {
    // The documented empty serial number differs from an absent one.
    id: 'RU-03',
    setup: [],
    script: { ids: [NEW_UUT, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: { id: NEW_UUT, serialNumber: '', createdAt: T100 },
        audit: [uutRegisteredRow(WPC2A_CORRELATION['RU-03'], NEW_UUT)],
        securityEvents: 0,
      },
    ],
    persisted: { ...NO_STATE, uutCount: 1, auditTotal: 1 },
  },
  // No handle: `unauthenticated` carries no details, and says nothing about which part failed.
  refused('RU-05', [], 'investigation.unauthenticated', undefined, { ...NO_STATE }),
  // A free-text correlation label is refused as an invalid request context, naming only the field.
  refused(
    'RU-06',
    [],
    'investigation.invalid_request_context',
    { field: 'correlationId' },
    { ...NO_STATE },
  ),
  {
    // A reader may read a UUT: the same `uut.A` fixture.
    id: 'GU-03',
    setup: ['uut.A'],
    script: { ids: [], clock: [] },
    steps: [{ outcome: 'success', payload: UUT_A_DTO, audit: [], securityEvents: 0 }],
    persisted: UUT_ONLY,
  },
  refused('GU-04', [], 'investigation.unauthenticated', undefined, { ...NO_STATE }),
  {
    // Read an existing attempt: the S0-08 `attempt.A1` fixture (its UUT is seeded as its parent).
    id: 'GA-01',
    setup: ['attempt.A1'],
    script: { ids: [], clock: [] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: ATTEMPT_A1,
          uut: { entityType: 'UUT', id: UUT_A },
          stage: 'IST',
          registeredAt: T10,
        },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...NO_STATE, uutCount: 1, attemptCount: 1 },
  },
  {
    id: 'GA-02',
    setup: [],
    script: { ids: [], clock: [] },
    steps: [{ outcome: 'success', payload: { absent: true }, audit: [], securityEvents: 0 }],
    persisted: { ...NO_STATE },
  },
  {
    // Register an attempt (IST): two ids (attempt, audit), one clock reading; the audit details carry UUT and stage.
    id: 'RA-01',
    setup: ['uut.A'],
    script: { ids: [NEW_ATTEMPT, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: registeredAttempt('IST'),
        audit: [
          attemptRegisteredRow(WPC2A_CORRELATION['RA-01'], 'IST', { id: ENGINEER, kind: 'HUMAN' }),
        ],
        securityEvents: 0,
      },
    ],
    persisted: { ...UUT_ONLY, attemptCount: 1, auditTotal: 1 },
  },
  {
    // SAT with an external execution reference: the reference is in the result, not in the audit details.
    id: 'RA-02',
    setup: ['uut.A'],
    script: { ids: [NEW_ATTEMPT, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: registeredAttempt('SAT', 'SYNTH-RUN-0002'),
        audit: [
          attemptRegisteredRow(WPC2A_CORRELATION['RA-02'], 'SAT', { id: ENGINEER, kind: 'HUMAN' }),
        ],
        securityEvents: 0,
      },
    ],
    persisted: { ...UUT_ONLY, attemptCount: 1, auditTotal: 1 },
  },
  {
    // The automation principal may register an attempt: the audit row names the system actor.
    id: 'RA-03',
    setup: ['uut.A'],
    script: { ids: [NEW_ATTEMPT, AUDIT_1], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: registeredAttempt('IST'),
        audit: [
          attemptRegisteredRow(WPC2A_CORRELATION['RA-03'], 'IST', {
            id: AUTOMATION,
            kind: 'SYSTEM',
          }),
        ],
        securityEvents: 0,
      },
    ],
    persisted: { ...UUT_ONLY, attemptCount: 1, auditTotal: 1 },
  },
  // `FCT` and `ist` are not in the vocabulary (exact match, no case folding): refused before the transaction.
  rejected('RA-04', ['uut.A'], 'investigation.invalid_test_stage', { actual: 'FCT' }, UUT_ONLY),
  rejected('RA-05', ['uut.A'], 'investigation.invalid_test_stage', { actual: 'ist' }, UUT_ONLY),
  // The UUT does not exist: found inside the transaction, before any id or clock reading.
  rejected('RA-06', [], 'investigation.uut_not_found', { actual: MISSING_UUT }, { ...NO_STATE }),
  refused(
    'RA-07',
    ['uut.A'],
    'investigation.permission_denied',
    { requiredPermission: 'investigation.attempt.register' },
    UUT_ONLY,
  ),
];

// ---- WP-C2b-1: case reads, case-opening failures and the link failures that need no richer state --------------------------
//
// Eleven more Tier-D scenarios, authored the same way. The `details` shapes of the domain errors are read from the
// `createError` calls of `parseLinkRole` and `linkTestAttempt` and are confirmed or refuted by the run.

export const WPC2B1_SCENARIO_IDS = [
  'GC-01',
  'GC-02',
  'GC-03',
  'OC-02',
  'OC-03',
  'LA-06',
  'LA-08',
  'LA-09',
  'LA-10',
  'LA-13',
  'LA-14',
] as const;

export const WPC2B1_CORRELATION: Readonly<Record<(typeof WPC2B1_SCENARIO_IDS)[number], string>> = {
  'GC-01': '0190a5b2-0000-4000-8000-000000000016',
  'GC-02': '0190a5b2-0000-4000-8000-000000000017',
  'GC-03': '0190a5b2-0000-4000-8000-000000000018',
  'OC-02': '0190a5b2-0000-4000-8000-000000000019',
  'OC-03': '0190a5b2-0000-4000-8000-00000000001a',
  'LA-06': '0190a5b2-0000-4000-8000-00000000001b',
  'LA-08': '0190a5b2-0000-4000-8000-00000000001c',
  'LA-09': '0190a5b2-0000-4000-8000-00000000001d',
  'LA-10': '0190a5b2-0000-4000-8000-00000000001e',
  'LA-13': '0190a5b2-0000-4000-8000-00000000001f',
  'LA-14': '0190a5b2-0000-4000-8000-000000000020',
};

const UUT_B = '0190a5b1-0000-7000-8000-100000000002';
const ATTEMPT_A2 = '0190a5b1-0000-7000-8000-200000000002';
const MISSING_ATTEMPT = '0190a5b1-0000-7000-8000-200000000900';
const MISSING_CASE = '0190a5b1-0000-7000-8000-300000000900';
const T20 = '2026-01-01T00:00:20.000Z';
const T31 = '2026-01-01T00:00:31.000Z';

/** One UUT, one case at version 1 and nothing else: the state `case.A` seeds. */
const CASE_V1 = { ...NO_STATE, uutCount: 1, caseCount: 1, caseVersions: { [CASE_A]: 1 } };
/** `case.A` and `attempt.A1`: the state of the link scenarios that change nothing. */
const CASE_AND_ATTEMPT = { ...CASE_V1, attemptCount: 1 };

export const WPC2B1_EXPECTATIONS: readonly GoldenExpectation[] = [
  {
    // Read a freshly opened case: the S0-08 `case.A` fixture, version 1, an empty link list (present, not absent).
    id: 'GC-01',
    setup: ['case.A'],
    script: { ids: [], clock: [] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: CASE_A,
          uut: { entityType: 'UUT', id: UUT_A },
          openedAt: T20,
          version: 1,
          links: [],
        },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: CASE_V1,
  },
  {
    id: 'GC-02',
    setup: [],
    script: { ids: [], clock: [] },
    steps: [{ outcome: 'success', payload: { absent: true }, audit: [], securityEvents: 0 }],
    persisted: { ...NO_STATE },
  },
  {
    // A reader reads the case with two links: the S0-08 `case.A.linked` fixture, version 3, and the links in the
    // rule order (linkedAt ascending): the INITIAL_FAILURE link to A1 at t30, then the RETEST link to A2 at t31.
    id: 'GC-03',
    setup: ['case.A.linked', 'uut.A', 'attempt.A1', 'attempt.A2'],
    script: { ids: [], clock: [] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: CASE_A,
          uut: { entityType: 'UUT', id: UUT_A },
          openedAt: T20,
          version: 3,
          links: [
            {
              caseId: CASE_A,
              attemptId: ATTEMPT_A1,
              uut: { entityType: 'UUT', id: UUT_A },
              role: 'INITIAL_FAILURE',
              linkedAt: T30,
            },
            {
              caseId: CASE_A,
              attemptId: ATTEMPT_A2,
              uut: { entityType: 'UUT', id: UUT_A },
              role: 'RETEST',
              linkedAt: T31,
            },
          ],
        },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: {
      uutCount: 1,
      attemptCount: 2,
      caseCount: 1,
      linkCount: 2,
      caseVersions: { [CASE_A]: 3 },
      links: [
        {
          caseId: CASE_A,
          attemptId: ATTEMPT_A1,
          uutId: UUT_A,
          role: 'INITIAL_FAILURE',
          linkedAt: T30,
        },
        { caseId: CASE_A, attemptId: ATTEMPT_A2, uutId: UUT_A, role: 'RETEST', linkedAt: T31 },
      ],
      auditTotal: 0,
    },
  },
  // The UUT does not exist: found inside the transaction, before any id or clock reading.
  rejected('OC-02', [], 'investigation.uut_not_found', { actual: MISSING_UUT }, { ...NO_STATE }),
  // The automation principal does not hold `investigation.case.open`.
  refused(
    'OC-03',
    ['uut.A'],
    'investigation.permission_denied',
    { requiredPermission: 'investigation.case.open' },
    UUT_ONLY,
  ),
  // `ROOT_CAUSE` is not in the role vocabulary: refused before the transaction, nothing read or written.
  rejected(
    'LA-06',
    ['case.A', 'attempt.A1'],
    'investigation.invalid_link_role',
    { actual: 'ROOT_CAUSE' },
    CASE_AND_ATTEMPT,
  ),
  rejected(
    'LA-08',
    ['attempt.A1'],
    'investigation.case_not_found',
    { actual: MISSING_CASE },
    { ...NO_STATE, uutCount: 1, attemptCount: 1 },
  ),
  rejected(
    'LA-09',
    ['case.A'],
    'investigation.attempt_not_found',
    { actual: MISSING_ATTEMPT },
    CASE_V1,
  ),
  {
    // The attempt belongs to UUT B, the case to UUT A. The clock is read before the domain check refuses, so one
    // reading is consumed although nothing is written (observed, non-contractual).
    id: 'LA-10',
    setup: ['case.A', 'attempt.B1'],
    script: { ids: [], clock: [T100] },
    steps: [
      {
        outcome: { error: 'investigation.uut_mismatch' },
        payload: { expected: UUT_A, actual: UUT_B },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...CASE_V1, uutCount: 2, attemptCount: 1 },
  },
  refused(
    'LA-13',
    ['case.A', 'attempt.A1'],
    'investigation.permission_denied',
    { requiredPermission: 'investigation.case.link_attempt' },
    CASE_AND_ATTEMPT,
  ),
  refused(
    'LA-14',
    ['case.A', 'attempt.A1'],
    'investigation.unauthenticated',
    undefined,
    CASE_AND_ATTEMPT,
  ),
];

// ---- WP-C2b-2: the remaining link scenarios (new links, idempotence, version conflicts, invalid versions) ------------------
//
// Nine more Tier-D scenarios. The `invalid_expected_version` details are authored from `validateExpectedVersion`:
// `{ reason, minimum, maximum, actualType }` and nothing else, and the raw input is never echoed. The conflict details
// are `{ expectedVersion, actualVersion }`, the service-level shape (the repository shape of LA-12 has no
// `actualVersion`). Both are confirmed or refuted by the run.

export const WPC2B2_SCENARIO_IDS = [
  'LA-02',
  'LA-03',
  'LA-04',
  'LA-05',
  'LA-07a',
  'LA-07b',
  'LA-07c',
  'LA-07d',
  'LA-07e',
] as const;

export const WPC2B2_CORRELATION: Readonly<Record<(typeof WPC2B2_SCENARIO_IDS)[number], string>> = {
  'LA-02': '0190a5b2-0000-4000-8000-000000000021',
  'LA-03': '0190a5b2-0000-4000-8000-000000000022',
  'LA-04': '0190a5b2-0000-4000-8000-000000000023',
  'LA-05': '0190a5b2-0000-4000-8000-000000000024',
  'LA-07a': '0190a5b2-0000-4000-8000-000000000025',
  'LA-07b': '0190a5b2-0000-4000-8000-000000000026',
  'LA-07c': '0190a5b2-0000-4000-8000-000000000027',
  'LA-07d': '0190a5b2-0000-4000-8000-000000000028',
  'LA-07e': '0190a5b2-0000-4000-8000-000000000029',
};

const LINK_A1 = {
  caseId: CASE_A,
  attemptId: ATTEMPT_A1,
  uutId: UUT_A,
  role: 'INITIAL_FAILURE',
  linkedAt: T30,
} as const;
const LINK_A2 = {
  caseId: CASE_A,
  attemptId: ATTEMPT_A2,
  uutId: UUT_A,
  role: 'RETEST',
  linkedAt: T31,
} as const;
const LINK_A2_DTO = {
  caseId: CASE_A,
  attemptId: ATTEMPT_A2,
  uut: { entityType: 'UUT', id: UUT_A },
  role: 'RETEST',
  linkedAt: T31,
} as const;
/** The state `case.A.linked` seeds: one UUT, two attempts, the case at version 3 with both links. */
const LINKED_STATE = {
  uutCount: 1,
  attemptCount: 2,
  caseCount: 1,
  linkCount: 2,
  caseVersions: { [CASE_A]: 3 },
  links: [LINK_A1, LINK_A2],
  auditTotal: 0,
} as const;

/** A version the service refuses after reading the clock and before any write: no id, one reading, nothing written. */
const invalidVersion = (
  id: (typeof WPC2B2_SCENARIO_IDS)[number],
  reason: string,
  actualType: string,
): GoldenExpectation => ({
  id,
  setup: ['case.A', 'attempt.A1'],
  script: { ids: [], clock: [T100] },
  steps: [
    {
      outcome: { error: 'investigation.invalid_expected_version' },
      payload: { reason, minimum: 1, maximum: 2147483647, actualType },
      audit: [],
      securityEvents: 0,
    },
  ],
  persisted: CASE_AND_ATTEMPT,
});

export const WPC2B2_EXPECTATIONS: readonly GoldenExpectation[] = [
  {
    // A second attempt to a case at version 2: a new link, version 3. The clock reading (t31) is the new link's
    // `linkedAt` and the audit time, so the final state is exactly the S0-08 `case.A.linked` state.
    id: 'LA-02',
    setup: ['case.A.after_A1', 'attempt.A1', 'attempt.A2'],
    script: { ids: [AUDIT_1], clock: [T31] },
    steps: [
      {
        outcome: 'success',
        payload: { version: 3, created: true, link: LINK_A2_DTO },
        audit: [
          {
            auditId: AUDIT_1,
            action: 'investigation.attempt_linked',
            actor: { entityType: 'Actor', id: ENGINEER },
            actorKind: 'HUMAN',
            subject: { entityType: 'InvestigationCase', id: CASE_A },
            caseId: CASE_A,
            occurredAt: T31,
            correlationId: WPC2B2_CORRELATION['LA-02'],
            causationId: null,
            source: 'test',
            schemaVersion: 1,
            details: {
              attemptId: ATTEMPT_A2,
              role: 'RETEST',
              versionBefore: 2,
              versionAfter: 3,
            },
          },
        ],
        securityEvents: 0,
      },
    ],
    persisted: { ...LINKED_STATE, auditTotal: 1 },
  },
  {
    // The identical link at the current version: nothing is written and the version does not move. The clock is read
    // (t100) but the result keeps the EXISTING link's `linkedAt` (t31), never the new reading.
    id: 'LA-03',
    setup: ['case.A.linked', 'attempt.A1', 'attempt.A2'],
    script: { ids: [], clock: [T100] },
    steps: [
      {
        outcome: 'success',
        payload: { version: 3, created: false, link: LINK_A2_DTO },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...LINKED_STATE },
  },
  {
    // A new link with a version that is not the current one (7 against 1): a service concurrency conflict.
    id: 'LA-04',
    setup: ['case.A', 'attempt.A1'],
    script: { ids: [], clock: [T100] },
    steps: [
      {
        outcome: { error: 'investigation.concurrency_conflict' },
        payload: { expectedVersion: 7, actualVersion: 1 },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: CASE_AND_ATTEMPT,
  },
  {
    // The identical link, but the caller last saw version 1 and the case is at 3: the version comparison comes before
    // idempotence, so this is a conflict and NOT a `created: false` success.
    id: 'LA-05',
    setup: ['case.A.linked', 'attempt.A1', 'attempt.A2'],
    script: { ids: [], clock: [T100] },
    steps: [
      {
        outcome: { error: 'investigation.concurrency_conflict' },
        payload: { expectedVersion: 1, actualVersion: 3 },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...LINKED_STATE },
  },
  // `expectedVersion` omitted: `typeof undefined` is not a number.
  invalidVersion('LA-07a', 'not_a_number', 'undefined'),
  // The string '1' is not coerced.
  invalidVersion('LA-07b', 'not_a_number', 'string'),
  // 1.5 is a number but not a safe integer.
  invalidVersion('LA-07c', 'not_a_safe_integer', 'number'),
  // 0 is below the range 1..2147483647.
  invalidVersion('LA-07d', 'out_of_range', 'number'),
  // 2147483648 is above the range.
  invalidVersion('LA-07e', 'out_of_range', 'number'),
];

// ---- WP-D: the three id-collision scenarios (Tier C) and the version-exhaustion scenario (Tier V) ------------------------
//
// A Tier-C scenario is the S0-08 command called twice, the second time with the id of the first call: the scripted id
// source returns the stored entity id again. Step 1 succeeds and commits its row; step 2 is the declared failure and
// commits nothing. The second call still reads a clock reading and still draws two ids (observed, non-contractual).
// The collision errors carry no `details`. Tier V sets the seeded case to the largest storable version by test-only SQL.

export const WPD_SCENARIO_IDS = ['RU-07', 'RA-08', 'OC-04', 'LA-11'] as const;

export const WPD_CORRELATION: Readonly<Record<(typeof WPD_SCENARIO_IDS)[number], string>> = {
  'RU-07': '0190a5b2-0000-4000-8000-00000000002a',
  'RA-08': '0190a5b2-0000-4000-8000-00000000002b',
  'OC-04': '0190a5b2-0000-4000-8000-00000000002c',
  'LA-11': '0190a5b2-0000-4000-8000-00000000002d',
};

/** The audit id the colliding second call draws; it is never stored, because that call is rolled back. */
const AUDIT_2 = '0190a5b1-0000-7000-8000-100000000102';
/** The clock reading of the colliding second call; it is read and discarded. */
const T101 = '2026-01-01T00:01:41.000Z';
const MAX_VERSION = 2147483647;

export const WPD_EXPECTATIONS: readonly GoldenExpectation[] = [
  {
    // Register a UUT twice with the same id: the first call commits, the second answers `uut_already_exists`.
    id: 'RU-07',
    setup: [],
    script: { ids: [NEW_UUT, AUDIT_1, NEW_UUT, AUDIT_2], clock: [T100, T101] },
    steps: [
      {
        outcome: 'success',
        payload: { id: NEW_UUT, createdAt: T100 },
        audit: [uutRegisteredRow(WPD_CORRELATION['RU-07'], NEW_UUT)],
        securityEvents: 0,
      },
      {
        outcome: { error: 'investigation.uut_already_exists' },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...NO_STATE, uutCount: 1, auditTotal: 1 },
  },
  {
    // Register the same attempt id twice for `uut.A`: the second call answers `attempt_already_exists`.
    id: 'RA-08',
    setup: ['uut.A'],
    script: { ids: [NEW_ATTEMPT, AUDIT_1, NEW_ATTEMPT, AUDIT_2], clock: [T100, T101] },
    steps: [
      {
        outcome: 'success',
        payload: registeredAttempt('IST'),
        audit: [
          attemptRegisteredRow(WPD_CORRELATION['RA-08'], 'IST', { id: ENGINEER, kind: 'HUMAN' }),
        ],
        securityEvents: 0,
      },
      {
        outcome: { error: 'investigation.attempt_already_exists' },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...UUT_ONLY, attemptCount: 1, auditTotal: 1 },
  },
  {
    // Open the same case id twice for `uut.A`: the second call answers `case_already_exists`.
    id: 'OC-04',
    setup: ['uut.A'],
    script: { ids: [NEW_CASE, AUDIT_1, NEW_CASE, AUDIT_2], clock: [T100, T101] },
    steps: [
      {
        outcome: 'success',
        payload: {
          id: NEW_CASE,
          uut: { entityType: 'UUT', id: UUT_A },
          openedAt: T100,
          version: 1,
          links: [],
        },
        audit: [
          {
            auditId: AUDIT_1,
            action: 'investigation.case_opened',
            actor: { entityType: 'Actor', id: ENGINEER },
            actorKind: 'HUMAN',
            subject: { entityType: 'InvestigationCase', id: NEW_CASE },
            caseId: NEW_CASE,
            occurredAt: T100,
            correlationId: WPD_CORRELATION['OC-04'],
            causationId: null,
            source: 'test',
            schemaVersion: 1,
            details: { uutId: UUT_A },
          },
        ],
        securityEvents: 0,
      },
      {
        outcome: { error: 'investigation.case_already_exists' },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: {
      ...UUT_ONLY,
      caseCount: 1,
      caseVersions: { [NEW_CASE]: 1 },
      auditTotal: 1,
    },
  },
  {
    // The case is at the largest storable version (set by test-only SQL), so a NEW link cannot raise it:
    // `version_exhausted`, after the clock is read and before anything is written. The version stays at the maximum.
    id: 'LA-11',
    setup: ['case.A', 'attempt.A1', 'case_version_max'],
    script: { ids: [], clock: [T100] },
    steps: [
      {
        outcome: { error: 'investigation.version_exhausted' },
        payload: { actualVersion: MAX_VERSION, maximumVersion: MAX_VERSION },
        audit: [],
        securityEvents: 0,
      },
    ],
    persisted: { ...CASE_AND_ATTEMPT, caseVersions: { [CASE_A]: MAX_VERSION } },
  },
];

// ---- WP-E2: LA-12, the concurrent race, as two complete winner branches -----------------------------------------------------
//
// Two writers link different attempts to the same case at version 1 while a third connection holds the row lock. Exactly
// one links (the case moves to version 2); the other answers the repository concurrency conflict, whose details are
// `{ expectedVersion }` only (the service-level shape has `actualVersion`; this one does not). Which writer wins is decided
// by PostgreSQL after the lock is released, so BOTH outcomes are authored in full and independently. Each writer has its
// own module instance, its own scripted audit id and clock reading (both writers draw one of each before the update),
// and its own correlation id, so the committed audit row names its winner. The two correlation ids are test-local values;
// S0-08 declares one valid correlation for the scenario.

export const WPE2_CORRELATION = {
  writerA: '0190a5b2-0000-4000-8000-000000000032',
  writerB: '0190a5b2-0000-4000-8000-000000000033',
} as const;

const RACE_AUDIT_A = '0190a5b1-0000-7000-8000-100000000a20';
const RACE_AUDIT_B = '0190a5b1-0000-7000-8000-100000000b20';
/** Writer A's and writer B's scripted clock readings (also the `linkedAt` of the link each would store). */
const RACE_CLOCK_A = '2026-01-01T00:02:20.000Z';
const RACE_CLOCK_B = '2026-01-01T00:02:21.000Z';

export const LA12_EXPECTATION: LinkRaceExpectation = {
  id: 'LA-12',
  setup: ['case.A', 'attempt.A1', 'attempt.A2'],
  writers: [
    { ids: [RACE_AUDIT_A], clock: [RACE_CLOCK_A] },
    { ids: [RACE_AUDIT_B], clock: [RACE_CLOCK_B] },
  ],
  branches: {
    // Branch A: writer A links A1 as INITIAL_FAILURE; writer B is the loser.
    A: {
      writerA: {
        outcome: 'success',
        payload: {
          version: 2,
          created: true,
          link: {
            caseId: CASE_A,
            attemptId: ATTEMPT_A1,
            uut: { entityType: 'UUT', id: UUT_A },
            role: 'INITIAL_FAILURE',
            linkedAt: RACE_CLOCK_A,
          },
        },
      },
      writerB: {
        outcome: { error: 'investigation.concurrency_conflict' },
        payload: { expectedVersion: 1 },
      },
      audit: [
        {
          auditId: RACE_AUDIT_A,
          action: 'investigation.attempt_linked',
          actor: { entityType: 'Actor', id: ENGINEER },
          actorKind: 'HUMAN',
          subject: { entityType: 'InvestigationCase', id: CASE_A },
          caseId: CASE_A,
          occurredAt: RACE_CLOCK_A,
          correlationId: WPE2_CORRELATION.writerA,
          causationId: null,
          source: 'test',
          schemaVersion: 1,
          details: {
            attemptId: ATTEMPT_A1,
            role: 'INITIAL_FAILURE',
            versionBefore: 1,
            versionAfter: 2,
          },
        },
      ],
      persisted: {
        uutCount: 1,
        attemptCount: 2,
        caseCount: 1,
        linkCount: 1,
        caseVersions: { [CASE_A]: 2 },
        links: [
          {
            caseId: CASE_A,
            attemptId: ATTEMPT_A1,
            uutId: UUT_A,
            role: 'INITIAL_FAILURE',
            linkedAt: RACE_CLOCK_A,
          },
        ],
        auditTotal: 1,
      },
    },
    // Branch B: writer B links A2 as RETEST; writer A is the loser.
    B: {
      writerA: {
        outcome: { error: 'investigation.concurrency_conflict' },
        payload: { expectedVersion: 1 },
      },
      writerB: {
        outcome: 'success',
        payload: {
          version: 2,
          created: true,
          link: {
            caseId: CASE_A,
            attemptId: ATTEMPT_A2,
            uut: { entityType: 'UUT', id: UUT_A },
            role: 'RETEST',
            linkedAt: RACE_CLOCK_B,
          },
        },
      },
      audit: [
        {
          auditId: RACE_AUDIT_B,
          action: 'investigation.attempt_linked',
          actor: { entityType: 'Actor', id: ENGINEER },
          actorKind: 'HUMAN',
          subject: { entityType: 'InvestigationCase', id: CASE_A },
          caseId: CASE_A,
          occurredAt: RACE_CLOCK_B,
          correlationId: WPE2_CORRELATION.writerB,
          causationId: null,
          source: 'test',
          schemaVersion: 1,
          details: {
            attemptId: ATTEMPT_A2,
            role: 'RETEST',
            versionBefore: 1,
            versionAfter: 2,
          },
        },
      ],
      persisted: {
        uutCount: 1,
        attemptCount: 2,
        caseCount: 1,
        linkCount: 1,
        caseVersions: { [CASE_A]: 2 },
        links: [
          {
            caseId: CASE_A,
            attemptId: ATTEMPT_A2,
            uutId: UUT_A,
            role: 'RETEST',
            linkedAt: RACE_CLOCK_B,
          },
        ],
        auditTotal: 1,
      },
    },
  },
};

// ---- everything authored so far ---------------------------------------------------------------------------------------

export const GOLDEN_EXPECTATIONS: readonly GoldenExpectation[] = [
  ...WPC1_EXPECTATIONS,
  ...WPC2A_EXPECTATIONS,
  ...WPC2B1_EXPECTATIONS,
  ...WPC2B2_EXPECTATIONS,
  ...WPD_EXPECTATIONS,
];

/** The correlation id each scenario's request carries, and that the audit row must echo. */
export const GOLDEN_CORRELATION: Readonly<Record<string, string>> = {
  ...WPC1_CORRELATION,
  ...WPC2A_CORRELATION,
  ...WPC2B1_CORRELATION,
  ...WPC2B2_CORRELATION,
  ...WPD_CORRELATION,
};
