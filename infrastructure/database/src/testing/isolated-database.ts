import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { Client, type Pool, type QueryConfig } from 'pg';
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
  trackPoolClients(connection.pool);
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
 * The clients this helper's own pool has created, tracked through the driver's documented `connect` event. They are what a
 * timed-out teardown may terminate: a client that was checked out of the pool is held by a caller, so `pool.end()` waits for it
 * and nothing else would ever close its socket. A pool that was not created here has no tracked clients and is never touched.
 */
const ownedClients = new WeakMap<Pool, { clients: Set<Client>; stopTracking: () => void }>();

function trackPoolClients(pool: Pool): void {
  const clients = new Set<Client>();
  const onConnect = (client: Client): void => {
    clients.add(client);
  };
  pool.on('connect', onConnect);
  ownedClients.set(pool, { clients, stopTracking: () => pool.off('connect', onConnect) });
}

type CloseCleanup = { readonly clients: number; readonly failed: boolean };

/**
 * Called only after the normal close deadline has expired. Ends every client the helper's own pool created (a documented
 * `Client.end()`; with a query in flight the driver itself disconnects), bounded by `cleanupMs`, and destroys the socket of a
 * client that does not end in time. Errors of the ended clients are recorded, never ignored. It never touches the maintenance
 * connection, another pool or another database.
 */
async function terminateOwnedClients(
  clients: ReadonlySet<Client> | undefined,
  cleanupMs: number,
  record: (error: unknown) => void,
): Promise<CloseCleanup> {
  const owned = [...(clients ?? [])];
  if (owned.length === 0) return { clients: 0, failed: false };
  let failed = false;
  const reportClientError = (error: unknown): void => {
    failed = true;
    record(error);
  };
  for (const client of owned) client.on('error', reportClientError);
  try {
    const ending = await settleWithin(
      Promise.allSettled(owned.map((client) => client.end())),
      cleanupMs,
    );
    if (ending.timedOut) {
      failed = true;
      // Keep the error listeners attached until every socket has really closed: the driver reports a connection that is
      // destroyed before it was ended as an error event, after the destroy call has returned.
      await Promise.all(owned.map((client) => destroySocketAndWait(client, cleanupMs)));
      record(
        new Error(
          `${owned.length} client(s) of the test pool did not end within ${cleanupMs} ms; their sockets were destroyed.`,
        ),
      );
    } else {
      for (const result of ending.value) {
        if (result.status === 'rejected') reportClientError(result.reason);
      }
    }
  } finally {
    for (const client of owned) client.off('error', reportClientError);
  }
  return { clients: owned.length, failed };
}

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
      const closing = await settleWithin(connection.close(), remaining());
      if (closing.timedOut) {
        // The close is still pending (a client is checked out or busy). The timeout is a failure in every case; the
        // remaining clients of this helper's pool are then terminated, so that no socket keeps the process alive, and the
        // outcome of that cleanup is part of the error.
        const cleanup = await terminateOwnedClients(
          ownedClients.get(connection.pool)?.clients,
          budget.cleanupMs,
          record,
        );
        record(
          new Error(
            `The test pool of ${name} did not finish closing within ${budget.sessionWaitMs} ms; ` +
              (cleanup.clients === 0
                ? 'it had no tracked client to terminate.'
                : cleanup.failed
                  ? `terminating its ${cleanup.clients} remaining client(s) did not fully succeed.`
                  : `its ${cleanup.clients} remaining client(s) were terminated.`),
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
    ownedClients.get(connection.pool)?.stopTracking();
    ownedClients.delete(connection.pool);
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
  const stream = (client as unknown as { connection?: { stream?: net.Socket } }).connection?.stream;
  if (stream === undefined || stream.destroyed) {
    await pause(0);
    return;
  }
  const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()));
  stream.destroy();
  await settleWithin(closed, ms);
  await pause(0); // let the driver's own 'end' handling run before the listeners are removed
}

/** Destroys the socket of a maintenance client that cannot be ended gracefully (the supported `pg` way to unblock `end()`). */
function destroySocket(client: Client): void {
  (
    client as unknown as { connection?: { stream?: { destroy(): void } } }
  ).connection?.stream?.destroy();
}

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));
