import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool, type PoolClient, type QueryConfig } from 'pg';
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
 * Every checkout of a test pool hands out an idempotent `release`. A forced release by a timed-out teardown and the release of
 * the checkout's own owner can therefore never race: the first one wins and the later one is a no-op. This matters because the
 * pool cannot tell who owns a checkout: `pool.query()` and Drizzle release the client themselves when their query settles, a
 * Drizzle transaction releases it in a `finally`, and a manual `pool.connect()` is released (or leaked) by its caller. The driver
 * throws on a second release, which in the first cases would be an uncaught exception and a query that never settles.
 *
 * Only the public `connect()` and the public `release` of a checked-out client are used. `pool.query()` checks its client out
 * through `this.connect(callback)` and releases it through `client.release`, so both go through this wrapper.
 */
class TestPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(
    callback: (
      error: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: Error | boolean) => void,
    ) => void,
  ): void;
  override connect(
    callback?: (
      error: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: Error | boolean) => void,
    ) => void,
  ): Promise<PoolClient> | void {
    if (callback === undefined) return super.connect().then(releaseOnlyOnce);
    super.connect((error, client, done) => {
      if (client !== undefined) releaseOnlyOnce(client);
      callback(
        error,
        client,
        client === undefined ? done : (client.release.bind(client) as typeof done),
      );
    });
  }
}

function releaseOnlyOnce(client: PoolClient): PoolClient {
  const release = client.release.bind(client);
  let released = false;
  client.release = (error?: Error | boolean): void => {
    if (released) return;
    released = true;
    release(error);
  };
  return client;
}

/**
 * A finite bound on acquiring a connection for the test pool. The pool itself cuts off a client whose startup handshake never
 * completes (it destroys the socket and removes the client), so a stalled PostgreSQL cannot keep a test process alive: this is
 * the documented `connectionTimeoutMillis` pool option. It is generous (a healthy local connection takes milliseconds) because
 * a test that exceeds it fails; it is finite so that a stalled server cannot hang a test process. Only this helper's pool gets
 * it; `createDatabase` is not changed.
 */
export const TEST_POOL_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * The pool of an isolated test database. Same shape as `createDatabase` (a `pg` pool, a Drizzle handle, `close()`), built here
 * so that it can have a connection timeout and so that its clients can be tracked through the pool's documented events. The
 * target must be a disposable local database, as everywhere in this file.
 */
export function createTestConnection(
  url: string,
  options: { readonly connectionTimeoutMillis?: number } = {},
): DatabaseConnection {
  assertDisposableLocalTarget(url, 'open a test connection');
  const pool = new TestPool({
    connectionString: url,
    max: 20,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? TEST_POOL_CONNECTION_TIMEOUT_MS,
  });
  trackPoolClients(pool);
  return { pool, db: drizzle(pool), close: () => pool.end() };
}

/**
 * What a timed-out teardown may release: the clients of this helper's own pool, tracked through the pool's documented
 * `connect`, `acquire`, `release` and `remove` events. A client that is checked out is held by a caller, so `pool.end()` waits
 * for it; releasing it with `release(true)` is the driver's way to remove and end it. A pool that was not created here has no
 * tracking and is never touched.
 */
interface PoolTracking {
  readonly connected: Set<PoolClient>;
  readonly checkedOut: Set<PoolClient>;
  stop(): void;
}
const poolTracking = new WeakMap<Pool, PoolTracking>();

function trackPoolClients(pool: Pool): void {
  const connected = new Set<PoolClient>();
  const checkedOut = new Set<PoolClient>();
  const onConnect = (client: PoolClient): void => {
    connected.add(client);
  };
  const onAcquire = (client: PoolClient): void => {
    checkedOut.add(client);
  };
  const onRelease = (_error: Error | undefined, client: PoolClient): void => {
    checkedOut.delete(client);
  };
  const onRemove = (client: PoolClient): void => {
    connected.delete(client);
    checkedOut.delete(client);
  };
  pool.on('connect', onConnect);
  pool.on('acquire', onAcquire);
  pool.on('release', onRelease);
  pool.on('remove', onRemove);
  poolTracking.set(pool, {
    connected,
    checkedOut,
    stop: () => {
      pool.off('connect', onConnect);
      pool.off('acquire', onAcquire);
      pool.off('release', onRelease);
      pool.off('remove', onRemove);
    },
  });
}

interface PoolCleanup {
  readonly released: number;
  readonly destroyed: number;
  readonly settled: boolean;
}

/**
 * Called only after the normal close deadline has expired, with the still pending close of the helper's own pool. Releases every
 * client that is checked out (`release(true)`: the driver removes and ends it, which lets `pool.end()` complete), then waits,
 * bounded by `cleanupMs`, for the close to settle. If it does not, the sockets of the remaining tracked clients are destroyed
 * and the close is awaited once more. Whether the close finally settled is part of the result and of the reported error; a
 * pending close is never reported as cleaned up. It never touches the maintenance connection, another pool or database.
 */
