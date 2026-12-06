/**
 * MVP v1 exchange types for manual log import (types only). A finding is a DRAFT interpretation of a source text; its
 * `severity` (how serious the logged event is) and `confidence` (how well the text supports the category) are separate.
 * Location labels are contextual labels from the log, never physical component identities.
 */
export type ImportMethodDto = 'ZIP_UPLOAD' | 'MULTI_FILE' | 'RAW_TEXT';
export type IdentityStatusDto = 'UNKNOWN' | 'DECLARED_UNVERIFIED';
export type FindingStatusDto = 'DRAFT' | 'ACCEPTED' | 'REJECTED';
export type FindingSeverityDto = 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO';
export type FindingConfidenceDto = 'HIGH' | 'MEDIUM' | 'LOW';

export interface EvidenceReferenceDto {
  readonly id: string;
  readonly logId: string;
  /** The source name as supplied (file name, ZIP entry path or `pasted-text`). */
  readonly sourceName: string;
  readonly contentSha256: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface FindingDraftDto {
  readonly id: string;
  readonly batchId: string;
  readonly logId: string;
  readonly ruleId: string;
  /** The parsing-rules revision that produced this finding (that of its imported log). */
  readonly parserRevision: string;
  readonly origin: 'SEL' | 'DMESG' | 'TEST_SUMMARY';
  readonly category: string;
  readonly subcategory: string;
  readonly severity: FindingSeverityDto;
  readonly confidence: FindingConfidenceDto;
  readonly description: string;
  readonly location: { readonly kind: string; readonly label: string } | null;
  readonly occurrenceCount: number;
  readonly status: FindingStatusDto;
  readonly limitations: readonly string[];
  readonly evidence: EvidenceReferenceDto;
  /** Set when the batch was linked to an investigation case; null for an unassociated finding. */
  readonly caseId: string | null;
}

export interface ParsedTestResultDto {
  readonly id: string;
  readonly logId: string;
  readonly stage: 'IST' | 'SAT' | 'UNKNOWN';
  readonly testName: string;
  readonly result: 'PASS' | 'FAIL';
  readonly scope: 'TEST' | 'OVERALL';
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface UnparsedSectionDto {
  readonly reason: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface ImportedLogDto {
  readonly id: string;
  readonly sourceKind: 'PASTED_TEXT' | 'UPLOADED_FILE' | 'ZIP_ENTRY';
  readonly name: string;
  readonly archiveName: string | null;
  readonly sizeBytes: number;
  readonly sha256: string;
  /** Revision of the Evidence rules that analysed this log; `legacy-unknown` for logs imported before it was recorded. */
  readonly parserRevision: string;
  readonly lineCount: number;
  readonly recognizedLineCount: number;
  readonly detectedKinds: readonly string[];
  readonly status: 'ANALYZED' | 'UNSUPPORTED';
  /** The earliest earlier log with identical content, if any. A duplicate is stored again, never merged. */
  readonly duplicateOfLogId: string | null;
  readonly unparsed: readonly UnparsedSectionDto[];
  readonly testResults: readonly ParsedTestResultDto[];
  readonly findings: readonly FindingDraftDto[];
}

export interface RejectedEntryDto {
  readonly name: string;
  readonly reason: string;
  readonly detail: string;
}

export interface ImportBatchDto {
  readonly id: string;
  readonly method: ImportMethodDto;
  readonly label: string | null;
  readonly archiveName: string | null;
  readonly createdAt: string;
  readonly identityStatus: IdentityStatusDto;
  /** As typed by the user; never verified against a manufacturing system. */
  readonly serialNumber: string | null;
  readonly partNumber: string | null;
  readonly caseId: string | null;
  readonly rejectedEntries: readonly RejectedEntryDto[];
  readonly logs: readonly ImportedLogDto[];
}

export interface ImportBatchSummaryDto {
  readonly id: string;
  readonly method: ImportMethodDto;
  readonly label: string | null;
  readonly createdAt: string;
  readonly identityStatus: IdentityStatusDto;
  readonly serialNumber: string | null;
  readonly logCount: number;
  readonly findingCount: number;
  readonly failedTestCount: number;
  readonly caseId: string | null;
}

export interface ImportErrorDto {
  readonly code: string;
  readonly message: string;
}
