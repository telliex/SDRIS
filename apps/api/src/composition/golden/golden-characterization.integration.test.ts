import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { applyScripts, createDatabase, type DatabaseConnection } from '@sdris/database';
import { createIsolatedDatabase } from '@sdris/database/testing';
import {
  ENTITY_IDS,
  buildEntityFixtures,
  syntheticId,
  syntheticTimestamp,
  type EntityRef,
  type PrincipalKey,
} from '@sdris/testing';
import {
  buildContext,
  correlationIdFor,
  invokeOperation,
  type ContextSpec,
} from './golden-adapter.fixtures';
import {
  createGoldenRun,
  type Consumption,
  type GoldenDefaults,
  type GoldenRunOptions,
} from './golden-executor.fixtures';
import { seedEntities, setCaseVersion } from './golden-seed.fixtures';

/**
 * S0-09 WP-A, gate G1: runtime characterization of the id and clock consumption of the existing Investigation
 * service, against real PostgreSQL, one disposable database per case. Id and clock consumption is observed,
 * non-contractual behavior. This file records what the service does, compares it with the source-reading
 * hypothesis of specification 7, and fails with the exact divergence when they differ. It writes no golden
 * expectation, runs none of the 46 scenarios and compares nothing against S0-08 outcomes.
 *
 * This is a test entry file, so it (and only it) owns the database lifecycle: it creates each isolated database,
 * applies the migrations, hands the handles to the helpers and drops the database in `finally`. It imports
 * `@sdris/database/testing`, which the `*.fixtures.ts` helpers must not do (G2).
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');

const E: PrincipalKey = 'fixture-engineer';
const R: PrincipalKey = 'fixture-reader';
const A: PrincipalKey = 'fixture-automation';

interface Step {
  readonly principal: PrincipalKey | 'none';
  readonly correlation?: 'valid' | 'invalid';
  readonly operation: Parameters<typeof invokeOperation>[2];
  readonly request: unknown;
}

/** The hypothesis of specification 7 for one step: what the source reading predicts. */
interface Hypothesis {
  readonly outcome: string;
  readonly ids: number;
  readonly clock: number;
  readonly audit: number;
}

interface CharacterizationCase {
  readonly id: string;
  readonly seed: readonly EntityRef[];
  readonly caseVersion?: number;
  readonly run?: GoldenRunOptions;
  readonly steps: readonly Step[];
  /** One hypothesis per step. */
  readonly hypothesis: readonly Hypothesis[];
}

const fixtures = buildEntityFixtures();

/**
 * The deterministic defaults. They live here, not in the helper, because only a test file may import
 * `@sdris/testing`. Default ids and clock readings sit clear of the entity ordinals and timestamps.
 */
const defaultIdAt = (position: number): string => syntheticId('UUT', 0x100 + position);
const defaults: GoldenDefaults = {
  idAt: defaultIdAt,
  clockAt: (position) => syntheticTimestamp(100 + position),
  issuerClockValue: syntheticTimestamp(0),
};
const UA = ENTITY_IDS['uut.A'];
const A1 = ENTITY_IDS['attempt.A1'];
const B1 = ENTITY_IDS['attempt.B1'];
const CA = ENTITY_IDS['case.A'];
const uutRef = { entityType: 'UUT' as const, id: UA };
const link = (attemptId: string, role: string, expectedVersion: unknown, caseId = CA) => ({
  caseId,
  attemptId,
  role,
  expectedVersion,
});
const h = (outcome: string, ids: number, clock: number, audit: number): Hypothesis => ({
  outcome,
  ids,
  clock,
  audit,
});

/** A two-step case that makes the second call collide with the first call's entity id (positions 0 and 2). */
const collision: GoldenRunOptions = {
  defaults,
  ids: {
    script: [defaultIdAt(0), defaultIdAt(1), defaultIdAt(0), defaultIdAt(2)],
    exhaustion: 'extend',
  },
  clock: { exhaustion: 'extend' },
};
const extend: GoldenRunOptions = {
  defaults,
  ids: { exhaustion: 'extend' },
  clock: { exhaustion: 'extend' },
};

