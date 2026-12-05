import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { createDatabase } from '../connection';
import { assertDisposableLocalTarget } from '../safety';
import {
  createIsolatedDatabase,
  createTestConnection,
  teardownIsolatedDatabase,
  type IsolatedDatabase,
  type TeardownBudget,
} from './isolated-database';

/**
 * The teardown of an isolated database is an ORDERLY shutdown with explicit ownership. The test case owns every client it
 * checks out and every query or transaction it starts; the fixture owns only its own maintenance connection and the database.
 * The teardown closes the pool, waits (bounded) until the server shows no session of exactly that database, and drops it
 * without force; if the pool cannot finish closing, or a session remains, or a maintenance step stalls, it reports the state and
 * leaves the database. It never releases, ends or interrupts a client or query that it does not own, so a leak is a failure that
 * the test (and, for the process, the outer test-stage supervisor) has to deal with. Only real, local, disposable PostgreSQL is
 * used; a stalled server is simulated by a loopback socket server (no Docker, no signals, no privileges). Every database a test
 * creates is removed by an explicit, guarded cleanup.
 */

const maintenanceUrlOf = (url: string): string => {
  const u = new URL(url);
  u.pathname = '/postgres';
  return u.toString();
};

const urlOfDatabase = (anyUrl: string, name: string): string => {
  const u = new URL(anyUrl);
  u.pathname = `/${name}`;
  return u.toString();
};

const existsNamed = async (anyUrl: string, name: string): Promise<boolean> => {
  const admin = createDatabase(maintenanceUrlOf(anyUrl), { max: 1 });
  try {
    const { rows } = await admin.pool.query('select 1 from pg_database where datname = $1', [name]);
    return rows.length === 1;
  } finally {
    await admin.close();
  }
};

/** Test cleanup only: the one place that force-drops, for a database the helper has just (correctly) refused to drop. */
const cleanUpNamed = async (anyUrl: string, name: string): Promise<void> => {
  assertDisposableLocalTarget(urlOfDatabase(anyUrl, name), 'clean up a test database');
  const admin = createDatabase(maintenanceUrlOf(anyUrl), { max: 1 });
  try {
    await admin.pool.query(`drop database if exists "${name}" with (force)`);
  } finally {
    await admin.close();
  }
};

const exists = (target: IsolatedDatabase): Promise<boolean> => existsNamed(target.url, target.name);
const cleanUp = (target: IsolatedDatabase): Promise<void> => cleanUpNamed(target.url, target.name);

interface FakeServer {
  readonly url: string;
  /** True once every socket the server accepted has been closed (the client side destroyed its connection). */
  allClosed(timeoutMs: number): Promise<boolean>;
  readonly accepted: () => number;
  close(): Promise<void>;
}

/**
 * A loopback server that behaves like a stalled PostgreSQL. `silent` accepts the connection and never answers (the connect
 * stalls). `startup` completes the startup handshake (AuthenticationOk, ReadyForQuery) and then ignores every query.
 */
