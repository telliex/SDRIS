import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  applyScripts,
  createDatabase,
  createPersistenceHandle,
  executorOf,
  loadScripts,
  pgErrorCode,
  TransactionContextError,
  type DatabaseConnection,
  type TransactionContext,
} from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import { newEntityId, parseCorrelationId, parseTimestamp } from '@sdris/shared-kernel';
import { sql } from 'drizzle-orm';
import type { InvestigationAuditEntry } from '../../application/audit-entry';
import { AuditTransactionRequiredError } from '../../application/ports/audit-writer';
import type { TransactionToken } from '../../application/ports/transaction-scope';
import { assertAuditSchemaReady } from './audit-schema-readiness';
import { DrizzleAuditWriter } from './drizzle-audit-writer';
import { PersistenceTransactionScope } from './persistence-transaction-scope';

const migrations = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');
const at = parseTimestamp('2026-11-28T09:00:00.000Z');
const correlation = parseCorrelationId('a4187d6d-518f-42ac-b61d-c6ebb8e9d4ae');
assert.ok(at.ok && correlation.ok);
const occurredAt = at.value;
const correlationId = correlation.value;
const uutId = newEntityId<'UUT'>();
const testAttemptId = newEntityId<'TestAttempt'>();
const caseId = newEntityId<'InvestigationCase'>();
const actor = { entityType: 'Actor', id: newEntityId<'Actor'>() } as const;
const envelope = () => ({
  auditId: newEntityId<'AuditRecord'>(),
  actor,
  actorKind: 'HUMAN' as const,
  occurredAt,
  correlationId,
  source: 'test' as const,
  schemaVersion: 1 as const,
});

const linkEntry = () =>
  ({
    ...envelope(),
    action: 'investigation.attempt_linked',
    subject: { entityType: 'InvestigationCase', id: caseId },
    caseId,
    details: { attemptId: testAttemptId, role: 'RETEST', versionBefore: 1, versionAfter: 2 },
  }) satisfies InvestigationAuditEntry;

const entries = () =>
  [
    {
      ...envelope(),
      action: 'investigation.uut_registered',
      subject: { entityType: 'UUT', id: uutId },
      caseId: null,
      details: null,
    },
    {
      ...envelope(),
      action: 'investigation.test_attempt_registered',
      subject: { entityType: 'TestAttempt', id: testAttemptId },
      caseId: null,
      details: { uutId, stage: 'IST' },
    },
    {
      ...envelope(),
      action: 'investigation.case_opened',
      subject: { entityType: 'InvestigationCase', id: caseId },
      caseId,
      details: { uutId },
    },
    linkEntry(),
  ] satisfies InvestigationAuditEntry[];