const CASES: readonly CharacterizationCase[] = [
  // ---- registerUut ----
  {
    id: 'registerUut.success',
    seed: [],
    run: extend,
    steps: [{ principal: E, operation: 'registerUut', request: { serialNumber: 'SYNTH-SN-9001' } }],
    hypothesis: [h('ok', 2, 1, 1)],
  },
  {
    id: 'registerUut.duplicate_id',
    seed: [],
    run: collision,
    steps: [
      { principal: E, operation: 'registerUut', request: {} },
      { principal: E, operation: 'registerUut', request: {} },
    ],
    hypothesis: [h('ok', 2, 1, 1), h('investigation.uut_already_exists', 2, 1, 0)],
  },
  {
    id: 'registerUut.permission_denied',
    seed: [],
    run: extend,
    steps: [{ principal: R, operation: 'registerUut', request: {} }],
    hypothesis: [h('investigation.permission_denied', 0, 1, 0)],
  },
  {
    id: 'registerUut.unauthenticated',
    seed: [],
    run: extend,
    steps: [{ principal: 'none', operation: 'registerUut', request: {} }],
    hypothesis: [h('investigation.unauthenticated', 0, 1, 0)],
  },
  {
    id: 'registerUut.invalid_correlation',
    seed: [],
    run: extend,
    steps: [{ principal: E, correlation: 'invalid', operation: 'registerUut', request: {} }],
    hypothesis: [h('investigation.invalid_request_context', 0, 1, 0)],
  },
  // ---- reads ----
  {
    id: 'getUut.present',
    seed: ['uut.A'],
    run: extend,
    steps: [{ principal: R, operation: 'getUut', request: { id: UA } }],
    hypothesis: [h('ok:present', 0, 0, 0)],
  },
  {
    id: 'getUut.absent',
    seed: [],
    run: extend,
    steps: [{ principal: R, operation: 'getUut', request: { id: ENTITY_IDS['missing.uut'] } }],
    hypothesis: [h('ok:absent', 0, 0, 0)],
  },
  {
    id: 'getTestAttempt.present',
    seed: ['attempt.A1'],
    run: extend,
    steps: [{ principal: R, operation: 'getTestAttempt', request: { id: A1 } }],
    hypothesis: [h('ok:present', 0, 0, 0)],
  },
  {
    id: 'getCase.present',
    seed: ['case.A'],
    run: extend,
    steps: [{ principal: R, operation: 'getCase', request: { id: CA } }],
    hypothesis: [h('ok:present', 0, 0, 0)],
  },
  // ---- registerTestAttempt ----
  {
    id: 'registerTestAttempt.success',
    seed: ['uut.A'],
    run: extend,
    steps: [
      { principal: E, operation: 'registerTestAttempt', request: { uutId: UA, stage: 'IST' } },
    ],
    hypothesis: [h('ok', 2, 1, 1)],
  },
  {
    id: 'registerTestAttempt.invalid_stage',
    seed: ['uut.A'],
    run: extend,
    steps: [
      { principal: E, operation: 'registerTestAttempt', request: { uutId: UA, stage: 'FCT' } },
    ],
    hypothesis: [h('investigation.invalid_test_stage', 0, 0, 0)],
  },
  {
    id: 'registerTestAttempt.uut_not_found',
    seed: [],
    run: extend,
    steps: [
      {
        principal: E,
        operation: 'registerTestAttempt',
        request: { uutId: ENTITY_IDS['missing.uut'], stage: 'IST' },
      },
    ],
    hypothesis: [h('investigation.uut_not_found', 0, 0, 0)],
  },
  {
    id: 'registerTestAttempt.permission_denied',
    seed: ['uut.A'],
    run: extend,
    steps: [
      { principal: R, operation: 'registerTestAttempt', request: { uutId: UA, stage: 'IST' } },
    ],
    hypothesis: [h('investigation.permission_denied', 0, 1, 0)],
  },
  {
    id: 'registerTestAttempt.duplicate_id',
    seed: ['uut.A'],
    run: collision,
    steps: [
      { principal: E, operation: 'registerTestAttempt', request: { uutId: UA, stage: 'IST' } },
      { principal: E, operation: 'registerTestAttempt', request: { uutId: UA, stage: 'IST' } },
    ],
    hypothesis: [h('ok', 2, 1, 1), h('investigation.attempt_already_exists', 2, 1, 0)],
  },
  // ---- openCase ----
  {
    id: 'openCase.success',
    seed: ['uut.A'],
    run: extend,
    steps: [{ principal: E, operation: 'openCase', request: { uut: uutRef } }],
    hypothesis: [h('ok', 2, 1, 1)],
  },
  {
    id: 'openCase.uut_not_found',
    seed: [],
    run: extend,
    steps: [
      {
        principal: E,
        operation: 'openCase',
        request: { uut: { entityType: 'UUT', id: ENTITY_IDS['missing.uut'] } },
      },
    ],
    hypothesis: [h('investigation.uut_not_found', 0, 0, 0)],
  },
  {
    id: 'openCase.permission_denied',
    seed: ['uut.A'],
    run: extend,
    steps: [{ principal: A, operation: 'openCase', request: { uut: uutRef } }],
    hypothesis: [h('investigation.permission_denied', 0, 1, 0)],
  },
  {
    id: 'openCase.duplicate_id',
    seed: ['uut.A'],
    run: collision,
    steps: [
      { principal: E, operation: 'openCase', request: { uut: uutRef } },
      { principal: E, operation: 'openCase', request: { uut: uutRef } },
    ],
    hypothesis: [h('ok', 2, 1, 1), h('investigation.case_already_exists', 2, 1, 0)],
  },
  // ---- linkAttempt ----
  {
    id: 'linkAttempt.new_link',
    seed: ['case.A', 'attempt.A1'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 1) }],
    hypothesis: [h('ok', 1, 1, 1)],
  },
  {
    id: 'linkAttempt.idempotent',
    seed: ['case.A.linked'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 3) }],
    hypothesis: [h('ok:created=false', 0, 1, 0)],
  },
  {
    id: 'linkAttempt.service_conflict',
    seed: ['case.A', 'attempt.A1'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 7) }],
    hypothesis: [h('investigation.concurrency_conflict', 0, 1, 0)],
  },
  {
    id: 'linkAttempt.invalid_role',
    seed: ['case.A', 'attempt.A1'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'ROOT_CAUSE', 1) }],
    hypothesis: [h('investigation.invalid_link_role', 0, 0, 0)],
  },
  {
    id: 'linkAttempt.invalid_expected_version',
    seed: ['case.A', 'attempt.A1'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 0) }],
    hypothesis: [h('investigation.invalid_expected_version', 0, 1, 0)],
  },
  {
    id: 'linkAttempt.case_not_found',
    seed: ['attempt.A1'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 1) }],
    hypothesis: [h('investigation.case_not_found', 0, 0, 0)],
  },
  {
    id: 'linkAttempt.attempt_not_found',
    seed: ['case.A'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 1) }],
    hypothesis: [h('investigation.attempt_not_found', 0, 0, 0)],
  },
  {
    id: 'linkAttempt.uut_mismatch',
    seed: ['case.A', 'attempt.B1'],
    run: extend,
    steps: [{ principal: E, operation: 'linkAttempt', request: link(B1, 'INITIAL_FAILURE', 1) }],
    hypothesis: [h('investigation.uut_mismatch', 0, 1, 0)],
  },
  {
    id: 'linkAttempt.version_exhausted',
    seed: ['case.A', 'attempt.A1'],
    caseVersion: 2147483647,
    run: extend,
    steps: [
      { principal: E, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 2147483647) },
    ],
    hypothesis: [h('investigation.version_exhausted', 0, 1, 0)],
  },
  {
    id: 'linkAttempt.permission_denied',
    seed: ['case.A', 'attempt.A1'],
    run: extend,
    steps: [{ principal: R, operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 1) }],
    hypothesis: [h('investigation.permission_denied', 0, 1, 0)],
  },
  {
    id: 'linkAttempt.unauthenticated',
    seed: ['case.A', 'attempt.A1'],
    run: extend,
    steps: [
      { principal: 'none', operation: 'linkAttempt', request: link(A1, 'INITIAL_FAILURE', 1) },
    ],
    hypothesis: [h('investigation.unauthenticated', 0, 1, 0)],
  },
];

