import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  applyScripts,
  createDatabase,
  createPersistenceHandle,
  type DatabaseConnection,
} from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import { timestampFromDate, newEntityId, type Result, type Timestamp } from '@sdris/shared-kernel';
import type { RequestContext } from '../../application/access-control';
import {
  createInvestigationService,
  type InvestigationService,
} from '../../application/investigation-service';
import type { TransactionScope } from '../../application/ports/transaction-scope';
import { FakeIdentity } from '../../application/test-identity.spec';
import { classifyOutcome, resubmissionPermitted } from '../../application/unknown-outcome';
import { DrizzleAuditWriter } from '../persistence/drizzle-audit-writer';
import { DrizzleInvestigationRepository } from '../persistence/drizzle-investigation-repository';
import { PersistenceTransactionScope } from '../persistence/persistence-transaction-scope';
import { findCandidates } from './candidate-search';

/**
 * S0-06 WP-05, specification 6.4 and 6.5 items 9 to 13 and 20 on real PostgreSQL. A "lost acknowledgment" is produced by
 * a real wrapper around the real transaction scope. The candidate search runs under a role that can only SELECT.
 */
const migrations = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');
const clock = (): Timestamp => {
  const result = timestampFromDate(new Date());
  if (!result.ok) throw new Error('bad clock');
  return result.value;
};
const must = <T>(result: Result<T, unknown>): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