describe('WP-04 Investigation audit persistence (isolated PostgreSQL)', () => {
  let target: IsolatedDatabase;
  let observer: DatabaseConnection;
  let writer: DrizzleAuditWriter;
  let transactions: PersistenceTransactionScope;
  let persistence: ReturnType<typeof createPersistenceHandle>;
  const state = async () =>
    (
      await observer.pool.query(
        `select (select version from investigation.investigation_case where id = $1) as version,
        (select count(*)::int from investigation.case_test_attempt_link) as links,
        (select count(*)::int from investigation.audit_record) as audit`,
        [caseId],
      )
    ).rows[0];

  before(async () => {
    target = await createIsolatedDatabase();
    observer = createDatabase(target.url);
    persistence = createPersistenceHandle(target.connection);
    writer = new DrizzleAuditWriter(persistence);
    transactions = new PersistenceTransactionScope(persistence);
    const beforeAudit = mkdtempSync(path.join(tmpdir(), 'sdris-wp04-upgrade-'));
    try {
      const prior = loadScripts(migrations).slice(0, 2);
      for (const script of prior) {
        copyFileSync(
          path.join(migrations, script.fileName),
          path.join(beforeAudit, script.fileName),
        );
      }
      const pool = target.connection.pool;
      assert.deepEqual(
        await applyScripts(pool, 'migration', beforeAudit),
        prior.map((s) => s.fileName),
      );
      await assert.rejects(assertAuditSchemaReady(persistence), /audit schema is not ready/);
      await pool.query('insert into investigation.uut (id, created_at) values ($1, $2)', [
        uutId,
        occurredAt,
      ]);
      await pool.query(
        "insert into investigation.test_attempt (id, uut_id, stage, registered_at) values ($1, $2, 'IST', $3)",
        [testAttemptId, uutId, occurredAt],
      );
      await pool.query(
        'insert into investigation.investigation_case (id, uut_id, opened_at) values ($1, $2, $3)',
        [caseId, uutId, occurredAt],
      );
      const history =
        "select * from system.schema_migrations where version in ('0001', '0002') order by version";
      const { rows } = await pool.query(history);
      assert.deepEqual(await applyScripts(pool, 'migration', migrations), [
        '0003_create_investigation_audit_record.sql',
        '0004_create_evidence_import_tables.sql',
        '0005_add_evidence_parser_revision.sql',
      ]);
      assert.deepEqual((await pool.query(history)).rows, rows);
      await assertAuditSchemaReady(persistence);
      assert.deepEqual(await state(), { version: 1, links: 0, audit: 0 });
    } finally {
      rmSync(beforeAudit, { recursive: true, force: true });
    }
  });

  after(async () => {
    try {
      await observer?.close();
    } finally {
      await target?.drop();
    }
  });

  it('fails readiness for a disabled trigger and passes when restored', async () => {
    const pool = target.connection.pool;
    await pool.query(
      'alter table investigation.audit_record disable trigger audit_record_no_truncate',
    );
    try {
      await assert.rejects(assertAuditSchemaReady(persistence), /audit schema is not ready/);
    } finally {
      await pool.query(
        'alter table investigation.audit_record enable trigger audit_record_no_truncate',
      );
    }
    await assertAuditSchemaReady(persistence);
  });

  it('rejects missing, unknown and ended tokens without falling back to the pool', async () => {
    const entry = linkEntry();
    let ended!: TransactionToken;
    await transactions.run(async (tx) => {
      ended = tx;
    });
    const database = target.connection.db;
    const poolInsert = database.insert;
    let poolInserts = 0;
    database.insert = ((...args: Parameters<typeof poolInsert>) => {
      poolInserts++;
      return poolInsert.apply(database, args);
    }) as typeof poolInsert;
    try {
      await assert.rejects(writer.record(entry, undefined as never), AuditTransactionRequiredError);
      await assert.rejects(writer.record(entry, {} as TransactionToken), {
        name: TransactionContextError.name,
        message: 'Unknown transaction context.',
      });
      await assert.rejects(writer.record(entry, ended), {
        name: TransactionContextError.name,
        message: 'Transaction context is no longer active.',
      });
      assert.equal(poolInserts, 0);
    } finally {
      database.insert = poolInsert;
    }
    assert.deepEqual(await state(), { version: 1, links: 0, audit: 0 });
  });

  it('enforces Phase 1 metadata, action subjects, details and the case foreign key', async () => {
    const entry = linkEntry();
    const invalid = [
      { action: 'investigation.unknown' },
      { actor: { ...actor, entityType: 'User' } },
      { actorKind: 'UNKNOWN' },
      { schemaVersion: 2 },
      { source: 'worker' },
      { correlationId: 'not-uuid' },
      { subject: { entityType: 'UUT', id: uutId }, caseId: null },
      { caseId: null },
      { caseId: newEntityId<'InvestigationCase'>() },
      { details: null },
      { details: [] },
      { details: { ...entry.details, secret: 'synthetic' } },
      { details: { ...entry.details, attemptId: 'invalid' } },
      { details: { ...entry.details, role: 'INVALID' } },
      { details: { ...entry.details, versionBefore: '1' } },
      { details: { ...entry.details, versionBefore: 1.5, versionAfter: 2.5 } },
      { details: { ...entry.details, versionAfter: 4 } },
      { details: { ...entry.details, versionBefore: 2147483647, versionAfter: 2147483648 } },
    ];
    for (const patch of invalid) {
      await assert.rejects(
        transactions.run((tx) =>
          writer.record({ ...entry, ...patch } as InvestigationAuditEntry, tx),
        ),
        (error) => pgErrorCode(error) === '23514',
        JSON.stringify(patch),
      );
    }
    const missingCase = newEntityId<'InvestigationCase'>();
    await assert.rejects(
      transactions.run((tx) =>
        writer.record(
          { ...entry, caseId: missingCase, subject: { ...entry.subject, id: missingCase } },
          tx,
        ),
      ),
      (error) => pgErrorCode(error) === '23503',
    );
    assert.deepEqual(await state(), { version: 1, links: 0, audit: 0 });
  });

  const writeLink = async (tx: TransactionToken) => {
    const db = executorOf(persistence, tx as unknown as TransactionContext);
    await db.execute(
      sql`update investigation.investigation_case set version = version + 1 where id = ${caseId}`,
    );
    await db.execute(sql`
      insert into investigation.case_test_attempt_link (case_id, attempt_id, uut_id, role, linked_at)
      values (${caseId}, ${testAttemptId}, ${uutId}, 'RETEST', ${occurredAt})
    `);
  };

  it('rolls back domain writes when PostgreSQL rejects the subsequent audit insert', async () => {
    const entry = linkEntry();
    await assert.rejects(
      transactions.run(async (tx) => {
        await writeLink(tx);
        await writer.record({ ...entry, details: { ...entry.details, versionAfter: 3 } }, tx);
      }),
      (error) => pgErrorCode(error) === '23514',
    );
    assert.deepEqual(await state(), { version: 1, links: 0, audit: 0 });
  });

  it('rolls back domain and audit rows after insertion, including on a deferred commit failure', async () => {
    const baseline = { version: 1, links: 0, audit: 0 };
    await assert.rejects(
      transactions.run(async (tx) => {
        await writeLink(tx);
        await writer.record(linkEntry(), tx);
        assert.deepEqual(await state(), baseline, 'uncommitted writes must be invisible');
        throw new Error('synthetic failure after audit insert');
      }),
      /synthetic failure after audit insert/,
    );
    assert.deepEqual(await state(), baseline);

    const pool = target.connection.pool;
    await pool.query(`
      create function investigation.wp04_reject_commit() returns trigger language plpgsql as $$
      begin
        raise exception 'synthetic audit commit failure' using errcode = '23514';
      end
      $$;
      create constraint trigger wp04_reject_commit after insert on investigation.audit_record
        deferrable initially deferred for each row execute function investigation.wp04_reject_commit();
    `);
    try {
      let inserted = false;
      await assert.rejects(
        transactions.run(async (tx) => {
          await writeLink(tx);
          await writer.record(linkEntry(), tx);
          inserted = true;
        }),
        (error) => pgErrorCode(error) === '23514',
      );
      assert.ok(inserted, 'audit insertion returned before the deferred check failed');
      assert.deepEqual(await state(), baseline);
    } finally {
      await pool.query(`
        drop trigger wp04_reject_commit on investigation.audit_record;
        drop function investigation.wp04_reject_commit();
      `);
    }
  });

  it('commits all four entry shapes and rejects row updates, deletes and table truncation', async () => {
    const expected = entries();
    await transactions.run(async (tx) => {
      await writeLink(tx);
      for (const entry of expected) await writer.record(entry, tx);
    });
    const result = await observer.pool.query(
      'select * from investigation.audit_record order by action',
    );
    for (const entry of expected) {
      const row = result.rows.find((r) => r.audit_id === entry.auditId);
      assert.deepEqual(row, {
        audit_id: entry.auditId,
        action: entry.action,
        actor_id: entry.actor.id,
        actor_type: entry.actor.entityType,
        actor_kind: entry.actorKind,
        subject_id: entry.subject.id,
        subject_type: entry.subject.entityType,
        case_id: entry.caseId,
        occurred_at: new Date(entry.occurredAt),
        correlation_id: correlationId,
        causation_id: null,
        source: entry.source,
        schema_version: 1,
        details: entry.details,
      });
    }
    for (const statement of [
      "update investigation.audit_record set source = 'api'",
      'delete from investigation.audit_record',
      'truncate investigation.audit_record',
    ]) {
      await assert.rejects(
        observer.pool.query(statement),
        (error) => pgErrorCode(error) === '23001',
      );
    }
    assert.deepEqual(await state(), { version: 2, links: 1, audit: 4 });
  });
});
