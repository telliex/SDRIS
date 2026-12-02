import assert from 'node:assert/strict';
import path from 'node:path';
import { after, describe as nodeDescribe, it } from 'node:test';
import { applyScripts, createDatabase, type DatabaseConnection } from '@sdris/database';
import { createIsolatedDatabase } from '@sdris/database/testing';
import type { RequestContext } from '@sdris/investigation';
import {
  ENTITY_IDS,
  buildEntityFixtures,
  buildScenarios,
  syntheticId,
  syntheticTimestamp,
  type Scenario,
} from '@sdris/testing';
import { buildContext, invokeOperation } from './golden-adapter.fixtures';
import { compareRace, compareScenario } from './golden-compare.fixtures';
import type {
  AuditRow,
  GoldenExpectation,
  LinkRaceExpectation,
  Mismatch,
  ObservedRace,
  RaceComparison,
  ObservedScenario,
  PersistedState,
} from './golden-expectation-types.fixtures';
import {
  GOLDEN_CORRELATION,
  GOLDEN_EXPECTATIONS,
  LA12_EXPECTATION,
  WPC1_SCENARIO_IDS,
  WPC2A_SCENARIO_IDS,
  WPC2B1_SCENARIO_IDS,
  WPC2B2_SCENARIO_IDS,
  WPD_SCENARIO_IDS,
  WPE2_CORRELATION,
} from './golden-expectations.fixtures';
import { createGoldenRun, type GoldenDefaults } from './golden-executor.fixtures';
import { auditDelta, readAuditRows, readPersistedState } from './golden-observer.fixtures';
import { projectOutcome } from './golden-projection.fixtures';
import { recordPoolErrors, runLinkRace } from './golden-race.fixtures';
import { seedEntities, setCaseVersion } from './golden-seed.fixtures';

/**
 * S0-09 WP-C1 to WP-D: the 41 Tier-D scenarios, the three id-collision scenarios (Tier C) and LA-11 (Tier V), executed against the real Investigation Service on real
 * PostgreSQL, one fresh migrated database each, and compared on L1 to L4 with independently authored expectations.
 * The S0-08 scenario supplies only the input (principal, correlation kind, request, given entities); the expected
 * values come from `golden-expectations.fixtures.ts`, never from the run. This is a test entry file, so it owns the
 * database lifecycle and may import `@sdris/database/testing` and `@sdris/testing`; the helpers receive handles.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');

/**
 * This file is both a test entry point and the source of the scenario runner that the replay entry
 * (`golden-replay.integration.test.ts`) reuses. Its tests are registered only when it is run directly, so importing it
 * from another test file registers nothing and runs nothing: the runner is shared, never duplicated.
 */
const isEntryPoint = require.main === module;
const describe = (isEntryPoint ? nodeDescribe : () => undefined) as typeof nodeDescribe;

/** Deterministic defaults for readings beyond a script. A scripted scenario never reaches them (the comparison fails if it did). */
const defaults: GoldenDefaults = {
  idAt: (position) => syntheticId('UUT', 0x800 + position),
  clockAt: (position) => syntheticTimestamp(900 + position),
  issuerClockValue: syntheticTimestamp(0),
};

export interface DatabaseRecord {
  readonly name: string;
  readonly scenario: string;
  dropped: boolean;
  dropError?: string;
}
export const databases: DatabaseRecord[] = [];
const fixtures = buildEntityFixtures();
export const scenarios = buildScenarios();

const withDatabase = (url: string, database: string): string => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

/** One disposable database per scenario: create, migrate, hand over, always drop. */
async function withIsolatedDatabase<T>(
  label: string,
  work: (handles: {
    connection: DatabaseConnection;
    observer: DatabaseConnection;
    url: string;
  }) => Promise<T>,
): Promise<T> {
  const target = await createIsolatedDatabase();
  const record: DatabaseRecord = { name: target.name, scenario: label, dropped: false };
  databases.push(record);
  let observer: DatabaseConnection | undefined;
  try {
    await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
    observer = createDatabase(target.url, { max: 2 });
    return await work({ connection: target.connection, observer, url: target.url });
  } finally {
    try {
      await observer?.close();
    } finally {
      try {
        await target.drop();
        record.dropped = true;
      } catch (error) {
        record.dropError = error instanceof Error ? error.message : String(error);
      }
    }
  }
}

export const describeMismatch = (m: Mismatch): string =>
  `${m.layer} ${m.path}: ${m.message}; expected ${JSON.stringify(m.expected)}, observed ${JSON.stringify(m.actual)}`;

