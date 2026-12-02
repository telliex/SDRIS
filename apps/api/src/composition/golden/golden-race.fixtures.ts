import type { EventEmitter } from 'node:events';
import type { DatabaseConnection } from '@sdris/database';

/** What the recorder needs of a pooled client: its error event (no new dependency). */
type PoolClient = Pick<EventEmitter, 'on' | 'removeListener'>;

/**
 * S0-09 WP-E1: the real PostgreSQL contention mechanism for LA-12. One connection holds `SELECT ... FOR UPDATE` on
 * the case row; two writers (each its own Investigation module instance, started by the caller) then read the case,
 * decide on version 1, and block on the version update; the helper polls `pg_stat_activity` until BOTH are waiting
 * on a lock, and only then releases the row lock. Contention is observed, never assumed from a sleep or an order of
 * calls. Every wait is bounded, a failure releases the lock, and the helper receives existing handles: it creates
 * no database and imports no test-only entrypoint. It is test-only and is never imported by production code.
 */

/** The handles the entry test file passes in: an observer for `pg_stat_activity`, and a connection that holds the lock. */
export interface RaceHandles {
  /** Reads `pg_stat_activity` and is never one of the blocked sessions. */
  readonly observer: DatabaseConnection;
  /** A third connection (a pool of one) whose only job is to hold the row lock. */
  readonly holder: DatabaseConnection;
  /**
   * The PostgreSQL `application_name` of each writer's own connection pool. When given, the barrier is reached only
   * when a session with EACH of these names is waiting on a lock, so no unrelated waiting session can satisfy it.
   * When absent, the barrier counts waiting sessions (the WP-E1 behavior).
   */
  readonly writerNames?: readonly [string, string];
}

export interface RaceTimeouts {
  /** Longest wait for every writer to be blocked on the lock. */
  readonly barrierMs: number;
  /** Longest wait for both writers to answer after the lock is released. */
  readonly resultMs: number;
  /** Delay between two barrier polls. */
  readonly pollMs?: number;
}

export interface WaitingSession {
  /** The `application_name` of the session: the writer's identity when the writers set one. */
  readonly applicationName: string;
  readonly state: string | null;
  readonly waitEventType: string | null;
  readonly waitEvent: string | null;
  /** The start of the blocked statement (no parameter values). */
  readonly query: string;
}

export interface BarrierEvidence {
  readonly reached: boolean;
  readonly polls: number;
  readonly elapsedMs: number;
  /** Sessions waiting on a lock in the last poll (the sessions of the writers, when reached). */
  readonly waiting: readonly WaitingSession[];
}

export interface RaceRun<T> {
  readonly barrier: BarrierEvidence;
  /** The settled outcome of each writer, in the order they were given. */
  readonly settled: readonly [PromiseSettledResult<T>, PromiseSettledResult<T>];
  /** True when the lock-holding transaction was ended by this helper (rolled back) before returning. */
  readonly holderTransactionEnded: boolean;
  /** True when the holder client was returned to its pool. */
  readonly holderReleased: boolean;
  /** Set when a bounded wait expired; the race is then a failure to report, never a result. */
  readonly timedOut: 'barrier' | 'results' | undefined;
  /** Backends of this database that the helper terminated after a timeout (empty on success). */
  readonly terminatedBackends: number;
  /** The writer backends terminated after a results timeout, as identified (empty on success). */
  readonly terminated: readonly TerminatedBackend[];
  /**
   * Set when ending the writers after a timeout itself failed. The timeout stays in `timedOut`, so the original reason
   * is never replaced by the cleanup failure.
   */
  readonly cleanupError: string | undefined;
}

export interface TerminatedBackend {
  readonly pid: number;
  readonly applicationName: string;
  /** The session state when it was selected for termination (never `idle`). */
  readonly state: string;
}

