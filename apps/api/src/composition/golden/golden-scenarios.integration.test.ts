import assert from 'node:assert/strict';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { applyScripts, createDatabase, type DatabaseConnection } from '@sdris/database';
import { createIsolatedDatabase } from '@sdris/database/testing';
import {
  buildEntityFixtures,
  buildScenarios,
  syntheticId,
  syntheticTimestamp,
  type Scenario,
} from '@sdris/testing';
import { buildContext, invokeOperation } from './golden-adapter.fixtures';
import { compareScenario } from './golden-compare.fixtures';
import type {
  GoldenExpectation,
  Mismatch,
  ObservedScenario,
} from './golden-expectation-types.fixtures';
import {
  GOLDEN_CORRELATION,
  GOLDEN_EXPECTATIONS,
  WPC1_SCENARIO_IDS,
  WPC2A_SCENARIO_IDS,
  WPC2B1_SCENARIO_IDS,
  WPC2B2_SCENARIO_IDS,
} from './golden-expectations.fixtures';
import { createGoldenRun, type GoldenDefaults } from './golden-executor.fixtures';
import { auditDelta, readAuditRows, readPersistedState } from './golden-observer.fixtures';
import { projectOutcome } from './golden-projection.fixtures';
import { seedEntities } from './golden-seed.fixtures';

/**
 * S0-09 WP-C1, WP-C2a and WP-C2b-1: Tier-D scenarios (six, then fifteen, eleven and nine more), executed against the real Investigation Service on real
 * PostgreSQL, one fresh migrated database each, and compared on L1 to L4 with independently authored expectations.
 * The S0-08 scenario supplies only the input (principal, correlation kind, request, given entities); the expected
 * values come from `golden-expectations.fixtures.ts`, never from the run. This is a test entry file, so it owns the
 * database lifecycle and may import `@sdris/database/testing` and `@sdris/testing`; the helpers receive handles.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');

/** Deterministic defaults for readings beyond a script. A scripted scenario never reaches them (the comparison fails if it did). */
const defaults: GoldenDefaults = {
  idAt: (position) => syntheticId('UUT', 0x800 + position),
  clockAt: (position) => syntheticTimestamp(900 + position),
  issuerClockValue: syntheticTimestamp(0),
};

interface DatabaseRecord {
  readonly name: string;
  readonly scenario: string;
  dropped: boolean;
  dropError?: string;
}
const databases: DatabaseRecord[] = [];
const fixtures = buildEntityFixtures();
const scenarios = buildScenarios();

const withDatabase = (url: string, database: string): string => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

