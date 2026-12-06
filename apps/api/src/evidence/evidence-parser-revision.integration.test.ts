import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { applyScripts, createPersistenceHandle, MigrationError } from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import { LEGACY_UNKNOWN_PARSER_REVISION, PARSER_REVISION } from '@sdris/evidence';
import { createEvidenceModule } from '@sdris/evidence/composition';

/**
 * Migration 0005 (parser revision) and its persistence behaviour, against real PostgreSQL. Synthetic data only.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../infrastructure/database/migrations');
const sha = (file: string): string =>
  createHash('sha256')
    .update(readFileSync(path.join(MIGRATIONS, file)))
    .digest('hex');

/** SHA-256 of the migrations applied before 0005, as committed: they must never change. */
const APPLIED_BEFORE_0005: Readonly<Record<string, string>> = {
  '0001_create_bounded_context_schemas.sql':
    'c9add3b033050413c54e851957ba9fdec6e3513ffc35668bb1c4b6aba916847b',
  '0002_create_investigation_case_tables.sql':
    'b4914ddb67a28615d9342ebac4bbcada02fa8ccbbaea28f0f0721ff61eac0f49',
  '0003_create_investigation_audit_record.sql':
    'ef9bb3f9dce6b953bd7b89dbe621e4b16e569643dfe1b58342880849f35540ad',
  '0004_create_evidence_import_tables.sql':
    'd3011b8acf7038ef6d195489b46c6354ea14b845c33c4a4ec672018b17c206c3',
};

/** A scratch migrations directory holding only the files up to and including `last`. */
const upTo = (last: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sdris-0005-'));
  for (const file of readdirSync(MIGRATIONS).filter((f) => f <= last)) {
    cpSync(path.join(MIGRATIONS, file), path.join(dir, file));
  }
  return dir;
};

const LOG = `[ 5120.33] EDAC MC0: 1 CE memory read error on DIMM_A1 (channel:0 slot:0)\n`;

describe('migration 0005: previously applied migrations are unchanged', () => {
  it('keeps the committed checksum of every migration applied before 0005', () => {
    for (const [file, expected] of Object.entries(APPLIED_BEFORE_0005))
      assert.equal(sha(file), expected, file);
  });
});

