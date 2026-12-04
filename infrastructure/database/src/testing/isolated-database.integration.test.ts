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
 * The teardown of an isolated database: closes the pool, waits (bounded) until the server shows no session of exactly that
 * database, and drops it without force; otherwise it refuses and leaves the database. Only real, local, disposable
 * PostgreSQL is used. A stalled maintenance connection or query is simulated by a loopback socket server that never answers
 * (no Docker, no signals, no privileges). Every database a test creates is removed by an explicit, guarded cleanup.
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
const startFakeServer = async (mode: 'silent' | 'startup'): Promise<FakeServer> => {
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
        socket.write(Buffer.concat([authOk, ready]));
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
      'releases the checked-out client of a pool that cannot finish closing, and the pool then closes',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const checkedOut = await target.connection.pool.connect(); // never released by this test
        const started = Date.now();
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          (error: Error) => {
            assert.match(
              error.message,
              /did not finish closing within 400 ms; 1 checked-out client\(s\) were released, and the pool then closed\./,
            );
            assert.match(error.message, /Refusing to drop/);
            return true;
          },
        );
        assert.ok(Date.now() - started < 2_000, 'bounded');
        const pool = target.connection.pool;
        assert.equal(pool.ended, true, 'the original pool.end() completed');
        assert.equal(pool.totalCount, 0, 'no client is left in the pool');
        assert.equal(await exists(target), true, 'the database was not dropped');
        await assert.rejects(
          checkedOut.query('select 1'),
          /not queryable|Connection terminated|ended|closed/i,
        );
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'settles a pool.query that outlives the close deadline: no double release, and the pool closes',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const query = outcomeOf(target.connection.pool.query('select pg_sleep(30)'));
        await waitForActiveQuery(target);
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          /did not finish closing within 400 ms; 1 checked-out client\(s\) were released, and the pool then closed\./,
        );
        const outcome = await settleOrDefault(query, 5_000, 'NEVER SETTLED');
        assert.match(outcome, /Connection terminated/, 'the interrupted query rejects, observably');
        assert.doesNotMatch(outcome, /already been released/);
        assert.equal(target.connection.pool.ended, true, 'the original pool.end() completed');
        assert.equal(target.connection.pool.totalCount, 0);
        assert.equal(await exists(target), true, 'the database was not dropped');
        await cleanUp(target); // force: also ends the server-side pg_sleep that outlives its client
        noLateErrors();
      },
    );

    it(
      'settles a Drizzle statement and a Drizzle transaction that outlive the close deadline',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const statement = outcomeOf(target.connection.db.execute(sql`select pg_sleep(30)`));
        const transaction = outcomeOf(
          target.connection.db.transaction(async (tx) => {
            await tx.execute(sql`select pg_sleep(30)`);
          }),
        );
        await waitForActiveQuery(target);
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          /did not finish closing within 400 ms; 2 checked-out client\(s\) were released, and the pool then closed\./,
        );
        for (const [name, promise] of [
          ['statement', statement],
          ['transaction', transaction],
        ] as const) {
          const outcome = await settleOrDefault(promise, 5_000, 'NEVER SETTLED');
          assert.notEqual(outcome, 'NEVER SETTLED', `the Drizzle ${name} settled`);
          assert.notEqual(outcome, 'resolved', `the Drizzle ${name} was interrupted`);
          assert.doesNotMatch(
            outcome,
            /already been released/,
            `no double release in the Drizzle ${name}`,
          );
        }
        assert.equal(target.connection.pool.ended, true, 'the original pool.end() completed');
        assert.equal(target.connection.pool.totalCount, 0);
        assert.equal(await exists(target), true, 'the database was not dropped');
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'lets an owner release a checkout after the teardown already released it, without an error',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const checkedOut = await target.connection.pool.connect();
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          /1 checked-out client\(s\) were released, and the pool then closed\./,
        );
        assert.doesNotThrow(() => checkedOut.release(), 'a late release by the owner is a no-op');
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'lets a callback-style owner call done() after the teardown already released the checkout',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const done = await new Promise<(release?: Error | boolean) => void>((resolve, reject) => {
          target.connection.pool.connect((error, _client, release) =>
            error ? reject(error) : resolve(release),
          );
        });
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          /1 checked-out client\(s\) were released, and the pool then closed\./,
        );
        assert.doesNotThrow(() => done(), 'a late done() by the owner is a no-op');
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'reports a client that cannot be released, destroys its socket and says the close is incomplete',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const checkedOut = await target.connection.pool.connect();
        const injected = new Error('injected release failure');
        (checkedOut as unknown as { release: () => void }).release = () => {
          throw injected;
        };
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          (error: unknown) => {
            assert.ok(error instanceof AggregateError, 'both failures are reported');
            assert.ok(error.errors.includes(injected), 'the release error is preserved');
            assert.match(
              error.message,
              /0 checked-out client\(s\) were released and 1 socket\(s\) had to be destroyed, but the pool close is still pending/,
            );
            return true;
          },
        );
        assert.equal(
          target.connection.pool.ended,
          false,
          'the incomplete shutdown is reported, not hidden',
        );
        assert.equal(await exists(target), true, 'the database was not dropped');
        await assert.rejects(
          checkedOut.query('select 1'),
          /not queryable|Connection terminated|ended|closed/i,
        );
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'destroys the socket of a client whose end never completes and says the close is incomplete',
      { timeout: 40_000 },
      async () => {
        const target = await newDatabase();
        const checkedOut = await target.connection.pool.connect();
        (checkedOut as unknown as { end: () => void }).end = () => undefined; // the pool's removal never finishes
        const started = Date.now();
        await assert.rejects(
          teardownIsolatedDatabase(
            {
              name: target.name,
              url: target.url,
              maintenanceUrl: maintenanceUrlOf(target.url),
              connection: target.connection,
            },
            SHORT,
          ),
          (error: Error) => {
            assert.match(
              error.message,
              /1 checked-out client\(s\) were released and 1 socket\(s\) had to be destroyed, but the pool close is still pending/,
            );
            return true;
          },
        );
        assert.ok(Date.now() - started < 2_500, 'bounded');
        assert.equal(await exists(target), true, 'the database was not dropped');
        await assert.rejects(
          checkedOut.query('select 1'),
          /not queryable|Connection terminated|ended|closed|destroyed/i,
        );
        await cleanUp(target);
        noLateErrors();
      },
    );

    it(
      'bounds a stalled startup handshake: the pool cuts it off, the socket closes and the pool then ends',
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
            teardownIsolatedDatabase(
              {
                name: target.name,
                url: target.url,
                maintenanceUrl: maintenanceUrlOf(target.url),
                connection: stalled,
              },
              { sessionWaitMs: 400, dropMs: 1_000, cleanupMs: 800 },
            ),
            /did not finish closing within 400 ms; 0 checked-out client\(s\) were released, and the pool then closed\./,
          );
          const acquired = await settleOrDefault(acquisition, 5_000, 'NEVER SETTLED');
          assert.match(acquired, /connection timeout/i, 'the pool cut the stalled startup off');
          assert.equal(stalled.pool.ended, true, 'the original pool.end() completed');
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
      'lets the process exit by itself after a close timeout, with no client released or exit forced',
      { timeout: 40_000 },
      async () => {
        const probe = await newDatabase(); // only to learn the local server URL; dropped normally below
        const child = await runChild(
          probe,
          `
        (async () => {
          const helper = await import(process.env.HELPER_URL);
          const target = await helper.createIsolatedDatabase();
          console.log('NAME ' + target.name);
          await target.connection.pool.connect(); // checked out, never released, never ended by this script
          let report;
          try {
            await helper.teardownIsolatedDatabase(
              { name: target.name, url: target.url, maintenanceUrl: process.env.MAINTENANCE_URL, connection: target.connection },
              { sessionWaitMs: 400, dropMs: 1000, cleanupMs: 500 },
            );
            report = { name: target.name, outcome: 'resolved' };
          } catch (error) {
            report = { name: target.name, outcome: 'rejected', message: String(error.message) };
            process.exitCode = 1;
          }
          console.log('REPORT ' + JSON.stringify({ ...report, ended: target.connection.pool.ended, total: target.connection.pool.totalCount }));
        })();
      `,
        );
        try {
          child.expectNaturalFailureExit();
          assert.equal(child.report.outcome, 'rejected');
          assert.match(
            child.report.message,
            /did not finish closing within 400 ms; 1 checked-out client\(s\) were released, and the pool then closed\./,
          );
          assert.equal(
            child.report.ended,
            true,
            'pool.end() settled; a pending close would be incomplete shutdown',
          );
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
      'lets the process exit by itself with a manual checkout, a pool.query and a Drizzle query all outstanding',
      { timeout: 40_000 },
      async () => {
        const probe = await newDatabase();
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
          const outcome = (promise) =>
            promise.then(() => 'resolved', (error) => String(error.message).replace(/\\s+/g, ' ') + (error.cause ? ' <- ' + error.cause.message : ''));
          await target.connection.pool.connect(); // manual checkout, never released
          const query = outcome(target.connection.pool.query('select pg_sleep(30)'));
          const statement = outcome(target.connection.db.execute(sql\`select pg_sleep(30)\`));
          await new Promise((resolve) => setTimeout(resolve, 400));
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
          const settle = (promise) => {
            let timer;
            return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve('NEVER SETTLED'), 5000); })]).finally(() => clearTimeout(timer));
          };
          const results = { query: await settle(query), statement: await settle(statement) };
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
            /did not finish closing within 400 ms; 3 checked-out client\(s\) were released, and the pool then closed\./,
          );
          assert.match(child.report.query, /Connection terminated/);
          assert.notEqual(child.report.statement, 'NEVER SETTLED');
          assert.notEqual(child.report.statement, 'resolved');
          assert.deepEqual(
            child.report.uncaught,
            [],
            'no uncaught exception and no unhandled rejection',
          );
          assert.equal(child.report.ended, true, 'pool.end() settled');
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
