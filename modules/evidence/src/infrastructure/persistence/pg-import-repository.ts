import { sql } from 'drizzle-orm';
import { executorOf, unitOfWorkOf, type PersistenceHandle } from '@sdris/database';
import type {
  FindingDraftDto,
  FindingStatusDto,
  ImportBatchDto,
  ImportBatchSummaryDto,
  ImportedLogDto,
  ParsedTestResultDto,
  UnparsedSectionDto,
} from '../../public/import-dto';
import type { ImportRepository, NewImportBatch } from '../../application/ports';

type Row = Record<string, unknown>;

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value);
const str = (value: unknown): string => String(value);
const strOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const num = (value: unknown): number => Number(value);
const strings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.map((v) => String(v)) : [];

const FINDING_SELECT = sql`
  select f.id, f.batch_id, f.log_id, f.rule_id, f.origin, f.category, f.subcategory, f.severity, f.confidence,
         f.description, f.location_kind, f.location_label, f.occurrence_count, f.status, f.limitations, f.case_id,
         e.id as evidence_id, e.content_sha256, e.line_start, e.line_end, e.excerpt, l.name as source_name,
         l.parser_revision
  from evidence.finding_draft f
  join evidence.evidence_reference e on e.finding_id = f.id
  join evidence.imported_log l on l.id = f.log_id`;

function findingDto(row: Row): FindingDraftDto {
  const kind = strOrNull(row.location_kind);
  const label = strOrNull(row.location_label);
  return {
    id: str(row.id),
    batchId: str(row.batch_id),
    logId: str(row.log_id),
    ruleId: str(row.rule_id),
    parserRevision: str(row.parser_revision),
    origin: str(row.origin) as FindingDraftDto['origin'],
    category: str(row.category),
    subcategory: str(row.subcategory),
    severity: str(row.severity) as FindingDraftDto['severity'],
    confidence: str(row.confidence) as FindingDraftDto['confidence'],
    description: str(row.description),
    location: kind !== null && label !== null ? { kind, label } : null,
    occurrenceCount: num(row.occurrence_count),
    status: str(row.status) as FindingStatusDto,
    limitations: strings(row.limitations),
    caseId: strOrNull(row.case_id),
    evidence: {
      id: str(row.evidence_id),
      logId: str(row.log_id),
      sourceName: str(row.source_name),
      contentSha256: str(row.content_sha256),
      lineStart: num(row.line_start),
      lineEnd: num(row.line_end),
      excerpt: str(row.excerpt),
    },
  };
}

/** PostgreSQL adapter for the Evidence context's import records (schema `evidence`). */
export class PgImportRepository implements ImportRepository {
  constructor(private readonly persistence: PersistenceHandle) {}

  private get db() {
    return executorOf(this.persistence);
  }

  async findEarliestLogsBySha256(hashes: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    for (const hash of new Set(hashes)) {
      const result = await this.db.execute(
        sql`select id from evidence.imported_log where sha256 = ${hash} order by created_at asc, id asc limit 1`,
      );
      const row = result.rows[0] as Row | undefined;
      if (row) found.set(hash, str(row.id));
    }
    return found;
  }