/** Every database in `records` was dropped by its own `finally`, and none of them exists on the server any more. */
export async function assertDatabasesGone(records: readonly DatabaseRecord[]): Promise<void> {
  assert.deepEqual(
    records.filter((d) => !d.dropped).map((d) => [d.name, d.dropError]),
    [],
    'a drop failed: report these identifiers',
  );
  const probe = await createIsolatedDatabase();
  const names = records.map((d) => d.name);
  const admin = createDatabase(withDatabase(probe.url, 'postgres'), { max: 1 });
  try {
    const left = (
      await admin.pool.query('select datname from pg_database where datname = any($1::text[])', [
        names,
      ])
    ).rows.map((r) => r.datname as string);
    assert.deepEqual(left, [], 'databases created by this run still exist');
  } finally {
    await admin.close();
    await probe.drop();
  }
}

const ENTITY_TABLES = [
  'uut',
  'test_attempt',
  'investigation_case',
  'case_test_attempt_link',
] as const;

/** Every row of the four entity tables, as stable text keyed by table, for the "nothing seeded was touched" check. */
async function snapshotEntities(observer: DatabaseConnection): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const table of ENTITY_TABLES) {
    const rows = (await observer.pool.query(`select * from investigation.${table}`)).rows;
    // The case `version` is the aggregate's optimistic-concurrency counter: a link legitimately advances it, and
    // L4 already compares every case version exactly, so it is left out here and nothing else of the row is.
    out[table] = rows
      .map((row) => {
        if (table !== 'investigation_case') return JSON.stringify(row);
        const rest = { ...(row as Record<string, unknown>) };
        delete rest['version'];
        return JSON.stringify(rest);
      })
      .sort();
  }
  return out;
}

/** What an execution observed, plus the integrity findings that are not part of L1 to L4. */
export interface Execution {
  readonly observed: ObservedScenario;
  /** Empty when no earlier row (seeded, or committed by an earlier step) was changed or removed. */
  readonly integrity: string[];
  /** The case version read before the first call, when the setup applied the `case_version_max` marker. */
  readonly versionBeforeCall: number | undefined;
}

/** The setup markers (not entity references): applied by test-only SQL, never seeded as entities. */
const SETUP_MARKERS = ['case_version_max'] as const;
const MAX_CASE_VERSION = 2147483647;

/** What a deviating test wrapper can use: build a context other than the scenario's, and see the run it deviates. */
export interface DeviationTools {
  readonly scenario: Scenario;
  readonly expectation: GoldenExpectation;
  /** A context for the same run, with any of the scenario's principal, correlation kind or correlation id replaced. */
  readonly buildContext: (override?: Partial<Parameters<typeof buildContext>[1]>) => RequestContext;
}

/**
 * A deliberately deviating replacement of the call of the real service (decision D10). It is given the real call, so it
 * can run it with another context, run it twice, alter what it returned, or not run it at all. It exists only for the
 * D10 negative controls: an ordinary run passes none, and the executor, the service and the expectations are untouched.
 */
export interface ExecutorDeviation {
  readonly name: string;
  readonly call: (
    real: (context?: RequestContext) => Promise<unknown>,
    tools: DeviationTools,
  ) => Promise<unknown>;
}

/**
 * Runs one scenario and returns what was observed, for comparison with its expectation. The S0-08 request is called
 * once per authored step: a Tier-C scenario is the same command called twice, so the expectation has two steps. The
 * Audit Delta of a step is measured against the audit rows as they stood just before THAT step, so the row the first
 * call committed is never part of the second call's delta.
 */
