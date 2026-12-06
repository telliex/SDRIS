import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { FindingDraftDto, ImportBatchDto } from '../public/import-dto';
import {
  DEFAULT_IMPORT_LIMITS,
  ImportRejectedError,
  type ImportRejectionCode,
} from '../domain/import-errors';
import { buildZip } from '../testing/zip-builder';
import { createImportService } from './import-service';
import type { ImportRepository, NewImportBatch } from './ports';

/** In-memory repository: mirrors what the PostgreSQL adapter stores, enough to exercise the service. */
class MemoryRepository implements ImportRepository {
  readonly batches: NewImportBatch[] = [];
  readonly decisions = new Map<string, 'ACCEPTED' | 'REJECTED'>();
  readonly links = new Map<string, string>();

  async findEarliestLogsBySha256(hashes: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    for (const batch of this.batches) {
      for (const log of batch.logs) {
        if (hashes.includes(log.sha256) && !found.has(log.sha256)) found.set(log.sha256, log.id);
      }
    }
    return found;
  }
  async saveBatch(batch: NewImportBatch): Promise<void> {
    this.batches.push(batch);
  }
  async getBatch(id: string): Promise<ImportBatchDto | null> {
    const batch = this.batches.find((b) => b.id === id);
    if (!batch) return null;
    return {
      id: batch.id,
      method: batch.method,
      label: batch.label,
      archiveName: batch.archiveName,
      createdAt: batch.createdAt.toISOString(),
      identityStatus: batch.identityStatus,
      serialNumber: batch.serialNumber,
      partNumber: batch.partNumber,
      caseId: this.links.get(batch.id) ?? null,
      rejectedEntries: batch.rejectedEntries,
      logs: batch.logs.map((log) => ({
        id: log.id,
        sourceKind: log.sourceKind,
        name: log.name,
        archiveName: log.archiveName,
        sizeBytes: log.content.length,
        sha256: log.sha256,
        parserRevision: log.parserRevision,
        lineCount: log.analysis.lineCount,
        recognizedLineCount: log.analysis.recognizedLineCount,
        detectedKinds: log.analysis.detectedKinds,
        status: log.status,
        duplicateOfLogId: log.duplicateOfLogId,
        unparsed: log.analysis.unparsed,
        testResults: log.analysis.testResults.map((t, i) => ({
          id: log.testResultIds[i] as string,
          logId: log.id,
          stage: t.stage,
          testName: t.testName,
          result: t.result,
          scope: t.scope,
          lineStart: t.evidence.lineStart,
          lineEnd: t.evidence.lineEnd,
          excerpt: t.evidence.excerpt,
        })),
        findings: log.analysis.findings.map((f, i): FindingDraftDto => ({
          id: log.findingIds[i] as string,
          batchId: batch.id,
          logId: log.id,
          ruleId: f.ruleId,
          parserRevision: log.parserRevision,
          origin: f.origin,
          category: f.category,
          subcategory: f.subcategory,
          severity: f.severity,
          confidence: f.confidence,
          description: f.description,
          location: f.location,
          occurrenceCount: f.occurrenceCount,
          status: this.decisions.get(log.findingIds[i] as string) ?? 'DRAFT',
          limitations: f.limitations,
          caseId: this.links.get(batch.id) ?? null,
          evidence: {
            id: log.evidenceReferenceIds[i] as string,
            logId: log.id,
            sourceName: log.name,
            contentSha256: log.sha256,
            lineStart: f.evidence.lineStart,
            lineEnd: f.evidence.lineEnd,
            excerpt: f.evidence.excerpt,
          },
        })),
      })),
    };
  }
  async listBatches() {
    return [];
  }
  async listBatchesByCase() {
    return [];
  }
  async getFinding(id: string): Promise<FindingDraftDto | null> {
    for (const batch of this.batches) {
      const dto = await this.getBatch(batch.id);
      const found = dto?.logs.flatMap((l) => l.findings).find((f) => f.id === id);
      if (found) return found;
    }
    return null;
  }
  async setFindingStatus(id: string, status: 'ACCEPTED' | 'REJECTED') {
    if ((await this.getFinding(id)) === null) return null;
    this.decisions.set(id, status);
    return this.getFinding(id);
  }
  async linkBatchToCase(batchId: string, caseId: string): Promise<boolean> {
    if (!this.batches.some((b) => b.id === batchId)) return false;
    this.links.set(batchId, caseId);
    return true;
  }
}

