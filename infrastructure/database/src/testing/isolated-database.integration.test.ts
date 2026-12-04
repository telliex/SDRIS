import assert from 'node:assert/strict';
import net from 'node:net';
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

const exists = async (target: IsolatedDatabase): Promise<boolean> => {
  const admin = createDatabase(maintenanceUrlOf(target.url), { max: 1 });
  try {
    const { rows } = await admin.pool.query('select 1 from pg_database where datname = $1', [
      target.name,
    ]);
    return rows.length === 1;
  } finally {
    await admin.close();
  }
};

/** Test cleanup only: the one place that force-drops, for a database the helper has just (correctly) refused to drop. */
const cleanUp = async (target: IsolatedDatabase): Promise<void> => {
  assertDisposableLocalTarget(target.url, 'clean up a test database');
  const admin = createDatabase(maintenanceUrlOf(target.url), { max: 1 });
  try {
    await admin.pool.query(`drop database if exists "${target.name}" with (force)`);
  } finally {
    await admin.close();
  }
};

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

    it('fails within the bound when the test pool cannot finish closing, and leaves the database', async () => {
      const target = await newDatabase();
      const checkedOut = await target.connection.pool.connect(); // never released: pool.end() waits for it
      try {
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
            assert.match(error.message, /did not finish closing within 400 ms/);
            assert.match(error.message, /Refusing to drop/);
            return true;
          },
        );
        assert.ok(Date.now() - started < 2_000, 'bounded');
        assert.equal(await exists(target), true, 'the database was not dropped');
      } finally {
        checkedOut.release();
        await new Promise((r) => setTimeout(r, 100));
        await cleanUp(target);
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