export async function execute(
  scenario: Scenario,
  expectation: GoldenExpectation,
  deviation?: ExecutorDeviation,
): Promise<Execution> {
  if (Array.isArray(scenario.request)) throw new Error(`${scenario.id} is a race scenario`);
  return withIsolatedDatabase(scenario.id, async (handles) => {
    const entityRefs = expectation.setup.filter(
      (ref) => !(SETUP_MARKERS as readonly string[]).includes(ref),
    );
    await seedEntities(handles.connection, entityRefs, fixtures);
    let versionBeforeCall: number | undefined;
    if (expectation.setup.includes('case_version_max')) {
      await setCaseVersion(handles.connection, ENTITY_IDS['case.A'], MAX_CASE_VERSION);
      const read = await handles.observer.pool.query(
        'select version from investigation.investigation_case where id = $1',
        [ENTITY_IDS['case.A']],
      );
      versionBeforeCall = read.rows[0]?.version as number | undefined;
    }
    const run = createGoldenRun(handles, {
      defaults,
      ids: { script: expectation.script.ids, exhaustion: 'extend' },
      clock: { script: expectation.script.clock, exhaustion: 'extend' },
    });
    const context = buildContext(run.issuer, {
      principal: scenario.principal,
      correlation: scenario.correlation,
      correlationId: GOLDEN_CORRELATION[scenario.id] ?? '',
    });
    run.mark();

    const integrity: string[] = [];
    const steps: ObservedScenario['steps'][number][] = [];
    let previousAudit = await readAuditRows(handles.observer);
    let previousEntities = await snapshotEntities(handles.observer);
    for (let index = 0; index < expectation.steps.length; index += 1) {
      const real = (override?: RequestContext) =>
        invokeOperation(
          run.service,
          override ?? context,
          scenario.operation,
          scenario.request as never,
        );
      const result =
        deviation === undefined
          ? await real()
          : await deviation.call(real, {
              scenario,
              expectation,
              buildContext: (override = {}) =>
                buildContext(run.issuer, {
                  principal: scenario.principal,
                  correlation: scenario.correlation,
                  correlationId: GOLDEN_CORRELATION[scenario.id] ?? '',
                  ...override,
                }),
            });
      const projected = projectOutcome(result);
      const afterAudit = await readAuditRows(handles.observer);
      const audit = auditDelta(previousAudit, afterAudit);
      // Every row that existed before this step (seeded, or committed by an earlier step) is unchanged.
      const sameRows = afterAudit.filter((row) =>
        previousAudit.some((b) => b.auditId === row.auditId),
      );
      if (JSON.stringify(sameRows) !== JSON.stringify(previousAudit)) {
        integrity.push(`step ${index + 1}: an earlier audit row was changed or removed`);
      }
      const afterEntities = await snapshotEntities(handles.observer);
      for (const table of ENTITY_TABLES) {
        for (const row of previousEntities[table] ?? []) {
          if (!(afterEntities[table] ?? []).includes(row)) {
            integrity.push(`step ${index + 1}: an existing ${table} row changed: ${row}`);
          }
        }
      }
      steps.push({
        outcome: projected.outcome,
        ...(projected.payload === undefined ? {} : { payload: projected.payload }),
        audit,
        securityEvents: run.mark().securityEvents,
      });
      previousAudit = afterAudit;
      previousEntities = afterEntities;
    }
    const persisted = await readPersistedState(handles.observer);
    return {
      observed: {
        consumption: { ids: [...run.ids.values], clock: [...run.clock.values] },
        steps,
        persisted,
      },
      integrity,
      versionBeforeCall,
    };
  });
}

/**
 * The acceptance decision for one ordinary run (specification 10), shared by the Golden entry, the replay passes and the
 * D10 normal-executor control. `failures` decide acceptance: every comparison mismatch (L1 to L4 and the scripted
 * readings), every database integrity finding, and a `case_version_max` setup that did not reach the maximum.
 * `informational` (a security-event count that differs from the authored one) is returned only to be reported: it is not
 * part of L1 to L4, never fails a run and does not fulfil OBL-SEC-1.
 */
export interface RunVerdict {
  readonly failures: readonly string[];
  readonly informational: readonly string[];
}

export function judgeRun(
  expectation: GoldenExpectation,
  execution: Pick<Execution, 'observed' | 'integrity' | 'versionBeforeCall'>,
): RunVerdict {
  const comparison = compareScenario(expectation, execution.observed);
  const failures = [...comparison.mismatches.map(describeMismatch), ...execution.integrity];
  if (
    expectation.setup.includes('case_version_max') &&
    execution.versionBeforeCall !== MAX_CASE_VERSION
  ) {
    failures.push(
      `the case was not at the maximum version before the call (${execution.versionBeforeCall})`,
    );
  }
  return { failures, informational: comparison.informational.map(describeMismatch) };
}

/** Makes informational observations visible in the test output without making them a failure. */
export function reportInformational(label: string, informational: readonly string[]): void {
  for (const line of informational) console.log(`${label} informational (not a failure): ${line}`);
}

// ---- LA-12: one execution of the race against the two complete winner branches ---------------------------------------------

/** The two writers connect under these names, so the barrier can identify them among all sessions. */
const WRITER_A_NAME = 'golden-race-a';
const WRITER_B_NAME = 'golden-race-b';