const setup = (limits = DEFAULT_IMPORT_LIMITS) => {
  const repository = new MemoryRepository();
  const service = createImportService({
    repository,
    limits,
    now: () => new Date('2026-12-07T10:00:00.000Z'),
  });
  return { repository, service };
};

const refuses = async (work: Promise<unknown>, code: ImportRejectionCode) => {
  await assert.rejects(
    work,
    (error: unknown) => error instanceof ImportRejectedError && error.code === code,
    `expected ${code}`,
  );
};

const EDAC = '[ 5120.33] EDAC MC0: 1 CE memory read error on DIMM_A1 (channel:0 slot:0)\n';
const SEL =
  '   2 | 12/01/2026 | 02:14:52 | Memory #0x87 | Uncorrectable ECC (DIMM_A1) | Asserted\n';

describe('raw text import', () => {
  it('imports pasted text without SN/PN and leaves the findings unassociated', async () => {
    const { service } = setup();
    const batch = await service.importText({ text: EDAC + SEL });
    assert.equal(batch.method, 'RAW_TEXT');
    assert.equal(batch.identityStatus, 'UNKNOWN');
    assert.equal(batch.serialNumber, null);
    assert.equal(batch.caseId, null);
    const log = batch.logs[0];
    assert.equal(log?.sourceKind, 'PASTED_TEXT');
    assert.equal(log?.name, 'pasted-text');
    assert.equal(log?.findings.length, 2);
    assert.ok(log?.findings.every((f) => f.status === 'DRAFT' && f.caseId === null));
    assert.equal(
      log?.sha256,
      createHash('sha256')
        .update(EDAC + SEL)
        .digest('hex'),
    );
    assert.equal(log?.findings[0]?.evidence.sourceName, 'pasted-text');
  });

  it('marks declared identifiers as unverified rather than trusting them', async () => {
    const { service } = setup();
    const batch = await service.importText({
      text: EDAC,
      serialNumber: ' SYN-0001 ',
      partNumber: '',
    });
    assert.equal(batch.identityStatus, 'DECLARED_UNVERIFIED');
    assert.equal(batch.serialNumber, 'SYN-0001');
    assert.equal(batch.partNumber, null);
  });

  it('refuses empty, oversized and badly labelled input', async () => {
    const { service } = setup({ ...DEFAULT_IMPORT_LIMITS, maxPasteBytes: 100 });
    await refuses(service.importText({ text: '   \n' }), 'EMPTY_BATCH');
    await refuses(service.importText({ text: 'x'.repeat(101) }), 'INPUT_TOO_LARGE');
    await refuses(
      service.importText({ text: EDAC, serialNumber: 'a'.repeat(200) }),
      'INVALID_INPUT',
    );
    await refuses(service.importText({ text: EDAC, label: 'bad\u0000label' }), 'INVALID_INPUT');
  });

  it('records unknown content explicitly and does not fail', async () => {
    const { service } = setup();
    const batch = await service.importText({ text: 'nothing structured here' });
    assert.equal(batch.logs[0]?.findings.length, 0);
    assert.equal(batch.logs[0]?.unparsed[0]?.reason, 'NO_RECOGNIZED_CONTENT');
  });
});

