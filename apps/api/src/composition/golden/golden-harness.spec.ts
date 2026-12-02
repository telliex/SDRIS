import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ENTITY_IDS,
  buildEntityFixtures,
  buildScenarios,
  syntheticId,
  syntheticTimestamp,
  type EntityFixtures,
  type InvalidByTypeLinkRequest as S08InvalidByTypeLinkRequest,
  type Operation as S08Operation,
  type PrincipalKey as S08PrincipalKey,
  type RequestOf as S08RequestOf,
} from '@sdris/testing';
import {
  correlationIdFor,
  type InvalidByTypeLinkRequest,
  type Operation,
  type PrincipalKey,
  type RequestOf,
} from './golden-adapter.fixtures';
import {
  catalogueDrift,
  setupDrift,
  compareRace,
  compareScenario,
  compareL3,
  compareScript,
  diffValues,
  identifyWinner,
} from './golden-compare.fixtures';
import type {
  AuditRow,
  ExpectedStep,
  GoldenExpectation,
  LinkRaceExpectation,
  LinkRow,
  Mismatch,
  ObservedRace,
  ObservedScenario,
  PersistedState,
  RaceBranch,
} from './golden-expectation-types.fixtures';
import {
  AUDIT_COLUMNS,
  AUDIT_COLUMN_PROPERTY,
  AUDIT_SELECT_SQL,
  auditOrderViolations,
  linkOrderViolations,
  normalizeValue,
  projectAuditRow,
  projectAuditRows,
  projectOutcome,
} from './golden-projection.fixtures';
import {
  GOLDEN_CORRELATION,
  GOLDEN_EXPECTATIONS,
  WPC1_SCENARIO_IDS,
  WPC2A_SCENARIO_IDS,
  WPC2B1_SCENARIO_IDS,
  WPC2B2_SCENARIO_IDS,
  LA12_EXPECTATION,
  WPD_SCENARIO_IDS,
  WPE2_CORRELATION,
} from './golden-expectations.fixtures';
import { D10_CONTROLS, judgeNormalExecutor } from './golden-deviation.integration.test';
import { auditDelta } from './golden-observer.fixtures';
import {
  DEFAULT_SHUFFLE_SEED,
  canonicalize,
  comparePasses,
  firstDifference,
  judgePassRun,
  seededOrder,
  type PassResult,
} from './golden-replay.integration.test';
import { judgeRun, raceProblems, type RaceRecord } from './golden-scenarios.integration.test';
import {
  WRITER_TERMINATION_SQL,
  awaitWithin,
  barrierReached,
  recordPoolErrors,
  writerPids,
  writersBlocked,
} from './golden-race.fixtures';
import type { SeedFixtures } from './golden-seed.fixtures';

/**
 * S0-09 WP-B: database-free tests of the Golden Comparison Core. No PostgreSQL, no service and no scenario is
 * executed. Every "observed" value below is a hand-written literal that is compared with a separately written
 * "expected" literal; nothing is derived from a run. This spec file is a recognised test file, so it may import the
 * authoritative S0-08 definitions that the `*.fixtures.ts` helpers may not.
 */

// ---- drift controls against the authoritative S0-08 types ---------------------------------------------------------------

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertTypes = <T extends true>(): T | undefined => undefined;
// The helpers mirror these S0-08 types locally (a helper cannot import `@sdris/testing`). The compiler fails this
// file as soon as a mirror and its source differ.
assertTypes<Equal<Operation, S08Operation>>();
assertTypes<Equal<PrincipalKey, S08PrincipalKey>>();
assertTypes<Equal<InvalidByTypeLinkRequest, S08InvalidByTypeLinkRequest>>();
assertTypes<Equal<SeedFixtures, EntityFixtures>>();
assertTypes<Equal<RequestOf<'registerUut'>, S08RequestOf<'registerUut'>>>();
assertTypes<Equal<RequestOf<'getUut'>, S08RequestOf<'getUut'>>>();
assertTypes<Equal<RequestOf<'registerTestAttempt'>, S08RequestOf<'registerTestAttempt'>>>();
assertTypes<Equal<RequestOf<'getTestAttempt'>, S08RequestOf<'getTestAttempt'>>>();
assertTypes<Equal<RequestOf<'openCase'>, S08RequestOf<'openCase'>>>();
assertTypes<Equal<RequestOf<'getCase'>, S08RequestOf<'getCase'>>>();
assertTypes<Equal<RequestOf<'linkAttempt'>, S08RequestOf<'linkAttempt'>>>();

// ---- helpers for hand-written literals -------------------------------------------------------------------------------------

const ENGINEER = '0190a5b0-0000-7000-8000-00000000f001';
const CASE = ENTITY_IDS['case.A'];
const UUT = ENTITY_IDS['uut.A'];
const A1 = ENTITY_IDS['attempt.A1'];
const A2 = ENTITY_IDS['attempt.A2'];
const CORRELATION = correlationIdFor(1);
const idAt = (n: number): string => syntheticId('UUT', 0x100 + n);

/** A deep copy with one value replaced (or removed when `replacement` is the `REMOVE` marker). */
const REMOVE = Symbol('remove');
function changed<T>(value: T, path: readonly (string | number)[], replacement: unknown): T {
  const copy = structuredClone(value) as unknown;
  let cursor = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) cursor = cursor[key] as Record<string | number, unknown>;
  const last = path[path.length - 1]!;
  if (replacement === REMOVE) delete cursor[last];
  else cursor[last] = replacement;
  return copy as T;
}

const linkedAudit = (
  auditId: string,
  attemptId: string,
  role: string,
  clock: string,
  versionBefore = 1,
): AuditRow => ({
  auditId,
  action: 'investigation.attempt_linked',
  actor: { entityType: 'Actor', id: ENGINEER },
  actorKind: 'HUMAN',
  subject: { entityType: 'InvestigationCase', id: CASE },
  caseId: CASE,
  occurredAt: clock,
  correlationId: CORRELATION,
  causationId: null,
  source: 'test',
  schemaVersion: 1,
  details: { attemptId, role, versionBefore, versionAfter: versionBefore + 1 },
});

const registeredAudit: AuditRow = {
  auditId: idAt(1),
  action: 'investigation.uut_registered',
  actor: { entityType: 'Actor', id: ENGINEER },
  actorKind: 'HUMAN',
  subject: { entityType: 'UUT', id: idAt(0) },
  caseId: null,
  occurredAt: syntheticTimestamp(100),
  correlationId: CORRELATION,
  causationId: null,
  source: 'test',
  schemaVersion: 1,
  details: null,
};

const link = (attemptId: string, role: string, linkedAt: string): LinkRow => ({
  caseId: CASE,
  attemptId,
  uutId: UUT,
  role,
  linkedAt,
});

const emptyState: PersistedState = {
  uutCount: 1,
  attemptCount: 2,
  caseCount: 1,
  linkCount: 0,
  caseVersions: { [CASE]: 1 },
  links: [],
  auditTotal: 0,
};

const paths = (mismatches: readonly Mismatch[]): string[] => mismatches.map((m) => m.path);
const detects = (mismatches: readonly Mismatch[], fragment: string): boolean =>
  mismatches.some((m) => m.path.includes(fragment));

// ---- normalization and projection ----------------------------------------------------------------------------------------

describe('S0-09 WP-B normalization and projection', () => {
  it('normalizes plain data without losing a meaningful difference', () => {
    assert.deepEqual(
      normalizeValue({
        b: 1,
        a: [new Date('2026-01-01T00:00:01.000Z'), null, 'x'],
        gone: undefined,
        nothing: null,
      }),
      { a: ['2026-01-01T00:00:01.000Z', null, 'x'], b: 1, nothing: null },
    );
    // `null` stays `null` and an undefined property is absent: they stay different.
    assert.notDeepEqual(normalizeValue({ a: null }), normalizeValue({}));
    // order is kept
    assert.deepEqual(normalizeValue([2, 1]), [2, 1]);
  });

  it('refuses data it cannot normalize without loss', () => {
    assert.throws(() => normalizeValue(1n), /bigint/);
    assert.throws(() => normalizeValue(Number.NaN), /non-finite/);
    assert.throws(() => normalizeValue(Infinity), /non-finite/);
    assert.throws(() => normalizeValue(() => 1), /function/);
    assert.throws(() => normalizeValue(Symbol('s')), /symbol/);
    assert.throws(() => normalizeValue(new Map()), /plain data/);
    assert.throws(() => normalizeValue(new Date(Number.NaN)), /invalid date/);
    assert.throws(() => normalizeValue(undefined), /undefined/);
  });

  it('projects a service Result into an outcome class, a payload and error details', () => {
    assert.deepEqual(projectOutcome({ ok: true, value: { id: 'x', stage: 'IST' } }), {
      outcome: 'success',
      payload: { id: 'x', stage: 'IST' },
    });
    assert.deepEqual(projectOutcome({ ok: true, value: undefined }), {
      outcome: 'success',
      payload: { absent: true },
    });
    assert.deepEqual(
      projectOutcome({
        ok: false,
        error: {
          code: 'investigation.concurrency_conflict',
          message: 'text that is not compared',
          details: { expectedVersion: 7, actualVersion: 1 },
        },
      }),
      {
        outcome: { error: 'investigation.concurrency_conflict' },
        payload: { actualVersion: 1, expectedVersion: 7 },
      },
    );
    assert.deepEqual(
      projectOutcome({ ok: false, error: { code: 'investigation.uut_not_found' } }),
      { outcome: { error: 'investigation.uut_not_found' } },
    );
    assert.throws(() => projectOutcome(undefined), /not a Result/);
    assert.throws(() => projectOutcome({ value: 1 }), /not a Result/);
    assert.throws(() => projectOutcome({ ok: false, error: {} }), /without a code/);
  });
});

describe('S0-09 WP-B audit row projection (14 columns)', () => {
  const raw = (): Record<string, unknown> => ({
    audit_id: idAt(5),
    action: 'investigation.attempt_linked',
    actor_type: 'Actor',
    actor_id: ENGINEER,
    actor_kind: 'HUMAN',
    subject_type: 'InvestigationCase',
    subject_id: CASE,
    case_id: CASE,
    occurred_at: new Date(syntheticTimestamp(30)),
    correlation_id: CORRELATION,
    causation_id: null,
    source: 'test',
    schema_version: 1,
    details: { versionAfter: 2, attemptId: A1, role: 'INITIAL_FAILURE', versionBefore: 1 },
  });

  it('names exactly 14 distinct columns, each with one property, and selects them explicitly', () => {
    assert.equal(AUDIT_COLUMNS.length, 14);
    assert.equal(new Set(AUDIT_COLUMNS).size, 14);
    assert.deepEqual(Object.keys(AUDIT_COLUMN_PROPERTY).sort(), [...AUDIT_COLUMNS].sort());
    for (const column of AUDIT_COLUMNS)
      assert.match(AUDIT_SELECT_SQL, new RegExp(`\\b${column}\\b`));
    assert.doesNotMatch(AUDIT_SELECT_SQL, /\*/);
  });

  it('projects a database row to the test-local row with every property present', () => {
    assert.deepEqual(
      projectAuditRow(raw()),
      linkedAudit(idAt(5), A1, 'INITIAL_FAILURE', syntheticTimestamp(30)),
    );
    const sqlNull = { ...raw(), details: null, case_id: null };
    const projected = projectAuditRow(sqlNull);
    assert.equal(projected.details, null);
    assert.equal(projected.caseId, null);
    assert.ok('causationId' in projected && projected.causationId === null);
  });

  it('refuses a row with a missing column, an unexpected column or a wrong type', () => {
    for (const column of AUDIT_COLUMNS) {
      const row = raw();
      delete row[column];
      assert.throws(() => projectAuditRow(row), /missing/, `dropping ${column}`);
    }
    assert.throws(
      () => projectAuditRow({ ...raw(), extra_column: 1 }),
      /unexpected \[extra_column\]/,
    );
    assert.throws(() => projectAuditRow({ ...raw(), occurred_at: '2026-01-01' }), /timestamp/);
    assert.throws(() => projectAuditRow({ ...raw(), schema_version: '1' }), /integer/);
    assert.throws(() => projectAuditRow({ ...raw(), details: [1] }), /object or null/);
    assert.throws(() => projectAuditRow({ ...raw(), audit_id: 7 }), /audit_id/);
  });

  it('puts rows into the audit rule order (occurred_at, then audit id) whatever order they arrived in', () => {
    const early = { ...raw(), audit_id: idAt(9), occurred_at: new Date(syntheticTimestamp(1)) };
    const lateA = { ...raw(), audit_id: idAt(2) };
    const lateB = { ...raw(), audit_id: idAt(3) };
    const sorted = projectAuditRows([lateB, early, lateA]).map((r) => r.auditId);
    assert.deepEqual(sorted, [idAt(9), idAt(2), idAt(3)]);
    assert.deepEqual(
      projectAuditRows([lateA, lateB, early]).map((r) => r.auditId),
      sorted,
    );
  });

  it('checks that authored lists follow the order rules', () => {
    const linked = buildEntityFixtures()['case.A.linked'].links.map((l) =>
      link(l.attemptId, l.role, l.linkedAt),
    );
    assert.deepEqual(linkOrderViolations(linked), []);
    assert.deepEqual(linkOrderViolations([linked[1]!, linked[0]!]), [
      'links[0] sorts after links[1]',
    ]);
    const rows = [registeredAudit, { ...registeredAudit, auditId: idAt(2) }];
    assert.deepEqual(auditOrderViolations(rows), []);
    assert.deepEqual(auditOrderViolations([rows[1]!, rows[0]!]), ['audit[0] sorts after audit[1]']);
  });
});

// ---- the comparison -----------------------------------------------------------------------------------------------------