const withApplicationName = (url: string, name: string): string => {
  const u = new URL(url);
  u.searchParams.set('application_name', name);
  return u.toString();
};

/** The result of one race, whole: everything a G5 run must record before the next run starts. */
export interface RaceRecord {
  readonly label: string;
  readonly winner: 'A' | 'B' | null;
  readonly timedOut: string | null;
  readonly barrier: {
    reached: boolean;
    polls: number;
    elapsedMs: number;
    waitingApplications: string[];
  };
  readonly writerA: ObservedRace['writerA'];
  readonly writerB: ObservedRace['writerB'];
  readonly consumption: ObservedRace['consumption'];
  readonly audit: ObservedRace['audit'];
  readonly persisted: PersistedState;
  readonly holderTransactionEnded: boolean;
  readonly holderReleased: boolean;
  readonly idleInTransactionAfter: number;
  readonly terminatedBackends: number;
  /** Set when ending the writers after a timeout failed; the timeout itself stays in `timedOut`. */
  readonly cleanupError: string | null;
  /** Error events of the two writer pools, recorded instead of ending the process; none in a passing race. */
  readonly poolErrors: string[];
  readonly integrity: string[];
  readonly mismatches: string[];
  readonly database: { name: string; dropped: boolean; dropError: string | null };
  readonly durationMs: number;
}

/** Everything that makes a race record a pass: one complete branch, an identified barrier, and clean integrity. */
export function raceProblems(record: RaceRecord): string[] {
  const problems: string[] = [];
  if (record.timedOut !== null) problems.push(`a bounded wait expired: ${record.timedOut}`);
  if (!record.barrier.reached)
    problems.push('both identified writers did not reach the lock barrier');
  if (record.winner === null) problems.push('no single winner');
  if (!record.holderTransactionEnded) problems.push('the holder transaction was not ended');
  if (!record.holderReleased) problems.push('the holder connection was not released');
  if (record.idleInTransactionAfter !== 0) problems.push('a transaction was left open');
  if (record.terminatedBackends !== 0) problems.push('backends had to be terminated');
  if (record.cleanupError !== null)
    problems.push(`ending the writers after a timeout failed: ${record.cleanupError}`);
  if (record.poolErrors.length > 0)
    problems.push(`writer pool errors: ${record.poolErrors.join('; ')}`);
  if (!record.database.dropped)
    problems.push(`the database was not dropped: ${record.database.dropError}`);
  problems.push(...record.integrity, ...record.mismatches);
  return problems;
}

/**
 * Runs LA-12 once in its own fresh database. The two writers have their own connection pools and `application_name`s,
 * their own module instances and their own scripts; a third connection holds the row lock; the lock is released only
 * after a waiting session of EACH writer is observed. The observation is compared with the two complete branches.
 */
