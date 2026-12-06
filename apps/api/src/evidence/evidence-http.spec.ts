import 'reflect-metadata';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { Logger, Module, type ExecutionContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { DatabaseConnection } from '@sdris/database';
import { ContentLengthGuard, MAX_REQUEST_BYTES } from './content-length.guard';
import { composeEvidence, type ComposedEvidence } from './evidence.composition';
import { EvidenceModule } from './evidence.module';

const fakeConnection = {
  db: {},
  pool: {},
  close: async () => undefined,
} as unknown as DatabaseConnection;
const LOCAL = 'postgresql://sdris_local:sdris_local@localhost:5432/sdris_local';

describe('composeEvidence refuses to run outside a local or test environment', () => {
  const refused = (env: Record<string, string | undefined>) =>
    assert.throws(() => composeEvidence(env, fakeConnection), /no authentication yet/);

  it('requires SDRIS_ENV exactly local or test', () => {
    refused({ DATABASE_URL: LOCAL });
    refused({ SDRIS_ENV: 'prod', DATABASE_URL: LOCAL });
    refused({ SDRIS_ENV: 'Local', DATABASE_URL: LOCAL });
    refused({ SDRIS_ENV: '', DATABASE_URL: LOCAL });
  });

  it('refuses NODE_ENV production in any spelling', () => {
    refused({ SDRIS_ENV: 'local', NODE_ENV: 'production', DATABASE_URL: LOCAL });
    refused({ SDRIS_ENV: 'local', NODE_ENV: ' Production ', DATABASE_URL: LOCAL });
  });

  it('refuses a non-local or non-development database without echoing the target', () => {
    for (const url of [
      'postgresql://u:secret-pw@db.example.com:5432/sdris_local',
      'postgresql://u:secret-pw@localhost:5432/production',
    ]) {
      try {
        composeEvidence({ SDRIS_ENV: 'local', DATABASE_URL: url }, fakeConnection);
        assert.fail('expected a refusal');
      } catch (error) {
        assert.match(String((error as Error).message), /no authentication yet/);
        assert.doesNotMatch(String((error as Error).message), /secret-pw|example\.com/);
      }
    }
  });

  it('accepts a local environment with a local database', () => {
    const composed = composeEvidence({ SDRIS_ENV: 'local', DATABASE_URL: LOCAL }, fakeConnection);
    assert.equal(typeof composed.imports.importText, 'function');
  });
});

describe('request limits and error hygiene', () => {
  it('the Content-Length guard refuses an oversized declared request and lets others through', () => {
    const guard = new ContentLengthGuard();
    const context = (length: string | undefined) =>
      ({
        switchToHttp: () => ({ getRequest: () => ({ headers: { 'content-length': length } }) }),
      }) as unknown as ExecutionContext;
    assert.throws(() => guard.canActivate(context(String(MAX_REQUEST_BYTES + 1))), /larger than/);
    assert.equal(guard.canActivate(context(String(MAX_REQUEST_BYTES))), true);
    assert.equal(guard.canActivate(context(undefined)), true);
  });

  it('an unexpected failure is a generic 500 that leaks neither its message nor the log text', async () => {
    const secret = 'password=hunter2 SELECT * FROM evidence.imported_log -- raw log line';
    const logged: string[] = [];
    const original = Logger.prototype.error;
    Logger.prototype.error = function (message: unknown) {
      logged.push(String(message));
    };
    const composed = {
      imports: {
        getBatch: async () => {
          throw Object.assign(new Error(secret), { code: '57P01' });
        },
      },
      close: async () => undefined,
    } as unknown as ComposedEvidence;
    class Root {}
    Module({ imports: [EvidenceModule.register(composed)] })(Root);
    const app = await NestFactory.create(Root, { logger: false });
    await app.listen(0, '127.0.0.1');
    try {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const response = await fetch(
        `http://127.0.0.1:${port}/imports/01930000-0000-7000-8000-000000000001`,
      );
      assert.equal(response.status, 500);
      const body = JSON.stringify(await response.json());
      assert.match(body, /INTERNAL_ERROR/);
      assert.doesNotMatch(body, /hunter2|SELECT|raw log line/);
      assert.ok(logged.length === 1 && !/hunter2|SELECT|raw log line/.test(logged[0] ?? ''));
    } finally {
      Logger.prototype.error = original;
      await app.close();
    }
  });
});
