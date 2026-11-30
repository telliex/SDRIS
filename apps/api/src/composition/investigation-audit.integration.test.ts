import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  applyScripts,
  createDatabase,
  loadScripts,
  type DatabaseConnection,
} from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import type { RequestContext } from '@sdris/investigation';
import type { CorrelationId, Result } from '@sdris/shared-kernel';
import { readTrustedEnvironment } from './identity';
import { syntheticPrincipalsFixture } from './identity/synthetic-principals.fixtures';
import { composeInvestigation, type ComposedInvestigation } from './investigation.composition';

/**
 * Mandatory audit through the apps/api composition root (S0-06 WP-05, specification 6.2 step 5 and 6.5 items 6 and 7),
 * against real PostgreSQL: the composition root supplies the audit `source`, exposes the startup boundary, refuses a
 * database without the audit shape and fails closed when the audit table is unavailable. State is inspected through a
 * separate connection.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../infrastructure/database/migrations');
const must = <T>(result: Result<T, unknown>): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

describe('audit activation through the apps/api composition root (real PostgreSQL)', () => {
  let target: IsolatedDatabase;
  let observer: DatabaseConnection;
  const compose = (connection: DatabaseConnection): ComposedInvestigation =>
    composeInvestigation(
      connection,
      readTrustedEnvironment({ SDRIS_ENV: 'test', NODE_ENV: 'test' }),
      {
        principals: syntheticPrincipalsFixture,
        securityEvents: () => undefined,
      },
    );
  const contextOf = (composed: ComposedInvestigation): RequestContext => {
    const issued = composed.issuer.issue('fixture-engineer');
    assert.equal(issued.status, 'issued');
    return {
      actor: (issued as { handle: RequestContext['actor'] }).handle,
      correlationId: randomUUID() as CorrelationId,
    };
  };
  const sql = async (text: string, values: unknown[] = []) =>
    (await observer.pool.query(text, values)).rows as Record<string, unknown>[];
  const totals = async () => ({
    uuts: (await sql('select count(*)::int as n from investigation.uut'))[0]!.n,
    audits: (await sql('select count(*)::int as n from investigation.audit_record'))[0]!.n,
  });

  before(async () => {
    target = await createIsolatedDatabase();
    await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
    observer = createDatabase(target.url, { max: 2 });
  });
  after(async () => {
    await observer.close();
    await target.drop();
  });

  it('the composition root fixes the audit source to api and writes the audit row with the issuer actor', async () => {
    const composed = compose(target.connection);
    await composed.assertStartupReady();
    const ctx = contextOf(composed);
    const uut = must(await composed.service.registerUut(ctx, { serialNumber: 'SN-API' }));
    const rows = await sql(
      'select source, actor_type, actor_kind, correlation_id, subject_id from investigation.audit_record where subject_id = $1',
      [uut.id],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.source, 'api');
    assert.equal(rows[0]!.actor_type, 'Actor');
    assert.equal(rows[0]!.correlation_id, ctx.correlationId);
  });

  it('item 7: with the audit table unavailable every mutation throws and writes nothing, and reads still work', async () => {
    const verified = compose(target.connection);
    await verified.assertStartupReady();
    const unverified = compose(target.connection);
    const ctx = contextOf(verified);
    const known = must(await verified.service.registerUut(ctx, {}));
    const before = await totals();
    await sql('alter table investigation.audit_record rename to audit_record_hidden');
    try {
      for (const composed of [verified, unverified]) {
        const c = contextOf(composed);
        await assert.rejects(composed.service.registerUut(c, { serialNumber: 'Z' }));
        await assert.rejects(
          composed.service.registerTestAttempt(c, { uutId: known.id, stage: 'IST' }),
        );
        await assert.rejects(
          composed.service.openCase(c, { uut: { entityType: 'UUT', id: known.id } }),
        );
        assert.equal(must(await composed.service.getUut(c, known.id))?.id, known.id);
      }
      await assert.rejects(unverified.assertStartupReady(), /audit schema is not ready/);
    } finally {
      await sql('alter table investigation.audit_record_hidden rename to audit_record');
    }
    assert.equal((await totals()).uuts, before.uuts);
  });

  it('item 6: a database without the audit shape is refused at startup and receives no write', async () => {
    const bare = await createIsolatedDatabase();
    const scripts = mkdtempSync(path.join(tmpdir(), 'sdris-wp05-bare-'));
    const bareObserver = createDatabase(bare.url, { max: 1 });
    try {
      for (const script of loadScripts(MIGRATIONS).slice(0, 2)) {
        copyFileSync(path.join(MIGRATIONS, script.fileName), path.join(scripts, script.fileName));
      }
      await applyScripts(bare.connection.pool, 'migration', scripts);
      const composed = compose(bare.connection);
      await assert.rejects(composed.assertStartupReady(), /audit schema is not ready/);
      await assert.rejects(
        composed.service.registerUut(contextOf(composed), {}),
        /audit schema is not ready/,
      );
      assert.equal(
        (await bareObserver.pool.query('select count(*)::int as n from investigation.uut')).rows[0]
          .n,
        0,
      );
    } finally {
      rmSync(scripts, { recursive: true, force: true });
      await bareObserver.close();
      await bare.drop();
    }
  });

  it('a missing trigger is refused at startup, and the refusal is not remembered once the schema is repaired', async () => {
    await sql('alter table investigation.audit_record disable trigger user');
    const composed = compose(target.connection);
    try {
      await assert.rejects(composed.assertStartupReady(), /audit schema is not ready/);
      await assert.rejects(
        composed.service.registerUut(contextOf(composed), {}),
        /audit schema is not ready/,
      );
    } finally {
      await sql('alter table investigation.audit_record enable trigger user');
    }
    await composed.assertStartupReady();
    must(await composed.service.registerUut(contextOf(composed), {}));
  });
});