export async function executeRace(label: string): Promise<RaceRecord> {
  const started = Date.now();
  const scenario = scenarios.find((s) => s.id === 'LA-12');
  assert.ok(scenario && Array.isArray(scenario.request), 'LA-12 is the S0-08 race scenario');
  const [requestA, requestB] = scenario.request as unknown as [unknown, unknown];
  const expectation = LA12_EXPECTATION;
  const index = databases.length;
  /** The live error lists of the two writer pools, read after both pools have closed. */
  const recordedPoolErrors: (readonly string[])[] = [];

  const partial = await withIsolatedDatabase(label, async (handles) => {
    await seedEntities(handles.connection, expectation.setup, fixtures);
    const writerPoolA = recordPoolErrors(
      createDatabase(withApplicationName(handles.url, WRITER_A_NAME), { max: 2 }),
    );
    const writerPoolB = recordPoolErrors(
      createDatabase(withApplicationName(handles.url, WRITER_B_NAME), { max: 2 }),
    );
    recordedPoolErrors.push(writerPoolA.errors, writerPoolB.errors);
    const writerA = writerPoolA.connection;
    const writerB = writerPoolB.connection;
    const holder = createDatabase(handles.url, { max: 1 });
    try {
      const runA = createGoldenRun(
        { connection: writerA, observer: handles.observer },
        {
          defaults,
          ids: { script: expectation.writers[0].ids, exhaustion: 'extend' },
          clock: { script: expectation.writers[0].clock, exhaustion: 'extend' },
        },
      );
      const runB = createGoldenRun(
        { connection: writerB, observer: handles.observer },
        {
          defaults,
          ids: { script: expectation.writers[1].ids, exhaustion: 'extend' },
          clock: { script: expectation.writers[1].clock, exhaustion: 'extend' },
        },
      );
      const contextOf = (run: typeof runA, correlationId: string) =>
        buildContext(run.issuer, {
          principal: scenario.principal,
          correlation: 'valid',
          correlationId,
        });
      const contextA = contextOf(runA, WPE2_CORRELATION.writerA);
      const contextB = contextOf(runB, WPE2_CORRELATION.writerB);
      const baseline = await readAuditRows(handles.observer);
      const seeded = await snapshotEntities(handles.observer);

      const race = await runLinkRace(
        { observer: handles.observer, holder, writerNames: [WRITER_A_NAME, WRITER_B_NAME] },
        ENTITY_IDS['case.A'],
        [
          () => invokeOperation(runA.service, contextA, 'linkAttempt', requestA as never),
          () => invokeOperation(runB.service, contextB, 'linkAttempt', requestB as never),
        ],
        { barrierMs: 10_000, resultMs: 10_000 },
      );

      const project = (settled: PromiseSettledResult<unknown>) =>
        settled.status === 'fulfilled'
          ? projectOutcome(settled.value)
          : { outcome: 'success' as const, payload: { threw: String(settled.reason) } };
      const afterAudit = await readAuditRows(handles.observer);
      const observed: ObservedRace = {
        consumption: [
          { ids: [...runA.ids.values], clock: [...runA.clock.values] },
          { ids: [...runB.ids.values], clock: [...runB.clock.values] },
        ],
        writerA: project(race.settled[0]),
        writerB: project(race.settled[1]),
        audit: auditDelta(baseline, afterAudit),
        persisted: await readPersistedState(handles.observer),
      };
      const integrity: string[] = [];
      if (
        JSON.stringify(afterAudit.filter((r) => baseline.some((b) => b.auditId === r.auditId))) !==
        JSON.stringify(baseline)
      ) {
        integrity.push('a baseline audit row was changed or removed');
      }
      const after = await snapshotEntities(handles.observer);
      for (const table of ENTITY_TABLES) {
        for (const row of seeded[table] ?? []) {
          if (!(after[table] ?? []).includes(row))
            integrity.push(`a seeded ${table} row changed: ${row}`);
        }
      }
      const idle = (
        await handles.observer.pool.query(
          "select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'",
        )
      ).rows[0]?.n as number;
      return { race, observed, integrity, idle };
    } finally {
      await writerPoolA.close();
      await writerPoolB.close();
      await holder.close();
    }
  });

  const dbRecord = databases[index]!;
  const comparison: RaceComparison = compareRace(expectation, partial.observed);
  return {
    label,
    winner: comparison.branch ?? null,
    timedOut: partial.race.timedOut ?? null,
    barrier: {
      reached: partial.race.barrier.reached,
      polls: partial.race.barrier.polls,
      elapsedMs: partial.race.barrier.elapsedMs,
      waitingApplications: partial.race.barrier.waiting.map((w) => w.applicationName).sort(),
    },
    writerA: partial.observed.writerA,
    writerB: partial.observed.writerB,
    consumption: partial.observed.consumption,
    audit: partial.observed.audit,
    persisted: partial.observed.persisted,
    holderTransactionEnded: partial.race.holderTransactionEnded,
    holderReleased: partial.race.holderReleased,
    idleInTransactionAfter: partial.idle,
    terminatedBackends: partial.race.terminatedBackends,
    cleanupError: partial.race.cleanupError ?? null,
    poolErrors: recordedPoolErrors.flat(),
    integrity: partial.integrity,
    mismatches: comparison.mismatches.map(describeMismatch),
    database: {
      name: dbRecord.name,
      dropped: dbRecord.dropped,
      dropError: dbRecord.dropError ?? null,
    },
    durationMs: Date.now() - started,
  };
}