describe('migration 0005 on a database already at 0004 (upgrade)', () => {
  let target: IsolatedDatabase;
  const q = async (text: string, values: unknown[] = []) =>
    (await target.connection.pool.query(text, values)).rows;
  const legacyId = randomUUID();
  const batchId = randomUUID();

  before(async () => {
    target = await createIsolatedDatabase();
    assert.deepEqual(
      await applyScripts(
        target.connection.pool,
        'migration',
        upTo('0004_create_evidence_import_tables.sql'),
      ),
      Object.keys(APPLIED_BEFORE_0005),
    );
    // A log imported before the revision was recorded (0004 schema has no such column).
    await q(
      `insert into evidence.import_batch (id, method, created_at, identity_status) values ($1, 'RAW_TEXT', now(), 'UNKNOWN')`,
      [batchId],
    );
    await q(
      `insert into evidence.imported_log (id, batch_id, source_kind, name, size_bytes, sha256, content, line_count,
         recognized_line_count, status, created_at)
       values ($1, $2, 'PASTED_TEXT', 'pasted-text', 3, $3, 'abc', 1, 0, 'ANALYZED', now())`,
      [legacyId, batchId, '0'.repeat(64)],
    );
  });
  after(async () => {
    await target.drop();
  });

  it('applies only 0005 and gives the existing row the explicit legacy-unknown value without rewriting it', async () => {
    const applied = await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
    assert.deepEqual(applied, ['0005_add_evidence_parser_revision.sql']);
    const rows = await q('select parser_revision from evidence.imported_log where id = $1', [
      legacyId,
    ]);
    assert.equal(rows[0]?.parser_revision, LEGACY_UNKNOWN_PARSER_REVISION);
  });

  it('leaves no default: an insert that does not state its revision fails instead of being labelled', async () => {
    const column = await q(
      `select is_nullable, column_default from information_schema.columns
       where table_schema = 'evidence' and table_name = 'imported_log' and column_name = 'parser_revision'`,
    );
    assert.deepEqual(column, [{ is_nullable: 'NO', column_default: null }]);
    await assert.rejects(
      q(
        `insert into evidence.imported_log (id, batch_id, source_kind, name, size_bytes, sha256, content, line_count,
           recognized_line_count, status, created_at)
         values ($1, $2, 'PASTED_TEXT', 'x', 1, $3, 'a', 1, 0, 'ANALYZED', now())`,
        [randomUUID(), batchId, '1'.repeat(64)],
      ),
      /parser_revision/,
    );
    await assert.rejects(
      q(
        `insert into evidence.imported_log (id, batch_id, source_kind, name, size_bytes, sha256, parser_revision, content,
           line_count, recognized_line_count, status, created_at)
         values ($1, $2, 'PASTED_TEXT', 'x', 1, $3, '   ', 'a', 1, 0, 'ANALYZED', now())`,
        [randomUUID(), batchId, '2'.repeat(64)],
      ),
      /not_blank|check/,
    );
  });

  it('keeps the revision immutable with the row (existing trigger), including the legacy marker', async () => {
    await assert.rejects(
      q(`update evidence.imported_log set parser_revision = 'x' where id = $1`, [legacyId]),
      /immutable|restrict/i,
    );
    await assert.rejects(
      q(`delete from evidence.imported_log where id = $1`, [legacyId]),
      /immutable|restrict/i,
    );
  });

  it('is repeatable and does not re-apply', async () => {
    assert.deepEqual(await applyScripts(target.connection.pool, 'migration', MIGRATIONS), []);
  });

  it('rejects an edited 0004 after the upgrade (checksum guard still protects applied migrations)', async () => {
    const dir = upTo('0005_add_evidence_parser_revision.sql');
    const file = path.join(dir, '0004_create_evidence_import_tables.sql');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n-- edited`);
    await assert.rejects(
      applyScripts(target.connection.pool, 'migration', dir),
      (e: unknown) => e instanceof MigrationError && e.code === 'CHECKSUM_MISMATCH',
    );
  });
});

describe('migration 0005 on a fresh database, and parser-revision persistence', () => {
  let target: IsolatedDatabase;
  const q = async (text: string, values: unknown[] = []) =>
    (await target.connection.pool.query(text, values)).rows;

  before(async () => {
    target = await createIsolatedDatabase();
    assert.deepEqual(
      (await applyScripts(target.connection.pool, 'migration', MIGRATIONS)).slice(-1),
      ['0005_add_evidence_parser_revision.sql'],
    );
  });
  after(async () => {
    await target.drop();
  });

  it('persists the revision the code actually ran, and exposes it on the log and on each of its findings', async () => {
    const evidence = createEvidenceModule(createPersistenceHandle(target.connection));
    const batch = await evidence.imports.importText({ text: LOG });
    const log = batch.logs[0];
    assert.equal(log?.parserRevision, PARSER_REVISION);
    assert.ok((log?.findings.length ?? 0) > 0);
    assert.ok(log?.findings.every((f) => f.parserRevision === PARSER_REVISION));
    const stored = await q('select parser_revision from evidence.imported_log where id = $1', [
      log?.id,
    ]);
    assert.equal(stored[0]?.parser_revision, PARSER_REVISION);
    const reread = await evidence.imports.getBatch(batch.id);
    assert.equal(reread?.logs[0]?.parserRevision, PARSER_REVISION);
    const finding = await evidence.imports.getFinding(log?.findings[0]?.id ?? '');
    assert.equal(finding?.parserRevision, PARSER_REVISION);
  });

  it('re-importing the same content under a new revision adds a new analysis and never overwrites the earlier one', async () => {
    const handle = createPersistenceHandle(target.connection);
    const v1 = createEvidenceModule(handle, {
      parserRevisionForTests: 'sdris-evidence-rules/test-1',
    });
    const v2 = createEvidenceModule(handle, {
      parserRevisionForTests: 'sdris-evidence-rules/test-2',
    });
    const text = `${LOG}[ 1.0] EDAC MC0: 1 UE memory read error on DIMM_A1\n`;
    const first = await v1.imports.importText({ text });
    const second = await v2.imports.importText({ text });
    assert.notEqual(first.logs[0]?.id, second.logs[0]?.id);
    assert.equal(first.logs[0]?.sha256, second.logs[0]?.sha256);
    assert.equal(second.logs[0]?.duplicateOfLogId, first.logs[0]?.id);
    const earlier = await v2.imports.getBatch(first.id);
    assert.equal(earlier?.logs[0]?.parserRevision, 'sdris-evidence-rules/test-1');
    assert.deepEqual(earlier, first);
    assert.equal(second.logs[0]?.parserRevision, 'sdris-evidence-rules/test-2');
    assert.ok(
      second.logs[0]?.findings.every((f) => f.parserRevision === 'sdris-evidence-rules/test-2'),
    );
    const rows = await q(
      'select parser_revision, count(*)::int as n from evidence.imported_log where sha256 = $1 group by 1 order by 1',
      [first.logs[0]?.sha256],
    );
    assert.deepEqual(rows, [
      { parser_revision: 'sdris-evidence-rules/test-1', n: 1 },
      { parser_revision: 'sdris-evidence-rules/test-2', n: 1 },
    ]);
  });

  it('traces parsed results and unparsed sections to their revision through the log id', async () => {
    const evidence = createEvidenceModule(createPersistenceHandle(target.connection), {
      parserRevisionForTests: 'sdris-evidence-rules/trace',
    });
    const batch = await evidence.imports.importText({
      text: 'IST Summary\nmemtest86 ..... FAIL\nrandom unclassified words\n',
    });
    const logId = batch.logs[0]?.id;
    const rows = await q(
      `select t.test_name, l.parser_revision from evidence.parsed_test_result t
       join evidence.imported_log l on l.id = t.log_id where l.id = $1`,
      [logId],
    );
    assert.deepEqual(rows, [
      { test_name: 'memtest86', parser_revision: 'sdris-evidence-rules/trace' },
    ]);
  });
});