describe('S0-09 WP-B exact comparison', () => {
  it('treats null as a value, an undefined property as absent, and order and length as meaningful', () => {
    assert.deepEqual(diffValues({ a: null }, { a: null }, '$', 'L2'), []);
    assert.ok(detects(diffValues({ a: null }, {}, '$', 'L2'), '$.a'), 'null versus absent');
    assert.ok(detects(diffValues({}, { a: null }, '$', 'L2'), '$.a'));
    assert.deepEqual(diffValues({ a: undefined }, {}, '$', 'L2'), [], 'undefined is absent');
    assert.ok(detects(diffValues([1, 2], [2, 1], '$', 'L2'), '$[0]'));
    assert.ok(detects(diffValues([1], [1, 2], '$', 'L2'), '$[1]'));
    assert.ok(detects(diffValues([1, 2], [1], '$', 'L2'), '$[1]'));
    assert.ok(detects(diffValues(1, '1', '$', 'L2'), '$'), 'a string is not a number');
    assert.ok(detects(diffValues({ a: 1 }, { a: 1, b: 2 }, '$', 'L2'), '$.b'));
  });

  const successStep: ExpectedStep = {
    outcome: 'success',
    payload: {
      version: 2,
      created: true,
      link: {
        caseId: CASE,
        attemptId: A1,
        uut: { entityType: 'UUT', id: UUT },
        role: 'INITIAL_FAILURE',
        linkedAt: syntheticTimestamp(30),
      },
    },
    audit: [linkedAudit(idAt(1), A1, 'INITIAL_FAILURE', syntheticTimestamp(30))],
    securityEvents: 0,
  };
  const state: PersistedState = {
    ...emptyState,
    linkCount: 1,
    caseVersions: { [CASE]: 2 },
    links: [link(A1, 'INITIAL_FAILURE', syntheticTimestamp(30))],
    auditTotal: 1,
  };
  const expected: GoldenExpectation = {
    id: 'LA-01',
    setup: ['case.A', 'attempt.A1'],
    script: { ids: [idAt(1)], clock: [syntheticTimestamp(30)] },
    steps: [successStep],
    persisted: state,
  };
  const observed = (): ObservedScenario => ({
    consumption: { ids: [idAt(1)], clock: [syntheticTimestamp(30)] },
    steps: [structuredClone(successStep) as ObservedScenario['steps'][number]],
    persisted: structuredClone(state),
  });

  it('accepts a result equal to the expectation on every layer', () => {
    assert.deepEqual(compareScenario(expected, observed()), { mismatches: [], informational: [] });
  });

  it('L1: an incorrect outcome class or error code is detected', () => {
    const wrongCode = changed(observed(), ['steps', 0, 'outcome'], {
      error: 'investigation.version_exhausted',
    });
    assert.ok(detects(compareScenario(expected, wrongCode).mismatches, '$.steps[0].outcome'));
    const errExpected: GoldenExpectation = {
      ...expected,
      steps: [{ ...successStep, outcome: { error: 'investigation.uut_mismatch' } }],
    };
    const errObserved = changed(observed(), ['steps', 0, 'outcome'], {
      error: 'investigation.case_not_found',
    });
    assert.ok(detects(compareScenario(errExpected, errObserved).mismatches, '.outcome'));
    const asSuccess = changed(observed(), ['steps', 0, 'outcome'], 'success');
    assert.ok(detects(compareScenario(errExpected, asSuccess).mismatches, '.outcome'));
  });

  it('L2: an incorrect version, flag, id, role or timestamp, a missing or an extra payload is detected', () => {
    const cases: Array<[string, readonly (string | number)[], unknown, string]> = [
      ['version', ['steps', 0, 'payload', 'version'], 3, 'payload.version'],
      ['created flag', ['steps', 0, 'payload', 'created'], false, 'payload.created'],
      ['attempt id', ['steps', 0, 'payload', 'link', 'attemptId'], A2, 'payload.link.attemptId'],
      ['role', ['steps', 0, 'payload', 'link', 'role'], 'RETEST', 'payload.link.role'],
      [
        'timestamp',
        ['steps', 0, 'payload', 'link', 'linkedAt'],
        syntheticTimestamp(31),
        'linkedAt',
      ],
      ['uut', ['steps', 0, 'payload', 'link', 'uut', 'id'], A1, 'uut.id'],
      ['payload removed', ['steps', 0, 'payload'], REMOVE, 'payload'],
      ['extra field', ['steps', 0, 'payload', 'surprise'], 1, 'payload.surprise'],
      ['absent marker', ['steps', 0, 'payload'], { absent: true }, 'payload'],
    ];
    for (const [name, at, value, fragment] of cases) {
      const result = compareScenario(expected, changed(observed(), at, value));
      assert.ok(
        detects(result.mismatches, fragment),
        `${name}: ${JSON.stringify(paths(result.mismatches))}`,
      );
      assert.ok(
        result.mismatches.every((m) => m.layer === 'L2'),
        `${name} is an L2 mismatch`,
      );
    }
    const noPayload: GoldenExpectation = {
      ...expected,
      steps: [{ ...successStep, payload: undefined }],
    };
    assert.ok(
      detects(compareScenario(noPayload, observed()).mismatches, 'payload'),
      'unexpected payload',
    );
  });

  it('L4: incorrect counts, versions, links or audit total are detected', () => {
    const cases: Array<[string, readonly (string | number)[], unknown, string]> = [
      ['uut count', ['persisted', 'uutCount'], 2, '$.persisted.uutCount'],
      ['attempt count', ['persisted', 'attemptCount'], 3, 'attemptCount'],
      ['case count', ['persisted', 'caseCount'], 0, 'caseCount'],
      ['link count', ['persisted', 'linkCount'], 2, 'linkCount'],
      ['case version', ['persisted', 'caseVersions', CASE], 3, `caseVersions.${CASE}`],
      ['link role', ['persisted', 'links', 0, 'role'], 'RETEST', 'links[0].role'],
      ['link removed', ['persisted', 'links', 0], REMOVE, 'links[0]'],
      ['audit total', ['persisted', 'auditTotal'], 2, 'auditTotal'],
    ];
    for (const [name, at, value, fragment] of cases) {
      const result = compareScenario(expected, changed(observed(), at, value));
      assert.ok(
        detects(result.mismatches, fragment),
        `${name}: ${JSON.stringify(paths(result.mismatches))}`,
      );
    }
    const extraLink = changed(
      observed(),
      ['persisted', 'links', 1],
      link(A2, 'RETEST', syntheticTimestamp(31)),
    );
    assert.ok(detects(compareScenario(expected, extraLink).mismatches, 'links[1]'));
    const extraCase = changed(observed(), ['persisted', 'caseVersions', 'another'], 1);
    assert.ok(detects(compareScenario(expected, extraCase).mismatches, 'caseVersions.another'));
  });

  it('the scripted readings: an extra, a missing or a different id or clock reading is detected', () => {
    const script = { ids: [idAt(1)], clock: [syntheticTimestamp(30)] };
    assert.deepEqual(
      compareScript(script, { ids: [idAt(1)], clock: [syntheticTimestamp(30)] }, '$'),
      [],
    );
    assert.ok(
      detects(
        compareScript(script, { ids: [idAt(1), idAt(2)], clock: script.clock }, '$'),
        '.ids[1]',
      ),
    );
    assert.ok(detects(compareScript(script, { ids: [], clock: script.clock }, '$'), '.ids[0]'));
    assert.ok(
      detects(compareScript(script, { ids: [idAt(2)], clock: script.clock }, '$'), '.ids[0]'),
    );
    assert.ok(detects(compareScript(script, { ids: script.ids, clock: [] }, '$'), '.clock[0]'));
    assert.ok(
      detects(
        compareScript(script, { ids: script.ids, clock: [syntheticTimestamp(31)] }, '$'),
        '.clock[0]',
      ),
    );
  });

  it('a different number of steps is detected, and a security-event count is informational only', () => {
    const none = changed(observed(), ['steps'], []);
    assert.ok(detects(compareScenario(expected, none).mismatches, '$.steps'));
    const events = changed(observed(), ['steps', 0, 'securityEvents'], 3);
    const result = compareScenario(expected, events);
    assert.deepEqual(result.mismatches, [], 'a security-event count never fails a comparison');
    assert.equal(result.informational.length, 1);
  });
});

// ---- L3: every committed audit column ------------------------------------------------------------------------------------

describe('S0-09 WP-B L3 compares all 14 persisted audit columns', () => {
  const row = linkedAudit(idAt(1), A1, 'INITIAL_FAILURE', syntheticTimestamp(30));
  const OTHER_ID = idAt(7);

  /** One mutation per column or details key: each must be reported at exactly its own path. */
  const columnMutations: Array<[string, string, readonly (string | number)[], unknown]> = [
    ['audit_id (a valid id that is not the scripted one)', 'auditId', ['auditId'], OTHER_ID],
    ['action', 'action', ['action'], 'investigation.case_opened'],
    ['actor_type (actor entity type)', 'actor.entityType', ['actor', 'entityType'], 'Person'],
    ['actor_id', 'actor.id', ['actor', 'id'], OTHER_ID],
    ['actor_kind', 'actorKind', ['actorKind'], 'SYSTEM'],
    ['subject_type', 'subject.entityType', ['subject', 'entityType'], 'UUT'],
    ['subject_id', 'subject.id', ['subject', 'id'], OTHER_ID],
    ['case_id', 'caseId', ['caseId'], null],
    ['occurred_at', 'occurredAt', ['occurredAt'], syntheticTimestamp(31)],
    ['correlation_id', 'correlationId', ['correlationId'], correlationIdFor(2)],
    ['causation_id (non-null)', 'causationId', ['causationId'], OTHER_ID],
    ['source', 'source', ['source'], 'api'],
    ['schema_version', 'schemaVersion', ['schemaVersion'], 2],
    ['details (whole, null)', 'details', ['details'], null],
    ['details.attemptId', 'details.attemptId', ['details', 'attemptId'], A2],
    ['details.role', 'details.role', ['details', 'role'], 'RETEST'],
    ['details.versionBefore', 'details.versionBefore', ['details', 'versionBefore'], 2],
    ['details.versionAfter', 'details.versionAfter', ['details', 'versionAfter'], 4],
    ['details extra key', 'details.surprise', ['details', 'surprise'], 'x'],
    ['details key removed', 'details.versionAfter', ['details', 'versionAfter'], REMOVE],
  ];

  it('accepts an identical row', () => {
    assert.deepEqual(compareL3([row], [structuredClone(row)], '$.audit'), []);
  });

  for (const [name, property, at, value] of columnMutations) {
    it(`detects a mismatch in ${name}`, () => {
      const result = compareL3([row], [changed(row, at, value)], '$.audit');
      assert.ok(result.length >= 1, `${name} was not detected`);
      assert.ok(
        result.some((m) => m.path === `$.audit[0].${property}`),
        `${name}: ${JSON.stringify(paths(result))}`,
      );
      assert.ok(result.every((m) => m.layer === 'L3'));
    });
  }

  it('covers each of the 14 columns with at least one mutation above', () => {
    const covered = new Set(columnMutations.map(([, property]) => property.split('.')[0]));
    const properties = new Set(Object.values(AUDIT_COLUMN_PROPERTY).map((p) => p.split('.')[0]));
    assert.deepEqual([...properties].sort(), [...covered].sort());
  });

  it('detects a property dropped from, or added to, an observed row', () => {
    for (const property of Object.keys(row)) {
      const dropped = changed(row, [property], REMOVE);
      assert.ok(detects(compareL3([row], [dropped], '$.audit'), property), `dropping ${property}`);
    }
    const added = changed(row, ['extraColumn'], 1);
    assert.ok(detects(compareL3([row], [added], '$.audit'), 'extraColumn'));
    // null is a value: `caseId: null` is not an absent property
    const unset = changed(registeredAudit, ['caseId'], REMOVE);
    assert.ok(detects(compareL3([registeredAudit], [unset], '$.audit'), 'caseId'));
  });

  it('detects a missing, an extra and a reordered row', () => {
    const second = { ...row, auditId: idAt(2), occurredAt: syntheticTimestamp(31) };
    assert.ok(detects(compareL3([row, second], [row], '$.audit'), '[1]'), 'missing row');
    assert.ok(detects(compareL3([row], [row, second], '$.audit'), '[1]'), 'extra row');
    assert.ok(detects(compareL3([row], [], '$.audit'), '[0]'), 'no rows');
    assert.ok(detects(compareL3([], [row], '$.audit'), '[0]'), 'a row where none is expected');
    const swapped = compareL3([row, second], [second, row], '$.audit');
    assert.ok(swapped.length > 0, 'reordered rows');
  });
});

// ---- LA-12: two winner branches ------------------------------------------------------------------------------------------