interface StepObservation {
  readonly caseId: string;
  readonly step: number;
  readonly outcome: string;
  readonly consumption: Consumption;
  readonly audit: number;
}

interface DatabaseRecord {
  readonly name: string;
  readonly createdFor: string;
  dropped: boolean;
  dropError?: string;
}

const withDatabase = (url: string, database: string): string => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

function classify(operation: string, result: unknown): string {
  const r = result as {
    ok: boolean;
    value?: { created?: boolean } | undefined;
    error?: { code: string };
  };
  if (!r.ok) return r.error!.code;
  if (operation.startsWith('get')) return r.value === undefined ? 'ok:absent' : 'ok:present';
  if (operation === 'linkAttempt' && r.value?.created === false) return 'ok:created=false';
  return 'ok';
}

const databases: DatabaseRecord[] = [];
const observations: StepObservation[] = [];
const issuerReadsByCase = new Map<string, number>();
let detailsStorage: { sqlNull: boolean; jsonType: string | null; row: unknown } | undefined;

/** One disposable database per case: create, migrate, hand over, always drop. */
async function withDatabaseHandles<T>(
  label: string,
  work: (handles: { connection: DatabaseConnection; observer: DatabaseConnection }) => Promise<T>,
): Promise<T> {
  const target = await createIsolatedDatabase();
  const record: DatabaseRecord = { name: target.name, createdFor: label, dropped: false };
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

const count = async (observer: DatabaseConnection): Promise<number> =>
  Number(
    (await observer.pool.query('select count(*)::int as n from investigation.audit_record')).rows[0]
      .n,
  );

async function characterize(c: CharacterizationCase): Promise<void> {
  await withDatabaseHandles(c.id, async (handles) => {
    await seedEntities(handles.connection, c.seed, fixtures);
    if (c.caseVersion !== undefined) await setCaseVersion(handles.connection, CA, c.caseVersion);
    const run = createGoldenRun(handles, c.run ?? { defaults });
    run.mark();
    for (const [index, step] of c.steps.entries()) {
      const before = await count(handles.observer);
      const spec: ContextSpec = {
        principal: step.principal,
        correlation: step.correlation ?? 'valid',
        correlationId: correlationIdFor(index + 1),
      };
      const context = buildContext(run.issuer, spec);
      const result = await invokeOperation(
        run.service,
        context,
        step.operation,
        step.request as never,
      );
      observations.push({
        caseId: c.id,
        step: index + 1,
        outcome: classify(step.operation, result),
        consumption: run.mark(),
        audit: (await count(handles.observer)) - before,
      });
    }
    issuerReadsByCase.set(c.id, run.issuerClock.reads);
    if (c.id === 'registerUut.success') {
      const rows = (
        await handles.observer.pool.query(
          'select *, details is null as details_sql_null, jsonb_typeof(details) as details_json_type from investigation.audit_record',
        )
      ).rows;
      assert.equal(rows.length, 1);
      detailsStorage = {
        sqlNull: rows[0].details_sql_null as boolean,
        jsonType: rows[0].details_json_type as string | null,
        row: rows[0],
      };
    }
  });
}

describe('S0-09 WP-A G1: id and clock consumption characterization (real PostgreSQL)', () => {
  it('observes every path and reports each divergence from the source-reading hypothesis', async () => {
    const started = Date.now();
    for (const c of CASES) await characterize(c);
    const elapsedMs = Date.now() - started;

    // ---- evidence output (the Owner report reads these lines) ----
    const lines: string[] = [
      'G1 observed (ids / service clock / issuer clock / security events / audit rows):',
    ];
    for (const o of observations) {
      lines.push(
        `  ${o.caseId} step ${o.step}: outcome=${o.outcome} ids=${o.consumption.ids} clock=${o.consumption.clock} ` +
          `issuerClock=${o.consumption.issuerClock} security=${o.consumption.securityEvents} audit=${o.audit}`,
      );
    }
    lines.push(`G1 details storage (registerUut.success): ${JSON.stringify(detailsStorage)}`);
    lines.push(
      `G1 databases: ${databases.map((d) => `${d.name}(${d.createdFor}) dropped=${d.dropped}`).join(', ')}`,
    );
    lines.push(
      `G1 informational wall time for ${CASES.length} cases: ${elapsedMs} ms (not a G4 measurement)`,
    );
    console.log(lines.join('\n'));

    // ---- divergence from the hypothesis ----
    const divergences: string[] = [];
    for (const c of CASES) {
      c.hypothesis.forEach((expected, index) => {
        const o = observations.find((x) => x.caseId === c.id && x.step === index + 1);
        if (o === undefined) {
          divergences.push(`${c.id} step ${index + 1}: not observed`);
          return;
        }
        const actual = {
          outcome: o.outcome,
          ids: o.consumption.ids,
          clock: o.consumption.clock,
          audit: o.audit,
        };
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          divergences.push(
            `${c.id} step ${index + 1}: hypothesis ${JSON.stringify(expected)} but observed ${JSON.stringify(actual)}`,
          );
        }
      });
    }
    assert.deepEqual(
      divergences,
      [],
      `G1 divergence from the specification 7 hypothesis:\n${divergences.join('\n')}`,
    );

    // ---- audit details storage: the hypothesis is SQL NULL for uut_registered ----
    assert.deepEqual(
      { sqlNull: detailsStorage?.sqlNull, jsonType: detailsStorage?.jsonType },
      { sqlNull: true, jsonType: null },
      'G1: uut_registered details are not stored as SQL NULL',
    );
  });

  it('keeps the issuer clock separate from the service clock', async () => {
    const readsWithoutService = [...issuerReadsByCase.entries()];
    assert.ok(readsWithoutService.length > 0, 'the characterization ran first');
    // The issuer clock is read when a handle is issued and on every resolve: it is used in every case that
    // presents a handle, yet no service clock reading in the observations above is attributable to it.
    assert.ok(
      readsWithoutService.some(([, reads]) => reads > 0),
      'the issuer clock is actually used',
    );
    const reads = await withDatabaseHandles('issuer-isolation', async (handles) => {
      const run = createGoldenRun(handles, { defaults, clock: { exhaustion: 'extend' } });
      const context = buildContext(run.issuer, {
        principal: 'fixture-engineer',
        correlation: 'valid',
        correlationId: correlationIdFor(1),
      });
      await invokeOperation(run.service, context, 'getUut', {
        id: ENTITY_IDS['missing.uut'],
      } as never);
      return { issuer: run.issuerClock.reads, service: run.clock.reads, values: run.clock.values };
    });
    assert.ok(reads.issuer >= 2, 'issuing a handle and resolving it both read the issuer clock');
    assert.equal(reads.service, 0, 'a successful read consumes no service clock reading');
    assert.deepEqual(reads.values, []);
  });

  it('a strict script refuses a reading beyond the script', async () => {
    await withDatabaseHandles('strict-exhaustion', async (handles) => {
      const run = createGoldenRun(handles, {
        defaults,
        clock: { script: [], exhaustion: 'throw' },
      });
      const context = buildContext(run.issuer, {
        principal: 'fixture-engineer',
        correlation: 'valid',
        correlationId: correlationIdFor(1),
      });
      await assert.rejects(
        invokeOperation(run.service, context, 'registerUut', {}),
        /scripted clock sequence is exhausted/,
      );
    });
  });

  it('seeds the exact S0-08 entity states and leaves no audit row', async () => {
    await withDatabaseHandles('seed-fidelity', async (handles) => {
      await seedEntities(handles.connection, ['case.A.linked'], fixtures);
      const read = async (text: string) => (await handles.observer.pool.query(text)).rows;
      const [uut] = await read(
        'select id, serial_number, hostname, created_at from investigation.uut',
      );
      assert.equal(uut.id, fixtures['uut.A'].id);
      assert.equal((uut.created_at as Date).toISOString(), fixtures['uut.A'].createdAt);
      const [kase] = await read(
        'select id, version, opened_at from investigation.investigation_case',
      );
      assert.equal(kase.version, 3);
      assert.equal((kase.opened_at as Date).toISOString(), fixtures['case.A.linked'].openedAt);
      const links = await read(
        'select attempt_id, role, linked_at from investigation.case_test_attempt_link order by linked_at',
      );
      assert.deepEqual(
        links.map((l) => [l.attempt_id, l.role, (l.linked_at as Date).toISOString()]),
        fixtures['case.A.linked'].links.map((l) => [l.attemptId, l.role, l.linkedAt]),
      );
      assert.equal(await count(handles.observer), 0, 'SQL seeding writes no audit row');
    });
  });

  it('every database this run created is gone', async () => {
    assert.ok(databases.length > 0);
    const failed = databases.filter((d) => !d.dropped);
    assert.deepEqual(
      failed.map((d) => [d.name, d.dropError]),
      [],
      'a drop failed: report these identifiers',
    );
    const probe = await createIsolatedDatabase();
    const probeRecord: DatabaseRecord = {
      name: probe.name,
      createdFor: 'cleanup-probe',
      dropped: false,
    };
    // The names to look for are fixed before the probe is recorded: the probe database exists while it looks.
    const names = databases.map((d) => d.name);
    databases.push(probeRecord);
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
      probeRecord.dropped = true;
    }
  });
});
