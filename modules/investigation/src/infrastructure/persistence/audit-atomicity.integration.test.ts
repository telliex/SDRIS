import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  applyScripts,
  createDatabase,
  createPersistenceHandle,
  loadScripts,
  pgErrorCode,
  type DatabaseConnection,
} from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import { newEntityId, timestampFromDate, type Result, type Timestamp } from '@sdris/shared-kernel';
import type { RequestContext } from '../../application/access-control';
import {
  createInvestigationService,
  type InvestigationService,
} from '../../application/investigation-service';
import type { AuditWriter } from '../../application/ports/audit-writer';
import type { TransactionScope } from '../../application/ports/transaction-scope';
import { FakeIdentity } from '../../application/test-identity.spec';
import { createInvestigationModule } from '../../composition';
import type { UutRef } from '../../domain/uut';
import { DrizzleAuditWriter } from './drizzle-audit-writer';
import { DrizzleInvestigationRepository } from './drizzle-investigation-repository';
import { PersistenceTransactionScope } from './persistence-transaction-scope';

/**
 * S0-06 WP-05 on real PostgreSQL (specification 4.2, 5, 6.1, 6.5 items 6 to 8 and 12): the service, the repository, the
 * transaction scope and the audit adapter are the real ones. Every outcome is read through a SEPARATE connection
 * (`observer`), never the one the unit of work used. Failure injection is real SQL in the disposable database.
 */
const migrations = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');
const MAX = 2147483647;
const systemClock = (): Timestamp => {
  const result = timestampFromDate(new Date());
  if (!result.ok) throw new Error('bad clock');
  return result.value;
};
const must = <T>(result: Result<T, unknown>): T => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