describe('S0-09 WP-B LA-12 winner-independent comparison', () => {
  const clockA = syntheticTimestamp(130);
  const clockB = syntheticTimestamp(131);
  const auditIdA = idAt(10);
  const auditIdB = idAt(20);
  const linkPayload = (attemptId: string, role: string, linkedAt: string) => ({
    version: 2,
    created: true,
    link: { caseId: CASE, attemptId, uut: { entityType: 'UUT', id: UUT }, role, linkedAt },
  });
  const loserDetails = { expectedVersion: 1 };
  const state = (winner: LinkRow): PersistedState => ({
    ...emptyState,
    linkCount: 1,
    caseVersions: { [CASE]: 2 },
    links: [winner],
    auditTotal: 1,
  });
  const linkA = link(A1, 'INITIAL_FAILURE', clockA);
  const linkB = link(A2, 'RETEST', clockB);

  /** Independently authored: each branch is a complete outcome, written out in full. */
  const expectation: LinkRaceExpectation = {
    id: 'LA-12',
    setup: ['case.A', 'attempt.A1', 'attempt.A2'],
    writers: [
      { ids: [auditIdA], clock: [clockA] },
      { ids: [auditIdB], clock: [clockB] },
    ],
    branches: {
      A: {
        writerA: { outcome: 'success', payload: linkPayload(A1, 'INITIAL_FAILURE', clockA) },
        writerB: {
          outcome: { error: 'investigation.concurrency_conflict' },
          payload: loserDetails,
        },
        audit: [linkedAudit(auditIdA, A1, 'INITIAL_FAILURE', clockA)],
        persisted: state(linkA),
      },
      B: {
        writerA: {
          outcome: { error: 'investigation.concurrency_conflict' },
          payload: loserDetails,
        },
        writerB: { outcome: 'success', payload: linkPayload(A2, 'RETEST', clockB) },
        audit: [linkedAudit(auditIdB, A2, 'RETEST', clockB)],
        persisted: state(linkB),
      },
    },
  };
  const consumption = [
    { ids: [auditIdA], clock: [clockA] },
    { ids: [auditIdB], clock: [clockB] },
  ] as const;

  /** Observed runs, written out separately from the expectation. */
  const runWonByA = (): ObservedRace => ({
    consumption,
    writerA: { outcome: 'success', payload: linkPayload(A1, 'INITIAL_FAILURE', clockA) },
    writerB: {
      outcome: { error: 'investigation.concurrency_conflict' },
      payload: { expectedVersion: 1 },
    },
    audit: [linkedAudit(auditIdA, A1, 'INITIAL_FAILURE', clockA)],
    persisted: state(linkA),
  });
  const runWonByB = (): ObservedRace => ({
    consumption,
    writerA: {
      outcome: { error: 'investigation.concurrency_conflict' },
      payload: { expectedVersion: 1 },
    },
    writerB: { outcome: 'success', payload: linkPayload(A2, 'RETEST', clockB) },
    audit: [linkedAudit(auditIdB, A2, 'RETEST', clockB)],
    persisted: state(linkB),
  });

  it('identifies the winner from the outcomes alone', () => {
    const won = runWonByA();
    assert.equal(identifyWinner(won.writerA, won.writerB).winner, 'A');
    const wonB = runWonByB();
    assert.equal(identifyWinner(wonB.writerA, wonB.writerB).winner, 'B');
  });

  it('accepts a run won by writer A and a run won by writer B, each against its own complete branch', () => {
    const a = compareRace(expectation, runWonByA());
    assert.deepEqual([a.branch, a.mismatches], ['A', []]);
    const b = compareRace(expectation, runWonByB());
    assert.deepEqual([b.branch, b.mismatches], ['B', []]);
  });

  it('two valid runs with different winners are equivalent without being equal to each other', () => {
    const a = compareRace(expectation, runWonByA());
    const b = compareRace(expectation, runWonByB());
    assert.equal(a.mismatches.length + b.mismatches.length, 0);
    assert.notDeepEqual(runWonByA(), runWonByB());
  });

  it('rejects a result that mixes fields of the two branches', () => {
    const mixes: Array<[string, ObservedRace]> = [
      ['A won but the audit row is writer B’s', { ...runWonByA(), audit: runWonByB().audit }],
      [
        'A won but the persisted link is writer B’s',
        { ...runWonByA(), persisted: runWonByB().persisted },
      ],
      [
        'A won but the audit id is writer B’s',
        { ...runWonByA(), audit: [changed(runWonByA().audit[0]!, ['auditId'], auditIdB)] },
      ],
      [
        'A won but the audit clock is writer B’s',
        { ...runWonByA(), audit: [changed(runWonByA().audit[0]!, ['occurredAt'], clockB)] },
      ],
      [
        'A won but the audit names attempt A2',
        { ...runWonByA(), audit: [changed(runWonByA().audit[0]!, ['details', 'attemptId'], A2)] },
      ],
      ['A won but the winning payload links A2', { ...runWonByA(), writerA: runWonByB().writerB }],
      ['B won but the audit row is writer A’s', { ...runWonByB(), audit: runWonByA().audit }],
      [
        'B won but the persisted link is writer A’s',
        { ...runWonByB(), persisted: runWonByA().persisted },
      ],
    ];
    for (const [name, run] of mixes) {
      const result = compareRace(expectation, run);
      assert.ok(result.mismatches.length > 0, `${name} was accepted`);
    }
  });

  it('rejects two successes, two conflicts and an unexpected error', () => {
    const won = runWonByA();
    const twoSuccesses = { ...won, writerB: runWonByB().writerB };
    const bothConflict = { ...won, writerA: won.writerB };
    const unexpected = {
      ...won,
      writerB: { outcome: { error: 'investigation.uut_mismatch' } as const },
    };
    const unexpectedWinnerSide = {
      ...won,
      writerA: { outcome: { error: 'investigation.version_exhausted' } as const },
    };
    for (const [name, run] of [
      ['two successes', twoSuccesses],
      ['two conflicts', bothConflict],
      ['an unexpected error', unexpected],
      ['an unexpected error and a conflict', unexpectedWinnerSide],
    ] as const) {
      const result = compareRace(expectation, run);
      assert.equal(result.branch, undefined, `${name} has no winner`);
      assert.ok(
        detects(result.mismatches, '$') && result.mismatches.some((m) => m.layer === 'RACE'),
        name,
      );
    }
  });

  it('rejects an additional link, an additional or a missing audit row, and a wrong version', () => {
    const won = runWonByA();
    const extraLink = changed(won, ['persisted', 'links', 1], linkB);
    assert.ok(detects(compareRace(expectation, extraLink).mismatches, 'links[1]'));
    const extraAudit: ObservedRace = {
      ...won,
      audit: [...won.audit, linkedAudit(auditIdB, A2, 'RETEST', clockB)],
    };
    assert.ok(detects(compareRace(expectation, extraAudit).mismatches, 'audit[1]'));
    const noAudit: ObservedRace = { ...won, audit: [] };
    assert.ok(detects(compareRace(expectation, noAudit).mismatches, 'audit[0]'));
    const wrongVersion = changed(won, ['persisted', 'caseVersions', CASE], 3);
    assert.ok(detects(compareRace(expectation, wrongVersion).mismatches, 'caseVersions'));
    const wrongLoser = changed(won, ['writerB', 'payload', 'expectedVersion'], 9);
    assert.ok(detects(compareRace(expectation, wrongLoser).mismatches, 'writerB.payload'));
    const wrongWinnerPayload = changed(won, ['writerA', 'payload', 'version'], 3);
    assert.ok(
      detects(compareRace(expectation, wrongWinnerPayload).mismatches, 'writerA.payload.version'),
    );
  });

  it('checks each writer’s own scripted readings', () => {
    const swapped: ObservedRace = {
      ...runWonByA(),
      consumption: [consumption[1], consumption[0]],
    };
    assert.ok(detects(compareRace(expectation, swapped).mismatches, '$.writers[0]'));
    const extra: ObservedRace = {
      ...runWonByA(),
      consumption: [{ ids: [auditIdA, idAt(99)], clock: [clockA] }, consumption[1]],
    };
    assert.ok(detects(compareRace(expectation, extra).mismatches, '$.writers[0].ids[1]'));
  });

  it('the two branches are distinct in every field that identifies the winner', () => {
    const { A, B } = expectation.branches;
    assert.notDeepEqual(A.audit, B.audit);
    assert.notDeepEqual(A.persisted.links, B.persisted.links);
    assert.notDeepEqual(A.writerA, B.writerA);
    assert.notDeepEqual(A.writerB, B.writerB);
  });
});

// ---- the controls detect a broken comparator ---------------------------------------------------------------------------

type ScenarioComparator = typeof compareScenario;

describe('S0-09 WP-B negative controls detect a broken comparison', () => {
  const step: ExpectedStep = {
    outcome: 'success',
    payload: { version: 2 },
    audit: [linkedAudit(idAt(1), A1, 'INITIAL_FAILURE', syntheticTimestamp(30))],
  };
  const expected: GoldenExpectation = {
    id: 'CONTROL',
    setup: [],
    script: { ids: [idAt(1)], clock: [syntheticTimestamp(30)] },
    steps: [step],
    persisted: { ...emptyState, caseVersions: { [CASE]: 2 }, auditTotal: 1 },
  };
  const good = (): ObservedScenario => ({
    consumption: { ids: [idAt(1)], clock: [syntheticTimestamp(30)] },
    steps: [structuredClone(step) as ObservedScenario['steps'][number]],
    persisted: structuredClone(expected.persisted),
  });
  const upper = (id: string): string => id.toUpperCase();

  /** Each control is a wrong observation that a correct comparator must report. */
  const controls: Array<[string, ObservedScenario]> = [
    [
      'wrong error code',
      changed(good(), ['steps', 0, 'outcome'], { error: 'investigation.uut_mismatch' }),
    ],
    ['wrong payload', changed(good(), ['steps', 0, 'payload', 'version'], 9)],
    ['wrong audit id', changed(good(), ['steps', 0, 'audit', 0, 'auditId'], idAt(2))],
    ['wrong audit schema version', changed(good(), ['steps', 0, 'audit', 0, 'schemaVersion'], 2)],
    [
      'case-only audit difference',
      changed(good(), ['steps', 0, 'audit', 0, 'correlationId'], upper(CORRELATION)),
    ],
    ['missing audit row', changed(good(), ['steps', 0, 'audit'], [])],
    ['wrong persisted version', changed(good(), ['persisted', 'caseVersions', CASE], 9)],
    ['extra script reading', changed(good(), ['consumption', 'ids', 1], idAt(2))],
  ];

  const undetected = (comparator: ScenarioComparator): string[] =>
    controls
      .filter(([, observed]) => comparator(expected, observed).mismatches.length === 0)
      .map(([name]) => name);

  const lowerAll = <T>(value: T): T => JSON.parse(JSON.stringify(value).toLowerCase()) as T;

  const mutants: Array<[string, ScenarioComparator]> = [
    ['a comparator that always passes', () => ({ mismatches: [], informational: [] })],
    [
      'a comparator that ignores the audit layer',
      (e, o) =>
        compareScenario(
          { ...e, steps: e.steps.map((s) => ({ ...s, audit: [] })) },
          { ...o, steps: o.steps.map((s) => ({ ...s, audit: [] })) },
        ),
    ],
    [
      'a comparator that ignores the persisted state',
      (e, o) => compareScenario(e, { ...o, persisted: e.persisted }),
    ],
    [
      'a comparator that ignores the scripted readings',
      (e, o) => compareScenario(e, { ...o, consumption: e.script }),
    ],
    [
      'a comparator that ignores the audit id',
      (e, o) =>
        compareScenario(
          {
            ...e,
            steps: e.steps.map((s) => ({
              ...s,
              audit: s.audit.map((r) => ({ ...r, auditId: '-' })),
            })),
          },
          {
            ...o,
            steps: o.steps.map((s) => ({
              ...s,
              audit: s.audit.map((r) => ({ ...r, auditId: '-' })),
            })),
          },
        ),
    ],
    ['a comparator that folds case', (e, o) => compareScenario(lowerAll(e), lowerAll(o))],
  ];

  it('the real comparator detects every control and accepts the good observation', () => {
    assert.deepEqual(compareScenario(expected, good()).mismatches, []);
    assert.deepEqual(undetected(compareScenario), []);
  });

  for (const [name, mutant] of mutants) {
    it(`the controls expose ${name}`, () => {
      assert.ok(undetected(mutant).length > 0, `${name} passed every control`);
    });
  }

  it('the LA-12 controls expose a comparator that accepts any branch field-by-field', () => {
    const lenient = (e: LinkRaceExpectation, o: ObservedRace) => {
      // Mutant: each part of the observation may match either branch, so a mixed result is accepted.
      const either = (
        pick: (b: LinkRaceExpectation['branches']['A']) => unknown,
        actual: unknown,
      ) =>
        [e.branches.A, e.branches.B].some(
          (b) => diffValues(pick(b), actual, '$', 'RACE').length === 0,
        );
      return (
        either((b) => b.audit, o.audit) &&
        either((b) => b.persisted, o.persisted) &&
        either((b) => b.writerA, o.writerA) &&
        either((b) => b.writerB, o.writerB)
      );
    };
    const clockA = syntheticTimestamp(130);
    const clockB = syntheticTimestamp(131);
    const aId = idAt(10);
    const bId = idAt(20);
    const payload = (attempt: string, role: string, at: string) => ({
      version: 2,
      created: true,
      attempt,
      role,
      at,
    });
    const conflictStep = { outcome: { error: 'investigation.concurrency_conflict' } as const };
    const st = (l: LinkRow): PersistedState => ({
      ...emptyState,
      linkCount: 1,
      links: [l],
      auditTotal: 1,
    });
    const la = link(A1, 'INITIAL_FAILURE', clockA);
    const lb = link(A2, 'RETEST', clockB);
    const e: LinkRaceExpectation = {
      id: 'LA-12',
      setup: [],
      writers: [
        { ids: [aId], clock: [clockA] },
        { ids: [bId], clock: [clockB] },
      ],
      branches: {
        A: {
          writerA: { outcome: 'success', payload: payload(A1, 'INITIAL_FAILURE', clockA) },
          writerB: conflictStep,
          audit: [linkedAudit(aId, A1, 'INITIAL_FAILURE', clockA)],
          persisted: st(la),
        },
        B: {
          writerA: conflictStep,
          writerB: { outcome: 'success', payload: payload(A2, 'RETEST', clockB) },
          audit: [linkedAudit(bId, A2, 'RETEST', clockB)],
          persisted: st(lb),
        },
      },
    };
    const mixed: ObservedRace = {
      consumption: [
        { ids: [aId], clock: [clockA] },
        { ids: [bId], clock: [clockB] },
      ],
      writerA: e.branches.A.writerA,
      writerB: e.branches.A.writerB,
      audit: e.branches.B.audit,
      persisted: st(la),
    };
    assert.equal(lenient(e, mixed), true, 'the lenient mutant accepts the mixed result');
    assert.ok(compareRace(e, mixed).mismatches.length > 0, 'the real comparator rejects it');
  });
});

// ---- drift of the catalogue against the S0-08 scenarios ---------------------------------------------------------------

