import { createHash } from 'node:crypto';
import { newEntityId } from '@sdris/shared-kernel';
import type {
  FindingDraftDto,
  FindingStatusDto,
  ImportBatchDto,
  ImportBatchSummaryDto,
} from '../public/import-dto';
import { analyzeLog } from '../domain/analyze-log';
import {
  DEFAULT_IMPORT_LIMITS,
  ImportRejectedError,
  type ImportLimits,
  type RejectedEntry,
} from '../domain/import-errors';
import { PARSER_REVISION } from '../domain/parser-revision';
import { isSupportedLogName, provenanceName } from '../domain/source-names';
import type { LogAnalysis, LogSourceKind } from '../domain/types';
import { inspectZip } from '../domain/zip-inspector';
import type { ImportRepository, NewImportBatch, NewImportedLog } from './ports';

export interface ImportMetadata {
  /** A free-text label for the batch. Optional. */
  readonly label?: string | undefined;
  /** Optional, unverified. A batch without them is valid and its findings stay unassociated. */
  readonly serialNumber?: string | undefined;
  readonly partNumber?: string | undefined;
}

export interface UploadedFileInput {
  readonly name: string;
  readonly content: Buffer;
}

export interface ImportService {
  importText(input: ImportMetadata & { readonly text: string }): Promise<ImportBatchDto>;
  importFiles(
    input: ImportMetadata & { readonly files: readonly UploadedFileInput[] },
  ): Promise<ImportBatchDto>;
  importZip(input: ImportMetadata & UploadedFileInput): Promise<ImportBatchDto>;
  getBatch(id: string): Promise<ImportBatchDto | null>;
  listBatches(limit?: number): Promise<readonly ImportBatchSummaryDto[]>;
  listBatchesByCase(caseId: string, limit?: number): Promise<readonly ImportBatchSummaryDto[]>;
  getFinding(id: string): Promise<FindingDraftDto | null>;
  decideFinding(
    id: string,
    decision: Exclude<FindingStatusDto, 'DRAFT'>,
  ): Promise<FindingDraftDto | null>;
  linkBatchToCase(batchId: string, caseId: string): Promise<ImportBatchDto | null>;
}

export interface ImportServiceOptions {
  readonly repository: ImportRepository;
  readonly limits?: ImportLimits | undefined;
  /** The revision recorded with every analysis. Defaults to the revision of the code; overridable for tests only. */
  readonly parserRevision?: string | undefined;
  readonly now?: (() => Date) | undefined;
}

const MAX_META = 128;
const CASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanMeta(value: string | undefined, field: string): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  // eslint-disable-next-line no-control-regex
  if (trimmed.length > MAX_META || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ImportRejectedError(
      'INVALID_INPUT',
      `${field} must be at most ${MAX_META} printable characters.`,
    );
  }
  return trimmed;
}

interface Source {
  readonly kind: LogSourceKind;
  readonly name: string;
  readonly archiveName: string | null;
  readonly content: Buffer;
}