describe('WP-05 atomic State-change Audit (real PostgreSQL, separate-connection inspection)', () => {
  let target: IsolatedDatabase;
  let observer: DatabaseConnection;
  let identity: FakeIdentity;
  let ctx: RequestContext;
  const persistence = () => createPersistenceHandle(target.connection);
  const sql = async (text: string, values: unknown[] = []) =>
    (await observer.pool.query(text, values)).rows as Record<string, unknown>[];
  const count = async (table: string): Promise<number> =>
    (await sql(`select count(*)::int as n from investigation.${table}`))[0]!.n as number;
  const totals = async () => ({
    uuts: await count('uut'),
    attempts: await count('test_attempt'),
    cases: await count('investigation_case'),
    links: await count('case_test_attempt_link'),
    audits: await count('audit_record'),
  });
  const build = (
    over: {
      scope?: (real: TransactionScope) => TransactionScope;
      audit?: (real: AuditWriter) => AuditWriter;
    } = {},
  ): InvestigationService => {
    const handle = persistence();
    const realAudit = new DrizzleAuditWriter(handle);
    const realScope = new PersistenceTransactionScope(handle);
    return createInvestigationService({
      actorResolver: identity.resolver,
      securityLog: { record: () => undefined },
      repository: new DrizzleInvestigationRepository(handle),
      transactions: over.scope ? over.scope(realScope) : realScope,
      audit: over.audit ? over.audit(realAudit) : realAudit,
      source: 'test',
      now: systemClock,
      newId: newEntityId,
    });
  };
  let service: InvestigationService;
  const world = async (svc: InvestigationService = service) => {
    const u = must(await svc.registerUut(ctx, { serialNumber: 'SN-1' }));
    const ref: UutRef = { entityType: 'UUT', id: u.id };
    const a = must(await svc.registerTestAttempt(ctx, { uutId: u.id, stage: 'IST' }));
    const b = must(await svc.registerTestAttempt(ctx, { uutId: u.id, stage: 'SAT' }));
    const c = must(await svc.openCase(ctx, { uut: ref }));
    return { u, ref, a, b, c };
  };
  const link = (c: { id: string }, a: { id: string }, expectedVersion = 1, role = 'RETEST') => ({
    caseId: c.id as never,
    attemptId: a.id as never,
    role,
    expectedVersion,
  });
  const versionOf = async (caseId: string) =>
    (await sql('select version from investigation.investigation_case where id = $1', [caseId]))[0]
      ?.version;

  before(async () => {
    target = await createIsolatedDatabase();
    await applyScripts(target.connection.pool, 'migration', migrations);
    observer = createDatabase(target.url, { max: 4 });
  });
  after(async () => {
    await observer.close();
    await target.drop();
  });
  beforeEach(async () => {
    identity = new FakeIdentity();
    ctx = identity.context();
    service = build();
    await sql('drop trigger if exists inject_fail on investigation.audit_record');
    await sql('drop function if exists investigation.inject_fail()');
  });

  it('AC-3: each command writes exactly one audit row whose content and persisted timestamp match the domain row', async () => {
    const before = await totals();
    const { u, a, c } = await world();
    must(await service.linkAttempt(ctx, link(c, a)));
    const after = await totals();
    assert.deepEqual(
      [after.uuts - before.uuts, after.attempts - before.attempts, after.cases - before.cases],
      [1, 2, 1],
    );
    const rows = await sql(
      `select a.*, 
        (a.occurred_at = coalesce(
          (select created_at from investigation.uut where id = a.subject_id),
          (select registered_at from investigation.test_attempt where id = a.subject_id),
          (select opened_at from investigation.investigation_case where id = a.subject_id and a.action = 'investigation.case_opened'),
          (select linked_at from investigation.case_test_attempt_link where case_id = a.subject_id and attempt_id = (a.details->>'attemptId')::uuid)
        )) as timestamp_equal
       from investigation.audit_record a where a.actor_id = $1 order by a.audit_id`,
      [identity.actorId(ctx.actor)],
    );
    assert.equal(rows.length, 5, 'uut + two attempts + case + link');
    const byAction = (action: string) => rows.filter((r) => r.action === action);
    assert.equal(byAction('investigation.uut_registered').length, 1);
    assert.equal(byAction('investigation.test_attempt_registered').length, 2);
    assert.equal(byAction('investigation.case_opened').length, 1);
    assert.equal(byAction('investigation.attempt_linked').length, 1);
    for (const row of rows) {
      assert.equal(
        row.timestamp_equal,
        true,
        `${String(row.action)}: occurred_at equals the persisted timestamp`,
      );
      assert.equal(row.actor_type, 'Actor');
      assert.equal(row.actor_kind, 'HUMAN');
      assert.equal(row.source, 'test');
      assert.equal(row.schema_version, 1);
      assert.equal(row.causation_id, null);
      assert.equal(row.correlation_id, ctx.correlationId);
    }
    const linked = byAction('investigation.attempt_linked')[0]!;
    assert.equal(linked.case_id, c.id);
    assert.equal(linked.subject_id, c.id);
    assert.deepEqual(linked.details, {
      attemptId: a.id,
      role: 'RETEST',
      versionBefore: 1,
      versionAfter: 2,
    });
    const uutRow = byAction('investigation.uut_registered')[0]!;
    assert.equal(uutRow.subject_id, u.id);
    assert.equal(uutRow.case_id, null);
    assert.equal(uutRow.details, null);
    assert.ok(!JSON.stringify(rows).includes('SN-1'), 'no serial number is stored in the audit');
  });

  describe('AC-4: rollback after a failing audit write leaves neither the state change nor an audit row', () => {
    const inject = async (body: string, kind: 'before' | 'deferred') => {
      await sql(
        `create function investigation.inject_fail() returns trigger language plpgsql as $$ begin ${body} end $$`,
      );
      await sql(
        kind === 'before'
          ? 'create trigger inject_fail before insert on investigation.audit_record for each row execute function investigation.inject_fail()'
          : 'create constraint trigger inject_fail after insert on investigation.audit_record deferrable initially deferred for each row execute function investigation.inject_fail()',
      );
    };
    const commands: Array<[string, (svc: InvestigationService) => Promise<unknown>]> = [
      ['registerUut', (svc) => svc.registerUut(ctx, { serialNumber: 'X' })],
      [
        'registerTestAttempt',
        async (svc) => {
          const { u } = fixtureWorld!;
          return svc.registerTestAttempt(ctx, { uutId: u.id, stage: 'IST' });
        },
      ],
      ['openCase', (svc) => svc.openCase(ctx, { uut: fixtureWorld!.ref })],
      ['linkAttempt', (svc) => svc.linkAttempt(ctx, link(fixtureWorld!.c, fixtureWorld!.b))],
    ];
    let fixtureWorld: Awaited<ReturnType<typeof world>> | undefined;

    for (const [label, body, kind] of [
      [
        '1. a real SQL failure (a violated check constraint) after the domain writes',
        'new.schema_version := 2; return new;',
        'before',
      ],
      [
        '2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger)',
        "raise exception 'rejected at commit' using errcode = 'P0001';",
        'deferred',
      ],
    ] as const) {
      for (const [name, run] of commands) {
        it(`${label}: ${name} throws and writes nothing`, async () => {
          fixtureWorld = await world();
          const before = await totals();
          const versionBefore = await versionOf(fixtureWorld.c.id);
          await inject(body, kind);
          await assert.rejects(run(service), (error) => {
            if (kind === 'before') assert.equal(pgErrorCode(error), '23514');
            return true;
          });
          assert.deepEqual(await totals(), before, 'domain tables and audit_record are unchanged');
          assert.equal(await versionOf(fixtureWorld.c.id), versionBefore, 'case version unchanged');
        });
      }
    }

    it('3. a wrapper that calls the real adapter and then throws rolls everything back', async () => {
      fixtureWorld = await world();
      const before = await totals();
      const boom = new Error('after audit insertion');
      const wrapped = build({
        audit: (real) => ({
          record: async (entry, tx) => {
            await real.record(entry, tx);
            throw boom;
          },
        }),
      });
      for (const [, run] of commands) {
        await assert.rejects(run(wrapped), (error) => error === boom);
      }
      assert.deepEqual(await totals(), before);
      assert.equal(await versionOf(fixtureWorld.c.id), 1);
    });

    it('4. a failing audit port (throws before any insert) rolls the state change back', async () => {
      fixtureWorld = await world();
      const before = await totals();
      const boom = new Error('port down');
      const broken = build({ audit: () => ({ record: () => Promise.reject(boom) }) });
      for (const [, run] of commands) await assert.rejects(run(broken), (e) => e === boom);
      assert.deepEqual(await totals(), before);
    });

    it('5. the service passes the transaction token of its own callback to the repository and the writer, in every unit', async () => {
      fixtureWorld = await world();
      const seen: unknown[][] = [];
      const spy = build({
        scope: (real) => ({
          run: (work) =>
            real.run((tx) => {
              seen.push([tx]);
              return work(tx);
            }),
        }),
        audit: (real) => ({
          record: (entry, tx) => {
            seen[seen.length - 1]!.push(tx);
            return real.record(entry, tx);
          },
        }),
      });
      for (const [, run] of commands) must((await run(spy)) as Result<unknown, unknown>);
      assert.equal(seen.length, 4);
      for (const [issued, recorded] of seen) assert.equal(recorded, issued, 'the callback token');
      assert.equal(new Set(seen.map(([issued]) => issued)).size, 4, 'one token per unit');
    });
  });

  it('AC-5: a matching duplicate link changes nothing and writes no audit row, including at version 2147483647', async () => {
    const { a, c } = await world();
    must(await service.linkAttempt(ctx, link(c, a)));
    const afterFirst = await totals();
    const duplicate = must(await service.linkAttempt(ctx, link(c, a, 2)));
    assert.equal(duplicate.created, false);
    assert.deepEqual(await totals(), afterFirst);
    await sql('update investigation.investigation_case set version = $1 where id = $2', [
      MAX,
      c.id,
    ]);
    const atMax = must(await service.linkAttempt(ctx, link(c, a, MAX)));
    assert.equal(atMax.created, false);
    assert.deepEqual(await totals(), afterFirst);
    assert.equal(await versionOf(c.id), MAX);
  });

  it('rejected operations write no audit row on real PostgreSQL (conflict, exhaustion, validation, missing entity, authorization)', async () => {
    const { u, a, b, c } = await world();
    await sql('update investigation.investigation_case set version = $1 where id = $2', [
      MAX,
      c.id,
    ]);
    const before = await totals();
    const outcomes = [
      await service.linkAttempt(ctx, link(c, a, 5)),
      await service.linkAttempt(ctx, link(c, b, MAX)),
      await service.linkAttempt(ctx, link(c, a, 1.5 as never)),
      await service.linkAttempt(ctx, link(c, a, 1, 'ROOT')),
      await service.registerTestAttempt(ctx, { uutId: u.id, stage: 'FCT' }),
      await service.registerTestAttempt(ctx, { uutId: newEntityId<'UUT'>(), stage: 'IST' }),
      await service.openCase(ctx, { uut: { entityType: 'UUT', id: newEntityId<'UUT'>() } }),
      await service.registerUut(identity.context(identity.handle([])), {}),
      await service.registerUut(
        { actor: undefined, correlationId: ctx.correlationId } as never,
        {},
      ),
    ];
    assert.ok(outcomes.every((o) => !o.ok));
    assert.deepEqual(outcomes.map((o) => (o.ok ? '' : o.error.code)).slice(0, 2), [
      'investigation.concurrency_conflict',
      'investigation.version_exhausted',
    ]);
    assert.deepEqual(await totals(), before);
  });

  describe('AC-6b: concurrent linking with the audit writer active', () => {
    const attemptsOf = async (caseId: string) =>
      (
        await sql(
          'select details from investigation.audit_record where case_id = $1 and action = $2',
          [caseId, 'investigation.attempt_linked'],
        )
      ).map((r) => (r.details as { attemptId: string }).attemptId);

    it('two links against the same version: one winner, one conflict, exactly one attempt_linked row (the winner)', async () => {
      for (let round = 0; round < 8; round += 1) {
        const { a, b, c } = await world();
        const results = await Promise.all([
          service.linkAttempt(ctx, link(c, a)),
          service.linkAttempt(ctx, link(c, b)),
        ]);
        const winners = results.filter((r) => r.ok);
        const losers = results.filter((r) => !r.ok);
        assert.equal(winners.length, 1, `round ${round}`);
        assert.equal(losers.length, 1);
        assert.equal(!losers[0]!.ok && losers[0]!.error.code, 'investigation.concurrency_conflict');
        assert.equal(
          (
            await sql(
              'select count(*)::int as n from investigation.case_test_attempt_link where case_id = $1',
              [c.id],
            )
          )[0]!.n,
          1,
        );
        assert.equal(await versionOf(c.id), 2);
        const winner = results[0]!.ok ? a : b;
        assert.deepEqual(await attemptsOf(c.id), [winner.id]);
      }
    });

    it('the boundary race at version 2147483646: one winner at 2147483647, one conflict, one audit row', async () => {
      const { a, b, c } = await world();
      await sql('update investigation.investigation_case set version = $1 where id = $2', [
        MAX - 1,
        c.id,
      ]);
      const results = await Promise.all([
        service.linkAttempt(ctx, link(c, a, MAX - 1)),
        service.linkAttempt(ctx, link(c, b, MAX - 1)),
      ]);
      assert.equal(results.filter((r) => r.ok).length, 1);
      assert.equal(await versionOf(c.id), MAX);
      assert.equal((await attemptsOf(c.id)).length, 1);
    });

    it('identical concurrent requests produce one link and one audit row', async () => {
      const { a, c } = await world();
      const results = await Promise.all([
        service.linkAttempt(ctx, link(c, a)),
        service.linkAttempt(ctx, link(c, a)),
      ]);
      assert.equal(results.filter((r) => r.ok).length, 1);
      assert.deepEqual(await attemptsOf(c.id), [a.id]);
    });

    it('a winner whose audit write fails leaves no row, and the other request commits with its own single row', async () => {
      const { a, b, c } = await world();
      await sql(
        `create function investigation.inject_fail() returns trigger language plpgsql as $$ begin
           if new.details->>'attemptId' = '${a.id}' then raise exception 'audit refused'; end if; return new; end $$`,
      );
      await sql(
        'create trigger inject_fail before insert on investigation.audit_record for each row execute function investigation.inject_fail()',
      );
      const results = await Promise.allSettled([
        service.linkAttempt(ctx, link(c, a)),
        service.linkAttempt(ctx, link(c, b)),
      ]);
      assert.equal(results[0]!.status, 'rejected', 'the request whose audit failed throws');
      const second = results[1]!;
      assert.ok(second.status === 'fulfilled' && second.value.ok, 'the other request commits');
      assert.deepEqual(await attemptsOf(c.id), [b.id]);
      const links = await sql(
        'select attempt_id from investigation.case_test_attempt_link where case_id = $1',
        [c.id],
      );
      assert.deepEqual(
        links.map((r) => r.attempt_id),
        [b.id],
      );
      assert.equal(await versionOf(c.id), 2);
    });
  });

  describe('6.5 item 8 and 12: a lost commit acknowledgment is thrown, never retried', () => {
    const lostAck =
      (counter: { runs: number }) =>
      (real: TransactionScope): TransactionScope => ({
        run: async (work) => {
          counter.runs += 1;
          await real.run(work);
          throw new Error('acknowledgment lost');
        },
      });

    it('the command throws, the rows exist, a link replay conflicts, a create replay duplicates, and nothing is resubmitted', async () => {
      const { a, c, ref } = await world();
      const counter = { runs: 0 };
      const lossy = build({ scope: lostAck(counter) });
      await assert.rejects(lossy.linkAttempt(ctx, link(c, a)), /acknowledgment lost/);
      assert.equal(counter.runs, 1, 'one unit only: no automatic retry');
      assert.equal(await versionOf(c.id), 2);
      assert.deepEqual(
        (
          await sql(
            'select attempt_id from investigation.case_test_attempt_link where case_id = $1',
            [c.id],
          )
        ).length,
        1,
      );
      const replay = await service.linkAttempt(ctx, link(c, a, 1));
      assert.ok(!replay.ok && replay.error.code === 'investigation.concurrency_conflict');
      const before = await totals();
      counter.runs = 0;
      await assert.rejects(lossy.openCase(ctx, { uut: ref }), /acknowledgment lost/);
      assert.equal(counter.runs, 1);
      const afterLost = await totals();
      assert.equal(afterLost.cases - before.cases, 1);
      assert.equal(afterLost.audits - before.audits, 1);
      must(await service.openCase(ctx, { uut: ref }));
      const afterReplay = await totals();
      assert.equal(afterReplay.cases - before.cases, 2, 'a create replay is a second entity');
      assert.equal(afterReplay.audits - before.audits, 2, 'and a second audit row');
    });

    it('a unit that rolled back before the loss leaves zero entities and zero audit rows, still without retry', async () => {
      const { ref } = await world();
      const before = await totals();
      const counter = { runs: 0 };
      const boom = new Error('rolled back, outcome unknown to the caller');
      const lossy = build({
        scope: (real) => ({
          run: async (work) => {
            counter.runs += 1;
            await real
              .run(async (tx) => {
                await work(tx);
                throw boom;
              })
              .catch(() => undefined);
            throw new Error('timeout');
          },
        }),
      });
      await assert.rejects(lossy.openCase(ctx, { uut: ref }), /timeout/);
      assert.equal(counter.runs, 1);
      assert.deepEqual(await totals(), before);
    });
  });

  describe('fail closed and startup readiness (6.5 items 6 and 7)', () => {
    const moduleOf = () =>
      createInvestigationModule(persistence(), {
        actorResolver: identity.resolver,
        securityLog: { record: () => undefined },
        source: 'test',
      });

    it('item 7: with the audit table renamed every mutation throws and writes nothing, and reads still work', async () => {
      const { u, a, c, ref } = await world();
      const verified = moduleOf();
      await verified.assertStartupReady();
      const gated = moduleOf();
      const before = await totals();
      await sql('alter table investigation.audit_record rename to audit_record_hidden');
      try {
        for (const m of [verified, gated]) {
          await assert.rejects(m.service.registerUut(ctx, { serialNumber: 'Z' }));
          await assert.rejects(m.service.registerTestAttempt(ctx, { uutId: u.id, stage: 'IST' }));
          await assert.rejects(m.service.openCase(ctx, { uut: ref }));
          await assert.rejects(m.service.linkAttempt(ctx, link(c, a)));
          assert.equal(must(await m.service.getUut(ctx, u.id))?.id, u.id);
          assert.equal(must(await m.service.getCase(ctx, c.id))?.id, c.id);
          assert.equal(must(await m.service.getTestAttempt(ctx, a.id))?.id, a.id);
        }
        await assert.rejects(gated.assertStartupReady(), /audit schema is not ready/);
      } finally {
        await sql('alter table investigation.audit_record_hidden rename to audit_record');
      }
      const { audits: _a, ...domainAfter } = await totals();
      const { audits: _b, ...domainBefore } = before;
      assert.deepEqual(domainAfter, domainBefore);
      assert.equal(_a, _b);
    });

    it('item 6: a database without the audit shape is refused at startup and receives no write', async () => {
      const bare = await createIsolatedDatabase();
      const scripts = mkdtempSync(path.join(tmpdir(), 'sdris-wp05-bare-'));
      const bareObserver = createDatabase(bare.url, { max: 1 });
      try {
        for (const script of loadScripts(migrations).slice(0, 2)) {
          copyFileSync(path.join(migrations, script.fileName), path.join(scripts, script.fileName));
        }
        await applyScripts(bare.connection.pool, 'migration', scripts);
        const m = createInvestigationModule(createPersistenceHandle(bare.connection), {
          actorResolver: identity.resolver,
          securityLog: { record: () => undefined },
          source: 'test',
        });
        await assert.rejects(m.assertStartupReady(), /audit schema is not ready/);
        await assert.rejects(m.service.registerUut(ctx, {}), /audit schema is not ready/);
        const rows = await bareObserver.pool.query(
          'select count(*)::int as n from investigation.uut',
        );
        assert.equal(rows.rows[0].n, 0);
      } finally {
        rmSync(scripts, { recursive: true, force: true });
        await bareObserver.close();
        await bare.drop();
      }
    });

    it('a missing trigger is refused at startup, and the refusal is not remembered once the schema is repaired', async () => {
      await sql('alter table investigation.audit_record disable trigger user');
      const m = moduleOf();
      try {
        await assert.rejects(m.assertStartupReady(), /audit schema is not ready/);
        await assert.rejects(m.service.registerUut(ctx, {}), /audit schema is not ready/);
      } finally {
        await sql('alter table investigation.audit_record enable trigger user');
      }
      await m.assertStartupReady();
      must(await m.service.registerUut(ctx, {}));
    });
  });
});