describe('S0-09 WP-B drift controls against the S0-08 scenarios', () => {
  const scenarios = buildScenarios();
  /** Written independently of the drift function: the category each operation commits on success. */
  const COMMITTED = {
    registerUut: 'uut_registered',
    registerTestAttempt: 'test_attempt_registered',
    openCase: 'case_opened',
  } as const;
  const auditRow = (category: string): AuditRow => ({
    ...registeredAudit,
    action: `investigation.${category}`,
  });
  const stepOf = (outcome: ExpectedStep['outcome'], audit: readonly string[]): ExpectedStep => ({
    outcome,
    audit: audit.map(auditRow),
  });
  const conflict = { error: 'investigation.concurrency_conflict' } as const;
  const emptyBranchState = emptyState;
  const branch = (winner: 'A' | 'B', audit: readonly string[]): RaceBranch => ({
    writerA: { outcome: winner === 'A' ? 'success' : conflict },
    writerB: { outcome: winner === 'B' ? 'success' : conflict },
    audit: audit.map(auditRow),
    persisted: emptyBranchState,
  });
  type Entry = { id: string; steps?: ExpectedStep[]; branches?: { A: RaceBranch; B: RaceBranch } };

  /**
   * A stand-in catalogue used only to test the drift function, built from the S0-08 declaration and from the
   * independent table above. It is not golden data and no expectation is derived from it.
   */
  const standIn = (): Entry[] =>
    scenarios.map((s): Entry => {
      const declaredOutcome =
        s.outcome.kind === 'success' ? ('success' as const) : { error: s.outcome.code };
      if (s.requires === 'concurrent_race') {
        return { id: s.id, branches: { A: branch('A', s.audit), B: branch('B', s.audit) } };
      }
      const last = stepOf(declaredOutcome, s.audit);
      if (s.requires === 'id_collision') {
        const first = stepOf('success', [COMMITTED[s.operation as keyof typeof COMMITTED]]);
        return { id: s.id, steps: [first, last] };
      }
      return { id: s.id, steps: [last] };
    });
  const find = (list: Entry[], id: string): Entry => list.find((e) => e.id === id)!;
  const replace = (list: Entry[], id: string, entry: Entry): Entry[] =>
    list.map((e) => (e.id === id ? entry : e));
  const errorsFor = (list: Entry[]): string[] => catalogueDrift(list, scenarios);
  const hasError = (list: Entry[], pattern: RegExp): boolean =>
    errorsFor(list).some((e) => pattern.test(e));

  it('the declared catalogue has 46 distinct scenarios in three structures', () => {
    assert.equal(scenarios.length, 46);
    assert.equal(new Set(scenarios.map((s) => s.id)).size, 46);
    assert.deepEqual(
      scenarios.filter((s) => s.requires === 'id_collision').map((s) => s.id),
      ['RU-07', 'RA-08', 'OC-04'],
    );
    assert.deepEqual(
      scenarios.filter((s) => s.requires === 'concurrent_race').map((s) => s.id),
      ['LA-12'],
    );
    // every collision operation has a success scenario that commits exactly one row, so the first call is determined
    for (const s of scenarios.filter((x) => x.requires === 'id_collision')) {
      const sameOperation = scenarios.filter(
        (x) => x.operation === s.operation && x.outcome.kind === 'success' && x.audit.length === 1,
      );
      assert.ok(sameOperation.length > 0, s.id);
      assert.ok(
        sameOperation.every((x) => x.audit[0] === COMMITTED[s.operation as keyof typeof COMMITTED]),
        s.id,
      );
    }
  });

  it('a catalogue with the right structure for all 46 scenarios has no drift', () => {
    const list = standIn();
    assert.equal(list.length, 46);
    assert.deepEqual(errorsFor(list), []);
    assert.equal(list.filter((e) => e.steps?.length === 2).length, 3);
    assert.equal(list.filter((e) => e.branches !== undefined).length, 1);
  });

  it('a missing, an extra or a duplicate scenario id is reported', () => {
    const full = standIn();
    assert.ok(hasError(full.slice(1), /RU-01: no expectation/));
    assert.ok(
      hasError(
        full.filter((e) => e.id !== 'LA-12'),
        /LA-12: no expectation/,
      ),
    );
    assert.ok(hasError([...full, { id: 'ZZ-99', steps: [] }], /ZZ-99: no such S0-08 scenario/));
    assert.ok(hasError([...full, full[0]!], /RU-01: duplicate expectation/));
  });

  it('an ordinary scenario cannot bypass the checks with missing, empty or malformed steps', () => {
    const full = standIn();
    const id = 'RU-01';
    assert.ok(
      hasError(
        replace(full, id, { id }),
        /RU-01: an ordinary scenario needs a non-empty steps array/,
      ),
    );
    assert.ok(
      hasError(
        replace(full, id, { id, steps: [] }),
        /RU-01: an ordinary scenario needs a non-empty/,
      ),
    );
    assert.ok(
      hasError(
        replace(full, id, { id, steps: 'x' as unknown as ExpectedStep[] }),
        /RU-01: an ordinary scenario needs/,
      ),
    );
    // every ordinary scenario is checked, not only the first
    for (const e of full.filter((x) => x.steps !== undefined)) {
      assert.ok(
        hasError(replace(full, e.id, { id: e.id, steps: [] }), new RegExp(`${e.id}: an ordinary`)),
        e.id,
      );
    }
    assert.ok(
      hasError(
        replace(full, id, {
          ...find(full, id),
          branches: { A: branch('A', []), B: branch('B', []) },
        }),
        /RU-01: an ordinary scenario must not have branches/,
      ),
    );
  });

  it('the declared outcome and audit of the last step are enforced for every scenario', () => {
    const full = standIn();
    for (const s of scenarios.filter((x) => x.requires !== 'concurrent_race')) {
      const entry = find(full, s.id);
      const steps = entry.steps!;
      const wrongOutcome = [
        ...steps.slice(0, -1),
        stepOf({ error: 'investigation.uut_mismatch' }, s.audit),
      ];
      const flipped =
        s.outcome.kind === 'error' && s.outcome.code === 'investigation.uut_mismatch'
          ? [...steps.slice(0, -1), stepOf('success', s.audit)]
          : wrongOutcome;
      assert.ok(
        hasError(replace(full, s.id, { id: s.id, steps: flipped }), new RegExp(`${s.id}: outcome`)),
        s.id,
      );
      const otherAudit = s.audit.length === 0 ? ['case_opened'] : [];
      const wrongAudit = [
        ...steps.slice(0, -1),
        stepOf(steps[steps.length - 1]!.outcome, otherAudit),
      ];
      assert.ok(
        hasError(
          replace(full, s.id, { id: s.id, steps: wrongAudit }),
          new RegExp(`${s.id}: audit`),
        ),
        s.id,
      );
    }
  });

  it('the step count follows S0-08: two for an id collision, one otherwise', () => {
    const full = standIn();
    for (const id of ['RU-07', 'RA-08', 'OC-04']) {
      const steps = find(full, id).steps!;
      assert.ok(
        hasError(
          replace(full, id, { id, steps: [steps[1]!] }),
          new RegExp(`${id}: 1 step\\(s\\) but S0-08 requires 2`),
        ),
        id,
      );
      assert.ok(
        hasError(
          replace(full, id, { id, steps: [steps[0]!, steps[0]!, steps[1]!] }),
          new RegExp(`${id}: 3 step`),
        ),
        id,
      );
    }
    const single = find(full, 'RU-01').steps![0]!;
    assert.ok(
      hasError(
        replace(full, 'RU-01', { id: 'RU-01', steps: [single, single] }),
        /RU-01: 2 step\(s\) but S0-08 requires 1/,
      ),
    );
  });

  it('the first call of an id collision must succeed and commit exactly its operation row', () => {
    const full = standIn();
    for (const s of scenarios.filter((x) => x.requires === 'id_collision')) {
      const [first, last] = find(full, s.id).steps!;
      const category = COMMITTED[s.operation as keyof typeof COMMITTED];
      const failing = stepOf({ error: 'investigation.uut_not_found' }, [category]);
      assert.ok(
        hasError(
          replace(full, s.id, { id: s.id, steps: [failing, last!] }),
          new RegExp(`${s.id}: the first call must succeed`),
        ),
        s.id,
      );
      assert.ok(
        hasError(
          replace(full, s.id, { id: s.id, steps: [stepOf('success', []), last!] }),
          new RegExp(`${s.id}: the first call audit`),
        ),
        s.id,
      );
      assert.ok(
        hasError(
          replace(full, s.id, {
            id: s.id,
            steps: [stepOf('success', ['case_opened', category]), last!],
          }),
          new RegExp(`${s.id}: the first call audit`),
        ),
        s.id,
      );
      const wrongCategory = stepOf('success', [
        category === 'case_opened' ? 'uut_registered' : 'case_opened',
      ]);
      assert.ok(
        hasError(
          replace(full, s.id, { id: s.id, steps: [wrongCategory, last!] }),
          new RegExp(`${s.id}: the first call audit`),
        ),
        s.id,
      );
      assert.ok(first !== undefined);
    }
  });

  it('LA-12 is governed by two complete branches, not by steps', () => {
    const full = standIn();
    const id = 'LA-12';
    const ok = find(full, id).branches!;
    assert.ok(hasError(replace(full, id, { id }), /LA-12: a race scenario needs the two branches/));
    assert.ok(
      hasError(
        replace(full, id, { id, steps: [stepOf(conflict, ['attempt_linked'])] }),
        /LA-12: a race scenario is governed by its branches/,
      ),
    );
    assert.ok(
      hasError(
        replace(full, id, { id, steps: [], branches: ok }),
        /LA-12: a race scenario is governed by its branches/,
      ),
    );
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: ok.A } as unknown as typeof ok }),
        /LA-12: the branches must be exactly A and B/,
      ),
    );
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { ...ok, C: ok.A } as unknown as typeof ok }),
        /LA-12: the branches must be exactly A and B/,
      ),
    );
    // each branch: exactly one success (the named writer), the declared conflict for the other, the declared audit
    const twoSuccesses: RaceBranch = { ...ok.A, writerB: { outcome: 'success' } };
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: twoSuccesses, B: ok.B } }),
        /LA-12: branch A: the other writer must answer/,
      ),
    );
    const twoConflicts: RaceBranch = { ...ok.A, writerA: { outcome: conflict } };
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: twoConflicts, B: ok.B } }),
        /LA-12: branch A: writer A must succeed/,
      ),
    );
    const wrongLoser: RaceBranch = {
      ...ok.B,
      writerA: { outcome: { error: 'investigation.version_exhausted' } },
    };
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: ok.A, B: wrongLoser } }),
        /LA-12: branch B: the other writer must answer investigation.concurrency_conflict/,
      ),
    );
    const noAudit: RaceBranch = { ...ok.B, audit: [] };
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: ok.A, B: noAudit } }),
        /LA-12: branch B: audit \[\] but S0-08 declares \[attempt_linked\]/,
      ),
    );
    const extraAudit: RaceBranch = {
      ...ok.A,
      audit: [auditRow('attempt_linked'), auditRow('attempt_linked')],
    };
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: extraAudit, B: ok.B } }),
        /LA-12: branch A: audit/,
      ),
    );
    // the writers' roles are not interchangeable: branch A with writer B as the winner is not branch A
    const swapped: RaceBranch = { ...ok.A, writerA: ok.A.writerB, writerB: ok.A.writerA };
    assert.ok(
      hasError(
        replace(full, id, { id, branches: { A: swapped, B: ok.B } }),
        /LA-12: branch A: writer A must succeed/,
      ),
    );
  });

  it('a race entry for an ordinary scenario, and an ordinary entry for the race, are both reported', () => {
    const full = standIn();
    const race = find(full, 'LA-12');
    assert.ok(
      hasError(
        replace(full, 'RU-01', { id: 'RU-01', branches: race.branches! }),
        /RU-01: an ordinary scenario needs a non-empty steps array/,
      ),
    );
  });
});

// ---- WP-C1: setup drift and the authored expectations ---------------------------------------------------------------

describe('S0-09 WP-C1 setup drift control', () => {
  const scenarios = buildScenarios();
  /** Stand-in setups: each scenario's declared givenEntities, plus the authorized marker for LA-11. */
  const standIn = (): { id: string; setup: string[] }[] =>
    scenarios.map((s) => ({
      id: s.id,
      setup: [
        ...s.givenEntities,
        ...(s.requires === 'version_at_maximum' ? ['case_version_max'] : []),
      ],
    }));
  const replace = (id: string, setup: unknown) =>
    standIn().map((e) => (e.id === id ? { id, setup: setup as string[] } : e));
  const errors = (list: { id: string; setup: string[] }[]): string[] => setupDrift(list, scenarios);
  const has = (list: { id: string; setup: string[] }[], pattern: RegExp): boolean =>
    errors(list).some((e) => pattern.test(e));

  it('the declared setups of all 46 scenarios have no drift (LA-11 with its marker)', () => {
    assert.deepEqual(errors(standIn()), []);
    assert.deepEqual(standIn().find((e) => e.id === 'LA-11')!.setup, [
      'case.A',
      'attempt.A1',
      'case_version_max',
    ]);
  });

  it('a missing reference is detected', () => {
    assert.ok(has(replace('LA-01', ['case.A']), /LA-01: missing setup reference attempt.A1/));
    assert.ok(has(replace('GU-01', []), /GU-01: missing setup reference uut.A/));
  });

  it('an extra, misspelled or unknown reference is detected', () => {
    assert.ok(
      has(
        replace('RU-01', ['uut.A']),
        /RU-01: setup reference uut.A is not in the S0-08 givenEntities/,
      ),
    );
    assert.ok(has(replace('GU-01', ['uut.A', 'uut.B']), /GU-01: setup reference uut.B is not/));
    assert.ok(has(replace('GU-01', ['uut.a']), /GU-01: setup reference uut.a is not/));
    assert.ok(
      has(replace('GU-01', ['uut.A', 'missing.uut']), /GU-01: setup reference missing.uut is not/),
    );
  });

  it('a duplicate reference is detected', () => {
    assert.ok(has(replace('GU-01', ['uut.A', 'uut.A']), /GU-01: duplicate setup reference uut.A/));
    assert.ok(
      has(
        replace('LA-11', ['case.A', 'attempt.A1', 'case_version_max', 'case_version_max']),
        /LA-11: duplicate setup reference case_version_max/,
      ),
    );
  });

  it('a special marker is accepted only where S0-08 requires it, and is required there', () => {
    assert.ok(
      has(
        replace('GU-01', ['uut.A', 'case_version_max']),
        /GU-01: unauthorized setup marker case_version_max/,
      ),
    );
    assert.ok(
      has(
        replace('LA-01', ['case.A', 'attempt.A1', 'case_version_max']),
        /LA-01: unauthorized setup marker/,
      ),
    );
    assert.ok(
      has(
        replace('LA-11', ['case.A', 'attempt.A1']),
        /LA-11: missing required setup marker case_version_max/,
      ),
    );
    // a marker is not an entity reference: renaming it does not smuggle an addition in
    assert.ok(
      has(
        replace('LA-11', ['case.A', 'attempt.A1', 'case_version_maximum']),
        /LA-11: setup reference case_version_maximum is not/,
      ),
    );
  });

  it('a malformed setup is detected, and order does not matter', () => {
    assert.ok(has(replace('GU-01', 'uut.A'), /GU-01: setup must be an array of text references/));
    assert.ok(has(replace('GU-01', [1]), /GU-01: setup must be an array/));
    assert.deepEqual(
      errors(
        replace('LA-02', [...scenarios.find((s) => s.id === 'LA-02')!.givenEntities].reverse()),
      ),
      [],
    );
  });

  it('seeding closure is not an authored requirement: A1 alone does not need uut.A in the setup', () => {
    // GA-01 declares only `attempt.A1`; the seeding helper adds the UUT parent, so authoring `uut.A` would be an addition.
    assert.deepEqual(scenarios.find((s) => s.id === 'GA-01')!.givenEntities, ['attempt.A1']);
    assert.deepEqual(errors(replace('GA-01', ['attempt.A1'])), []);
    assert.ok(
      has(replace('GA-01', ['attempt.A1', 'uut.A']), /GA-01: setup reference uut.A is not/),
    );
  });
});

