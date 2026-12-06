import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool, type QueryConfig } from 'pg';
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
  const connection = createTestConnection(url);
  return {
    url,
    name,
    connection,
    drop: () =>
      teardownIsolatedDatabase({
        name,
        url,
        maintenanceUrl: withDatabase(base, 'postgres'),
        connection,
      }),
  };
}

/**
 * A finite bound on acquiring a connection for the test pool: the documented `connectionTimeoutMillis` pool option. The pool
 * itself cuts off a client whose startup handshake never completes (it destroys that socket and removes the client), so a
 * stalled PostgreSQL cannot keep a test process alive through an unanswered connection attempt. It is generous (a healthy local
 * connection takes milliseconds) because a test that exceeds it fails. Only this helper's pool gets it; `createDatabase` is not
 * changed.
 */
export const TEST_POOL_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * The pool of an isolated test database: a plain `pg` pool with the same shape as `createDatabase` (pool, Drizzle handle,
 * `close()`) and a connection timeout. It does not intercept checkouts or releases: whoever checks a client out, or starts a
 * query, owns it. The target must be a disposable local database, as everywhere in this file.
 */
export function createTestConnection(
  url: string,
  options: { readonly connectionTimeoutMillis?: number } = {},
): DatabaseConnection {
  assertDisposableLocalTarget(url, 'open a test connection');
  const pool = new Pool({
    connectionString: url,
    max: 20,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? TEST_POOL_CONNECTION_TIMEOUT_MS,
  });
  return { pool, db: drizzle(pool), close: () => pool.end() };
}

/**
 * The time budget of a teardown. `sessionWaitMs` is ONE monotonic deadline that covers closing the test pool, opening the
 * maintenance connection, every `pg_stat_activity` query and the pauses between them. `dropMs` bounds the final DROP
 * DATABASE, which only runs once no session is left. `cleanupMs` bounds ending the helper's own maintenance connection.
 */
export interface TeardownBudget {
  readonly sessionWaitMs: number;
  readonly dropMs: number;
  readonly cleanupMs: number;
}

export const DEFAULT_TEARDOWN_BUDGET: TeardownBudget = {
  sessionWaitMs: 2_000,
  dropMs: 5_000,
  cleanupMs: 1_000,
};

const SESSION_POLL_MS = 10;
/** No connection attempt or session query is started with less than this left: it would time out before the server could answer. */
const MIN_POLL_BUDGET_MS = 50;

export interface TeardownTarget {
  readonly name: string;
  readonly url: string;
  /** The maintenance database of the same local server (host must be local; checked here). */
  readonly maintenanceUrl: string;
  readonly connection: DatabaseConnection;
}

interface RemainingSession {
  readonly pid: number;
  readonly application_name: string;
  readonly state: string;
}

type TimedQuery = QueryConfig & { query_timeout: number };

/**
 * Drops a disposable database safely, by an orderly shutdown.
 *
 * Ownership: the test case owns every client it checks out and every query or transaction it starts, and must finish or release
 * them before calling this. The fixture owns only its own maintenance connection and the database. The driver releases the
 * clients of `pool.query()` and Drizzle statements itself when they settle. This teardown never releases, ends or interrupts a
 * client or query that it does not own.
 *
 * Algorithm: close the pool (`pool.end()`) within one deadline. If the pool does not finish closing, a checkout or query is
 * still held by its owner: report the pool state and stop (no maintenance session, no drop). `pool.end()` resolves before the
 * server has ended the backends, so a closed pool is not enough either: through a bounded maintenance connection, wait until
 * the server shows no client session of exactly this database, and only then drop it WITHOUT force.
 *
 * Fail closed: when the pool stays open, a session outlives the deadline, or any maintenance operation stalls or fails, the
 * database is NOT dropped and is left in place, and the failure is thrown. Every failure (closing the pool, an unexpected pool
 * or maintenance error, a refusal, the drop, ending the maintenance connection) is recorded and reported; none is swallowed.
 * A close timeout is never a successful teardown.
 *
 * Limits: a client or query that its owner never releases keeps the process alive; only the owner, the test runner or the CI
 * job can end that. After an incomplete close, a later error on the still-open pool is reported as a process warning.
 *
 * Bounded operations: pool close (remaining time), connection (`connectionTimeoutMillis`), each query (`query_timeout` of the
 * remaining time, plus a server-side `statement_timeout`), the drop (`dropMs`) and ending the maintenance connection
 * (`cleanupMs`, then its own socket is destroyed). It never reads query text and never looks at another database.
 */
