import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { applyScripts, createDatabase, type DatabaseConnection } from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import { ENTITY_IDS, buildEntityFixtures } from '@sdris/testing';
import { recordPoolErrors, runLinkRace, type RecordedPool } from './golden-race.fixtures';
import { seedEntities } from './golden-seed.fixtures';

/**
 * S0-09 WP-G3-F1 (Codex finding 4764693244): the RESULTS-TIMEOUT path of the LA-12 race helper, executed on real
 * PostgreSQL. The timeout is made deterministic by test-local means only: two test-local writers lock the case row like
 * the real writers (so the identified barrier is reached), and then the writer that obtains the row waits for a
 * transaction-level advisory lock that a separate test-local "blocker" session holds until the race has returned. The
 * other writer waits behind it on the row. Neither can finish, so the bounded results wait expires every time, and the
 * helper must end exactly the two writer backends, record the expected pool errors instead of ending the process, keep
 * the timeout as the failure, and leave everything cleanable. No production code, service or expectation is involved.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');
const WRITERS = ['golden-timeout-a', 'golden-timeout-b'] as const;
const ADVISORY_KEY = 909_001;
const CASE_ID = ENTITY_IDS['case.A'];

const withApplicationName = (url: string, name: string): string => {
  const u = new URL(url);
  u.searchParams.set('application_name', name);
  return u.toString();
};
const withDatabase = (url: string, database: string): string => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};
const pgCode = (reason: unknown): string | undefined =>
  (reason as { code?: unknown } | null)?.code as string | undefined;

/** A test-local writer that behaves like a repository transaction: lock the row, then roll back on any failure. */
const writer = (connection: DatabaseConnection) => async (): Promise<string> => {
  const client = await connection.pool.connect();
  let failure: Error | undefined;
  try {
    await client.query('begin');
    await client.query('select id from investigation.investigation_case where id = $1 for update', [
      CASE_ID,
    ]);
    await client.query('select pg_advisory_xact_lock($1)', [ADVISORY_KEY]);
    await client.query('commit');
    return 'finished';
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
    // Like a real transaction, try to roll back on the (now terminated) connection.
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release(failure);
  }
};

