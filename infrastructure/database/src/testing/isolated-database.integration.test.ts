import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { Client } from 'pg';
import { createDatabase } from '../connection';
import { assertDisposableLocalTarget } from '../safety';
import {
  createIsolatedDatabase,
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

    it('terminates the clients of a pool that cannot finish closing, without being given the client back', async () => {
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
            /did not finish closing within 400 ms; its 1 remaining client\(s\) were terminated/,
          );
          assert.match(error.message, /Refusing to drop/);
          return true;
        },
      );
      assert.ok(Date.now() - started < 2_000, 'bounded');
      assert.equal(await exists(target), true, 'the database was not dropped');
      await assert.rejects(checkedOut.query('select 1'), /Connection terminated|ended|closed/i);
      await cleanUp(target);
      noLateErrors();
    });

    it('reports the close timeout together with a failure to terminate a client', async () => {
      const target = await newDatabase();
      const checkedOut = await target.connection.pool.connect();
      const graceful = checkedOut.end.bind(checkedOut) as () => Promise<void>;
      const injected = new Error('injected client cleanup failure');
      (checkedOut as unknown as { end: () => Promise<void> }).end = () => Promise.reject(injected);
      try {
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
            assert.ok(error.errors.includes(injected), 'the cleanup error is preserved');
            assert.match(error.message, /did not finish closing within 400 ms/);
            assert.match(error.message, /did not fully succeed/);
            assert.match(error.message, /injected client cleanup failure/);
            return true;
          },
        );
        assert.equal(await exists(target), true, 'the database was not dropped');
      } finally {
        await graceful(); // the test's own cleanup, after every assertion
        await cleanUp(target);
      }
      noLateErrors();
    });

    it('destroys the socket of a client that does not end in time and reports it', async () => {
      const target = await newDatabase();
      const checkedOut = await target.connection.pool.connect();
      (checkedOut as unknown as { end: () => Promise<void> }).end = () =>
        new Promise(() => undefined);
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
        (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          assert.match(error.message, /did not end within 300 ms; their sockets were destroyed/);
          assert.match(error.message, /did not fully succeed/);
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
    });

    it('lets the process exit by itself after a close timeout, with no client released or exit forced', async () => {
      const probe = await newDatabase(); // only to learn the local server URL; dropped normally below
      const maintenanceUrl = maintenanceUrlOf(probe.url);
      const child = `
        (async () => {
          const helper = await import(process.env.HELPER_URL);
          const target = await helper.createIsolatedDatabase();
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
          console.log('REPORT ' + JSON.stringify(report));
        })();
      `;
      const args = process.execArgv.filter((a) => !a.startsWith('--test'));
      const run = spawn(process.execPath, [...args, '-e', child], {
        env: {
          ...process.env,
          HELPER_URL: pathToFileURL(path.join(__dirname, 'isolated-database.ts')).href,
          MAINTENANCE_URL: maintenanceUrl,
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
      const line = output.split('\n').find((l) => l.startsWith('REPORT '));
      const report = line === undefined ? undefined : JSON.parse(line.slice(7));
      try {
        assert.equal(watchdog, false, `the child did not exit by itself within 20 s:\n${output}`);
        assert.equal(signal, null, `the child was not killed:\n${output}`);
        assert.equal(code, 1, `the child exited by itself with the failure status:\n${output}`);
        assert.ok(report, `the child reported:\n${output}`);
        assert.equal(report.outcome, 'rejected');
        assert.match(
          report.message,
          /did not finish closing within 400 ms; its 1 remaining client\(s\) were terminated/,
        );
        assert.equal(
          await existsNamed(probe.url, report.name),
          true,
          'the database was refused, not force-dropped',
        );
      } finally {
        if (report?.name) await cleanUpNamed(probe.url, report.name);
        await probe.drop();
      }
      noLateErrors();
    });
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