describe('multi-file import', () => {
  it('stores every file in one batch with its own provenance', async () => {
    const { service } = setup();
    const batch = await service.importFiles({
      files: [
        { name: 'dmesg.txt', content: Buffer.from(EDAC) },
        { name: 'C:\\temp\\sel.log', content: Buffer.from(SEL) },
      ],
    });
    assert.equal(batch.method, 'MULTI_FILE');
    assert.deepEqual(
      batch.logs.map((l) => [l.name, l.sourceKind]),
      [
        ['dmesg.txt', 'UPLOADED_FILE'],
        ['sel.log', 'UPLOADED_FILE'],
      ],
    );
    assert.ok(batch.logs.every((l) => l.findings.length === 1));
  });

  it('records unsupported and empty files but goes ahead with the supported ones', async () => {
    const { service } = setup();
    const batch = await service.importFiles({
      files: [
        { name: 'dmesg.txt', content: Buffer.from(EDAC) },
        { name: 'tool.exe', content: Buffer.from('MZ') },
        { name: 'empty.log', content: Buffer.alloc(0) },
      ],
    });
    assert.equal(batch.logs.length, 1);
    assert.deepEqual(
      batch.rejectedEntries.map((r) => [r.name, r.reason]),
      [
        ['tool.exe', 'UNSUPPORTED_FILE_TYPE'],
        ['empty.log', 'EMPTY_FILE'],
      ],
    );
  });

  it('refuses a batch with no supported file, too many files and size violations', async () => {
    const { service } = setup({
      ...DEFAULT_IMPORT_LIMITS,
      maxFiles: 2,
      maxFileBytes: 50,
      maxBatchBytes: 80,
    });
    await refuses(service.importFiles({ files: [] }), 'EMPTY_BATCH');
    await refuses(
      service.importFiles({ files: [{ name: 'a.exe', content: Buffer.from('x') }] }),
      'NO_SUPPORTED_FILES',
    );
    await refuses(
      service.importFiles({
        files: ['a', 'b', 'c'].map((n) => ({ name: `${n}.txt`, content: Buffer.from('x') })),
      }),
      'TOO_MANY_FILES',
    );
    await refuses(
      service.importFiles({ files: [{ name: 'a.txt', content: Buffer.alloc(51, 65) }] }),
      'INPUT_TOO_LARGE',
    );
    await refuses(
      service.importFiles({
        files: [
          { name: 'a.txt', content: Buffer.alloc(45, 65) },
          { name: 'b.txt', content: Buffer.alloc(45, 65) },
        ],
      }),
      'BATCH_TOO_LARGE',
    );
    await refuses(
      service.importFiles({ files: [{ name: '..', content: Buffer.from('x') }] }),
      'INVALID_INPUT',
    );
  });

  it('keeps a binary file as an UNSUPPORTED record instead of failing the batch', async () => {
    const { service } = setup();
    const batch = await service.importFiles({
      files: [
        { name: 'dmesg.txt', content: Buffer.from(EDAC) },
        { name: 'core.log', content: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1]) },
      ],
    });
    assert.deepEqual(
      batch.logs.map((l) => l.status),
      ['ANALYZED', 'UNSUPPORTED'],
    );
    assert.equal(batch.logs[1]?.unparsed[0]?.reason, 'BINARY_CONTENT');
  });
});

describe('ZIP import', () => {
  it('extracts supported logs with the archive and entry path as provenance', async () => {
    const { service } = setup();
    const zip = buildZip([
      { name: 'collection/dmesg.txt', data: EDAC },
      { name: 'collection/sel.log', data: SEL },
      { name: 'collection/readme.pdf', data: '%PDF' },
    ]);
    const batch = await service.importZip({ name: 'server-42.zip', content: zip });
    assert.equal(batch.method, 'ZIP_UPLOAD');
    assert.equal(batch.archiveName, 'server-42.zip');
    assert.deepEqual(
      batch.logs.map((l) => [l.name, l.archiveName, l.sourceKind]),
      [
        ['collection/dmesg.txt', 'server-42.zip', 'ZIP_ENTRY'],
        ['collection/sel.log', 'server-42.zip', 'ZIP_ENTRY'],
      ],
    );
    assert.deepEqual(
      batch.rejectedEntries.map((r) => r.name),
      ['collection/readme.pdf'],
    );
  });

  it('refuses hostile archives before storing anything', async () => {
    const { service, repository } = setup();
    await refuses(
      service.importZip({ name: 'x.zip', content: buildZip([{ name: '../a.txt', data: 'x' }]) }),
      'ZIP_PATH_TRAVERSAL',
    );
    await refuses(
      service.importZip({
        name: 'x.zip',
        content: buildZip([{ name: 'l.txt', data: 'x', unixMode: 0o120777 }]),
      }),
      'ZIP_SYMLINK',
    );
    await refuses(
      service.importZip({ name: 'x.zip', content: Buffer.from('not a zip') }),
      'ZIP_INVALID',
    );
    assert.equal(repository.batches.length, 0);
  });
});