describe('S0-09 authored expectations (database-free checks)', () => {
  const scenarios = buildScenarios();
  const selected = [
    ...WPC1_SCENARIO_IDS,
    ...WPC2A_SCENARIO_IDS,
    ...WPC2B1_SCENARIO_IDS,
    ...WPC2B2_SCENARIO_IDS,
    ...WPD_SCENARIO_IDS,
  ] as readonly string[];
  const others = scenarios.map((s) => s.id).filter((id) => !selected.includes(id));
  const byId = (id: string) => GOLDEN_EXPECTATIONS.find((e) => e.id === id)!;

  it('are exactly the 45 selected scenarios: 41 Tier D, the three collisions, LA-11, and never the race', () => {
    assert.deepEqual(
      GOLDEN_EXPECTATIONS.map((e) => e.id),
      [...selected],
    );
    assert.equal(new Set(selected).size, 45);
    const requires = (id: string) => scenarios.find((s) => s.id === id)!.requires;
    for (const id of selected.slice(0, 41)) assert.equal(requires(id), undefined, id);
    assert.deepEqual(['RU-07', 'RA-08', 'OC-04'].map(requires), [
      'id_collision',
      'id_collision',
      'id_collision',
    ]);
    assert.equal(requires('LA-11'), 'version_at_maximum');
    assert.ok(!selected.includes('LA-12'));
    assert.deepEqual(setupDrift(GOLDEN_EXPECTATIONS, scenarios), []);
  });

  it('agree with the S0-08 declarations: the only catalogue drift is LA-12, the race that is not selected yet', () => {
    assert.deepEqual([...others], ['LA-12']);
    assert.deepEqual(
      catalogueDrift(GOLDEN_EXPECTATIONS, scenarios).sort(),
      others.map((id) => `${id}: no expectation`).sort(),
    );
  });

  it('are authored in the order rules, with every audit column and the scripted ids and clock', () => {
    for (const e of GOLDEN_EXPECTATIONS) {
      const correlation = GOLDEN_CORRELATION[e.id]!;
      assert.match(
        correlation,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        e.id,
      );
      assert.deepEqual(linkOrderViolations(e.persisted.links), [], e.id);
      assert.equal(e.persisted.linkCount, e.persisted.links.length, e.id);
      for (const step of e.steps) {
        assert.deepEqual(auditOrderViolations(step.audit), [], e.id);
        for (const row of step.audit) {
          assert.equal(Object.keys(row).length, 12, `${e.id}: 12 properties carry the 14 columns`);
          assert.equal(row.correlationId, correlation, e.id);
          assert.equal(row.causationId, null, e.id);
          assert.equal(row.source, 'test', e.id);
          assert.equal(row.schemaVersion, 1, e.id);
          assert.ok(e.script.ids.includes(row.auditId), `${e.id}: audit id is scripted`);
          assert.ok(e.script.clock.includes(row.occurredAt), `${e.id}: occurredAt is scripted`);
        }
      }
      assert.equal(
        e.persisted.auditTotal,
        e.steps.reduce((n, s) => n + s.audit.length, 0),
        e.id,
      );
    }
  });

  it('every correlation id is unique, so an audit row cannot be matched to the wrong scenario', () => {
    const values = GOLDEN_EXPECTATIONS.map((e) => GOLDEN_CORRELATION[e.id]);
    assert.equal(new Set(values).size, values.length);
  });

  it('the refusals consume a clock reading and no id, the rejections neither, and a success two ids or one', () => {
    for (const id of ['RU-04', 'RU-05', 'RU-06', 'GU-04', 'RA-07', 'OC-03', 'LA-13', 'LA-14']) {
      assert.deepEqual([byId(id).script.ids.length, byId(id).script.clock.length], [0, 1], id);
      assert.equal(byId(id).steps[0]!.securityEvents, 1, id);
    }
    for (const id of [
      'RA-04',
      'RA-05',
      'RA-06',
      'GU-01',
      'GU-02',
      'GU-03',
      'GA-01',
      'GA-02',
      'GC-01',
      'GC-02',
      'GC-03',
      'OC-02',
      'LA-06',
      'LA-08',
      'LA-09',
    ]) {
      assert.deepEqual([byId(id).script.ids.length, byId(id).script.clock.length], [0, 0], id);
    }
    for (const id of ['RU-01', 'RU-02', 'RU-03', 'RA-01', 'RA-02', 'RA-03', 'OC-01']) {
      assert.deepEqual([byId(id).script.ids.length, byId(id).script.clock.length], [2, 1], id);
    }
  });

  it('read and registration expectations equal the S0-08 entity DTO fixtures they name', () => {
    const fixtures = buildEntityFixtures();
    assert.deepEqual(byId('GU-01').steps[0]!.payload, fixtures['uut.A']);
    assert.deepEqual(byId('GU-03').steps[0]!.payload, fixtures['uut.A']);
    assert.deepEqual(byId('GA-01').steps[0]!.payload, fixtures['attempt.A1']);
    const la01 = byId('LA-01');
    const link = fixtures['case.A.after_A1'].links[0]!;
    assert.deepEqual((la01.steps[0]!.payload as { link: unknown }).link, link);
    assert.deepEqual(la01.persisted.links, [
      {
        caseId: link.caseId,
        attemptId: link.attemptId,
        uutId: link.uut.id,
        role: link.role,
        linkedAt: link.linkedAt,
      },
    ]);
    assert.deepEqual(la01.persisted.caseVersions, {
      [fixtures['case.A.after_A1'].id]: fixtures['case.A.after_A1'].version,
    });
  });

  it('the absent optional properties of a registration are absent in the expectation, not null', () => {
    const ru02 = byId('RU-02').steps[0]!.payload as Record<string, unknown>;
    assert.deepEqual(Object.keys(ru02).sort(), ['createdAt', 'id']);
    const ru03 = byId('RU-03').steps[0]!.payload as Record<string, unknown>;
    assert.equal(ru03['serialNumber'], '', 'the empty serial number is not absent');
    assert.ok(!('hostname' in ru03));
    const ra01 = byId('RA-01').steps[0]!.payload as Record<string, unknown>;
    assert.ok(!('externalExecutionReference' in ra01));
    assert.equal(
      (byId('RA-02').steps[0]!.payload as Record<string, unknown>)['externalExecutionReference'],
      'SYNTH-RUN-0002',
    );
  });

  it('the S0-08 requests match what the expectations were authored against', () => {
    const request = (id: string) => scenarios.find((s) => s.id === id)!;
    assert.deepEqual(request('RU-02').request, {});
    assert.deepEqual(request('RU-03').request, { serialNumber: '' });
    assert.equal(request('RU-05').principal, 'none');
    assert.equal(request('RU-06').correlation, 'invalid');
    assert.equal(request('GU-03').principal, 'fixture-reader');
    assert.equal(request('RA-03').principal, 'fixture-automation');
    assert.deepEqual((request('RA-04').request as { stage: string }).stage, 'FCT');
    assert.deepEqual((request('RA-05').request as { stage: string }).stage, 'ist');
    assert.deepEqual(
      (request('RA-02').request as { externalExecutionReference: string })
        .externalExecutionReference,
      'SYNTH-RUN-0002',
    );
  });

  it('a perturbed expectation no longer agrees with S0-08 (the drift controls reach the real catalogue)', () => {
    const drifted = GOLDEN_EXPECTATIONS.map((e) =>
      e.id === 'LA-01'
        ? { ...e, setup: ['case.A'] }
        : e.id === 'OC-01'
          ? { ...e, setup: [...e.setup, 'uut.B'] }
          : e.id === 'RA-04'
            ? { ...e, setup: [] }
            : e,
    );
    const found = setupDrift(drifted, scenarios);
    assert.ok(found.some((x) => /LA-01: missing setup reference attempt.A1/.test(x)));
    assert.ok(found.some((x) => /OC-01: setup reference uut.B is not/.test(x)));
    assert.ok(found.some((x) => /RA-04: missing setup reference uut.A/.test(x)));
  });

  it('LA-10 reads the clock before the domain check refuses, so it consumes one reading and no id', () => {
    assert.deepEqual([byId('LA-10').script.ids.length, byId('LA-10').script.clock.length], [0, 1]);
    assert.equal(byId('LA-10').steps[0]!.securityEvents, 0);
  });

  it('the WP-C2b-1 requests and principals are the S0-08 inputs the expectations were authored against', () => {
    const scenario = (id: string) => scenarios.find((s) => s.id === id)!;
    assert.equal(scenario('GC-03').principal, 'fixture-reader');
    assert.deepEqual(scenario('GC-03').givenEntities, [
      'case.A.linked',
      'uut.A',
      'attempt.A1',
      'attempt.A2',
    ]);
    assert.equal(scenario('OC-03').principal, 'fixture-automation');
    assert.equal((scenario('LA-06').request as { role: string }).role, 'ROOT_CAUSE');
    assert.equal(scenario('LA-13').principal, 'fixture-reader');
    assert.equal(scenario('LA-14').principal, 'none');
    assert.equal(
      (scenario('LA-10').request as { attemptId: string }).attemptId,
      ENTITY_IDS['attempt.B1'],
    );
    assert.equal(
      (scenario('LA-08').request as { caseId: string }).caseId,
      ENTITY_IDS['missing.case'],
    );
    assert.equal(
      (scenario('LA-09').request as { attemptId: string }).attemptId,
      ENTITY_IDS['missing.attempt'],
    );
  });

  it('GC-03 equals the S0-08 case.A.linked fixture, with the two links in the approved order', () => {
    const fixtures = buildEntityFixtures();
    const gc03 = byId('GC-03');
    assert.deepEqual(gc03.steps[0]!.payload, fixtures['case.A.linked']);
    const links = (
      gc03.steps[0]!.payload as unknown as {
        links: { attemptId: string; role: string; linkedAt: string }[];
      }
    ).links;
    assert.deepEqual(
      links.map((l) => [l.attemptId, l.role]),
      [
        [ENTITY_IDS['attempt.A1'], 'INITIAL_FAILURE'],
        [ENTITY_IDS['attempt.A2'], 'RETEST'],
      ],
    );
    // the order is the link rule order (linkedAt ascending), and L4 lists the same links in the same order
    assert.ok(links[0]!.linkedAt < links[1]!.linkedAt);
    assert.deepEqual(
      gc03.persisted.links.map((l) => l.attemptId),
      links.map((l) => l.attemptId),
    );
    assert.deepEqual(linkOrderViolations(gc03.persisted.links), []);
    assert.equal(
      gc03.persisted.caseVersions[ENTITY_IDS['case.A']],
      fixtures['case.A.linked'].version,
    );
  });

  it('a read of the case with its links in the wrong order fails on L2 and on L4', () => {
    const gc03 = byId('GC-03');
    const swap = <T>(list: readonly T[]): T[] => [list[1]!, list[0]!];
    const payload = gc03.steps[0]!.payload as { links: unknown[] };
    const wrongPayload = { ...payload, links: swap(payload.links) };
    const observedWrongL2: ObservedScenario = {
      consumption: gc03.script,
      steps: [{ ...gc03.steps[0]!, payload: wrongPayload as never }],
      persisted: gc03.persisted,
    };
    const l2 = compareScenario(gc03, observedWrongL2).mismatches;
    assert.ok(
      l2.some((m) => m.layer === 'L2' && /links\[0\]/.test(m.path)),
      JSON.stringify(paths(l2)),
    );
    const observedWrongL4: ObservedScenario = {
      consumption: gc03.script,
      steps: [gc03.steps[0]!],
      persisted: { ...gc03.persisted, links: swap(gc03.persisted.links) },
    };
    const l4 = compareScenario(gc03, observedWrongL4).mismatches;
    assert.ok(
      l4.some((m) => m.layer === 'L4' && /links\[0\]/.test(m.path)),
      JSON.stringify(paths(l4)),
    );
    // and an authored list in the wrong order is caught before it can be used
    assert.deepEqual(linkOrderViolations(swap(gc03.persisted.links)), [
      'links[0] sorts after links[1]',
    ]);
    // a missing second link and an extra link are caught as well
    const missing = { ...payload, links: payload.links.slice(0, 1) };
    assert.ok(
      compareScenario(gc03, {
        ...observedWrongL2,
        steps: [{ ...gc03.steps[0]!, payload: missing as never }],
      }).mismatches.some((m) => /links\[1\]/.test(m.path)),
    );
  });

  it('the WP-C2b-2 requests are the S0-08 inputs the expectations were authored against', () => {
    const scenario = (id: string) => scenarios.find((s) => s.id === id)!;
    const request = (id: string) => scenario(id).request as unknown as Record<string, unknown>;
    assert.deepEqual(scenario('LA-02').givenEntities, [
      'case.A.after_A1',
      'attempt.A1',
      'attempt.A2',
    ]);
    assert.equal(request('LA-02')['expectedVersion'], 2);
    assert.equal(request('LA-02')['role'], 'RETEST');
    assert.equal(request('LA-03')['expectedVersion'], 3);
    assert.equal(request('LA-04')['expectedVersion'], 7);
    assert.equal(request('LA-05')['expectedVersion'], 1);
    assert.equal(request('LA-05')['attemptId'], ENTITY_IDS['attempt.A2']);
    // the invalid-by-type inputs: omitted (not undefined, not null) and a string
    assert.equal('expectedVersion' in request('LA-07a'), false, 'omitted, not present');
    assert.equal(request('LA-07b')['expectedVersion'], '1');
    assert.equal(request('LA-07c')['expectedVersion'], 1.5);
    assert.equal(request('LA-07d')['expectedVersion'], 0);
    assert.equal(request('LA-07e')['expectedVersion'], 2147483648);
    assert.deepEqual(
      scenarios
        .filter((s) => (s as { inputKind?: string }).inputKind === 'invalid_by_type')
        .map((s) => s.id),
      ['LA-07a', 'LA-07b'],
    );
  });

  it('LA-02 ends in the S0-08 case.A.linked state, and its audit row is the second link', () => {
    const fixtures = buildEntityFixtures();
    const la02 = byId('LA-02');
    const linked = fixtures['case.A.linked'];
    assert.equal(la02.persisted.caseVersions[linked.id], linked.version);
    assert.deepEqual(
      la02.persisted.links.map((l) => [l.attemptId, l.role, l.linkedAt]),
      linked.links.map((l) => [l.attemptId, l.role, l.linkedAt]),
    );
    assert.deepEqual(
      (la02.steps[0]!.payload as unknown as { link: unknown }).link,
      linked.links[1],
    );
    assert.deepEqual(la02.steps[0]!.audit[0]!.details, {
      attemptId: linked.links[1]!.attemptId,
      role: 'RETEST',
      versionBefore: 2,
      versionAfter: 3,
    });
    assert.equal(la02.steps[0]!.audit[0]!.occurredAt, la02.script.clock[0]);
  });

  it('LA-03 reports the existing link, not the new clock reading, and writes nothing', () => {
    const fixtures = buildEntityFixtures();
    const la03 = byId('LA-03');
    const payload = la03.steps[0]!.payload as unknown as {
      created: boolean;
      version: number;
      link: { linkedAt: string };
    };
    assert.equal(payload.created, false);
    assert.equal(payload.version, 3);
    assert.equal(payload.link.linkedAt, fixtures['link.A2'].linkedAt);
    assert.notEqual(
      payload.link.linkedAt,
      la03.script.clock[0],
      'the clock reading is consumed but not stored',
    );
    assert.deepEqual(la03.steps[0]!.audit, []);
    assert.equal(la03.persisted.auditTotal, 0);
    assert.equal(la03.persisted.caseVersions[fixtures['case.A.linked'].id], 3);
  });

  it('LA-04 and LA-05 are service conflicts naming both versions, and LA-05 is not an idempotent success', () => {
    assert.deepEqual(byId('LA-04').steps[0]!.payload, { expectedVersion: 7, actualVersion: 1 });
    assert.deepEqual(byId('LA-05').steps[0]!.payload, { expectedVersion: 1, actualVersion: 3 });
    assert.deepEqual(byId('LA-05').steps[0]!.outcome, {
      error: 'investigation.concurrency_conflict',
    });
    // The control: if the service treated LA-05 as an idempotent duplicate, the comparison must fail on L1 and L2.
    const la05 = byId('LA-05');
    const idempotent: ObservedScenario = {
      consumption: la05.script,
      steps: [
        {
          outcome: 'success',
          payload: { version: 3, created: false, link: { attemptId: 'x' } },
          audit: [],
        },
      ],
      persisted: la05.persisted,
    };
    const layers = new Set(compareScenario(la05, idempotent).mismatches.map((m) => m.layer));
    assert.ok(layers.has('L1') && layers.has('L2'), [...layers].join(','));
    // and a conflict that names the wrong versions fails on L2
    const wrongVersions: ObservedScenario = {
      consumption: la05.script,
      steps: [{ ...la05.steps[0]!, payload: { expectedVersion: 1, actualVersion: 2 } }],
      persisted: la05.persisted,
    };
    assert.ok(
      compareScenario(la05, wrongVersions).mismatches.some((m) => /actualVersion/.test(m.path)),
    );
  });

  it('the invalid expectedVersion details are exactly reason, minimum, maximum and actualType', () => {
    const expected = {
      'LA-07a': ['not_a_number', 'undefined'],
      'LA-07b': ['not_a_number', 'string'],
      'LA-07c': ['not_a_safe_integer', 'number'],
      'LA-07d': ['out_of_range', 'number'],
      'LA-07e': ['out_of_range', 'number'],
    } as const;
    for (const [id, [reason, actualType]] of Object.entries(expected)) {
      const step = byId(id).steps[0]!;
      assert.deepEqual(step.outcome, { error: 'investigation.invalid_expected_version' }, id);
      assert.deepEqual(step.payload, { reason, minimum: 1, maximum: 2147483647, actualType }, id);
      assert.deepEqual(
        Object.keys(step.payload as object).sort(),
        ['actualType', 'maximum', 'minimum', 'reason'],
        id,
      );
      assert.deepEqual([byId(id).script.ids.length, byId(id).script.clock.length], [0, 1], id);
      assert.deepEqual(step.audit, [], id);
      assert.deepEqual(byId(id).persisted.caseVersions, { [ENTITY_IDS['case.A']]: 1 }, id);
    }
    // the raw input is never echoed: no authored payload carries the value that was rejected
    assert.ok(!JSON.stringify(byId('LA-07b').steps[0]!.payload).includes('"1"'));
    assert.ok(!JSON.stringify(byId('LA-07e').steps[0]!.payload).includes('2147483648'));
  });

  it('each id-collision scenario is the S0-08 command twice with the same entity id, two steps and four ids', () => {
    for (const id of ['RU-07', 'RA-08', 'OC-04']) {
      const e = byId(id);
      assert.equal(e.steps.length, 2, id);
      assert.deepEqual([e.script.ids.length, e.script.clock.length], [4, 2], id);
      // the colliding second call draws the first call's entity id again, and a new audit id
      assert.equal(e.script.ids[2], e.script.ids[0], `${id}: the entity id is reused`);
      assert.notEqual(e.script.ids[3], e.script.ids[1], `${id}: the audit ids differ`);
      assert.equal(new Set(e.script.ids).size, 3, id);
      // step 1 commits exactly one row that uses the scripted entity id and the first audit id
      assert.equal(e.steps[0]!.outcome, 'success', id);
      assert.equal(e.steps[0]!.audit.length, 1, id);
      assert.equal(e.steps[0]!.audit[0]!.auditId, e.script.ids[1], id);
      assert.equal(e.steps[0]!.audit[0]!.subject.id, e.script.ids[0], id);
      // step 2 is the declared failure: no payload (the repository error has no details) and no row
      const declared = scenarios.find((s) => s.id === id)!.outcome;
      assert.deepEqual(e.steps[1]!.outcome, { error: (declared as { code: string }).code }, id);
      assert.equal(e.steps[1]!.payload, undefined, id);
      assert.deepEqual(e.steps[1]!.audit, [], id);
      // the final state holds one entity and one audit row: the second call changed nothing
      assert.equal(e.persisted.auditTotal, 1, id);
    }
  });

  it('the Audit Delta of a step is measured from the rows before that step, never from the first call', () => {
    const e = byId('RU-07');
    const first = e.steps[0]!.audit[0]!;
    // a runner that measured step 2 from the start would see the first row as the second call's delta
    assert.deepEqual(auditDelta([], [first]), [first]);
    assert.deepEqual(auditDelta([first], [first]), [], 'measured from after step 1: nothing');
    assert.throws(() => auditDelta([first], []), /disappeared/);
    // and the comparator rejects a second step that claims the first call's row
    const combined: ObservedScenario = {
      consumption: e.script,
      steps: [e.steps[0]!, { ...e.steps[1]!, audit: [first] }],
      persisted: e.persisted,
    };
    assert.ok(
      compareScenario(e, combined).mismatches.some(
        (m) => m.layer === 'L3' && /steps\[1\]\.audit/.test(m.path),
      ),
    );
    // a second step that wrote a row of its own is rejected too, and so is a second step that succeeded
    const extraRow: ObservedScenario = {
      consumption: e.script,
      steps: [e.steps[0]!, { ...e.steps[1]!, audit: [{ ...first, auditId: e.script.ids[3]! }] }],
      persisted: { ...e.persisted, auditTotal: 2 },
    };
    assert.ok(compareScenario(e, extraRow).mismatches.length >= 2);
    const succeeded: ObservedScenario = {
      consumption: e.script,
      steps: [e.steps[0]!, { outcome: 'success', audit: [] }],
      persisted: e.persisted,
    };
    assert.ok(compareScenario(e, succeeded).mismatches.some((m) => m.layer === 'L1'));
    // wrong id or clock consumption of the second call is detected
    const reread: ObservedScenario = {
      consumption: { ids: e.script.ids.slice(0, 3), clock: e.script.clock },
      steps: [...e.steps],
      persisted: e.persisted,
    };
    assert.ok(compareScenario(e, reread).mismatches.some((m) => m.layer === 'SCRIPT'));
  });

  it('LA-11 starts from the maximum version and keeps it: version_exhausted, no row, no new link', () => {
    const e = byId('LA-11');
    const scenario = scenarios.find((s) => s.id === 'LA-11')!;
    assert.deepEqual(e.setup, [...scenario.givenEntities, 'case_version_max']);
    assert.equal(
      (scenario.request as unknown as { expectedVersion: number }).expectedVersion,
      2147483647,
    );
    assert.deepEqual(e.steps[0]!.outcome, { error: 'investigation.version_exhausted' });
    assert.deepEqual(e.steps[0]!.payload, {
      actualVersion: 2147483647,
      maximumVersion: 2147483647,
    });
    assert.deepEqual(e.steps[0]!.audit, []);
    assert.deepEqual([e.script.ids.length, e.script.clock.length], [0, 1]);
    assert.deepEqual(e.persisted.caseVersions, { [ENTITY_IDS['case.A']]: 2147483647 });
    assert.equal(e.persisted.linkCount, 0);
    assert.deepEqual(e.persisted.links, []);
    assert.equal(e.persisted.auditTotal, 0);
    // a service that raised the version, or linked, must be caught
    const raised: ObservedScenario = {
      consumption: e.script,
      steps: [e.steps[0]!],
      persisted: { ...e.persisted, caseVersions: { [ENTITY_IDS['case.A']]: 2147483648 } },
    };
    assert.ok(compareScenario(e, raised).mismatches.some((m) => /caseVersions/.test(m.path)));
    const linked: ObservedScenario = {
      consumption: e.script,
      steps: [e.steps[0]!],
      persisted: { ...e.persisted, linkCount: 1 },
    };
    assert.ok(compareScenario(e, linked).mismatches.some((m) => /linkCount/.test(m.path)));
  });

  it('a version marker is accepted only for LA-11 (the setup drift control reaches the real catalogue)', () => {
    const drifted = GOLDEN_EXPECTATIONS.map((e) =>
      e.id === 'LA-11'
        ? { ...e, setup: ['case.A', 'attempt.A1'] }
        : e.id === 'GU-01'
          ? { ...e, setup: [...e.setup, 'case_version_max'] }
          : e,
    );
    const found = setupDrift(drifted, scenarios);
    assert.ok(found.some((x) => /LA-11: missing required setup marker case_version_max/.test(x)));
    assert.ok(found.some((x) => /GU-01: unauthorized setup marker case_version_max/.test(x)));
  });
});