/** One disposable database per scenario: create, migrate, hand over, always drop. */
async function withIsolatedDatabase<T>(
  label: string,
  work: (handles: { connection: DatabaseConnection; observer: DatabaseConnection }) => Promise<T>,
): Promise<T> {
  const target = await createIsolatedDatabase();
  const record: DatabaseRecord = { name: target.name, scenario: label, dropped: false };
  databases.push(record);
  let observer: DatabaseConnection | undefined;
  try {
    await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
    observer = createDatabase(target.url, { max: 2 });
    return await work({ connection: target.connection, observer });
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

const describeMismatch = (m: Mismatch): string =>
  `${m.layer} ${m.path}: ${m.message}; expected ${JSON.stringify(m.expected)}, observed ${JSON.stringify(m.actual)}`;

const ENTITY_TABLES = [
  'uut',
  'test_attempt',
  'investigation_case',
  'case_test_attempt_link',
] as const;

/** Every row of the four entity tables, as stable text keyed by table, for the "nothing seeded was touched" check (case `version` aside). */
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
interface Execution {
  readonly observed: ObservedScenario;
  /** Empty when no seeded row and no baseline audit row was changed or removed by the scenario. */
  readonly integrity: string[];
}

/** Runs one scenario and returns what was observed, for comparison with its expectation. */
async function execute(scenario: Scenario, expectation: GoldenExpectation): Promise<Execution> {
  if (Array.isArray(scenario.request)) throw new Error(`${scenario.id} is a race scenario`);
  return withIsolatedDatabase(scenario.id, async (handles) => {
    await seedEntities(handles.connection, expectation.setup, fixtures);
    const run = createGoldenRun(handles, {
      defaults,
      ids: { script: expectation.script.ids, exhaustion: 'extend' },
      clock: { script: expectation.script.clock, exhaustion: 'extend' },
    });
    const baseline = await readAuditRows(handles.observer);
    const seeded = await snapshotEntities(handles.observer);
    const context = buildContext(run.issuer, {
      principal: scenario.principal,
      correlation: scenario.correlation,
      correlationId: GOLDEN_CORRELATION[scenario.id] ?? '',
    });
    run.mark();
    const result = await invokeOperation(
      run.service,
      context,
      scenario.operation,
      scenario.request as never,
    );
    const projected = projectOutcome(result);
    const afterAudit = await readAuditRows(handles.observer);
    const audit = auditDelta(baseline, afterAudit);
    const persisted = await readPersistedState(handles.observer);

    const integrity: string[] = [];
    // The baseline audit rows are still there, unchanged (the table is append-only; this checks it independently).
    const sameRows = afterAudit.filter((row) => baseline.some((b) => b.auditId === row.auditId));
    if (JSON.stringify(sameRows) !== JSON.stringify(baseline)) {
      integrity.push('a baseline audit row was changed or removed');
    }
    // Every seeded entity row is still present and unchanged.
    const after = await snapshotEntities(handles.observer);
    for (const table of ENTITY_TABLES) {
      for (const row of seeded[table] ?? []) {
        if (!(after[table] ?? []).includes(row))
          integrity.push(`a seeded ${table} row changed: ${row}`);
      }
    }
    return {
      observed: {
        consumption: { ids: [...run.ids.values], clock: [...run.clock.values] },
        steps: [
          {
            outcome: projected.outcome,
            ...(projected.payload === undefined ? {} : { payload: projected.payload }),
            audit,
            securityEvents: run.securityEvents.length,
          },
        ],
        persisted,
      },
      integrity,
    };
  });
}

describe('S0-09 WP-C1, WP-C2a, WP-C2b-1 and WP-C2b-2 golden scenarios (real PostgreSQL, one database each)', () => {
  it('selects exactly the authorized scenarios, each a Tier-D scenario that S0-08 declares', () => {
    assert.deepEqual(
      GOLDEN_EXPECTATIONS.map((e) => e.id),
      [...WPC1_SCENARIO_IDS, ...WPC2A_SCENARIO_IDS, ...WPC2B1_SCENARIO_IDS, ...WPC2B2_SCENARIO_IDS],
    );
    assert.equal(new Set(GOLDEN_EXPECTATIONS.map((e) => e.id)).size, 41);
    for (const expectation of GOLDEN_EXPECTATIONS) {
      const scenario = scenarios.find((s) => s.id === expectation.id);
      assert.ok(scenario, `${expectation.id} is an S0-08 scenario`);
      assert.equal(scenario.requires, undefined, `${expectation.id} is Tier D`);
    }
  });

  for (const expectation of GOLDEN_EXPECTATIONS) {
    it(`${expectation.id}: L1 to L4, the complete audit delta and the exact id and clock readings`, async () => {
      const scenario = scenarios.find((s) => s.id === expectation.id);
      assert.ok(scenario, `${expectation.id} exists in S0-08`);
      const { observed, integrity } = await execute(scenario, expectation);
      const result = compareScenario(expectation, observed);
      assert.deepEqual(
        result.mismatches.map(describeMismatch),
        [],
        `${expectation.id} diverges from its Golden Expectation (observed: ${JSON.stringify(observed)})`,
      );
      assert.deepEqual(result.informational.map(describeMismatch), []);
      assert.deepEqual(integrity, [], `${expectation.id}: unexpected database change`);
    });
  }

  it('every database this run created is gone', async () => {
    assert.ok(databases.length >= GOLDEN_EXPECTATIONS.length);
    assert.deepEqual(
      databases.filter((d) => !d.dropped).map((d) => [d.name, d.dropError]),
      [],
      'a drop failed: report these identifiers',
    );
    const probe = await createIsolatedDatabase();
    const names = databases.map((d) => d.name);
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
  });

  after(() => {
    console.log(
      `golden databases: ${databases.map((d) => `${d.name}(${d.scenario}) dropped=${d.dropped}`).join(', ')}`,
    );
  });
});