describe('S0-09 WP-G3-F1 LA-12 race helper: the results-timeout path (real PostgreSQL)', () => {
  it(
    'a deterministic results timeout is a reported failure that ends only the writers, crashes nothing and cleans up',
    { timeout: 60_000 },
    async () => {
      const recorded: Record<string, RecordedPool> = {};
      let bystander: IsolatedDatabase | undefined;
      let target: IsolatedDatabase | undefined;
      let bystanderSession: RecordedPool | undefined;
      const closed = new Set<RecordedPool>();
      const closeAll = async (): Promise<void> => {
        for (const pool of Object.values(recorded)) {
          if (closed.has(pool)) continue;
          closed.add(pool);
          await pool.close();
        }
      };
      try {
        // A separate database with its own open session: it must be untouched by everything below.
        bystander = await createIsolatedDatabase();
        bystanderSession = recordPoolErrors(createDatabase(bystander.url, { max: 1 }));
        const bystanderPid = (
          await bystanderSession.connection.pool.query('select pg_backend_pid() as pid')
        ).rows[0]?.pid as number;

        target = await createIsolatedDatabase();
        await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
        await seedEntities(target.connection, ['case.A'], buildEntityFixtures());
        const seedErrors: string[] = [];
        const onSeedError = (error: Error): void => void seedErrors.push(error.message);
        target.connection.pool.on('error', onSeedError);

        recorded['observer'] = recordPoolErrors(createDatabase(target.url, { max: 2 }));
        recorded['holder'] = recordPoolErrors(createDatabase(target.url, { max: 1 }));
        recorded['blocker'] = recordPoolErrors(createDatabase(target.url, { max: 1 }));
        recorded['writerA'] = recordPoolErrors(
          createDatabase(withApplicationName(target.url, WRITERS[0]), { max: 2 }),
        );
        recorded['writerB'] = recordPoolErrors(
          createDatabase(withApplicationName(target.url, WRITERS[1]), { max: 2 }),
        );
        const observer = recorded['observer'].connection;

        // The blocker holds the advisory lock the writers will need, so neither writer can finish.
        const blockerClient = await recorded['blocker'].connection.pool.connect();
        let blockerPid: number;
        try {
          await blockerClient.query('select pg_advisory_lock($1)', [ADVISORY_KEY]);
          blockerPid = (await blockerClient.query('select pg_backend_pid() as pid')).rows[0]
            ?.pid as number;

          const started = Date.now();
          const race = await runLinkRace(
            { observer, holder: recorded['holder'].connection, writerNames: WRITERS },
            CASE_ID,
            [writer(recorded['writerA'].connection), writer(recorded['writerB'].connection)],
            { barrierMs: 10_000, resultMs: 1_000 },
          );
          const elapsed = Date.now() - started;

          // 1. the identified barrier was reached: a waiting session of EACH writer
          assert.equal(race.barrier.reached, true, 'the barrier was reached');
          assert.deepEqual(race.barrier.waiting.map((w) => w.applicationName).sort(), [...WRITERS]);
          // 2. and 3. the results wait expired, and that is the reported failure
          assert.equal(race.timedOut, 'results');
          assert.ok(elapsed >= 1_000 && elapsed < 20_000, `bounded: ${elapsed} ms`);
          // 6. the timeout diagnostic is kept; ending the writers did not fail
          assert.equal(race.cleanupError, undefined);
          // 4. exactly the two writer backends were terminated, and nothing else
          assert.deepEqual(race.terminated.map((t) => t.applicationName).sort(), [...WRITERS]);
          assert.equal(race.terminatedBackends, 2);
          assert.ok(race.terminated.every((t) => t.state !== 'idle'));
          assert.ok(!race.terminated.some((t) => t.pid === blockerPid || t.pid === bystanderPid));
          // the terminated writers answered with the PostgreSQL admin-shutdown error, not a result
          assert.deepEqual(
            race.settled.map((s) => (s.status === 'rejected' ? pgCode(s.reason) : 'fulfilled')),
            ['57P01', '57P01'],
          );
          // 7. the holder transaction was ended and its client returned
          assert.equal(race.holderTransactionEnded, true);
          assert.equal(race.holderReleased, true);

          // nothing of the writers is left busy, and no transaction is left open
          const busy = (
            await observer.pool.query(
              `select count(*)::int as n from pg_stat_activity
                where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`,
            )
          ).rows[0]?.n as number;
          assert.equal(busy, 0, 'no busy session is left in the target database');
          // the sessions that were not writers survived: the blocker still holds its lock on the same backend
          assert.equal(
            (await blockerClient.query('select pg_backend_pid() as pid')).rows[0]?.pid,
            blockerPid,
          );
          await blockerClient.query('select pg_advisory_unlock($1)', [ADVISORY_KEY]);
        } finally {
          blockerClient.release();
        }

        // Let the terminated connections deliver their end-of-connection events while the recorders listen.
        await new Promise((resolve) => setTimeout(resolve, 200));
        await closeAll();
        target.connection.pool.removeListener('error', onSeedError);

        // 5. the expected pool errors were RECORDED on the writer pools (the process did not end), and only there
        const writerErrors = [...recorded['writerA'].errors, ...recorded['writerB'].errors];
        assert.ok(writerErrors.length > 0, 'the terminated writer clients raised error events');
        assert.ok(
          writerErrors.every((e) => /terminat/i.test(e)),
          `only termination errors: ${writerErrors.join(' | ')}`,
        );
        console.log(`timeout path: writer pool errors recorded: ${writerErrors.join(' | ')}`);
        for (const name of ['observer', 'holder', 'blocker'] as const) {
          assert.deepEqual(recorded[name]!.errors, [], `the ${name} pool saw no error`);
        }
        assert.deepEqual(seedErrors, [], 'the seeding pool saw no error');

        // 8. the disposable database is dropped
        const name = target.name;
        await target.drop();
        target = undefined;
        // 9. the separate database and its session are unaffected
        assert.equal(
          (await bystanderSession.connection.pool.query('select pg_backend_pid() as pid')).rows[0]
            ?.pid,
          bystanderPid,
          'the bystander session is the same backend',
        );
        assert.deepEqual(bystanderSession.errors, []);
        const admin = createDatabase(withDatabase(bystander.url, 'postgres'), { max: 1 });
        try {
          const present = (
            await admin.pool.query(
              'select datname from pg_database where datname = any($1::text[]) order by datname',
              [[name, bystander.name]],
            )
          ).rows.map((r) => r.datname as string);
          assert.deepEqual(present, [bystander.name], 'the target is gone, the bystander is not');
        } finally {
          await admin.close();
        }
      } finally {
        await closeAll().catch(() => undefined);
        await bystanderSession?.close().catch(() => undefined);
        await target?.drop();
        await bystander?.drop();
      }
    },
  );
});