// ---- WP-E1: the pure parts of the race mechanism ---------------------------------------------------------------------------

describe('S0-09 WP-E1 race mechanism (database-free parts)', () => {
  it('the lock barrier needs every writer blocked, not just one', () => {
    assert.equal(barrierReached(0, 2), false);
    assert.equal(barrierReached(1, 2), false);
    assert.equal(barrierReached(2, 2), true);
    assert.equal(
      barrierReached(3, 2),
      true,
      'another waiting session does not hide a missing writer count',
    );
    assert.equal(barrierReached(Number.NaN, 2), false);
    assert.equal(barrierReached(1.5, 1), false);
  });

  it('a bounded wait returns the value, passes a rejection through, and expires with a clear message', async () => {
    assert.equal(await awaitWithin(Promise.resolve(7), 1000, 'x'), 7);
    await assert.rejects(awaitWithin(Promise.reject(new Error('boom')), 1000, 'x'), /boom/);
    await assert.rejects(
      awaitWithin(new Promise<never>(() => undefined), 20, 'the writers'),
      /the writers did not finish within 20 ms/,
    );
  });

  it('the race helper imports no test-only entrypoint and creates no database', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(`${__dirname}/golden-race.fixtures.ts`, 'utf8');
    assert.doesNotMatch(source, /@sdris\/database\/testing|@sdris\/testing/);
    assert.doesNotMatch(source, /createIsolatedDatabase|create database/i);
    assert.match(source, /pg_stat_activity/);
    assert.doesNotMatch(source, /pg_sleep/);
  });
});

// ---- WP-E2: the identified barrier ---------------------------------------------------------------------------------------------

describe('S0-09 WP-E2 identified lock barrier (database-free)', () => {
  const A = 'golden-race-a';
  const B = 'golden-race-b';
  const waiting = (...names: string[]) => names.map((applicationName) => ({ applicationName }));

  it('is reached only when a waiting session of each named writer exists', () => {
    assert.equal(writersBlocked(waiting(A, B), [A, B]), true);
    assert.equal(
      writersBlocked(waiting(B, A, 'other'), [A, B]),
      true,
      'an extra session does not matter',
    );
  });

  it('two unrelated waiting sessions do not satisfy it', () => {
    assert.equal(writersBlocked(waiting('x', 'y'), [A, B]), false);
    assert.equal(writersBlocked(waiting('', ''), [A, B]), false, 'sessions without a name');
    assert.equal(
      barrierReached(2, 2),
      true,
      'the count-only barrier would have been satisfied by them',
    );
  });

  it('one writer plus a stranger, one writer alone, or the same writer twice do not satisfy it', () => {
    assert.equal(writersBlocked(waiting(A, 'x'), [A, B]), false);
    assert.equal(writersBlocked(waiting(B), [A, B]), false);
    assert.equal(writersBlocked(waiting(A, A), [A, B]), false);
    assert.equal(writersBlocked([], [A, B]), false);
  });

  it('refuses a degenerate set of writer names', () => {
    assert.equal(writersBlocked(waiting(A), []), false);
    assert.equal(writersBlocked(waiting(A, A), [A, A]), false, 'two writers must have two names');
  });
});

// ---- WP-E2: the LA-12 Golden Expectation ----------------------------------------------------------------------------------------

