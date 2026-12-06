/** Public contract boundary for evidence (MVP v1: deterministic log analysis). */
export { analyzeLog, splitLines } from '../domain/analyze-log';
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