/**
 * The only sessions a results timeout may end: sessions of THIS database (`current_database()`), other than the
 * observer's own, that are still busy (not `idle`), and that are writer sessions, identified by the backend id seen
 * waiting at the barrier or by a writer `application_name` within this database. The observer, the seeding connection,
 * the holder (released before this point) and any idle session are never selected, and no other database is reachable.
 */
export const WRITER_TERMINATION_SQL = `select pid, application_name, state, pg_terminate_backend(pid) as terminated
   from pg_stat_activity
  where datname = current_database()
    and pid <> pg_backend_pid()
    and state is not null and state <> 'idle'
    and (pid = any($1::int[]) or application_name = any($2::text[]))`;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Rejects with a clear message when `promise` does not settle in time; the timer never outlives the promise. */
export async function awaitWithin<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, expiry]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The barrier is reached only when at least `writers` sessions are blocked: one is not enough. */
export const barrierReached = (blocked: number, writers: number): boolean =>
  Number.isInteger(blocked) && blocked >= writers;

/**
 * The identified barrier: a waiting session of EVERY named writer. Two unrelated waiting sessions, one writer and one
 * stranger, or the same writer twice do not satisfy it.
 */
export const writersBlocked = (
  waiting: readonly { readonly applicationName: string }[],
  writerNames: readonly string[],
): boolean =>
  new Set(writerNames).size === writerNames.length &&
  writerNames.length > 0 &&
  writerNames.every((name) => waiting.some((session) => session.applicationName === name));