const startFakeServer = async (
  mode: 'silent' | 'startup',
  handshakeDelayMs = 0,
): Promise<FakeServer> => {
  const sockets = new Set<net.Socket>();
  let accepted = 0;
  const server = net.createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on('error', () => undefined); // a destroyed client socket is expected here
    socket.resume(); // drain input, so that the client closing its socket is noticed
    socket.on('close', () => sockets.delete(socket));
    if (mode === 'startup') {
      socket.once('data', () => {
        const authOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]); // 'R', length 8, 0
        const ready = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]); // 'Z', length 5, 'I'
        setTimeout(() => {
          if (!socket.destroyed) socket.write(Buffer.concat([authOk, ready]));
        }, handshakeDelayMs);
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `postgresql://sdris_local:unused@127.0.0.1:${port}/postgres`,
    accepted: () => accepted,
    async allClosed(timeoutMs) {
      const until = Date.now() + timeoutMs;
      while (sockets.size > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
      return sockets.size === 0;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

/** Resolves with the promise's value, or with `fallback` after `ms`; the timer is always cleared. */
const settleOrDefault = async <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** Waits until the server shows an active query in this database (so a test's long query is really in flight). */
const waitForActiveQuery = async (target: IsolatedDatabase): Promise<void> => {
  const observer = createDatabase(maintenanceUrlOf(target.url), { max: 1 });
  try {
    for (let i = 0; i < 300; i += 1) {
      const { rows } = await observer.pool.query(
        "select 1 from pg_stat_activity where datname = $1 and state = 'active' and query like '%pg_sleep%'",
        [target.name],
      );
      if (rows.length > 0) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail('the long query never started on the server');
  } finally {
    await observer.close();
  }
};

const outcomeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'resolved',
    (error: unknown) => {
      const e = error as Error & { cause?: Error };
      return `${e.message}${e.cause ? ` <- ${e.cause.message}` : ''}`.replace(/\s+/g, ' ');
    },
  );

/** Polls until the condition holds (bounded); a condition that never holds fails the test. */
const waitUntil = async (condition: () => boolean, what: string, ms = 5_000): Promise<void> => {
  const until = Date.now() + ms;
  while (!condition() && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
  assert.ok(condition(), `${what} (within ${ms} ms)`);
};

const teardown = (
  target: IsolatedDatabase,
  budget: TeardownBudget,
  connection = target.connection,
) =>
  teardownIsolatedDatabase(
    {
      name: target.name,
      url: target.url,
      maintenanceUrl: maintenanceUrlOf(target.url),
      connection,
    },
    budget,
  );

interface ChildResult {
  readonly output: string;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly watchdog: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly report: any;
  /** Every disposable database the child announced (also when the child was killed before it reported). */
  readonly names: string[];
  /** The child exited by itself (no kill, no watchdog) with the failure status the script sets. */
  expectNaturalFailureExit(): void;
}

/**
 * Runs `script` in a child process with the same TypeScript loader. A watchdog kills a child that has not exited within 20 s,
 * and that makes the test FAIL: a killed child is never treated as a clean exit.
 */
const runChild = async (probe: IsolatedDatabase, script: string): Promise<ChildResult> => {
  const args = process.execArgv.filter((a) => !a.startsWith('--test'));
  const run = spawn(process.execPath, [...args, '-e', script], {
    env: {
      ...process.env,
      HELPER_URL: pathToFileURL(path.join(__dirname, 'isolated-database.ts')).href,
      MAINTENANCE_URL: maintenanceUrlOf(probe.url),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  run.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  run.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  let watchdog = false;
  const timer = setTimeout(() => {
    watchdog = true;
    run.kill('SIGKILL');
  }, 20_000);
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
    run.once('exit', (c, sig) => resolve([c, sig])),
  );
  clearTimeout(timer);
  const names = output
    .split('\n')
    .filter((l) => l.startsWith('NAME '))
    .map((l) => l.slice(5).trim());
  const line = output.split('\n').find((l) => l.startsWith('REPORT '));
  const report = line === undefined ? undefined : JSON.parse(line.slice(7));
  return {
    output,
    code,
    signal,
    watchdog,
    report,
    names,
    expectNaturalFailureExit() {
      assert.equal(watchdog, false, `the child did not exit by itself within 20 s:\n${output}`);
      assert.equal(signal, null, `the child was not killed:\n${output}`);
      assert.equal(code, 1, `the child exited by itself with the failure status:\n${output}`);
      assert.ok(report, `the child reported:\n${output}`);
    },
  };
};

const SHORT: TeardownBudget = { sessionWaitMs: 400, dropMs: 1_000, cleanupMs: 300 };

describe('isolated database teardown against real PostgreSQL', () => {
  const created: IsolatedDatabase[] = [];
  const asyncErrors: string[] = [];
  const recordAsync = (error: unknown): void => {
    asyncErrors.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  };
  const newDatabase = async (): Promise<IsolatedDatabase> => {
    const target = await createIsolatedDatabase();
    created.push(target);
    return target;
  };
  const noLateErrors = (): void => assert.deepEqual(asyncErrors, [], 'no late asynchronous error');

  before(() => {
    process.on('uncaughtException', recordAsync);
    process.on('unhandledRejection', recordAsync);
  });
  after(async () => {
    process.off('uncaughtException', recordAsync);
    process.off('unhandledRejection', recordAsync);
    const leaked: string[] = [];
    for (const target of created) {
      if (await exists(target)) {
        leaked.push(target.name);
        await cleanUp(target);
      }
    }
    assert.deepEqual(leaked, [], 'every test database was dropped by its own test');
    noLateErrors();
  });

  describe('positive paths', () => {
    it('drops the database after concurrent work and leaves no listener behind', async () => {
      const target = await newDatabase();
      const listeners = target.connection.pool.listenerCount('error');
      await Promise.all(
        Array.from({ length: 12 }, (_, i) => target.connection.pool.query('select $1::int', [i])),
      );
      await target.drop();
      assert.equal(await exists(target), false);
      assert.equal(target.connection.pool.listenerCount('error'), listeners);
      noLateErrors();
    });

    it('waits for a session that ends late, then drops without a server termination or late error', async () => {
      const target = await newDatabase();
      const slow = new Client({ connectionString: target.url, application_name: 'late-ending' });
      await slow.connect();
      const ended = new Promise<void>((resolve) =>
        setTimeout(() => void slow.end().then(resolve, resolve), 200),
      );
      const started = Date.now();
      await target.drop();
      const waited = Date.now() - started;
      await ended;
      assert.ok(waited >= 150, `the teardown waited for the session (${waited} ms)`);
      assert.ok(waited < 2_000, `and stayed inside the bound (${waited} ms)`);
      assert.equal(await exists(target), false);
      await new Promise((r) => setTimeout(r, 200)); // give a late 57P01 time to surface
      noLateErrors();
    });
  });

  describe('fail-closed negative paths', () => {
    it('refuses to drop while a session outlives the deadline, reports it and does not terminate it', async () => {
      const target = await newDatabase();
      const held = new Client({ connectionString: target.url, application_name: 'held-session' });
      await held.connect();
      await held.query('select 1');
      const listeners = target.connection.pool.listenerCount('error');
      const started = Date.now();
      await assert.rejects(target.drop(), (error: Error) => {
        assert.match(
          error.message,
          /Refusing to drop sdris_test_[0-9a-f]+: 1 session\(s\) still connected after 2000 ms/,
        );
        assert.match(error.message, /application "held-session" state idle/);
        assert.match(error.message, /The database was left in place/);
        assert.doesNotMatch(error.message, /select 1|password/i);
        return true;
      });
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 1_900 && elapsed < 6_000, `bounded by the deadline (${elapsed} ms)`);
      assert.equal(await exists(target), true, 'the database was not dropped');
      assert.equal((await held.query('select 1 as x')).rows[0].x, 1, 'the session was not ended');
      assert.equal(target.connection.pool.listenerCount('error'), listeners);
      await held.end();
      await cleanUp(target);
      assert.equal(await exists(target), false);
      noLateErrors();
    });

    it('fails within the bound when the maintenance connection stalls, and leaves the database', async () => {
      const fake = await startFakeServer('silent');
      const target = await newDatabase();
      const listeners = target.connection.pool.listenerCount('error');
      try {
        const started = Date.now();
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: fake.url,
              connection: target.connection,
            },
            SHORT,
          ),
          /timeout expired/,
        );
        const elapsed = Date.now() - started;
        assert.ok(
          elapsed < SHORT.sessionWaitMs + SHORT.cleanupMs + 1_000,
          `bounded (${elapsed} ms)`,
        );
        assert.equal(fake.accepted(), 1);
        assert.equal(await fake.allClosed(1_000), true, 'the stalled connection was destroyed');
        assert.equal(await exists(target), true, 'the database was not dropped');
        assert.equal(target.connection.pool.listenerCount('error'), listeners);
      } finally {
        await fake.close();
        await cleanUp(target);
      }
      noLateErrors();
    });

    it('fails within the bound when a maintenance query stalls, and leaves the database', async () => {
      const fake = await startFakeServer('startup');
      const target = await newDatabase();
      const listeners = target.connection.pool.listenerCount('error');
      try {
        const started = Date.now();
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: fake.url,
              connection: target.connection,
            },
            SHORT,
          ),
          /Query read timeout/,
        );
        const elapsed = Date.now() - started;
        assert.ok(elapsed >= 300, `the query was given the remaining time (${elapsed} ms)`);
        assert.ok(
          elapsed < SHORT.sessionWaitMs + SHORT.cleanupMs + 1_000,
          `bounded (${elapsed} ms)`,
        );
        assert.equal(await fake.allClosed(1_000), true, 'the stalled connection was destroyed');
        assert.equal(await exists(target), true, 'the database was not dropped');
        assert.equal(target.connection.pool.listenerCount('error'), listeners);
        await new Promise((r) => setTimeout(r, 300)); // a late query result or error must not surface
      } finally {
        await fake.close();
        await cleanUp(target);
      }
      noLateErrors();
    });

    it(
      'refuses while a checkout is leaked, reports the pool state without claiming cleanup, and recovers when the owner releases',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const checkedOut = await target.connection.pool.connect(); // the test owns this checkout
        const started = Date.now();
        await assert.rejects(teardown(target, SHORT), (error: Error) => {
          assert.match(
            error.message,
            /did not finish closing within 400 ms: 1 client\(s\) in the pool, 0 idle, 0 waiting\. A client or query is still held by its owner; nothing was forced, and the pool is still open\. The database was left in place\./,
          );
          assert.doesNotMatch(
            error.message,
            /released|terminated|destroyed|cleaned/i,
            'no claim of cleanup',
          );
          assert.ok(
            !(error instanceof AggregateError),
            'one failure: nothing else was attempted after it',
          );
          assert.doesNotMatch(
            error.message,
            /session-wait budget|session\(s\) still connected/,
            'no maintenance session or drop attempt followed the incomplete close',
          );
          return true;
        });
        assert.ok(Date.now() - started < 2_000, 'bounded');
        const pool = target.connection.pool;
        assert.equal(
          pool.ended,
          false,
          'the real resource state is preserved: the pool is still open',
        );
        assert.equal(pool.totalCount, 1);
        assert.equal(
          await exists(target),
          true,
          'the database was neither dropped nor force-dropped',
        );
        checkedOut.release(); // the owner releases: the original close can now complete
        await waitUntil(() => pool.ended, 'the pool finishes closing after the owner released');
        assert.equal(pool.totalCount, 0);
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'leaves a long pool.query to its owner: the teardown refuses meanwhile, the query then settles by itself, and the pool closes',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const query = outcomeOf(target.connection.pool.query('select pg_sleep(1.5)'));
        await waitForActiveQuery(target);
        await assert.rejects(
          teardown(target, SHORT),
          /did not finish closing within 400 ms: 1 client\(s\) in the pool, 0 idle, 0 waiting\./,
        );
        const pool = target.connection.pool;
        assert.equal(pool.ended, false);
        assert.equal(await exists(target), true, 'not dropped');
        assert.equal(
          await settleOrDefault(query, 8_000, 'NEVER SETTLED'),
          'resolved',
          'the query was not interrupted',
        );
        await waitUntil(
          () => pool.ended,
          'the pool finishes closing once the driver released the query client',
        );
        assert.equal(pool.totalCount, 0);
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'leaves Drizzle statements and transactions to their owners: no double release, both settle, the pool closes',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const statement = outcomeOf(target.connection.db.execute(sql`select pg_sleep(1.2)`));
        const transaction = outcomeOf(
          target.connection.db.transaction(async (tx) => {
            await tx.execute(sql`select pg_sleep(1.2)`);
          }),
        );
        await waitForActiveQuery(target);
        await assert.rejects(
          teardown(target, SHORT),
          /did not finish closing within 400 ms: 2 client\(s\) in the pool/,
        );
        const pool = target.connection.pool;
        assert.equal(await exists(target), true, 'not dropped');
        for (const [name, promise] of [
          ['statement', statement],
          ['transaction', transaction],
        ] as const) {
          const outcome = await settleOrDefault(promise, 8_000, 'NEVER SETTLED');
          assert.equal(
            outcome,
            'resolved',
            `the Drizzle ${name} completed through its own release path`,
          );
        }
        await waitUntil(() => pool.ended, 'the pool finishes closing');
        assert.equal(pool.totalCount, 0);
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'reports a late successful startup handshake as an unfinished close, never as success, and the owner then closes it',
      { timeout: 40_000 },
      async () => {
        const fake = await startFakeServer('startup', 900); // the handshake completes 900 ms after the attempt
        const target = await newDatabase();
        const late = createTestConnection(urlOfDatabase(fake.url, 'sdris_test_late'), {
          connectionTimeoutMillis: 5_000,
        });
        try {
          const acquisition = late.pool.connect();
          for (let i = 0; i < 200 && fake.accepted() === 0; i += 1)
            await new Promise((r) => setTimeout(r, 10));
          assert.equal(fake.accepted(), 1, 'the connection attempt reached the slow server');
          await assert.rejects(
            teardown(target, SHORT, late),
            /did not finish closing within 400 ms: 1 client\(s\) in the pool/,
          );
          assert.equal(late.pool.ended, false, 'no false claim of a finished shutdown');
          const client = await settleOrDefault(acquisition, 5_000, undefined);
          assert.ok(client, 'the late handshake completed and the caller received the client');
          client.release(); // the caller owns it
          await waitUntil(
            () => late.pool.ended,
            'the pool finishes closing once its owner released the late client',
          );
          assert.equal(await fake.allClosed(2_000), true, 'the socket closed');
          assert.equal(await exists(target), true, 'the database was not dropped');
        } finally {
          await fake.close();
          await cleanUp(target);
        }
        noLateErrors();
      },
    );

    it(
      'bounds a stalled startup handshake: the pool cuts it off, the teardown reports it, and the pool then ends',
      { timeout: 40_000 },
      async () => {
        const fake = await startFakeServer('silent');
        const target = await newDatabase();
        const stalled = createTestConnection(urlOfDatabase(fake.url, 'sdris_test_stalled'), {
          connectionTimeoutMillis: 700,
        });
        try {
          const acquisition = stalled.pool.connect().then(
            () => 'connected',
            (error: Error) => error.message,
          );
          for (let i = 0; i < 200 && fake.accepted() === 0; i += 1)
            await new Promise((r) => setTimeout(r, 10));
          assert.equal(fake.accepted(), 1, 'the connection attempt reached the stalled server');
          await assert.rejects(
            teardown(target, SHORT, stalled),
            /did not finish closing within 400 ms: 1 client\(s\) in the pool/,
          );
          assert.match(
            await settleOrDefault(acquisition, 5_000, 'NEVER SETTLED'),
            /connection timeout/i,
            'the pool cut the stalled startup off',
          );
          await waitUntil(() => stalled.pool.ended, 'the pool finishes closing');
          assert.equal(await fake.allClosed(1_000), true, 'the stalled socket was closed');
          assert.equal(await exists(target), true, 'the database was not dropped');
        } finally {
          await fake.close();
          await cleanUp(target);
        }
        noLateErrors();
      },
    );

    it(
      'reports a later pool error after an incomplete close as a warning, once per pool, without releasing anything',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const checkedOut = await target.connection.pool.connect();
        const warnings: string[] = [];
        const onWarning = (warning: Error): void => {
          if (warning.name === 'SdrisIsolatedDatabaseWarning') warnings.push(warning.message);
        };
        process.on('warning', onWarning);
        try {
          await assert.rejects(teardown(target, SHORT), /did not finish closing/);
          const pool = target.connection.pool;
          assert.equal(pool.listenerCount('error'), 1, 'only the diagnostic listener remains');
          pool.emit('error', new Error('late server error one'));
          pool.emit('error', new Error('late server error two'));
          await new Promise((r) => setTimeout(r, 50));
          assert.equal(warnings.length, 2, 'every later error is reported, none is swallowed');
          assert.match(warnings[0]!, new RegExp(`${target.name}.*late server error one`));
          assert.equal(pool.listenerCount('error'), 1, 'no listener accumulates');
          assert.equal(pool.ended, false, 'the diagnostic listener releases nothing');
          assert.equal(pool.totalCount, 1);
        } finally {
          process.off('warning', onWarning);
          checkedOut.release();
          await waitUntil(() => target.connection.pool.ended, 'the pool finishes closing');
          await cleanUp(target);
        }
        noLateErrors();
      },
    );

    it(
      'lets the process exit by itself once the owners released their clients after a refused teardown',
      { timeout: 40_000 },
      async () => {
        const probe = await newDatabase(); // only to learn the local server URL; dropped normally below
        const child = await runChild(
          probe,
          `
          const { sql } = require('drizzle-orm');
          (async () => {
            const helper = await import(process.env.HELPER_URL);
            const uncaught = [];
            process.on('uncaughtException', (error) => uncaught.push('uncaught: ' + error.message));
            process.on('unhandledRejection', (error) => uncaught.push('unhandled: ' + String(error && error.message)));
            const target = await helper.createIsolatedDatabase();
            console.log('NAME ' + target.name);
            const outcome = (promise) => promise.then(() => 'resolved', (error) => String(error.message));
            const held = await target.connection.pool.connect(); // owned by this script
            const query = outcome(target.connection.pool.query('select pg_sleep(1)'));
            const statement = outcome(target.connection.db.execute(sql\`select pg_sleep(1)\`));
            await new Promise((resolve) => setTimeout(resolve, 300));
            let report;
            try {
              await helper.teardownIsolatedDatabase(
                { name: target.name, url: target.url, maintenanceUrl: process.env.MAINTENANCE_URL, connection: target.connection },
                { sessionWaitMs: 400, dropMs: 1000, cleanupMs: 800 },
              );
              report = { name: target.name, outcome: 'resolved' };
            } catch (error) {
              report = { name: target.name, outcome: 'rejected', message: String(error.message) };
              process.exitCode = 1;
            }
            held.release(); // the owner releases the manual checkout
            const results = { query: await query, statement: await statement };
            const until = Date.now() + 5000;
            while (!target.connection.pool.ended && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
            await new Promise((resolve) => setTimeout(resolve, 300)); // a late event would surface here
            console.log('REPORT ' + JSON.stringify({ ...report, ...results, uncaught, ended: target.connection.pool.ended, total: target.connection.pool.totalCount }));
          })();
        `,
        );
        try {
          child.expectNaturalFailureExit();
          assert.equal(child.report.outcome, 'rejected');
          assert.match(
            child.report.message,
            /did not finish closing within 400 ms: 3 client\(s\) in the pool/,
          );
          assert.equal(child.report.query, 'resolved');
          assert.equal(child.report.statement, 'resolved');
          assert.deepEqual(
            child.report.uncaught,
            [],
            'no uncaught exception and no unhandled rejection',
          );
          assert.equal(child.report.ended, true, 'pool.end() settled after the owners released');
          assert.equal(child.report.total, 0);
          assert.equal(
            await existsNamed(probe.url, child.report.name),
            true,
            'refused, not force-dropped',
          );
        } finally {
          for (const name of child.names) await cleanUpNamed(probe.url, name);
          await probe.drop();
        }
        noLateErrors();
      },
    );

    it(
      'lets the process exit by itself when a pool acquisition is stalled in startup',
      { timeout: 40_000 },
      async () => {
        const probe = await newDatabase();
        const child = await runChild(
          probe,
          `
          const net = require('node:net');
          (async () => {
            const helper = await import(process.env.HELPER_URL);
            const sockets = new Set();
            const server = net.createServer((socket) => {
              sockets.add(socket);
              socket.resume();
              socket.on('error', () => undefined);
              socket.on('close', () => sockets.delete(socket));
            });
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const port = server.address().port;
            const target = await helper.createIsolatedDatabase();
            console.log('NAME ' + target.name);
            const stalled = helper.createTestConnection(
              'postgresql://sdris_local:unused@127.0.0.1:' + port + '/sdris_test_stalled',
              { connectionTimeoutMillis: 600 },
            );
            const acquisition = stalled.pool.connect().then(() => 'connected', (error) => error.message);
            while (sockets.size === 0) await new Promise((resolve) => setTimeout(resolve, 10));
            let report;
            try {
              await helper.teardownIsolatedDatabase(
                { name: target.name, url: target.url, maintenanceUrl: process.env.MAINTENANCE_URL, connection: stalled },
                { sessionWaitMs: 400, dropMs: 1000, cleanupMs: 800 },
              );
              report = { name: target.name, outcome: 'resolved' };
            } catch (error) {
              report = { name: target.name, outcome: 'rejected', message: String(error.message) };
              process.exitCode = 1;
            }
            const acquired = await acquisition; // only the pool's own connection timeout can settle this
            server.close();
            for (const socket of sockets) socket.destroy(); // the fake server is this script's own resource
            await target.connection.close();
            console.log('REPORT ' + JSON.stringify({ ...report, acquired, ended: stalled.pool.ended }));
          })();
        `,
        );
        try {
          child.expectNaturalFailureExit();
          assert.equal(child.report.outcome, 'rejected');
          assert.match(child.report.message, /did not finish closing within 400 ms/);
          assert.match(child.report.acquired, /connection timeout/i);
          assert.equal(child.report.ended, true, 'the stalled pool finished closing');
          assert.equal(
            await existsNamed(probe.url, child.report.name),
            true,
            'refused, not force-dropped',
          );
        } finally {
          for (const name of child.names) await cleanUpNamed(probe.url, name);
          await probe.drop();
        }
        noLateErrors();
      },
    );
  });

  describe('error propagation', () => {
    it('reports an unexpected pool error and does not swallow it', async () => {
      const target = await newDatabase();
      const listeners = target.connection.pool.listenerCount('error');
      const injected = Object.assign(new Error('injected unexpected pool error'), {
        code: '57P01',
      });
      const dropping = target.drop();
      target.connection.pool.emit('error', injected); // the teardown's own listener is attached already
      await assert.rejects(dropping, (error: unknown) => error === injected);
      assert.equal(target.connection.pool.listenerCount('error'), listeners);
      assert.equal(await exists(target), false, 'no session was left, so the database was dropped');
      noLateErrors();
    });

    it('keeps every genuine error when more than one occurs', async () => {
      const target = await newDatabase();
      const first = new Error('first injected error');
      const second = new Error('second injected error');
      const dropping = target.drop();
      target.connection.pool.emit('error', first);
      target.connection.pool.emit('error', second);
      await assert.rejects(dropping, (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [first, second]);
        assert.match(error.message, /first injected error \| second injected error/);
        return true;
      });
      assert.equal(await exists(target), false);
      noLateErrors();
    });
  });
});
