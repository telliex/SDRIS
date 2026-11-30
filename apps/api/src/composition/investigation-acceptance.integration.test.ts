import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { applyScripts, createDatabase, type DatabaseConnection } from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import type { RequestContext } from '@sdris/investigation';
import { newEntityId, type CorrelationId, type Result } from '@sdris/shared-kernel';
import { readTrustedEnvironment } from './identity';
import { syntheticPrincipalsFixture } from './identity/synthetic-principals.fixtures';
import { composeInvestigation, type ComposedInvestigation } from './investigation.composition';

/**
 * S0-06 WP-06 integrated acceptance evidence for AC-13a (authenticated reads, specification 3.3), through the real
 * composition root on real PostgreSQL. It adds only what WP-03 and WP-05 did not show together: on real PostgreSQL, a
 * successful read, an absent entity and a rejected read each leave `audit_record` and every domain table unchanged,
 * and each rejection makes exactly one security event and reaches the database not at all.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../infrastructure/database/migrations');
const must = <T>(result: Result<T, unknown>): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

describe('AC-13a authenticated reads on real PostgreSQL (integrated acceptance)', () => {
  let target: IsolatedDatabase;
  let observer: DatabaseConnection;
  let composed: ComposedInvestigation;
  const events: Array<{
    event: string;
    command?: string;
    reason?: string;
    correlationId?: string;
  }> = [];
  let queries = 0;
  const contextFor = (key: string): RequestContext => {
    const issued = composed.issuer.issue(key);
    assert.equal(issued.status, 'issued');
    return {
      actor: (issued as { handle: RequestContext['actor'] }).handle,
      correlationId: randomUUID() as CorrelationId,
    };
  };
  const snapshot = async () =>
    (
      await observer.pool.query(
        `select (select count(*)::int from investigation.audit_record) as audits,
                (select count(*)::int from investigation.uut) as uuts,
                (select count(*)::int from investigation.test_attempt) as attempts,
                (select count(*)::int from investigation.investigation_case) as cases,
                (select count(*)::int from investigation.case_test_attempt_link) as links,
                (select coalesce(sum(version), 0)::int from investigation.investigation_case) as versions`,
      )
    ).rows[0];

  before(async () => {
    target = await createIsolatedDatabase();
    await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
    observer = createDatabase(target.url, { max: 1 });
    composed = composeInvestigation(
      target.connection,
      readTrustedEnvironment({ SDRIS_ENV: 'test', NODE_ENV: 'test' }),
      {
        principals: syntheticPrincipalsFixture,
        securityEvents: (event) => events.push(event as (typeof events)[number]),
      },
    );
  });
  after(async () => {
    await observer.close();
    await target.drop();
  });

  it('successful reads and absence write no audit record and change nothing', async () => {
    const writer = contextFor('fixture-engineer');
    const reader = contextFor('fixture-reader');
    const uut = must(await composed.service.registerUut(writer, {}));
    const attempt = must(
      await composed.service.registerTestAttempt(writer, { uutId: uut.id, stage: 'IST' }),
    );
    const opened = must(
      await composed.service.openCase(writer, { uut: { entityType: 'UUT', id: uut.id } }),
    );
    must(
      await composed.service.linkAttempt(writer, {
        caseId: opened.id,
        attemptId: attempt.id,
        role: 'RETEST',
        expectedVersion: 1,
      }),
    );
    events.length = 0;
    const before = await snapshot();
    assert.equal(before.audits, 4, 'one audit record per committed mutation so far');
    for (const ctx of [writer, reader]) {
      assert.equal(must(await composed.service.getUut(ctx, uut.id))?.id, uut.id);
      assert.equal(must(await composed.service.getTestAttempt(ctx, attempt.id))?.id, attempt.id);
      const loaded = must(await composed.service.getCase(ctx, opened.id));
      assert.equal(loaded?.version, 2);
      assert.equal(loaded?.links.length, 1);
      // absence is a successful result, not an access error
      const absent = await composed.service.getCase(ctx, newEntityId<'InvestigationCase'>());
      assert.ok(absent.ok && absent.value === undefined);
      assert.ok((await composed.service.getUut(ctx, newEntityId<'UUT'>())).ok);
      assert.ok((await composed.service.getTestAttempt(ctx, newEntityId<'TestAttempt'>())).ok);
    }
    assert.deepEqual(await snapshot(), before, 'reads wrote no audit record and changed no table');
    assert.deepEqual(events, [], 'a successful read emits no security event');
  });

  it('rejected reads return an AccessError, emit exactly one security event each, reach the database not at all and write no audit record', async () => {
    const reader = contextFor('fixture-reader');
    const valid = await composed.service.registerUut(contextFor('fixture-engineer'), {});
    const id = must(valid).id;
    // revoked and expired handles
    const revoked = contextFor('fixture-reader');
    composed.issuer.revoke(revoked.actor);
    events.length = 0;
    const before = await snapshot();
    const pool = target.connection.pool;
    const realQuery = pool.query.bind(pool);
    const realConnect = pool.connect.bind(pool);
    pool.query = ((...args: unknown[]) => (
      (queries += 1),
      (realQuery as (...a: unknown[]) => unknown)(...args)
    )) as never;
    pool.connect = ((...args: unknown[]) => (
      (queries += 1),
      (realConnect as (...a: unknown[]) => unknown)(...args)
    )) as never;
    queries = 0;
    let results: Array<Result<unknown, { code: string }>>;
    try {
      results = [
        await composed.service.getUut(undefined as never, id),
        await composed.service.getUut(
          { actor: {}, correlationId: reader.correlationId } as never,
          id,
        ),
        await composed.service.getCase(revoked, newEntityId<'InvestigationCase'>()),
        await composed.service.getTestAttempt(
          { ...reader, correlationId: 'free text' as CorrelationId },
          newEntityId<'TestAttempt'>(),
        ),
      ];
    } finally {
      pool.query = realQuery;
      pool.connect = realConnect;
    }
    assert.deepEqual(
      results.map((r) => (r.ok ? 'ok' : r.error.code)),
      [
        'investigation.unauthenticated',
        'investigation.unauthenticated',
        'investigation.unauthenticated',
        'investigation.invalid_request_context',
      ],
    );
    assert.equal(events.length, 4, 'exactly one security event per rejection');
    assert.deepEqual(
      events.map((e) => e.event),
      [
        'security.unauthenticated',
        'security.unauthenticated',
        'security.unauthenticated',
        'security.invalid_request_context',
      ],
    );
    assert.equal(queries, 0, 'no rejection reached the database');
    assert.deepEqual(await snapshot(), before, 'no authoritative audit record was written');
  });

  it('authorization stays enforced: writes need their own permission, each denial is logged once and writes nothing', async () => {
    const reader = contextFor('fixture-reader');
    const automation = contextFor('fixture-automation');
    events.length = 0;
    const before = await snapshot();
    const denied = await composed.service.registerUut(reader, {});
    assert.ok(!denied.ok && denied.error.code === 'investigation.permission_denied');
    const deniedAttempt = await composed.service.openCase(automation, {
      uut: { entityType: 'UUT', id: newEntityId<'UUT'>() },
    });
    assert.ok(!deniedAttempt.ok && deniedAttempt.error.code === 'investigation.permission_denied');
    assert.deepEqual(
      events.map((e) => [e.event, e.command, e.reason]),
      [
        ['security.permission_denied', 'registerUut', 'permission_missing'],
        ['security.permission_denied', 'openCase', 'permission_missing'],
      ],
    );
    assert.deepEqual(await snapshot(), before);
    // reading still works for the read-capable actor
    assert.ok((await composed.service.getUut(reader, newEntityId<'UUT'>())).ok);
  });
});