describe('S0-09 golden scenarios, Tier D, C and V (WP-C1 to WP-D) (real PostgreSQL, one database each)', () => {
  it('selects exactly the authorized scenarios, each declared by S0-08 and none the race', () => {
    assert.deepEqual(
      GOLDEN_EXPECTATIONS.map((e) => e.id),
      [
        ...WPC1_SCENARIO_IDS,
        ...WPC2A_SCENARIO_IDS,
        ...WPC2B1_SCENARIO_IDS,
        ...WPC2B2_SCENARIO_IDS,
        ...WPD_SCENARIO_IDS,
      ],
    );
    assert.equal(new Set(GOLDEN_EXPECTATIONS.map((e) => e.id)).size, 45);
    assert.equal(LA12_EXPECTATION.id, 'LA-12', 'the 46th scenario is the race');
    for (const expectation of GOLDEN_EXPECTATIONS) {
      const scenario = scenarios.find((s) => s.id === expectation.id);
      assert.ok(scenario, `${expectation.id} is an S0-08 scenario`);
      assert.notEqual(scenario.requires, 'concurrent_race', `${expectation.id} is not the race`);
    }
  });

  for (const expectation of GOLDEN_EXPECTATIONS) {
    it(`${expectation.id}: L1 to L4, the complete audit delta and the exact id and clock readings`, async () => {
      const scenario = scenarios.find((s) => s.id === expectation.id);
      assert.ok(scenario, `${expectation.id} exists in S0-08`);
      const { observed, integrity, versionBeforeCall } = await execute(scenario, expectation);
      const verdict = judgeRun(expectation, { observed, integrity, versionBeforeCall });
      reportInformational(expectation.id, verdict.informational);
      assert.deepEqual(
        verdict.failures,
        [],
        `${expectation.id} diverges from its Golden Expectation or changed the database (observed: ${JSON.stringify(observed)})`,
      );
    });
  }

  it('LA-12: one race, both identified writers at the lock barrier, exactly one complete winner branch', async () => {
    const record = await executeRace('LA-12');
    assert.deepEqual(raceProblems(record), [], `LA-12 failed: ${JSON.stringify(record)}`);
    assert.deepEqual(record.barrier.waitingApplications, [WRITER_A_NAME, WRITER_B_NAME]);
    assert.ok(record.winner === 'A' || record.winner === 'B');
    console.log(
      `LA-12 winner ${record.winner}, barrier ${record.barrier.polls} polls in ${record.barrier.elapsedMs} ms, ` +
        `${record.durationMs} ms in total`,
    );
  });

  it('every database this run created is gone', async () => {
    assert.ok(databases.length >= GOLDEN_EXPECTATIONS.length + 1);
    await assertDatabasesGone(databases);
  });

  after(() => {
    console.log(
      `golden databases: ${databases.map((d) => `${d.name}(${d.scenario}) dropped=${d.dropped}`).join(', ')}`,
    );
  });
});

// ---- WP-E1: LA-12 concurrency characterization (one bounded attempt, not a golden scenario) ------------------------------------
//
// This block characterizes the contention mechanism and the actual conflict behavior. It is NOT a Golden Expectation:
// the hypothesis below is written from the accepted specification (11 and 11.1) and the service source, it is not in the
// catalogue, and the observation is compared with it only to report divergences. It is skipped unless
// `SDRIS_GOLDEN_RACE_CHARACTERIZATION=1`, so no ordinary run can repeat the attempt.

const RACE_ENABLED = process.env['SDRIS_GOLDEN_RACE_CHARACTERIZATION'] === '1';

const RACE = {
  caseId: ENTITY_IDS['case.A'],
  uutId: ENTITY_IDS['uut.A'],
  engineer: '0190a5b0-0000-7000-8000-00000000f001',
  a: {
    auditId: '0190a5b1-0000-7000-8000-100000000a10',
    clock: '2026-01-01T00:02:10.000Z',
    correlation: '0190a5b2-0000-4000-8000-000000000030',
    attemptId: ENTITY_IDS['attempt.A1'],
    role: 'INITIAL_FAILURE',
  },
  b: {
    auditId: '0190a5b1-0000-7000-8000-100000000b10',
    clock: '2026-01-01T00:02:11.000Z',
    correlation: '0190a5b2-0000-4000-8000-000000000031',
    attemptId: ENTITY_IDS['attempt.A2'],
    role: 'RETEST',
  },
} as const;

type RaceWriter = typeof RACE.a | typeof RACE.b;