describe('S0-09 WP-E2 LA-12 golden expectation: two complete winner branches (database-free)', () => {
  const scenarios = buildScenarios();
  const e = LA12_EXPECTATION;
  const fixtures = buildEntityFixtures();
  const clone = <T>(value: T): T => structuredClone(value);
  /** The observation a correct run won by writer A (or B) would produce, written from the expectation's branch. */
  const runWonBy = (winner: 'A' | 'B'): ObservedRace => ({
    consumption: [e.writers[0], e.writers[1]],
    writerA: clone(e.branches[winner].writerA),
    writerB: clone(e.branches[winner].writerB),
    audit: clone(e.branches[winner].audit),
    persisted: clone(e.branches[winner].persisted),
  });

  it('is the 46th scenario: the whole catalogue now has no drift, setup included', () => {
    const catalogue = [...GOLDEN_EXPECTATIONS, e];
    assert.equal(catalogue.length, 46);
    assert.equal(new Set(catalogue.map((x) => x.id)).size, 46);
    assert.deepEqual(catalogueDrift(catalogue, scenarios), []);
    assert.deepEqual(setupDrift(catalogue, scenarios), []);
    assert.deepEqual(e.setup, scenarios.find((s) => s.id === 'LA-12')!.givenEntities);
  });

  it('has exactly two branches and per-writer scripts of one audit id and one clock reading', () => {
    assert.deepEqual(Object.keys(e.branches).sort(), ['A', 'B']);
    assert.deepEqual(
      e.writers.map((w) => [w.ids.length, w.clock.length]),
      [
        [1, 1],
        [1, 1],
      ],
    );
    assert.notEqual(e.writers[0].ids[0], e.writers[1].ids[0]);
    assert.notEqual(e.writers[0].clock[0], e.writers[1].clock[0]);
    assert.notEqual(WPE2_CORRELATION.writerA, WPE2_CORRELATION.writerB);
  });

  for (const [name, writerIndex, attempt, role] of [
    ['A', 0, ENTITY_IDS['attempt.A1'], 'INITIAL_FAILURE'],
    ['B', 1, ENTITY_IDS['attempt.A2'], 'RETEST'],
  ] as const) {
    it(`branch ${name} is complete: the winner's link, audit row, correlation, clock and final state`, () => {
      const branch = e.branches[name];
      const winnerStep = writerIndex === 0 ? branch.writerA : branch.writerB;
      const loserStep = writerIndex === 0 ? branch.writerB : branch.writerA;
      const script = e.writers[writerIndex]!;
      const correlation = writerIndex === 0 ? WPE2_CORRELATION.writerA : WPE2_CORRELATION.writerB;
      assert.equal(winnerStep.outcome, 'success');
      assert.deepEqual(loserStep, {
        outcome: { error: 'investigation.concurrency_conflict' },
        payload: { expectedVersion: 1 },
      });
      const payload = winnerStep.payload as unknown as {
        version: number;
        created: boolean;
        link: { attemptId: string; role: string; linkedAt: string };
      };
      assert.equal(payload.version, 2);
      assert.equal(payload.created, true);
      assert.deepEqual([payload.link.attemptId, payload.link.role], [attempt, role]);
      assert.equal(payload.link.linkedAt, script.clock[0]);
      // the S0-08 link fixture names the same attempt and role
      const fixtureLink = fixtures[writerIndex === 0 ? 'link.A1' : 'link.A2'];
      assert.deepEqual([fixtureLink.attemptId, fixtureLink.role], [attempt, role]);
      // exactly one complete audit row, all 14 columns, naming the winner
      assert.equal(branch.audit.length, 1);
      const row = branch.audit[0]!;
      assert.equal(Object.keys(row).length, 12);
      assert.equal(row.auditId, script.ids[0]);
      assert.equal(row.occurredAt, script.clock[0]);
      assert.equal(row.correlationId, correlation);
      assert.equal(row.causationId, null);
      assert.equal(row.source, 'test');
      assert.equal(row.schemaVersion, 1);
      assert.deepEqual(row.details, {
        attemptId: attempt,
        role,
        versionBefore: 1,
        versionAfter: 2,
      });
      // final state: version 2, exactly the winner's link, and one audit row
      assert.deepEqual(branch.persisted.caseVersions, { [ENTITY_IDS['case.A']]: 2 });
      assert.equal(branch.persisted.linkCount, 1);
      assert.deepEqual(
        branch.persisted.links.map((l) => [l.attemptId, l.role, l.linkedAt]),
        [[attempt, role, script.clock[0]]],
      );
      assert.equal(branch.persisted.auditTotal, 1);
      assert.deepEqual(linkOrderViolations(branch.persisted.links), []);
      assert.deepEqual(auditOrderViolations(branch.audit), []);
    });
  }

  it('the two branches differ in every field that names the winner', () => {
    const { A, B } = e.branches;
    assert.notEqual(A.audit[0]!.auditId, B.audit[0]!.auditId);
    assert.notEqual(A.audit[0]!.correlationId, B.audit[0]!.correlationId);
    assert.notEqual(A.audit[0]!.occurredAt, B.audit[0]!.occurredAt);
    assert.notDeepEqual(A.audit[0]!.details, B.audit[0]!.details);
    assert.notDeepEqual(A.persisted.links, B.persisted.links);
    assert.notDeepEqual(A.writerA, B.writerA);
    assert.notDeepEqual(A.writerB, B.writerB);
  });

  it('a correct run won by either writer matches its own complete branch and no other', () => {
    const a = compareRace(e, runWonBy('A'));
    assert.deepEqual([a.branch, a.mismatches], ['A', []]);
    const b = compareRace(e, runWonBy('B'));
    assert.deepEqual([b.branch, b.mismatches], ['B', []]);
    // equivalent although different: no cross-run equality is asked for
    assert.notDeepEqual(runWonBy('A'), runWonBy('B'));
  });

  it('rejects results that mix the two branches, one field at a time', () => {
    const won = runWonBy('A');
    const other = runWonBy('B');
    const mixes: Array<[string, ObservedRace]> = [
      ['the whole audit row of the other writer', { ...won, audit: other.audit }],
      ['the persisted state of the other writer', { ...won, persisted: other.persisted }],
      [
        'the other writer\u2019s audit id',
        { ...won, audit: [changed(won.audit[0]!, ['auditId'], other.audit[0]!.auditId)] },
      ],
      [
        'the other writer\u2019s correlation id',
        {
          ...won,
          audit: [changed(won.audit[0]!, ['correlationId'], other.audit[0]!.correlationId)],
        },
      ],
      [
        'the other writer\u2019s clock in the audit row',
        { ...won, audit: [changed(won.audit[0]!, ['occurredAt'], other.audit[0]!.occurredAt)] },
      ],
      [
        'the other attempt in the audit details',
        {
          ...won,
          audit: [changed(won.audit[0]!, ['details', 'attemptId'], ENTITY_IDS['attempt.A2'])],
        },
      ],
      [
        'the other role in the audit details',
        { ...won, audit: [changed(won.audit[0]!, ['details', 'role'], 'RETEST')] },
      ],
      [
        'the other link in the persisted state',
        { ...won, persisted: { ...won.persisted, links: other.persisted.links } },
      ],
      ['the other writer\u2019s winning payload', { ...won, writerA: other.writerB }],
      [
        'the other writer\u2019s consumed readings',
        { ...won, consumption: [other.consumption[1], other.consumption[0]] },
      ],
    ];
    for (const [name, run] of mixes) {
      assert.ok(compareRace(e, run).mismatches.length > 0, `${name} was accepted`);
    }
  });

  it('rejects two successes, two conflicts, an unexpected error, extras, a wrong version and a wrong loser', () => {
    const won = runWonBy('A');
    const loser = won.writerB;
    const bad: Array<[string, ObservedRace, boolean]> = [
      ['two successes', { ...won, writerB: runWonBy('B').writerB }, true],
      ['two conflicts', { ...won, writerA: loser }, true],
      [
        'an unexpected error',
        { ...won, writerB: { outcome: { error: 'investigation.uut_mismatch' } } },
        true,
      ],
      [
        'an extra link',
        {
          ...won,
          persisted: {
            ...won.persisted,
            linkCount: 2,
            links: [...won.persisted.links, ...runWonBy('B').persisted.links],
          },
        },
        false,
      ],
      ['an extra audit row', { ...won, audit: [...won.audit, ...runWonBy('B').audit] }, false],
      ['a missing audit row', { ...won, audit: [] }, false],
      [
        'a wrong case version',
        { ...won, persisted: { ...won.persisted, caseVersions: { [ENTITY_IDS['case.A']]: 3 } } },
        false,
      ],
      [
        'a loser with the service-level details',
        { ...won, writerB: { ...loser, payload: { expectedVersion: 1, actualVersion: 1 } } },
        false,
      ],
      [
        'a loser with the wrong expected version',
        { ...won, writerB: { ...loser, payload: { expectedVersion: 2 } } },
        false,
      ],
      [
        'an extra id consumed',
        {
          ...won,
          consumption: [
            { ids: [...won.consumption[0].ids, 'x'], clock: won.consumption[0].clock },
            won.consumption[1],
          ],
        },
        false,
      ],
      [
        'a missing clock reading',
        { ...won, consumption: [won.consumption[0], { ids: won.consumption[1].ids, clock: [] }] },
        false,
      ],
    ];
    for (const [name, run, noWinner] of bad) {
      const result = compareRace(e, run);
      assert.ok(result.mismatches.length > 0, `${name} was accepted`);
      if (noWinner) assert.equal(result.branch, undefined, `${name} has no winner`);
    }
  });
});

// ---- WP-F2: the pure parts of replay and shuffle -----------------------------------------------------------------------------

describe('S0-09 WP-F2 seeded shuffle (database-free)', () => {
  const ids = [...GOLDEN_EXPECTATIONS.map((e) => e.id), 'LA-12'];

  it('is a permutation: nothing lost, nothing added, nothing repeated, and the input is untouched', () => {
    const before = [...ids];
    const order = seededOrder(ids, DEFAULT_SHUFFLE_SEED);
    assert.deepEqual(ids, before);
    assert.equal(order.length, 46);
    assert.deepEqual([...order].sort(), [...ids].sort());
    assert.equal(new Set(order).size, 46);
  });

  it('is reproducible from the seed and differs between seeds', () => {
    assert.deepEqual(seededOrder(ids, 7), seededOrder(ids, 7));
    assert.notDeepEqual(seededOrder(ids, 7), seededOrder(ids, 8));
    assert.notDeepEqual(
      seededOrder(ids, DEFAULT_SHUFFLE_SEED),
      ids,
      'the recorded seed really reorders',
    );
    assert.equal(
      seededOrder(ids, DEFAULT_SHUFFLE_SEED).filter((id, i) => id === ids[i]).length < 6,
      true,
      'a real shuffle leaves very few scenarios in place',
    );
  });

  it('keeps the algorithm pinned: the same seed gives these exact orders', () => {
    const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    assert.deepEqual(seededOrder(digits, 1), [7, 8, 3, 2, 1, 5, 9, 4, 0, 6]);
    assert.deepEqual(seededOrder(digits, 20261201), [1, 4, 6, 3, 7, 8, 5, 0, 9, 2]);
  });

  it('refuses a seed that is not a 32-bit unsigned integer, so a recorded seed is always reproducible', () => {
    for (const bad of [-1, 1.5, Number.NaN, 2 ** 32, Infinity]) {
      assert.throws(() => seededOrder(ids, bad), /shuffle seed/, String(bad));
    }
    assert.deepEqual(seededOrder(ids, 0).length, 46);
    assert.deepEqual(seededOrder([], 5), []);
    assert.deepEqual(seededOrder(['only'], 5), ['only']);
  });

  it('spreads positions over many seeds (it is not a rotation or a reversal)', () => {
    const reversed = [...ids].reverse();
    for (let seed = 1; seed <= 50; seed += 1) {
      const order = seededOrder(ids, seed);
      assert.notDeepEqual(order, ids, `seed ${seed}`);
      assert.notDeepEqual(order, reversed, `seed ${seed}`);
    }
    // every scenario reaches several different positions across seeds
    const positions = new Set<number>();
    for (let seed = 1; seed <= 200; seed += 1)
      positions.add(seededOrder(ids, seed).indexOf('LA-12'));
    assert.ok(positions.size > 20, `LA-12 reached ${positions.size} positions`);
  });
});

describe('S0-09 WP-F2 replay comparison (database-free)', () => {
  const ids = [...GOLDEN_EXPECTATIONS.map((e) => e.id), 'LA-12'];
  const observation = (id: string) => ({
    observed: {
      consumption: { ids: [`${id}-id`], clock: ['2026-01-01T00:01:40.000Z'] },
      steps: [
        {
          outcome: 'success',
          payload: { id, version: 2 },
          audit: [
            {
              auditId: `${id}-audit`,
              caseId: null,
              details: { versionAfter: 2, versionBefore: 1 },
            },
          ],
        },
      ],
      persisted: { auditTotal: 1, links: [{ attemptId: 'a', role: 'RETEST' }] },
    },
    integrity: [],
    versionBeforeCall: null,
  });
  const pass = (
    mutate?: (id: string, value: ReturnType<typeof observation>) => unknown,
  ): Map<string, PassResult> =>
    new Map(
      ids.map((id): [string, PassResult] =>
        id === 'LA-12'
          ? [id, { kind: 'race', winner: 'A', problems: [] }]
          : [
              id,
              {
                kind: 'ordinary',
                canonical: canonicalize(mutate ? mutate(id, observation(id)) : observation(id)),
              },
            ],
      ),
    );
  const original = pass();

  it('an identical pass has no difference', () => {
    assert.deepEqual(comparePasses('replay', original, pass(), ids), []);
  });

  it('canonical text ignores key order only', () => {
    assert.equal(
      canonicalize({ b: 1, a: { d: 2, c: null } }),
      canonicalize({ a: { c: null, d: 2 }, b: 1 }),
    );
    assert.notEqual(canonicalize({ a: null }), canonicalize({}));
    assert.notEqual(canonicalize({ a: [1, 2] }), canonicalize({ a: [2, 1] }));
    assert.notEqual(canonicalize({ a: 1 }), canonicalize({ a: '1' }));
    assert.equal(
      canonicalize({ a: undefined }),
      canonicalize({}),
      'an undefined property is an absent one',
    );
  });

  it('detects a changed id, timestamp, version, audit row, link, null versus absent and consumption, by scenario id', () => {
    const mutations: Array<[string, (v: ReturnType<typeof observation>) => unknown, string]> = [
      ['an id', (v) => changed(v, ['observed', 'steps', 0, 'payload', 'id'], 'x'), 'payload.id'],
      [
        'a timestamp',
        (v) => changed(v, ['observed', 'consumption', 'clock', 0], '2026-01-01T00:01:41.000Z'),
        'clock[0]',
      ],
      [
        'a version',
        (v) => changed(v, ['observed', 'steps', 0, 'payload', 'version'], 3),
        'payload.version',
      ],
      [
        'an audit column',
        (v) => changed(v, ['observed', 'steps', 0, 'audit', 0, 'auditId'], 'y'),
        'auditId',
      ],
      [
        'an audit details value',
        (v) => changed(v, ['observed', 'steps', 0, 'audit', 0, 'details', 'versionAfter'], 9),
        'versionAfter',
      ],
      [
        'null versus absent',
        (v) => changed(v, ['observed', 'steps', 0, 'audit', 0, 'caseId'], REMOVE),
        'caseId',
      ],
      [
        'a link role',
        (v) => changed(v, ['observed', 'persisted', 'links', 0, 'role'], 'SUPPORTING'),
        'role',
      ],
      [
        'an extra audit row',
        (v) => changed(v, ['observed', 'steps', 0, 'audit', 1], { auditId: 'z' }),
        'audit[1]',
      ],
      [
        'the consumption',
        (v) => changed(v, ['observed', 'consumption', 'ids', 1], 'extra'),
        'ids[1]',
      ],
    ];
    for (const [name, mutate, fragment] of mutations) {
      const differences = comparePasses(
        'replay',
        original,
        pass((id, v) => (id === 'RA-03' ? mutate(v) : v)),
        ids,
      );
      assert.equal(differences.length, 1, `${name}: ${JSON.stringify(differences)}`);
      assert.match(differences[0]!, /^replay RA-03: not byte-equal to the original; /, name);
      assert.ok(differences[0]!.includes(fragment), `${name}: ${differences[0]}`);
    }
  });

  it('reports the first path where two canonical results differ', () => {
    const a = canonicalize({ x: { y: [1, 2] } });
    const b = canonicalize({ x: { y: [1, 3] } });
    assert.match(firstDifference(a, b), /\$\.x\.y\[1\]: value differs; first pass 2, this pass 3/);
  });

  it('is compared by scenario id: a different order of the same results is no difference', () => {
    const shuffled = new Map([...pass()].reverse());
    assert.deepEqual([...shuffled.keys()], [...pass().keys()].reverse());
    assert.deepEqual(comparePasses('shuffle', original, shuffled, ids), []);
  });

  it('a missing, an extra or a changed-kind scenario is a difference', () => {
    const missing = pass();
    missing.delete('GU-01');
    assert.ok(
      comparePasses('replay', original, missing, ids).some((d) =>
        /GU-01: missing from this pass/.test(d),
      ),
    );
    const extra = pass();
    extra.set('ZZ-99', { kind: 'ordinary', canonical: '{}' });
    assert.ok(
      comparePasses('replay', original, extra, ids).some((d) => /ZZ-99: an extra scenario/.test(d)),
    );
    const kind = pass();
    kind.set('GU-01', { kind: 'race', winner: 'A', problems: [] });
    assert.ok(
      comparePasses('replay', original, kind, ids).some((d) =>
        /GU-01: the kind of result differs/.test(d),
      ),
    );
    const noOriginal = new Map(original);
    noOriginal.delete('RU-01');
    assert.ok(
      comparePasses('replay', noOriginal, pass(), ids).some((d) =>
        /RU-01: missing from the original pass/.test(d),
      ),
    );
  });

  it('LA-12 runs won by different writers are equivalent, but a run with no complete branch is a difference', () => {
    const wonByB = pass();
    wonByB.set('LA-12', { kind: 'race', winner: 'B', problems: [] });
    assert.deepEqual(
      comparePasses('replay', original, wonByB, ids),
      [],
      'different winners, both complete',
    );
    const mixed = pass();
    mixed.set('LA-12', { kind: 'race', winner: null, problems: ['no single winner'] });
    assert.ok(
      comparePasses('replay', original, mixed, ids).some((d) =>
        /LA-12: the replay race matched no complete branch/.test(d),
      ),
    );
    const badOriginal = new Map(original);
    badOriginal.set('LA-12', {
      kind: 'race',
      winner: 'A',
      problems: ['the barrier was not reached'],
    });
    assert.ok(
      comparePasses('replay', badOriginal, pass(), ids).some((d) =>
        /the original race matched no complete branch/.test(d),
      ),
    );
  });

  it('results are matched to scenarios by id: swapping the results of two scenarios is two differences', () => {
    const entries = [...pass()];
    [entries[0], entries[1]] = [entries[1]!, entries[0]!];
    assert.deepEqual(
      comparePasses('shuffle', original, new Map(entries), ids),
      [],
      'a reordered map is the same results',
    );
    const swapped = pass();
    swapped.set('GU-01', original.get('GU-02')!);
    swapped.set('GU-02', original.get('GU-01')!);
    const found = comparePasses('shuffle', original, swapped, ids);
    assert.deepEqual(
      found.map((d) => d.split(':')[0]),
      ['shuffle GU-01', 'shuffle GU-02'],
    );
  });
});

