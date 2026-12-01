import type { AuditRow, GoldenExpectation } from './golden-expectation-types.fixtures';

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
