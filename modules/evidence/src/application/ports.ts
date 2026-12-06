import type {
  FindingStatusDto,
  ImportBatchDto,
  ImportBatchSummaryDto,
  FindingDraftDto,
} from '../public/import-dto';
import type { LogAnalysis, LogSourceKind } from '../domain/types';
import type { RejectedEntry } from '../domain/import-errors';

/** One log ready to store: its raw bytes, hash and analysis, with ids assigned by the application. */
export interface NewImportedLog {
  readonly id: string;
  readonly sourceKind: LogSourceKind;
  readonly name: string;
  readonly archiveName: string | null;
  readonly content: Buffer;
  readonly sha256: string;
  /** The parser revision that actually produced `analysis`. */
  readonly parserRevision: string;
  readonly analysis: LogAnalysis;
  readonly status: 'ANALYZED' | 'UNSUPPORTED';
  readonly duplicateOfLogId: string | null;
  /** Ids for the child rows, in the same order as `analysis.testResults`, `analysis.findings` and `analysis.unparsed`. */
  readonly testResultIds: readonly string[];
  readonly findingIds: readonly string[];
  readonly evidenceReferenceIds: readonly string[];
  readonly unparsedIds: readonly string[];
}

export interface NewImportBatch {
  readonly id: string;
  readonly method: 'ZIP_UPLOAD' | 'MULTI_FILE' | 'RAW_TEXT';
  readonly label: string | null;
  readonly archiveName: string | null;
  readonly createdAt: Date;
  readonly identityStatus: 'UNKNOWN' | 'DECLARED_UNVERIFIED';
  readonly serialNumber: string | null;
  readonly partNumber: string | null;
  readonly rejectedEntries: readonly RejectedEntry[];
  readonly logs: readonly NewImportedLog[];
}

/** Persistence port of the Evidence context's import records. */
export interface ImportRepository {
  /** For each hash, the id of the earliest stored log with that content (earlier batches only). */
  findEarliestLogsBySha256(hashes: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Stores a whole batch atomically; either every row is stored or none. */
  saveBatch(batch: NewImportBatch): Promise<void>;
  getBatch(id: string): Promise<ImportBatchDto | null>;
  listBatches(limit: number): Promise<readonly ImportBatchSummaryDto[]>;
  listBatchesByCase(caseId: string, limit: number): Promise<readonly ImportBatchSummaryDto[]>;
  getFinding(id: string): Promise<FindingDraftDto | null>;
  /** Changes the decision of a finding; returns the updated finding, or null when it does not exist. */
  setFindingStatus(
    id: string,
    status: Exclude<FindingStatusDto, 'DRAFT'>,
    at: Date,
  ): Promise<FindingDraftDto | null>;
  /** Associates a batch and its findings with an Investigation case id (a plain reference, not a foreign key). */
  linkBatchToCase(batchId: string, caseId: string): Promise<boolean>;
}