// ---- WP-G1: the D10 control table (database-free) ---------------------------------------------------------------------------------

describe('S0-09 WP-G1 D10 deviating-executor controls: the table and its predictions (database-free)', () => {
  const key = (m: { layer: string; path: string }) => `${m.layer} ${m.path}`;
  const expectationOf = (id: string) => GOLDEN_EXPECTATIONS.find((e) => e.id === id)!;
  /** The observation a correct executor produces for an expectation, written from the expectation itself. */
  const correct = (id: string): ObservedScenario => {
    const e = expectationOf(id);
    return {
      consumption: structuredClone(e.script),
      steps: structuredClone([...e.steps]),
      persisted: structuredClone(e.persisted),
    };
  };
  const control = (name: string) => D10_CONTROLS.find((c) => c.name.includes(name))!;
  const found = (id: string, observed: ObservedScenario) =>
    compareScenario(expectationOf(id), observed).mismatches.map(key).sort();

  it('lists unique controls on catalogued scenarios, never the race, in at least five distinct error classes', () => {
    assert.equal(new Set(D10_CONTROLS.map((c) => c.name)).size, D10_CONTROLS.length);
    assert.ok(D10_CONTROLS.length >= 9);
    assert.ok(new Set(D10_CONTROLS.map((c) => c.errorClass)).size >= 8);
    for (const c of D10_CONTROLS) {
      assert.ok(
        GOLDEN_EXPECTATIONS.some((e) => e.id === c.scenarioId),
        c.scenarioId,
      );
      assert.notEqual(c.scenarioId, 'LA-12');
      assert.ok(
        (c.deviation === undefined) !== (c.output === undefined),
        `${c.name}: exactly one kind of deviation`,
      );
      assert.ok(c.expected.mismatches.length > 0, c.name);
      assert.equal(new Set(c.expected.mismatches).size, c.expected.mismatches.length, c.name);
      for (const m of c.expected.mismatches)
        assert.match(m, /^(L1|L2|L3|L4|SCRIPT) \$\./, `${c.name}: ${m}`);
    }
  });

  it('covers every comparison layer between the controls', () => {
    const layers = new Set(
      D10_CONTROLS.flatMap((c) => c.expected.mismatches.map((m) => m.split(' ')[0])),
    );
    assert.deepEqual([...layers].sort(), ['L1', 'L2', 'L3', 'L4', 'SCRIPT']);
  });

  it('a correct observation of each control scenario has no mismatch (so every mismatch is the deviation\u2019s)', () => {
    for (const id of new Set(D10_CONTROLS.map((c) => c.scenarioId))) {
      assert.deepEqual(found(id, correct(id)), [], id);
    }
  });

  it('the stated mismatches are what the deviation does to a correct observation (result, version, correlation)', () => {
    const wrongField = correct('RU-01');
    (wrongField.steps[0]!.payload as Record<string, unknown>)['createdAt'] =
      '2000-01-01T00:00:00.000Z';
    assert.deepEqual(
      found('RU-01', wrongField),
      [...control('wrong result field').expected.mismatches].sort(),
    );

    const wrongVersion = correct('LA-01');
    (wrongVersion.steps[0]!.payload as Record<string, unknown>)['version'] = 3;
    assert.deepEqual(
      found('LA-01', wrongVersion),
      [...control('wrong version').expected.mismatches].sort(),
    );

    const wrongCorrelation = correct('RU-01');
    (wrongCorrelation.steps[0]!.audit[0] as { correlationId: string }).correlationId =
      '0190a5b2-0000-4000-8000-0000000000ff';
    assert.deepEqual(
      found('RU-01', wrongCorrelation),
      [...control('wrong correlation').expected.mismatches].sort(),
    );
  });

  it('the stated mismatches are what the deviation does (reordering, dropped row, dropped write)', () => {
    const reordered = correct('GC-03');
    const payload = reordered.steps[0]!.payload as { links: unknown[] };
    payload.links = [...payload.links].reverse();
    assert.deepEqual(
      found('GC-03', reordered),
      [...control('links returned in the wrong order').expected.mismatches].sort(),
    );

    const dropped = correct('RU-01');
    (dropped.steps[0] as unknown as { audit: unknown[] }).audit = [];
    assert.deepEqual(
      found('RU-01', dropped),
      [...control('missing from the executor output').expected.mismatches].sort(),
    );

    const base = correct('GC-03');
    const persisted: ObservedScenario = {
      ...base,
      persisted: { ...base.persisted, links: [...base.persisted.links].reverse() },
    };
    assert.deepEqual(
      found('GC-03', persisted),
      [...control('persisted links reordered').expected.mismatches].sort(),
    );

    // never called: the payload still equals the expectation, and nothing was written or consumed
    const never: ObservedScenario = {
      consumption: { ids: [], clock: [] },
      steps: [{ ...structuredClone(expectationOf('RU-01').steps[0]!), audit: [] }],
      persisted: { ...expectationOf('RU-01').persisted, uutCount: 0, auditTotal: 0 },
    };
    assert.deepEqual(
      found('RU-01', never),
      [...control('dropped write').expected.mismatches].sort(),
    );
  });

  it('the dropped-write fake is invisible to L1 and L2, so only the later layers can reject it', () => {
    const layers = new Set(
      control('dropped write').expected.mismatches.map((m) => m.split(' ')[0]),
    );
    assert.ok(!layers.has('L1') && !layers.has('L2'));
    assert.deepEqual([...layers].sort(), ['L3', 'L4', 'SCRIPT']);
  });
});

// ---- WP-G3-F1: informational security-event counts are report-only (specification 10) ---------------------------------------

describe('S0-09 WP-G3-F1 the acceptance decision: mismatches and integrity fail, security-event counts are informational', () => {
  const expectationOf = (id: string) => GOLDEN_EXPECTATIONS.find((e) => e.id === id)!;
  /** A hand-written observation equal to the authored expectation on every layer (no run is involved). */
  const correct = (id: string): ObservedScenario => {
    const e = expectationOf(id);
    return {
      consumption: structuredClone(e.script),
      steps: structuredClone([...e.steps]),
      persisted: structuredClone(e.persisted),
    };
  };
  const ID = 'LA-01';
  const countOnly = (): ObservedScenario => {
    const authored = expectationOf(ID).steps[0]!.securityEvents;
    assert.equal(typeof authored, 'number', `${ID} authors a security-event count`);
    return changed(correct(ID), ['steps', 0, 'securityEvents'], authored! + 2);
  };
  const run = (observed: ObservedScenario, integrity: string[] = []) => ({
    observed,
    integrity,
    versionBeforeCall: undefined,
  });
  const dropped = [{ name: 'golden_probe', dropped: true }];
  /** The three execution paths that decide acceptance of an ordinary run. */
  const paths3 = {
    golden: (o: ObservedScenario, integrity?: string[]) =>
      judgeRun(expectationOf(ID), run(o, integrity)),
    replay: (o: ObservedScenario, integrity?: string[]) =>
      judgePassRun(expectationOf(ID), run(o, integrity), dropped),
    d10Normal: (o: ObservedScenario, integrity?: string[]) =>
      judgeNormalExecutor(expectationOf(ID), run(o, integrity)),
  } as const;

  it('a count-only difference is returned by the comparator as informational, never as a mismatch', () => {
    const result = compareScenario(expectationOf(ID), countOnly());
    assert.deepEqual(result.mismatches, []);
    assert.deepEqual(
      result.informational.map((m) => m.path),
      ['$.steps[0].securityEvents'],
    );
  });

  for (const [name, judge] of Object.entries(paths3)) {
    it(`${name}: an exact observation passes with nothing to report`, () => {
      assert.deepEqual(judge(correct(ID)), { failures: [], informational: [] });
    });

    it(`${name}: a count-only difference does not fail, and is still reported`, () => {
      const verdict = judge(countOnly());
      assert.deepEqual(verdict.failures, []);
      assert.equal(verdict.informational.length, 1);
      assert.match(verdict.informational[0]!, /securityEvents/);
      assert.match(verdict.informational[0]!, /informational/);
    });

    it(`${name}: a real L1, L2, L3, L4 or SCRIPT mismatch still fails, also next to a count difference`, () => {
      const base = countOnly();
      const broken: Array<[string, ObservedScenario]> = [
        ['L1', changed(base, ['steps', 0, 'outcome'], { error: 'investigation.case_not_found' })],
        ['L2', changed(base, ['steps', 0, 'payload', 'version'], 99)],
        ['L3', changed(base, ['steps', 0, 'audit', 0, 'source'], 'tampered')],
        ['L4', changed(base, ['persisted', 'linkCount'], 7)],
        ['SCRIPT', changed(base, ['consumption', 'ids'], [])],
      ];
      for (const [layer, observed] of broken) {
        const verdict = judge(observed);
        assert.ok(
          verdict.failures.some((f) => f.startsWith(`${layer} `)),
          `${name} ${layer}: ${JSON.stringify(verdict.failures)}`,
        );
        assert.equal(verdict.informational.length, 1, `${name} ${layer}: still reported`);
      }
    });

    it(`${name}: a database integrity failure still fails`, () => {
      const finding = 'step 1: an existing uut row changed: {...}';
      assert.deepEqual(judge(correct(ID), [finding]).failures, [finding]);
      assert.deepEqual(judge(countOnly(), [finding]).failures, [finding]);
    });
  }

  it('the version-maximum setup is still enforced (LA-11)', () => {
    const observed = correct('LA-11');
    assert.deepEqual(
      judgeRun(expectationOf('LA-11'), { observed, integrity: [], versionBeforeCall: 2147483647 })
        .failures,
      [],
    );
    assert.equal(
      judgeRun(expectationOf('LA-11'), { observed, integrity: [], versionBeforeCall: 1 }).failures
        .length,
      1,
    );
  });

  it('replay: a scenario whose database was not dropped, or not created once, still fails', () => {
    const observed = correct(ID);
    const undropped = [{ name: 'golden_x', dropped: false, dropError: 'busy' }];
    assert.equal(judgePassRun(expectationOf(ID), run(observed), undropped).failures.length, 1);
    assert.equal(judgePassRun(expectationOf(ID), run(observed), []).failures.length, 1);
  });
});

// ---- WP-G3-F1: the race timeout path (Codex finding 4764693244), database-free parts ------------------------------------------

describe('S0-09 WP-G3-F1 race timeout: targeted termination, recorded pool errors, kept diagnostics', () => {
  const passing: RaceRecord = {
    label: 'LA-12',
    winner: 'A',
    timedOut: null,
    barrier: { reached: true, polls: 3, elapsedMs: 30, waitingApplications: ['a', 'b'] },
    writerA: { outcome: 'success' },
    writerB: { outcome: { error: 'investigation.concurrency_conflict' } },
    consumption: [
      { ids: [], clock: [] },
      { ids: [], clock: [] },
    ],
    audit: [],
    persisted: emptyState,
    holderTransactionEnded: true,
    holderReleased: true,
    idleInTransactionAfter: 0,
    terminatedBackends: 0,
    cleanupError: null,
    poolErrors: [],
    integrity: [],
    mismatches: [],
    database: { name: 'golden_x', dropped: true, dropError: null },
    durationMs: 100,
  };

  it('a clean race record has no problem', () => {
    assert.deepEqual(raceProblems(passing), []);
  });

  it('a timeout stays the reported failure even when ending the writers also failed', () => {
    const problems = raceProblems({
      ...passing,
      winner: null,
      timedOut: 'results',
      terminatedBackends: 0,
      cleanupError: 'the observer connection was lost',
    });
    assert.ok(problems.includes('a bounded wait expired: results'));
    assert.ok(problems.some((p) => p.includes('the observer connection was lost')));
  });

  it('terminated backends and recorded writer pool errors are failures, never silently passed', () => {
    assert.ok(raceProblems({ ...passing, terminatedBackends: 2 }).length > 0);
    const problems = raceProblems({
      ...passing,
      poolErrors: ['Connection terminated unexpectedly'],
    });
    assert.deepEqual(problems, ['writer pool errors: Connection terminated unexpectedly']);
  });

  it('the termination targets only busy writer sessions of the current database, never itself', () => {
    const sql = WRITER_TERMINATION_SQL.replace(/\s+/g, ' ');
    assert.match(sql, /datname = current_database\(\)/);
    assert.match(sql, /pid <> pg_backend_pid\(\)/);
    assert.match(sql, /state <> 'idle'/);
    assert.match(sql, /pid = any\(\$1::int\[\]\) or application_name = any\(\$2::text\[\]\)/);
    // the writer condition is ANDed with the database restriction: a name alone never selects a session
    assert.match(sql, /current_database\(\).*and \(pid = any/);
  });

  it('the writer backends are the named writers seen at the barrier; without names, the sessions seen waiting', () => {
    const seen = [
      { applicationName: 'golden-race-a', pid: 101 },
      { applicationName: 'stranger', pid: 102 },
      { applicationName: 'golden-race-b', pid: 103 },
      { applicationName: 'golden-race-a', pid: 0 },
    ];
    assert.deepEqual(writerPids(seen, ['golden-race-a', 'golden-race-b']), [101, 103]);
    assert.deepEqual(writerPids(seen, undefined), [101, 102, 103]);
    assert.deepEqual(writerPids([], ['golden-race-a']), []);
  });

  it('a recorded pool keeps every error event of the pool and of its clients, and removes its listeners after closing', async () => {
    const { EventEmitter } = await import('node:events');
    const pool = new EventEmitter();
    let ended = false;
    const fake = {
      pool,
      db: undefined,
      close: async () => void (ended = true),
    } as unknown as Parameters<typeof recordPoolErrors>[0];
    const recorded = recordPoolErrors(fake);
    const client = new EventEmitter();
    pool.emit('connect', client);
    client.emit('error', new Error('Connection terminated unexpectedly'));
    pool.emit('error', new Error('terminating connection due to administrator command'), client);
    assert.deepEqual(recorded.errors, [
      'Connection terminated unexpectedly',
      'terminating connection due to administrator command',
    ]);
    assert.equal(client.listenerCount('error'), 1, 'a checked-out client has a listener');
    await recorded.close();
    assert.equal(ended, true);
    assert.equal(pool.listenerCount('error'), 0);
    assert.equal(pool.listenerCount('connect'), 0);
    assert.equal(client.listenerCount('error'), 0);
  });
});