describe('WP-05 UNKNOWN create outcomes (real PostgreSQL)', () => {
  let target: IsolatedDatabase;
  let observer: DatabaseConnection;
  let reader: DatabaseConnection;
  let identity: FakeIdentity;
  let ctx: RequestContext;
  const readerRole = `wp5_r_${randomBytes(4).toString('hex')}`;
  const build = (wrap?: (real: TransactionScope) => TransactionScope): InvestigationService => {
    const handle = createPersistenceHandle(target.connection);
    const real = new PersistenceTransactionScope(handle);
    return createInvestigationService({
      actorResolver: identity.resolver,
      securityLog: { record: () => undefined },
      repository: new DrizzleInvestigationRepository(handle),
      transactions: wrap ? wrap(real) : real,
      audit: new DrizzleAuditWriter(handle),
      source: 'test',
      now: clock,
      newId: newEntityId,
    });
  };
  /** Commits, then loses the acknowledgment. */
  const lostAfterCommit = (real: TransactionScope): TransactionScope => ({
    run: async (work) => {
      await real.run(work);
      throw new Error('acknowledgment lost');
    },
  });
  /** Rolls back, and the caller only sees a timeout. */
  const rolledBackThenTimeout = (real: TransactionScope): TransactionScope => ({
    run: async (work) => {
      await real
        .run(async (tx) => {
          await work(tx);
          throw new Error('rolled back');
        })
        .catch(() => undefined);
      throw new Error('timeout');
    },
  });
  const search = (
    action: string,
    correlationId?: string,
    from = new Date(Date.now() - 60_000),
    to = new Date(Date.now() + 60_000),
  ) =>
    findCandidates(createPersistenceHandle(reader), {
      action,
      actorId: identity.actorId(ctx.actor),
      from,
      to,
      ...(correlationId === undefined ? {} : { correlationId }),
    });
  const count = async (table: string) =>
    (await observer.pool.query(`select count(*)::int as n from investigation.${table}`)).rows[0]
      .n as number;

  before(async () => {
    target = await createIsolatedDatabase();
    await applyScripts(target.connection.pool, 'migration', migrations);
    observer = createDatabase(target.url, { max: 2 });
    await observer.pool.query(`create role ${readerRole} login password 'ro'`);
    await observer.pool.query(`grant usage on schema investigation to ${readerRole}`);
    await observer.pool.query(`grant select on investigation.audit_record to ${readerRole}`);
    const url = new URL(target.url);
    url.username = readerRole;
    url.password = 'ro';
    reader = createDatabase(url.toString(), { max: 1 });
  });
  after(async () => {
    await reader.close();
    await observer.close();
    await target.drop();
    const cleanup = createDatabase(target.url.replace(/\/[^/]+$/, '/postgres'), { max: 1 });
    try {
      await cleanup.pool.query(`drop role if exists ${readerRole}`);
    } finally {
      await cleanup.close();
    }
  });

  const fresh = () => {
    identity = new FakeIdentity();
    ctx = identity.context(identity.handle(), randomUUID());
  };

  describe('item 9: a unique candidate that belongs to another operation stays UNKNOWN', () => {
    const cases: Array<[string, 'registerUut' | 'registerTestAttempt' | 'openCase', string]> = [
      ['registerUut (no details at all)', 'registerUut', 'investigation.uut_registered'],
      ['registerTestAttempt', 'registerTestAttempt', 'investigation.test_attempt_registered'],
      ['openCase', 'openCase', 'investigation.case_opened'],
    ];
    for (const [label, command, action] of cases) {
      it(label, async () => {
        fresh();
        const normal = build();
        const u = must(await normal.registerUut(ctx, {}));
        const run = async (service: InvestigationService) => {
          if (command === 'registerUut') return service.registerUut(ctx, {});
          if (command === 'registerTestAttempt')
            return service.registerTestAttempt(ctx, { uutId: u.id, stage: 'IST' });
          return service.openCase(ctx, { uut: { entityType: 'UUT', id: u.id } });
        };
        const baseline = await count('audit_record');
        // operation A rolls back with the outcome unknown to the caller
        await assert.rejects(run(build(rolledBackThenTimeout)), /timeout/);
        assert.equal(await count('audit_record'), baseline, 'A left nothing');
        // identical operation B (same actor, same inputs, same reused correlation id) commits
        const b = must<{ id: string }>(await run(normal));
        const candidates = await search(action, ctx.correlationId);
        const mine = candidates.filter((c) => c.subjectId === b.id);
        assert.equal(candidates.filter((c) => c.action === action).length >= 1, true);
        assert.equal(mine.length, 1, 'the search returns exactly one record: B');
        const classification = classifyOutcome({
          operation: { requestId: 'req-A', command, actorId: identity.actorId(ctx.actor) },
          candidates:
            command === 'registerUut'
              ? candidates.filter((c) => c.action === action).slice(-1)
              : mine,
          evidence: [{ kind: 'unique_candidate' }, { kind: 'correlation_id_match' }],
        });
        assert.equal(classification.classification, 'UNKNOWN');
      });
    }
  });

  describe('item 10: an absent record does not prove non-commit', () => {
    it('(a) a committed create with a lost acknowledgment is invisible to a search with a wrong correlation id or a narrow window', async () => {
      fresh();
      await assert.rejects(build(lostAfterCommit).registerUut(ctx, {}), /acknowledgment lost/);
      assert.equal(
        (await search('investigation.uut_registered', randomUUID())).length,
        0,
        'wrong correlation id',
      );
      const past = new Date(Date.now() - 3_600_000);
      assert.equal(
        (
          await search(
            'investigation.uut_registered',
            ctx.correlationId,
            past,
            new Date(past.getTime() + 1000),
          )
        ).length,
        0,
        'too-narrow window',
      );
      const result = classifyOutcome({
        operation: {
          requestId: 'req-A',
          command: 'registerUut',
          actorId: identity.actorId(ctx.actor),
        },
        candidates: [],
        evidence: [{ kind: 'missing_row' }],
      });
      assert.equal(result.classification, 'UNKNOWN');
      assert.equal(
        (await search('investigation.uut_registered', ctx.correlationId)).length,
        1,
        'it did commit',
      );
    });

    it('(b) a transaction held open and uncommitted while the search runs commits afterwards: the empty result was misleading', async () => {
      fresh();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let reached!: () => void;
      const inside = new Promise<void>((resolve) => (reached = resolve));
      const held = build((real) => ({
        run: (work) =>
          real.run(async (tx) => {
            const result = await work(tx);
            reached();
            await gate;
            return result;
          }),
      }));
      const pending = held.registerUut(ctx, {});
      await inside;
      const during = await search('investigation.uut_registered', ctx.correlationId);
      assert.equal(during.length, 0, 'nothing is visible while the unit is open');
      assert.equal(
        classifyOutcome({
          operation: {
            requestId: 'req-A',
            command: 'registerUut',
            actorId: identity.actorId(ctx.actor),
          },
          candidates: during,
        }).classification,
        'UNKNOWN',
      );
      release();
      must(await pending);
      assert.equal((await search('investigation.uut_registered', ctx.correlationId)).length, 1);
    });
  });

  it('item 11: affirmative evidence settles COMMITTED, and only it; nothing is resent', async () => {
    fresh();
    const service = build();
    const created = must(await service.registerUut(ctx, {}));
    const before = await count('uut');
    const candidates = await search('investigation.uut_registered', ctx.correlationId);
    const operation = {
      requestId: 'req-A',
      command: 'registerUut',
      actorId: identity.actorId(ctx.actor),
    } as const;
    assert.equal(
      classifyOutcome({
        operation,
        candidates,
        evidence: [{ kind: 'request_scoped_entity_id', requestId: 'req-A', entityId: created.id }],
      }).classification,
      'COMMITTED',
    );
    assert.equal(
      classifyOutcome({
        operation,
        candidates,
        evidence: [{ kind: 'request_scoped_entity_id', requestId: 'req-B', entityId: created.id }],
      }).classification,
      'UNKNOWN',
    );
    assert.equal(
      classifyOutcome({ operation, candidates, evidence: [] }).classification,
      'UNKNOWN',
    );
    assert.equal(await count('uut'), before, 'classifying issued no command');
  });

  it('item 13: the candidate query and the classification perform no writes (a SELECT-only role runs them)', async () => {
    fresh();
    must(await build().registerUut(ctx, {}));
    const before = { audits: await count('audit_record'), uuts: await count('uut') };
    const found = await search('investigation.uut_registered');
    assert.ok(found.length >= 1);
    classifyOutcome({
      operation: { requestId: 'r', command: 'registerUut', actorId: 'a' },
      candidates: found,
    });
    assert.deepEqual({ audits: await count('audit_record'), uuts: await count('uut') }, before);
    // the role really cannot write, so the query succeeding proves it needs no write privilege
    await assert.rejects(
      reader.pool.query(`update investigation.audit_record set source = 'api'`),
      /permission denied/,
    );
    await assert.rejects(reader.pool.query('select * from investigation.uut'), /permission denied/);
  });

  it('item 12: the reconciliation tooling has no resubmission step, and a lost acknowledgment is never retried', async () => {
    for (const file of ['../../application/unknown-outcome.ts', './candidate-search.ts']) {
      const text = readFileSync(path.resolve(__dirname, file), 'utf8').replace(
        /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
        '',
      );
      assert.ok(
        !/investigation-service|registerUut\(|registerTestAttempt\(|openCase\(|linkAttempt\(|retry|resubmit\(/i.test(
          text,
        ),
        `${file} calls no command`,
      );
    }
    fresh();
    let units = 0;
    const counted = build((real) => ({
      run: (work) => {
        units += 1;
        return real.run(work);
      },
    }));
    const before = { uuts: await count('uut'), audits: await count('audit_record') };
    await assert.rejects(build(lostAfterCommit).registerUut(ctx, {}), /acknowledgment lost/);
    await assert.rejects(build(rolledBackThenTimeout).registerUut(ctx, {}), /timeout/);
    assert.equal((await count('uut')) - before.uuts, 1, 'one for the committed case');
    assert.equal(
      (await count('audit_record')) - before.audits,
      1,
      'and zero for the rolled-back case',
    );
    must(await counted.registerUut(ctx, {}));
    assert.equal(units, 1, 'one unit per command: no retry loop');
  });

  it('item 20: only a settled NOT_COMMITTED permits a new command, which then goes through the normal contract with its own audit row', async () => {
    fresh();
    const operation = {
      requestId: 'req-A',
      command: 'registerUut',
      actorId: identity.actorId(ctx.actor),
    } as const;
    await assert.rejects(build(rolledBackThenTimeout).registerUut(ctx, {}), /timeout/);
    const withoutEnd = classifyOutcome({
      operation,
      candidates: [],
      evidence: [{ kind: 'observed_rollback', requestId: 'req-A' }],
    });
    assert.equal(withoutEnd.classification, 'UNKNOWN');
    assert.equal(resubmissionPermitted(withoutEnd.classification), false);
    const settled = classifyOutcome({
      operation,
      candidates: [],
      evidence: [
        { kind: 'observed_rollback', requestId: 'req-A' },
        { kind: 'session_and_transaction_ended', requestId: 'req-A' },
      ],
    });
    assert.equal(settled.classification, 'NOT_COMMITTED');
    assert.ok(resubmissionPermitted(settled.classification));
    const audits = await count('audit_record');
    const fresher = must(await build().registerUut(ctx, {}));
    assert.equal(await count('audit_record'), audits + 1);
    assert.equal(
      (await search('investigation.uut_registered', ctx.correlationId)).some(
        (c) => c.subjectId === fresher.id,
      ),
      true,
    );
    // an unauthenticated new command is still refused: the normal contract applies
    const refused = await build().registerUut(
      { actor: undefined, correlationId: ctx.correlationId } as never,
      {},
    );
    assert.ok(!refused.ok);
  });
});