  async saveBatch(batch: NewImportBatch): Promise<void> {
    await unitOfWorkOf(this.persistence).run(async (tx) => {
      const x = executorOf(this.persistence, tx);
      await x.execute(sql`
        insert into evidence.import_batch
          (id, method, label, archive_name, created_at, identity_status, serial_number, part_number, rejected_entries)
        values (${batch.id}, ${batch.method}, ${batch.label}, ${batch.archiveName}, ${batch.createdAt},
                ${batch.identityStatus}, ${batch.serialNumber}, ${batch.partNumber},
                ${JSON.stringify(batch.rejectedEntries)}::jsonb)`);
      for (const log of batch.logs) {
        await x.execute(sql`
          insert into evidence.imported_log
            (id, batch_id, source_kind, name, archive_name, size_bytes, sha256, parser_revision, content, line_count,
             recognized_line_count, detected_kinds, status, duplicate_of_log_id, created_at)
          values (${log.id}, ${batch.id}, ${log.sourceKind}, ${log.name}, ${log.archiveName}, ${log.content.length},
                  ${log.sha256}, ${log.parserRevision}, ${log.content}, ${log.analysis.lineCount}, ${log.analysis.recognizedLineCount},
                  ${JSON.stringify(log.analysis.detectedKinds)}::jsonb, ${log.status}, ${log.duplicateOfLogId},
                  ${batch.createdAt})`);
        for (const [i, result] of log.analysis.testResults.entries()) {
          await x.execute(sql`
            insert into evidence.parsed_test_result
              (id, log_id, stage, test_name, result, scope, line_start, line_end, excerpt)
            values (${log.testResultIds[i]}, ${log.id}, ${result.stage}, ${result.testName}, ${result.result},
                    ${result.scope}, ${result.evidence.lineStart}, ${result.evidence.lineEnd}, ${result.evidence.excerpt})`);
        }
        for (const [i, section] of log.analysis.unparsed.entries()) {
          await x.execute(sql`
            insert into evidence.unparsed_section (id, log_id, reason, line_start, line_end, excerpt)
            values (${log.unparsedIds[i]}, ${log.id}, ${section.reason}, ${section.lineStart}, ${section.lineEnd},
                    ${section.excerpt})`);
        }
        for (const [i, finding] of log.analysis.findings.entries()) {
          await x.execute(sql`
            insert into evidence.finding_draft
              (id, batch_id, log_id, rule_id, origin, category, subcategory, severity, confidence, description,
               location_kind, location_label, occurrence_count, limitations, status, created_at)
            values (${log.findingIds[i]}, ${batch.id}, ${log.id}, ${finding.ruleId}, ${finding.origin},
                    ${finding.category}, ${finding.subcategory}, ${finding.severity}, ${finding.confidence},
                    ${finding.description}, ${finding.location?.kind ?? null}, ${finding.location?.label ?? null},
                    ${finding.occurrenceCount}, ${JSON.stringify(finding.limitations)}::jsonb, 'DRAFT',
                    ${batch.createdAt})`);
          await x.execute(sql`
            insert into evidence.evidence_reference
              (id, finding_id, log_id, content_sha256, line_start, line_end, excerpt)
            values (${log.evidenceReferenceIds[i]}, ${log.findingIds[i]}, ${log.id}, ${log.sha256},
                    ${finding.evidence.lineStart}, ${finding.evidence.lineEnd}, ${finding.evidence.excerpt})`);
        }
      }
    });
  }

  async getBatch(id: string): Promise<ImportBatchDto | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const batchRow = (
      await this.db.execute(sql`select * from evidence.import_batch where id = ${id}`)
    ).rows[0] as Row | undefined;
    if (!batchRow) return null;
    const logRows = (
      await this.db.execute(sql`
        select id, source_kind, name, archive_name, size_bytes, sha256, parser_revision, line_count, recognized_line_count,
               detected_kinds, status, duplicate_of_log_id
        from evidence.imported_log where batch_id = ${id} order by created_at asc, name asc, id asc`)
    ).rows as Row[];
    const tests = (
      await this.db.execute(sql`
        select t.* from evidence.parsed_test_result t join evidence.imported_log l on l.id = t.log_id
        where l.batch_id = ${id} order by t.line_start asc, t.id asc`)
    ).rows as Row[];
    const unparsed = (
      await this.db.execute(sql`
        select u.* from evidence.unparsed_section u join evidence.imported_log l on l.id = u.log_id
        where l.batch_id = ${id} order by u.line_start asc, u.id asc`)
    ).rows as Row[];
    const findings = (
      await this.db.execute(
        sql`${FINDING_SELECT} where f.batch_id = ${id} order by e.line_start asc, f.id asc`,
      )
    ).rows as Row[];