describe('repeated imports, decisions and links', () => {
  it('stores a duplicate again, links it to the earlier log and never rewrites history', async () => {
    const { service, repository } = setup();
    const first = await service.importText({ text: EDAC });
    const second = await service.importText({ text: EDAC });
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.logs[0]?.id, second.logs[0]?.id);
    assert.equal(first.logs[0]?.duplicateOfLogId, null);
    assert.equal(second.logs[0]?.duplicateOfLogId, first.logs[0]?.id);
    assert.equal(repository.batches.length, 2);
    assert.equal((await service.getBatch(first.id))?.logs[0]?.duplicateOfLogId, null);
  });

  it('flags the same content twice inside one batch', async () => {
    const { service } = setup();
    const batch = await service.importFiles({
      files: [
        { name: 'a.txt', content: Buffer.from(EDAC) },
        { name: 'b.txt', content: Buffer.from(EDAC) },
      ],
    });
    assert.equal(batch.logs[1]?.duplicateOfLogId, batch.logs[0]?.id);
  });

  it('keeps findings DRAFT until a decision, and decides one finding at a time', async () => {
    const { service } = setup();
    const batch = await service.importText({ text: EDAC + SEL });
    const [a, b] = batch.logs[0]?.findings ?? [];
    assert.ok(a && b);
    const accepted = await service.decideFinding(a.id, 'ACCEPTED');
    assert.equal(accepted?.status, 'ACCEPTED');
    assert.equal((await service.getFinding(b.id))?.status, 'DRAFT');
    assert.equal(
      await service.decideFinding('00000000-0000-7000-8000-000000000000', 'REJECTED'),
      null,
    );
  });

  it('links a batch to a case only with a UUID and an existing batch', async () => {
    const { service } = setup();
    const batch = await service.importText({ text: EDAC });
    await refuses(service.linkBatchToCase(batch.id, 'not-a-uuid'), 'INVALID_INPUT');
    const caseId = '01930000-0000-7000-8000-000000000001';
    const linked = await service.linkBatchToCase(batch.id, caseId);
    assert.equal(linked?.caseId, caseId);
    assert.equal(linked?.logs[0]?.findings[0]?.caseId, caseId);
    assert.equal(
      await service.linkBatchToCase('01930000-0000-7000-8000-0000000000ff', caseId),
      null,
    );
  });
});

describe('analysis record budget', () => {
  const BIG = 'ab: FAIL\n'.repeat(100_000);

  it('rejects a 900 KB log of repeated failures before anything is stored or any lookup is made', async () => {
    const { service, repository } = setup();
    let lookups = 0;
    const original = repository.findEarliestLogsBySha256.bind(repository);
    repository.findEarliestLogsBySha256 = async (hashes) => {
      lookups += 1;
      return original(hashes);
    };
    await refuses(service.importText({ text: BIG }), 'ANALYSIS_TOO_LARGE');
    assert.equal(repository.batches.length, 0);
    assert.equal(lookups, 0);
  });

  it('applies one budget across all logs of a batch and rejects the whole batch', async () => {
    const { service, repository } = setup({ ...DEFAULT_IMPORT_LIMITS, maxDerivedRecords: 30 });
    const ten = Buffer.from('ab: FAIL\n'.repeat(10)); // 30 records
    await refuses(
      service.importFiles({
        files: [
          { name: 'a.txt', content: ten },
          { name: 'b.txt', content: Buffer.from('cd: FAIL\n') },
        ],
      }),
      'ANALYSIS_TOO_LARGE',
    );
    assert.equal(repository.batches.length, 0);
    const ok = await service.importFiles({ files: [{ name: 'a.txt', content: ten }] });
    assert.equal(ok.logs[0]?.testResults.length, 10);
  });

  it('keeps a normal import under the default budget working', async () => {
    const { service } = setup();
    const batch = await service.importText({ text: EDAC + SEL });
    assert.equal(batch.logs[0]?.findings.length, 2);
  });
});

describe('line ceiling', () => {
  it('refuses a log over the line ceiling before anything is stored or looked up', async () => {
    const { service, repository } = setup({ ...DEFAULT_IMPORT_LIMITS, maxLinesPerLog: 100 });
    let lookups = 0;
    const original = repository.findEarliestLogsBySha256.bind(repository);
    repository.findEarliestLogsBySha256 = async (hashes) => {
      lookups += 1;
      return original(hashes);
    };
    await refuses(service.importText({ text: 'x\n'.repeat(500) }), 'ANALYSIS_TOO_LARGE');
    assert.equal(repository.batches.length, 0);
    assert.equal(lookups, 0);
    const ok = await service.importText({
      text: Array.from({ length: 100 }, () => 'x').join('\n'),
    });
    assert.equal(ok.logs[0]?.lineCount, 100);
  });
});
