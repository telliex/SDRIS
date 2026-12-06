/** Why an import (or one of its inputs) was refused. Codes are stable: the API maps them to responses. */
export type ImportRejectionCode =
  | 'EMPTY_BATCH'
  | 'INVALID_INPUT'
  | 'INPUT_TOO_LARGE'
  | 'BATCH_TOO_LARGE'
  | 'TOO_MANY_FILES'
  | 'NO_SUPPORTED_FILES'
  | 'ANALYSIS_TOO_LARGE'
  | 'ZIP_INVALID'
  | 'ZIP_TOO_LARGE'
  | 'ZIP_TOO_MANY_ENTRIES'
  | 'ZIP_ENTRY_TOO_LARGE'
  | 'ZIP_EXPANSION_LIMIT'
  | 'ZIP_PATH_TRAVERSAL'
  | 'ZIP_SYMLINK'
  | 'ZIP_ENCRYPTED'
  | 'ZIP_UNSUPPORTED_FEATURE'
  | 'ZIP_DUPLICATE_ENTRY'
  | 'ZIP_CORRUPT_ENTRY';

export class ImportRejectedError extends Error {
  readonly code: ImportRejectionCode;
  constructor(code: ImportRejectionCode, message: string) {
    super(message);
    this.name = 'ImportRejectedError';
    this.code = code;
  }
}

/** A single input that was left out of a batch that otherwise went ahead. Recorded with the batch. */
export interface RejectedEntry {
  readonly name: string;
  readonly reason: 'UNSUPPORTED_FILE_TYPE' | 'EMPTY_FILE' | 'DIRECTORY';
  readonly detail: string;
}

export interface ImportLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxBatchBytes: number;
  readonly maxPasteBytes: number;
  /**
   * Ceiling on the derived records one batch may persist: parsed test results, finding drafts, their evidence references
   * (one per finding) and unparsed sections. Exceeding it is a controlled rejection, never a silent truncation.
   */
  readonly maxDerivedRecords: number;
  /** Ceiling on the lines of one log (counted before any are analysed). Beyond it the import is refused, never truncated. */
  readonly maxLinesPerLog: number;
  readonly zip: {
    readonly maxArchiveBytes: number;
    readonly maxEntries: number;
    readonly maxEntryBytes: number;
    readonly maxExpandedBytes: number;
    /** Largest accepted uncompressed/compressed ratio of one entry (a decompression-bomb tripwire). */
    readonly maxRatio: number;
  };
}

export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxFiles: 50,
  maxFileBytes: 10 * 1024 * 1024,
  maxBatchBytes: 50 * 1024 * 1024,
  maxPasteBytes: 2 * 1024 * 1024,
  maxDerivedRecords: 10_000,
  maxLinesPerLog: 200_000,
  zip: {
    maxArchiveBytes: 25 * 1024 * 1024,
    maxEntries: 200,
    maxEntryBytes: 10 * 1024 * 1024,
    maxExpandedBytes: 50 * 1024 * 1024,
    maxRatio: 1000,
  },
};
