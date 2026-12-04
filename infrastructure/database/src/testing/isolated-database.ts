import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Pool } from 'pg';
import { loadLocalEnvFile, resolveDatabaseUrl } from '../config';
import { createDatabase, type DatabaseConnection } from '../connection';
import { assertDisposableLocalTarget } from '../safety';

/**
 * Integration-test support: each caller gets its own freshly created database `sdris_test_<hex>`
 * on the local server, dropped afterwards. A developer's normal database (`sdris_local`) is never
 * touched. Every database created or dropped here passes `assertDisposableLocalTarget` first.
 */
export interface IsolatedDatabase {
  readonly url: string;
  readonly name: string;
  readonly connection: DatabaseConnection;
  drop(): Promise<void>;
}

const withDatabase = (url: string, database: string): string => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

export async function createIsolatedDatabase(): Promise<IsolatedDatabase> {
  loadLocalEnvFile(path.resolve(__dirname, '..', '..', '..', '..'));
  const base = resolveDatabaseUrl();
  const name = `sdris_test_${randomBytes(4).toString('hex')}`;
  const url = withDatabase(base, name);
  assertDisposableLocalTarget(url, 'create a test database');

  // Maintenance connection: same local server and credentials, database `postgres`.
  const admin = createDatabase(withDatabase(base, 'postgres'), { max: 1 });
  try {
    await admin.pool.query(`create database "${name}"`);
  } catch (error) {
    throw new Error(
      `Cannot create an isolated test database (${error instanceof Error ? error.message : error}). ` +
        'Is PostgreSQL running? Try: pnpm db:up',
    );
  } finally {
    await admin.close();
  }
  const connection = createDatabase(url, { max: 20 });
  return {
    url,
    name,
    connection,
    async drop() {
      assertDisposableLocalTarget(url, 'drop a test database');
      // Every failure of the teardown is recorded and reported together; none is swallowed. The recording listener also
      // replaces the missing pool `error` handler for the duration of the teardown, so a late server error (for example
      // SQLSTATE 57P01) becomes a reported failure of drop() instead of an uncaught exception after the test has ended.
      const failures: Error[] = [];
      const record = (error: unknown): void => {
        failures.push(toError(error));
      };
      connection.pool.on('error', record);
      const maintenance = createDatabase(withDatabase(base, 'postgres'), { max: 1 });
      maintenance.pool.on('error', record);
      try {
        try {
          // pool.end() resolves before the server has ended the backends, so closing the pool is not enough.
          await connection.close();
        } catch (error) {
          record(error);
        }
        const remaining = await waitForSessionsToEnd(maintenance.pool, name);
        if (remaining.length > 0) {
          // Fail closed: never force-drop a database that still has a live session.
          record(
            new Error(
              `Refusing to drop ${name}: ${remaining.length} session(s) still connected after ${SESSION_WAIT_MS} ms ` +
                `(${remaining.map((s) => `pid ${s.pid} application "${s.application_name}" state ${s.state}`).join('; ')}). ` +
                'The database was left in place.',
            ),
          );
        } else {
          await maintenance.pool.query(`drop database if exists "${name}"`);
        }
      } catch (error) {
        record(error);
      } finally {
        try {
          await maintenance.close();
        } catch (error) {
          record(error);
        }
        connection.pool.off('error', record);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(
          failures,
          `Teardown of ${name} failed: ${failures.map((f) => f.message).join(' | ')}`,
        );
      }
    },
  };
}

/** The longest wait for the server to end every client session of a disposable database before it is dropped. */
const SESSION_WAIT_MS = 2_000;
const SESSION_POLL_MS = 10;

interface RemainingSession {
  readonly pid: number;
  readonly application_name: string;
  readonly state: string;
}

/**
 * Polls `pg_stat_activity` for client sessions of exactly this database, through the maintenance pool, until none is left or
 * the bounded wait has elapsed. Returns the sessions that remain (empty when the database is free). It never ends a session
 * and never looks at another database; query text is not read, so nothing sensitive is reported.
 */
async function waitForSessionsToEnd(maintenance: Pool, name: string): Promise<RemainingSession[]> {
  const startedAt = Date.now();
  for (;;) {
    const { rows } = await maintenance.query<RemainingSession>(
      `select pid, coalesce(application_name, '') as application_name, coalesce(state, 'unknown') as state
         from pg_stat_activity
        where datname = $1 and backend_type = 'client backend'
        order by pid`,
      [name],
    );
    if (rows.length === 0 || Date.now() - startedAt >= SESSION_WAIT_MS) return rows;
    await new Promise((resolve) => setTimeout(resolve, SESSION_POLL_MS));
  }
}

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));