/** What each branch of the specification predicts, written out in full from the literals above. */
function hypothesisBranch(writer: RaceWriter, writerIsA: boolean) {
  const win = {
    outcome: 'success' as const,
    payload: {
      version: 2,
      created: true,
      link: {
        caseId: RACE.caseId,
        attemptId: writer.attemptId,
        uut: { entityType: 'UUT', id: RACE.uutId },
        role: writer.role,
        linkedAt: writer.clock,
      },
    },
  };
  const lose = {
    outcome: { error: 'investigation.concurrency_conflict' } as const,
    payload: { expectedVersion: 1 },
  };
  const audit: AuditRow = {
    auditId: writer.auditId,
    action: 'investigation.attempt_linked',
    actor: { entityType: 'Actor', id: RACE.engineer },
    actorKind: 'HUMAN',
    subject: { entityType: 'InvestigationCase', id: RACE.caseId },
    caseId: RACE.caseId,
    occurredAt: writer.clock,
    correlationId: writer.correlation,
    causationId: null,
    source: 'test',
    schemaVersion: 1,
    details: { attemptId: writer.attemptId, role: writer.role, versionBefore: 1, versionAfter: 2 },
  };
  const persisted: PersistedState = {
    uutCount: 1,
    attemptCount: 2,
    caseCount: 1,
    linkCount: 1,
    caseVersions: { [RACE.caseId]: 2 },
    links: [
      {
        caseId: RACE.caseId,
        attemptId: writer.attemptId,
        uutId: RACE.uutId,
        role: writer.role,
        linkedAt: writer.clock,
      },
    ],
    auditTotal: 1,
  };
  return writerIsA
    ? { writerA: win, writerB: lose, audit: [audit], persisted }
    : { writerA: lose, writerB: win, audit: [audit], persisted };
}

const RACE_HYPOTHESIS: LinkRaceExpectation = {
  id: 'LA-12',
  setup: ['case.A', 'attempt.A1', 'attempt.A2'],
  writers: [
    { ids: [RACE.a.auditId], clock: [RACE.a.clock] },
    { ids: [RACE.b.auditId], clock: [RACE.b.clock] },
  ],
  branches: {
    A: hypothesisBranch(RACE.a, true),
    B: hypothesisBranch(RACE.b, false),
  },
};

describe(
  'S0-09 WP-E1 LA-12 concurrency characterization (one bounded attempt)',
  {
    skip: RACE_ENABLED
      ? false
      : 'set SDRIS_GOLDEN_RACE_CHARACTERIZATION=1 to run the single authorized characterization',
  },
  () => {
    it(
      'both writers reach the lock barrier, then one links and the other answers the repository conflict',
      { timeout: 60_000 },
      async () => {
        const scenario = scenarios.find((s) => s.id === 'LA-12');
        assert.ok(scenario && Array.isArray(scenario.request), 'LA-12 is the S0-08 race scenario');
        const [requestA, requestB] = scenario.request as unknown as [unknown, unknown];
        assert.deepEqual(scenario.givenEntities, RACE_HYPOTHESIS.setup);

        const record = databases.length;
        const evidence = await withIsolatedDatabase('LA-12', async (handles) => {
          await seedEntities(handles.connection, RACE_HYPOTHESIS.setup, fixtures);
          const holder = createDatabase(handles.url, { max: 1 });
          try {
            const runA = createGoldenRun(handles, {
              defaults,
              ids: { script: [RACE.a.auditId], exhaustion: 'extend' },
              clock: { script: [RACE.a.clock], exhaustion: 'extend' },
            });
            const runB = createGoldenRun(handles, {
              defaults,
              ids: { script: [RACE.b.auditId], exhaustion: 'extend' },
              clock: { script: [RACE.b.clock], exhaustion: 'extend' },
            });
            const contextOf = (run: typeof runA, correlationId: string) =>
              buildContext(run.issuer, {
                principal: scenario.principal,
                correlation: 'valid',
                correlationId,
              });
            const contextA = contextOf(runA, RACE.a.correlation);
            const contextB = contextOf(runB, RACE.b.correlation);
            const baseline = await readAuditRows(handles.observer);

            const race = await runLinkRace(
              { observer: handles.observer, holder },
              RACE.caseId,
              [
                () => invokeOperation(runA.service, contextA, 'linkAttempt', requestA as never),
                () => invokeOperation(runB.service, contextB, 'linkAttempt', requestB as never),
              ],
              { barrierMs: 10_000, resultMs: 10_000 },
            );

            const project = (settled: PromiseSettledResult<unknown>) =>
              settled.status === 'fulfilled'
                ? projectOutcome(settled.value)
                : { outcome: 'success' as const, payload: { threw: String(settled.reason) } };
            const observed: ObservedRace = {
              consumption: [
                { ids: [...runA.ids.values], clock: [...runA.clock.values] },
                { ids: [...runB.ids.values], clock: [...runB.clock.values] },
              ],
              writerA: project(race.settled[0]),
              writerB: project(race.settled[1]),
              audit: auditDelta(baseline, await readAuditRows(handles.observer)),
              persisted: await readPersistedState(handles.observer),
            };
            const idleInTransaction = (
              await handles.observer.pool.query(
                "select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'",
              )
            ).rows[0]?.n as number;
            return { race, observed, idleInTransaction };
          } finally {
            await holder.close();
          }
        });
        const dbRecord = databases[record]!;

        const comparison = compareRace(RACE_HYPOTHESIS, evidence.observed);
        const report = {
          barrier: evidence.race.barrier,
          timedOut: evidence.race.timedOut ?? null,
          terminatedBackends: evidence.race.terminatedBackends,
          settled: evidence.race.settled.map((s) => s.status),
          winnerBranch: comparison.branch ?? null,
          writerA: evidence.observed.writerA,
          writerB: evidence.observed.writerB,
          consumption: evidence.observed.consumption,
          audit: evidence.observed.audit,
          persisted: evidence.observed.persisted,
          holderTransactionEnded: evidence.race.holderTransactionEnded,
          holderReleased: evidence.race.holderReleased,
          idleInTransactionAfter: evidence.idleInTransaction,
          database: { dropped: dbRecord.dropped, dropError: dbRecord.dropError ?? null },
          divergences: comparison.mismatches.map(describeMismatch),
        };
        console.log(`LA-12 characterization: ${JSON.stringify(report, null, 1)}`);

        // Cleanup is verified on its own, and a failure there is reported separately from a divergence.
        await assertDatabasesGone([dbRecord]);
        assert.equal(evidence.race.timedOut, undefined, 'a bounded wait expired');
        assert.equal(evidence.race.barrier.reached, true, 'both writers reached the lock barrier');
        assert.equal(evidence.race.holderTransactionEnded, true);
        assert.equal(evidence.race.holderReleased, true);
        assert.equal(evidence.idleInTransaction, 0, 'no lock-holding transaction was left open');
        assert.deepEqual(
          comparison.mismatches.map(describeMismatch),
          [],
          'LA-12 diverges from the hypothesis',
        );
      },
    );
  },
);

