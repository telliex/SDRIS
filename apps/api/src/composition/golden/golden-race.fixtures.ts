import type { DatabaseConnection } from '@sdris/database';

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
}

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

async function pollWaiting(observer: DatabaseConnection): Promise<WaitingSession[]> {
  const rows = (
    await observer.pool.query(
      `select application_name, state, wait_event_type, wait_event, left(query, 60) as query
         from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    )
  ).rows as Record<string, unknown>[];
  return rows.map((row) => ({
    applicationName: String(row['application_name'] ?? ''),
    state: (row['state'] as string | null) ?? null,
    waitEventType: (row['wait_event_type'] as string | null) ?? null,
    waitEvent: (row['wait_event'] as string | null) ?? null,
    query: String(row['query'] ?? ''),
  }));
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
  let terminatedBackends = 0;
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
      waiting = await pollWaiting(handles.observer);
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
      // Only after a timeout: end every other session of this disposable database so nothing stays blocked.
      const ended = await handles.observer.pool.query(
        `select count(pg_terminate_backend(pid))::int as n
           from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid()`,
      );
      terminatedBackends = Number(ended.rows[0]?.n ?? 0);
      settled = await Promise.race([
        pending,
        delay(timeouts.resultMs).then((): PromiseSettledResult<T>[] => []),
      ]);
    }
  }
  const empty: PromiseSettledResult<T> = { status: 'rejected', reason: new Error('no result') };
  return {
    barrier,
    settled: [settled[0] ?? empty, settled[1] ?? empty],
    holderTransactionEnded,
    holderReleased,
    timedOut,
    terminatedBackends,
  };
}
