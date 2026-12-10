/**
 * The Diagnostics-owned description of the evidence of ONE import batch (ADR-028 decision 2). The API composition layer will
 * adapt Evidence's published DTOs into this shape; Diagnostics never imports an Evidence type. Every value here is data
 * produced from imported logs and is untrusted until sanitised.
 */
export type SnapshotSeverity = 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO';
export type SnapshotConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type SnapshotIdentityStatus = 'UNKNOWN' | 'DECLARED_UNVERIFIED';

export interface SnapshotFinding {
  readonly id: string;
  readonly evidenceReferenceId: string;
  readonly ruleId: string;
  readonly origin: string;
  readonly category: string;
  readonly subcategory: string;
  readonly severity: SnapshotSeverity;
  readonly confidence: SnapshotConfidence;
  readonly description: string;
  /** A contextual label from the log (for example `DIMM_A1`), never a verified physical identity. */
  readonly location: string | null;
  readonly occurrenceCount: number;
  readonly limitations: readonly string[];
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface SnapshotTestResult {
  readonly id: string;
  readonly stage: 'IST' | 'SAT' | 'UNKNOWN';
  readonly testName: string;
  readonly result: 'PASS' | 'FAIL';
  readonly scope: 'TEST' | 'OVERALL';
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface SnapshotUnparsedSection {
  readonly reason: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface SnapshotLog {
  readonly id: string;
  readonly name: string;
  readonly sha256: string;
  readonly parserRevision: string;
  readonly status: 'ANALYZED' | 'UNSUPPORTED';
  readonly lineCount: number;
  readonly recognizedLineCount: number;
  readonly duplicateOfLogId: string | null;
  readonly findings: readonly SnapshotFinding[];
  readonly testResults: readonly SnapshotTestResult[];
  readonly unparsed: readonly SnapshotUnparsedSection[];
}

export interface EvidenceSnapshot {
  readonly batchId: string;
  readonly identityStatus: SnapshotIdentityStatus;
  readonly importMethod: 'ZIP_UPLOAD' | 'MULTI_FILE' | 'RAW_TEXT';
  /** As typed by the user; never verified. */
  readonly serialNumberDeclared: string | null;
  readonly partNumberDeclared: string | null;
  readonly rejectedEntryCount: number;
  readonly logs: readonly SnapshotLog[];
}