export async function teardownIsolatedDatabase(
  target: TeardownTarget,
  budget: TeardownBudget = DEFAULT_TEARDOWN_BUDGET,
): Promise<void> {
  const { name, url, maintenanceUrl, connection } = target;
  assertDisposableLocalTarget(url, 'drop a test database');
  // The same guard on the maintenance host (the database name is only a stand-in that satisfies the allow-list).
  assertDisposableLocalTarget(
    withDatabase(maintenanceUrl, name),
    'connect the teardown maintenance session',
  );

  const failures: Error[] = [];
  const record = (error: unknown): void => {
    failures.push(toError(error));
  };
  const deadline = performance.now() + budget.sessionWaitMs;
  const remaining = (): number => deadline - performance.now();

  // The recording listener stands in for the missing pool `error` handler while the teardown runs, so a server error
  // becomes a reported failure of this call instead of an uncaught exception.
  connection.pool.on('error', record);
  let maintenance: Client | undefined;
  let connectFailed = false;
  let incomplete = false;
  // Every early `return` below ends the work only; the failures it recorded are thrown after the cleanup.
  const work = async (): Promise<void> => {
    try {
      const closing: Promise<'closed' | 'failed'> = connection.close().then(
        () => 'closed',
        (error: unknown) => {
          record(error);
          return 'failed';
        },
      );
      const closed = await settleWithin(closing, remaining());
      if (closed.timedOut) {
        // The pool cannot finish closing because a checkout or a query is still held by its owner. Nothing is forced: the
        // pool state is reported and the database is left in place.
        const pool = connection.pool;
        incomplete = true;
        record(
          new Error(
            `The test pool of ${name} did not finish closing within ${budget.sessionWaitMs} ms: ` +
              `${pool.totalCount} client(s) in the pool, ${pool.idleCount} idle, ${pool.waitingCount} waiting. ` +
              'A client or query is still held by its owner; nothing was forced, and the pool is still open. ' +
              'The database was left in place.',
          ),
        );
      }
    } catch (error) {
      record(error);
    }

    if (incomplete) return; // the failure is recorded; nothing more is attempted

    if (remaining() < MIN_POLL_BUDGET_MS) {
      record(
        new Error(
          `Refusing to drop ${name}: the ${budget.sessionWaitMs} ms session-wait budget was used up before the session check. ` +
            'The database was left in place.',
        ),
      );
      return;
    }

    maintenance = new Client({
      connectionString: maintenanceUrl,
      application_name: 'sdris-isolated-teardown',
      connectionTimeoutMillis: Math.max(1, Math.ceil(remaining())),
      statement_timeout: budget.sessionWaitMs + budget.dropMs,
    });
    maintenance.on('error', record);
    try {
      await maintenance.connect();
    } catch (error) {
      connectFailed = true;
      record(error);
      return;
    }

    let sessions: RemainingSession[] | undefined;
    let checkFailed = false;
    try {
      for (;;) {
        const left = remaining();
        if (left < MIN_POLL_BUDGET_MS) break;
        const poll: TimedQuery = {
          text: `select pid, coalesce(application_name, '') as application_name, coalesce(state, 'unknown') as state
                   from pg_stat_activity
                  where datname = $1 and backend_type = 'client backend'
                  order by pid`,
          values: [name],
          query_timeout: Math.ceil(left),
        };
        sessions = (await maintenance.query<RemainingSession>(poll)).rows;
        if (sessions.length === 0) break;
        await pause(Math.min(SESSION_POLL_MS, Math.max(0, remaining())));
      }
    } catch (error) {
      checkFailed = true;
      record(error);
    }

    if (checkFailed) return; // the failure is recorded; nothing is dropped
    if (sessions === undefined) {
      record(
        new Error(
          `Refusing to drop ${name}: the session check did not complete within ${budget.sessionWaitMs} ms. ` +
            'The database was left in place.',
        ),
      );
      return;
    }
    if (sessions.length > 0) {
      record(
        new Error(
          `Refusing to drop ${name}: ${sessions.length} session(s) still connected after ${budget.sessionWaitMs} ms ` +
            `(${sessions.map((s) => `pid ${s.pid} application "${s.application_name}" state ${s.state}`).join('; ')}). ` +
            'The database was left in place.',
        ),
      );
      return;
    }

    try {
      const drop: TimedQuery = {
        text: `drop database if exists "${name}"`,
        query_timeout: budget.dropMs,
      };
      await maintenance.query(drop);
    } catch (error) {
      record(error);
    }
  };
  try {
    await work();
  } catch (error) {
    record(error);
  } finally {
    if (maintenance !== undefined) {
      if (connectFailed) {
        destroySocket(maintenance); // never connected: there is nothing to end gracefully
      } else {
        try {
          const ended = await settleWithin(maintenance.end(), budget.cleanupMs);
          if (ended.timedOut) {
            destroySocket(maintenance);
            record(
              new Error(
                `The maintenance connection did not close within ${budget.cleanupMs} ms; its socket was destroyed.`,
              ),
            );
          }
        } catch (error) {
          record(error);
        }
      }
    }
    connection.pool.off('error', record);
    if (incomplete) reportLateErrors(connection.pool, name);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(
      failures,
      `Teardown of ${name} failed: ${failures.map((f) => f.message).join(' | ')}`,
    );
  }
}

const lateErrorReporters = new WeakSet<Pool>();

/**
 * After an incomplete close the pool is still open and the teardown has returned, so a later server error on a client that its
 * owner still holds would be an uncaught exception, possibly in an unrelated test. This listener reports such an error as a
 * process warning (with the database name) instead, once per pool. It does not close or release anything and does not make the
 * failed teardown succeed; an error raised after the teardown returned cannot fail the test that already ended.
 */
function reportLateErrors(pool: Pool, name: string): void {
  if (lateErrorReporters.has(pool)) return;
  lateErrorReporters.add(pool);
  pool.on('error', (error: Error) => {
    process.emitWarning(`Pool error after an incomplete teardown of ${name}: ${error.message}`, {
      type: 'SdrisIsolatedDatabaseWarning',
      detail: error.stack,
    });
  });
}

type Settled<T> = { readonly timedOut: false; readonly value: T } | { readonly timedOut: true };

/** Resolves with the promise's value, or `timedOut` after `ms`. The timer is always cleared; a late rejection stays handled. */
async function settleWithin<T>(promise: Promise<T>, ms: number): Promise<Settled<T>> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Settled<T>>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), Math.max(0, ms));
  });
  try {
    return await Promise.race([
      promise.then((value): Settled<T> => ({ timedOut: false, value })),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Destroys the socket of a maintenance client that cannot be ended gracefully. */
function destroySocket(client: Client): void {
  client.connection.stream.destroy();
}

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));