    const logs: ImportedLogDto[] = logRows.map((row) => {
      const logId = str(row.id);
      return {
        id: logId,
        sourceKind: str(row.source_kind) as ImportedLogDto['sourceKind'],
        name: str(row.name),
        archiveName: strOrNull(row.archive_name),
        sizeBytes: num(row.size_bytes),
        sha256: str(row.sha256),
        parserRevision: str(row.parser_revision),
        lineCount: num(row.line_count),
        recognizedLineCount: num(row.recognized_line_count),
        detectedKinds: strings(row.detected_kinds),
        status: str(row.status) as ImportedLogDto['status'],
        duplicateOfLogId: strOrNull(row.duplicate_of_log_id),
        unparsed: unparsed
          .filter((u) => str(u.log_id) === logId)
          .map((u): UnparsedSectionDto => ({
            reason: str(u.reason),
            lineStart: num(u.line_start),
            lineEnd: num(u.line_end),
            excerpt: str(u.excerpt),
          })),
        testResults: tests
          .filter((t) => str(t.log_id) === logId)
          .map((t): ParsedTestResultDto => ({
            id: str(t.id),
            logId,
            stage: str(t.stage) as ParsedTestResultDto['stage'],
            testName: str(t.test_name),
            result: str(t.result) as ParsedTestResultDto['result'],
            scope: str(t.scope) as ParsedTestResultDto['scope'],
            lineStart: num(t.line_start),
            lineEnd: num(t.line_end),
            excerpt: str(t.excerpt),
          })),
        findings: findings.filter((f) => str(f.log_id) === logId).map(findingDto),
      };
    });
    const rejected = batchRow.rejected_entries;
    return {
      id: str(batchRow.id),
      method: str(batchRow.method) as ImportBatchDto['method'],
      label: strOrNull(batchRow.label),
      archiveName: strOrNull(batchRow.archive_name),
      createdAt: iso(batchRow.created_at),
      identityStatus: str(batchRow.identity_status) as ImportBatchDto['identityStatus'],
      serialNumber: strOrNull(batchRow.serial_number),
      partNumber: strOrNull(batchRow.part_number),
      caseId: strOrNull(batchRow.case_id),
      rejectedEntries: Array.isArray(rejected)
        ? rejected.map((r) => {
            const o = r as Row;
            return { name: str(o.name), reason: str(o.reason), detail: str(o.detail) };
          })
        : [],
      logs,
    };
  }

  listBatches(limit: number): Promise<readonly ImportBatchSummaryDto[]> {
    return this.summaries(null, limit);
  }

  listBatchesByCase(caseId: string, limit: number): Promise<readonly ImportBatchSummaryDto[]> {
    return this.summaries(caseId, limit);
  }

  private async summaries(
    caseId: string | null,
    limit: number,
  ): Promise<readonly ImportBatchSummaryDto[]> {
    const where = caseId === null ? sql`true` : sql`b.case_id = ${caseId}`;
    const rows = (
      await this.db.execute(sql`
        select b.id, b.method, b.label, b.created_at, b.identity_status, b.serial_number, b.case_id,
               (select count(*) from evidence.imported_log l where l.batch_id = b.id) as log_count,
               (select count(*) from evidence.finding_draft f where f.batch_id = b.id) as finding_count,
               (select count(*) from evidence.parsed_test_result t join evidence.imported_log l2 on l2.id = t.log_id
                 where l2.batch_id = b.id and t.result = 'FAIL') as failed_test_count
        from evidence.import_batch b where ${where} order by b.created_at desc, b.id desc limit ${limit}`)
    ).rows as Row[];
    return rows.map((row) => ({
      id: str(row.id),
      method: str(row.method) as ImportBatchSummaryDto['method'],
      label: strOrNull(row.label),
      createdAt: iso(row.created_at),
      identityStatus: str(row.identity_status) as ImportBatchSummaryDto['identityStatus'],
      serialNumber: strOrNull(row.serial_number),
      logCount: num(row.log_count),
      findingCount: num(row.finding_count),
      failedTestCount: num(row.failed_test_count),
      caseId: strOrNull(row.case_id),
    }));
  }

  async getFinding(id: string): Promise<FindingDraftDto | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const row = (await this.db.execute(sql`${FINDING_SELECT} where f.id = ${id}`)).rows[0] as
      Row | undefined;
    return row ? findingDto(row) : null;
  }

  async setFindingStatus(
    id: string,
    status: Exclude<FindingStatusDto, 'DRAFT'>,
    at: Date,
  ): Promise<FindingDraftDto | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const updated = await this.db.execute(
      sql`update evidence.finding_draft set status = ${status}, status_changed_at = ${at} where id = ${id} returning id`,
    );
    return updated.rows.length === 0 ? null : this.getFinding(id);
  }

  async linkBatchToCase(batchId: string, caseId: string): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(batchId)) return false;
    return unitOfWorkOf(this.persistence).run(async (tx) => {
      const x = executorOf(this.persistence, tx);
      const updated = await x.execute(
        sql`update evidence.import_batch set case_id = ${caseId} where id = ${batchId} returning id`,
      );
      if (updated.rows.length === 0) return false;
      await x.execute(
        sql`update evidence.finding_draft set case_id = ${caseId} where batch_id = ${batchId}`,
      );
      return true;
    });
  }
}