async function releasePoolClients(
  pool: Pool,
  closing: Promise<'closed' | 'failed'>,
  cleanupMs: number,
  record: (error: unknown) => void,
): Promise<PoolCleanup | undefined> {
  const tracking = poolTracking.get(pool);
  if (tracking === undefined) return undefined;
  let released = 0;
  for (const client of [...tracking.checkedOut]) {
    try {
      client.release(true);
      released += 1;
    } catch (error) {
      record(error);
    }
  }
  let settled = !(await settleWithin(closing, cleanupMs)).timedOut;
  let destroyed = 0;
  if (!settled) {
    const remaining = [...tracking.connected];
    for (const client of remaining) client.on('error', record);
    try {
      await Promise.all(remaining.map((client) => destroySocketAndWait(client, cleanupMs)));
      destroyed = remaining.length;
    } finally {
      for (const client of remaining) client.off('error', record);
    }
    settled = !(await settleWithin(closing, cleanupMs)).timedOut;
  }
  return { released, destroyed, settled };
}

const describeCleanup = (pool: Pool, cleanup: PoolCleanup | undefined): string => {
  if (cleanup === undefined)
    return 'the pool was not created by this helper, so nothing was released.';
  const done =
    `${cleanup.released} checked-out client(s) were released` +
    (cleanup.destroyed > 0 ? ` and ${cleanup.destroyed} socket(s) had to be destroyed` : '');
  return cleanup.settled
    ? `${done}, and the pool then closed.`
    : `${done}, but the pool close is still pending (${pool.totalCount} client(s) in the pool, ended=${pool.ended}); ` +
        'only the pool connection timeout can still end it.';
};

/**
 * The time budget of a teardown. `sessionWaitMs` is ONE monotonic deadline that covers closing the test pool, opening the
 * maintenance connection, every `pg_stat_activity` query and the pauses between them. `dropMs` bounds the final DROP
 * DATABASE, which only runs once no session is left. `cleanupMs` bounds ending the maintenance connection.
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
 * Drops a disposable database safely. `pool.end()` resolves before the server has ended the backends, so a force drop right
 * after it can terminate a backend that is still alive and surface SQLSTATE 57P01 as an uncaught pool error after the suite has
 * finished. This teardown instead closes the pool, waits (bounded) until the server shows no client session of exactly this
 * database, and only then drops it WITHOUT force.
 *
 * Fail closed: when a session outlives the deadline, or any maintenance operation stalls or fails, the database is NOT dropped
 * and is left in place, and the failure is thrown. Every failure (closing the pool, an unexpected pool or maintenance error, a
 * refusal, the drop, ending the maintenance connection) is recorded and reported; none is swallowed.
 *
 * Bounded operations: pool close (remaining time), connection (`connectionTimeoutMillis`), each query (`query_timeout` of the
 * remaining time, plus a server-side `statement_timeout`), the drop (`dropMs`) and ending the maintenance connection
 * (`cleanupMs`, then its socket is destroyed). It never ends a session, never reads query text and never looks at another
 * database.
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

  // The recording listener stands in for the missing pool `error` handler while the teardown runs, so a late server error
  // becomes a reported failure of this call instead of an uncaught exception after the test has ended.
  connection.pool.on('error', record);
  let maintenance: Client | undefined;
  let connectFailed = false;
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
        // The close is still pending (a client is checked out, busy or still connecting). The timeout is a failure in every
        // case. The clients of this helper's pool are then released, and whether the pool really closed is part of the error.
        const cleanup = await releasePoolClients(
          connection.pool,
          closing,
          budget.cleanupMs,
          record,
        );
        record(
          new Error(
            `The test pool of ${name} did not finish closing within ${budget.sessionWaitMs} ms; ` +
              describeCleanup(connection.pool, cleanup),
          ),
        );
      }
    } catch (error) {
      record(error);
    }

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
    poolTracking.get(connection.pool)?.stop();
    poolTracking.delete(connection.pool);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(
      failures,
      `Teardown of ${name} failed: ${failures.map((f) => f.message).join(' | ')}`,
    );
  }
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

/** Destroys the client's socket and waits (bounded) for it to close, so that the resulting driver events are observed. */
async function destroySocketAndWait(client: Client, ms: number): Promise<void> {
  const stream = client.connection.stream;
  if (stream.destroyed) {
    await pause(0);
    return;
  }
  const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()));
  stream.destroy();
  await settleWithin(closed, ms);
  await pause(0); // let the driver's own 'end' handling run before the listeners are removed
}

/** Destroys the socket of a maintenance client that cannot be ended gracefully. */
function destroySocket(client: Client): void {
  client.connection.stream.destroy();
}

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));