async function pollWaiting(
  observer: DatabaseConnection,
): Promise<{ sessions: WaitingSession[]; pids: number[] }> {
  const rows = (
    await observer.pool.query(
      `select pid, application_name, state, wait_event_type, wait_event, left(query, 60) as query
         from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    )
  ).rows as Record<string, unknown>[];
  return {
    sessions: rows.map((row) => ({
      applicationName: String(row['application_name'] ?? ''),
      state: (row['state'] as string | null) ?? null,
      waitEventType: (row['wait_event_type'] as string | null) ?? null,
      waitEvent: (row['wait_event'] as string | null) ?? null,
      query: String(row['query'] ?? ''),
    })),
    pids: rows.map((row) => Number(row['pid'])),
  };
}

/**
 * The backend ids of the writers among the sessions seen waiting at the barrier: with writer names, only the sessions
 * carrying one of them; without (the WP-E1 characterization), every waiting session of this database that was seen.
 */
export function writerPids(
  waiting: readonly { readonly applicationName: string; readonly pid: number }[],
  writerNames: readonly string[] | undefined,
): number[] {
  return waiting
    .filter((s) => writerNames === undefined || writerNames.includes(s.applicationName))
    .map((s) => s.pid)
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/**
 * A disposable writer pool whose error events are RECORDED for its whole life. A backend ended by a timeout makes its
 * client emit `error` (checked out: on the client; idle: re-emitted by the pool); without a listener that is an
 * unhandled `error` event that ends the process. The listeners are added when the pool is wrapped and removed only after
 * the pool has closed (every client ended), so no error can arrive without one. Nothing is swallowed: every error is in
 * `errors`, and a race with any is not a pass.
 */
export interface RecordedPool {
  readonly connection: DatabaseConnection;
  readonly errors: readonly string[];
  close(): Promise<void>;
}

export function recordPoolErrors(connection: DatabaseConnection): RecordedPool {
  const errors: string[] = [];
  const clients = new Set<PoolClient>();
  const record = (error: unknown): void => {
    errors.push(error instanceof Error ? error.message : String(error));
  };
  const onConnect = (client: PoolClient): void => {
    clients.add(client);
    client.on('error', record);
  };
  connection.pool.on('connect', onConnect);
  connection.pool.on('error', record);
  return {
    connection,
    errors,
    async close() {
      await connection.close();
      // Only now, with every client ended, can no further error arrive: the listeners are removed.
      connection.pool.removeListener('connect', onConnect);
      connection.pool.removeListener('error', record);
      for (const client of clients) client.removeListener('error', record);
    },
  };
}

/**
 * Runs the two writers against a held row lock. `start` functions are called after the lock is held, so both
 * writers contend for it. The lock is released only after both are observed waiting. Always ends the holder's
 * transaction and returns the holder client, whatever happens.
 */
export async function runLinkRace<T>(
  handles: RaceHandles,
  caseId: string,
  writers: readonly [() => Promise<T>, () => Promise<T>],
  timeouts: RaceTimeouts,
): Promise<RaceRun<T>> {
  const client = await handles.holder.pool.connect();
  let inTransaction = false;
  let holderReleased = false;
  let holderTransactionEnded = false;
  let timedOut: RaceRun<T>['timedOut'];
  let terminated: TerminatedBackend[] = [];
  let cleanupError: string | undefined;
  let barrierWriterPids: number[] = [];
  let pending: Promise<PromiseSettledResult<T>[]> | undefined;
  let barrier: BarrierEvidence = { reached: false, polls: 0, elapsedMs: 0, waiting: [] };
  const isReached = (waiting: readonly WaitingSession[]): boolean =>
    handles.writerNames === undefined
      ? barrierReached(waiting.length, writers.length)
      : writersBlocked(waiting, handles.writerNames);
  try {
    await client.query('begin');
    inTransaction = true;
    await client.query('select id from investigation.investigation_case where id = $1 for update', [
      caseId,
    ]);

    // Both writers start only now, so both find the row locked.
    pending = Promise.allSettled([writers[0](), writers[1]()]);

    const started = Date.now();
    let polls = 0;
    let waiting: WaitingSession[] = [];
    while (Date.now() - started < timeouts.barrierMs) {
      polls += 1;
      const poll = await pollWaiting(handles.observer);
      waiting = poll.sessions;
      barrierWriterPids = writerPids(
        poll.sessions.map((session, i) => ({ ...session, pid: poll.pids[i] ?? 0 })),
        handles.writerNames,
      );
      if (isReached(waiting)) break;
      await delay(timeouts.pollMs ?? 10);
    }
    const reached = isReached(waiting);
    barrier = { reached, polls, elapsedMs: Date.now() - started, waiting };
    if (!reached) timedOut = 'barrier';
  } finally {
    // The lock is always released: after the barrier on success, immediately on any failure.
    if (inTransaction) {
      try {
        await client.query('rollback');
        holderTransactionEnded = true;
      } catch {
        holderTransactionEnded = false;
      }
    }
    try {
      client.release();
      holderReleased = true;
    } catch {
      holderReleased = false;
    }
  }

  let settled: PromiseSettledResult<T>[] = [];
  if (pending !== undefined) {
    try {
      settled = await awaitWithin(pending, timeouts.resultMs, 'the writers');
    } catch {
      timedOut ??= 'results';
      // Only after a timeout, and only the writers' busy sessions of this database (WRITER_TERMINATION_SQL), so that
      // nothing stays blocked. A failure here is recorded next to the timeout, never instead of it.
      try {
        const ended = await handles.observer.pool.query(WRITER_TERMINATION_SQL, [
          barrierWriterPids,
          [...(handles.writerNames ?? [])],
        ]);
        terminated = (ended.rows as Record<string, unknown>[])
          .filter((row) => row['terminated'] === true)
          .map((row) => ({
            pid: Number(row['pid']),
            applicationName: String(row['application_name'] ?? ''),
            state: String(row['state'] ?? ''),
          }));
      } catch (error) {
        cleanupError = error instanceof Error ? error.message : String(error);
      }
      settled = await awaitWithin(pending, timeouts.resultMs, 'the terminated writers').catch(
        (): PromiseSettledResult<T>[] => [],
      );
    }
  }
  const empty: PromiseSettledResult<T> = { status: 'rejected', reason: new Error('no result') };
  return {
    barrier,
    settled: [settled[0] ?? empty, settled[1] ?? empty],
    holderTransactionEnded,
    holderReleased,
    timedOut,
    terminatedBackends: terminated.length,
    terminated,
    cleanupError,
  };
}