// ---- WP-E2 G5: twenty consecutive isolated feasibility runs (separately gated) ---------------------------------------------------
//
// Skipped unless `SDRIS_GOLDEN_G5_FEASIBILITY=1`, so it never runs with the ordinary suite. Each run is complete and
// recorded before the next starts. The first failure stops the entry: nothing is retried, the count is not restarted
// and no expectation is touched.

const G5_ENABLED = process.env['SDRIS_GOLDEN_G5_FEASIBILITY'] === '1';
const G5_RUNS = 20;

describe(
  'S0-09 WP-E2 G5 feasibility: 20 consecutive isolated LA-12 runs',
  {
    skip: G5_ENABLED
      ? false
      : 'set SDRIS_GOLDEN_G5_FEASIBILITY=1 to run the 20-run feasibility entry',
  },
  () => {
    it(
      'every run satisfies exactly one complete winner branch, with a clean barrier and cleanup',
      { timeout: 300_000 },
      async () => {
        const probe = await createIsolatedDatabase();
        const admin = createDatabase(withDatabase(probe.url, 'postgres'), { max: 1 });
        const records: RaceRecord[] = [];
        try {
          for (let run = 1; run <= G5_RUNS; run += 1) {
            const record = await executeRace(`LA-12-G5-${run}`);
            const onServer = (
              await admin.pool.query('select datname from pg_database where datname = $1', [
                record.database.name,
              ])
            ).rows.length;
            const problems = raceProblems(record);
            if (onServer !== 0) problems.push('the database still exists on the server');
            records.push(record);
            // Recorded in full before the next run starts.
            console.log(
              `G5 run ${run}/${G5_RUNS}: ${problems.length === 0 ? 'PASS' : 'FAIL'} winner=${record.winner} ` +
                `barrier=${record.barrier.polls}polls/${record.barrier.elapsedMs}ms total=${record.durationMs}ms ` +
                `dropped=${record.database.dropped}`,
            );
            if (problems.length > 0) {
              console.log(`G5 run ${run} FAILED: ${JSON.stringify({ problems, record })}`);
              assert.fail(`G5 run ${run} failed (stop, no retry): ${problems.join('; ')}`);
            }
          }
        } finally {
          const wins = {
            A: records.filter((r) => r.winner === 'A').length,
            B: records.filter((r) => r.winner === 'B').length,
          };
          console.log(
            `G5 completed ${records.length}/${G5_RUNS} runs; winners ${JSON.stringify(wins)}`,
          );
          await admin.close();
          await probe.drop();
        }
        assert.equal(records.length, G5_RUNS);
        assert.deepEqual(records.flatMap(raceProblems), []);
      },
    );
  },
);
