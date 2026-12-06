/** Public contract boundary for evidence (MVP v1: deterministic log analysis). */
export { analyzeLog, iterateLines, splitLines } from '../domain/analyze-log';
export type {
  EvidenceExcerpt,
  FindingCategory,
  FindingConfidence,
  FindingDraftData,
  FindingLocation,
  FindingOrigin,
  FindingSeverity,
  FindingStatus,
  LocationKind,
  LogAnalysis,
  LogSource,
  LogSourceKind,
  ParsedTestResultData,
  TestStage,
  UnparsedReason,
  UnparsedSection,
} from '../domain/types';
export type {
  EvidenceReferenceDto,
  FindingConfidenceDto,
  FindingDraftDto,
  FindingSeverityDto,
  FindingStatusDto,
  IdentityStatusDto,
  ImportBatchDto,
  ImportBatchSummaryDto,
  ImportErrorDto,
  ImportMethodDto,
  ImportedLogDto,
  ParsedTestResultDto,
  RejectedEntryDto,
  UnparsedSectionDto,
} from './import-dto';
export { PARSER_REVISION, LEGACY_UNKNOWN_PARSER_REVISION } from '../domain/parser-revision';