export function createImportService(options: ImportServiceOptions): ImportService {
  const { repository } = options;
  const limits = options.limits ?? DEFAULT_IMPORT_LIMITS;
  const now = options.now ?? (() => new Date());
  const parserRevision = options.parserRevision ?? PARSER_REVISION;

  async function ingest(
    method: NewImportBatch['method'],
    sources: readonly Source[],
    rejectedEntries: readonly RejectedEntry[],
    archiveName: string | null,
    meta: ImportMetadata,
  ): Promise<ImportBatchDto> {
    const label = cleanMeta(meta.label, 'label');
    const serialNumber = cleanMeta(meta.serialNumber, 'serialNumber');
    const partNumber = cleanMeta(meta.partNumber, 'partNumber');
    if (sources.length === 0) {
      throw new ImportRejectedError('NO_SUPPORTED_FILES', 'There is nothing to import.');
    }

    const hashes = sources.map((s) => createHash('sha256').update(s.content).digest('hex'));
    const firstInBatch = new Map<string, string>();

    // Every log is analysed, within one batch-wide record budget, before any id is allocated or any transaction starts.
    let remaining = limits.maxDerivedRecords;
    const analyses = sources.map((source) => {
      const analysis = analyzeLog(source.content, {
        recordBudget: remaining,
        maxLines: limits.maxLinesPerLog,
      });
      remaining -=
        analysis.testResults.length + analysis.unparsed.length + 2 * analysis.findings.length;
      return analysis;
    });

    const earlier = await repository.findEarliestLogsBySha256(hashes);
    const logs: NewImportedLog[] = sources.map((source, index) => {
      const sha256 = hashes[index] as string;
      const id = newEntityId<'ImportedLog'>();
      const analysis = analyses[index] as LogAnalysis;
      const binary = analysis.unparsed.some((u) => u.reason === 'BINARY_CONTENT');
      const duplicateOfLogId = firstInBatch.get(sha256) ?? earlier.get(sha256) ?? null;
      if (!firstInBatch.has(sha256)) firstInBatch.set(sha256, id);
      return {
        id,
        sourceKind: source.kind,
        name: source.name,
        archiveName: source.archiveName,
        content: source.content,
        sha256,
        parserRevision,
        analysis,
        status: binary ? 'UNSUPPORTED' : 'ANALYZED',
        duplicateOfLogId,
        testResultIds: analysis.testResults.map(() => newEntityId<'ParsedTestResult'>()),
        findingIds: analysis.findings.map(() => newEntityId<'FindingDraft'>()),
        evidenceReferenceIds: analysis.findings.map(() => newEntityId<'EvidenceReference'>()),
        unparsedIds: analysis.unparsed.map(() => newEntityId<'UnparsedSection'>()),
      };
    });

    const batch: NewImportBatch = {
      id: newEntityId<'ImportBatch'>(),
      method,
      label,
      archiveName,
      createdAt: now(),
      identityStatus:
        serialNumber !== null || partNumber !== null ? 'DECLARED_UNVERIFIED' : 'UNKNOWN',
      serialNumber,
      partNumber,
      rejectedEntries,
      logs,
    };
    await repository.saveBatch(batch);
    const stored = await repository.getBatch(batch.id);
    if (stored === null) throw new Error('The import batch was saved but cannot be read back.');
    return stored;
  }

  return {
    async importText(input) {
      const bytes = Buffer.byteLength(input.text, 'utf8');
      if (input.text.trim() === '') {
        throw new ImportRejectedError('EMPTY_BATCH', 'The pasted text is empty.');
      }
      if (bytes > limits.maxPasteBytes) {
        throw new ImportRejectedError(
          'INPUT_TOO_LARGE',
          `The pasted text is ${bytes} bytes; the limit is ${limits.maxPasteBytes}.`,
        );
      }
      return ingest(
        'RAW_TEXT',
        [
          {
            kind: 'PASTED_TEXT',
            name: 'pasted-text',
            archiveName: null,
            content: Buffer.from(input.text, 'utf8'),
          },
        ],
        [],
        null,
        input,
      );
    },

    async importFiles(input) {
      if (input.files.length === 0) {
        throw new ImportRejectedError('EMPTY_BATCH', 'No files were provided.');
      }
      if (input.files.length > limits.maxFiles) {
        throw new ImportRejectedError(
          'TOO_MANY_FILES',
          `${input.files.length} files were provided; the limit is ${limits.maxFiles}.`,
        );
      }
      const sources: Source[] = [];
      const rejected: RejectedEntry[] = [];
      let total = 0;
      for (const file of input.files) {
        const name = provenanceName(file.name);
        if (name === null) {
          throw new ImportRejectedError('INVALID_INPUT', 'A file has no usable name.');
        }
        if (file.content.length > limits.maxFileBytes) {
          throw new ImportRejectedError(
            'INPUT_TOO_LARGE',
            `File ${JSON.stringify(name.slice(0, 80))} is ${file.content.length} bytes; the limit is ${limits.maxFileBytes}.`,
          );
        }
        total += file.content.length;
        if (total > limits.maxBatchBytes) {
          throw new ImportRejectedError(
            'BATCH_TOO_LARGE',
            `The files exceed ${limits.maxBatchBytes} bytes together.`,
          );
        }
        if (!isSupportedLogName(name)) {
          rejected.push({
            name,
            reason: 'UNSUPPORTED_FILE_TYPE',
            detail: 'Not a supported text-log file name.',
          });
        } else if (file.content.length === 0) {
          rejected.push({ name, reason: 'EMPTY_FILE', detail: 'The file is empty.' });
        } else {
          sources.push({ kind: 'UPLOADED_FILE', name, archiveName: null, content: file.content });
        }
      }
      if (sources.length === 0) {
        throw new ImportRejectedError(
          'NO_SUPPORTED_FILES',
          'None of the files is a supported text-log file.',
        );
      }
      return ingest('MULTI_FILE', sources, rejected, null, input);
    },

    async importZip(input) {
      const archiveName = provenanceName(input.name);
      if (archiveName === null)
        throw new ImportRejectedError('INVALID_INPUT', 'The archive has no usable name.');
      const inspected = inspectZip(input.content, limits);
      const sources: Source[] = inspected.entries.map((entry) => ({
        kind: 'ZIP_ENTRY',
        name: entry.path,
        archiveName,
        content: entry.content,
      }));
      return ingest('ZIP_UPLOAD', sources, inspected.rejected, archiveName, input);
    },

    getBatch: (id) => repository.getBatch(id),
    listBatches: (limit = 50) => repository.listBatches(Math.min(Math.max(limit, 1), 200)),
    async listBatchesByCase(caseId, limit = 50) {
      if (!CASE_ID.test(caseId))
        throw new ImportRejectedError('INVALID_INPUT', 'caseId is not a UUID.');
      return repository.listBatchesByCase(caseId, Math.min(Math.max(limit, 1), 200));
    },
    getFinding: (id) => repository.getFinding(id),
    decideFinding: (id, decision) => repository.setFindingStatus(id, decision, now()),

    async linkBatchToCase(batchId, caseId) {
      if (!CASE_ID.test(caseId))
        throw new ImportRejectedError('INVALID_INPUT', 'caseId is not a UUID.');
      const linked = await repository.linkBatchToCase(batchId, caseId);
      return linked ? repository.getBatch(batchId) : null;
    },
  };
}
