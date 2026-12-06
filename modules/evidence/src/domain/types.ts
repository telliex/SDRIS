/**
 * Evidence context, MVP v1 log analysis: value types produced by the deterministic parsers.
 *
 * Severity and confidence are deliberately separate: severity says how serious the logged event is according to the
 * rule that matched; confidence says how well the matched text supports the finding's category. Nothing here is a
 * diagnosis: a finding is a DRAFT interpretation of the source text until an engineer accepts it.
 */

export type LogSourceKind = 'PASTED_TEXT' | 'UPLOADED_FILE' | 'ZIP_ENTRY';

/** Where a log came from. Names are provenance labels, not trusted paths. */
export interface LogSource {
  readonly kind: LogSourceKind;
  /** The file name as supplied (for a ZIP entry: the entry path inside the archive), or `pasted-text`. */
  readonly name: string;
  /** For a ZIP entry: the uploaded archive's file name. */
  readonly archiveName?: string | undefined;
}

export type FindingCategory = 'CPU' | 'MEMORY' | 'STORAGE' | 'NETWORK_PCIE' | 'POWER' | 'OTHER';
export type FindingSeverity = 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO';
export type FindingConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type FindingStatus = 'DRAFT' | 'ACCEPTED' | 'REJECTED';
export type FindingOrigin = 'SEL' | 'DMESG' | 'TEST_SUMMARY';

/**
 * A contextual label found in the text. It is NOT a physical component identity: a slot label, an OS device name or
 * an interface name says where the log placed the event, nothing more.
 */
export type LocationKind =
  'SLOT_LABEL' | 'LOGICAL_DEVICE' | 'PCI_ADDRESS' | 'OS_INTERFACE' | 'CPU_INDEX';

export interface FindingLocation {
  readonly kind: LocationKind;
  readonly label: string;
}

/** The lines of the source that support a finding or a test result. Line numbers are 1-based. */
export interface EvidenceExcerpt {
  readonly lineStart: number;
  readonly lineEnd: number;
  /** Lines prefixed with `L<number>: `, each cut at {@link MAX_EXCERPT_LINE}; at most {@link MAX_EXCERPT_LINES} lines. */
  readonly excerpt: string;
  readonly truncated: boolean;
}

export interface FindingDraftData {
  readonly ruleId: string;
  readonly origin: FindingOrigin;
  readonly category: FindingCategory;
  readonly subcategory: string;
  readonly severity: FindingSeverity;
  readonly confidence: FindingConfidence;
  readonly description: string;
  readonly location: FindingLocation | null;
  /** How many matching lines were grouped into this finding. */
  readonly occurrenceCount: number;
  readonly evidence: EvidenceExcerpt;
  /** What the text does not establish (identity, causality, official result). Always present, possibly empty. */
  readonly limitations: readonly string[];
}

export type TestStage = 'IST' | 'SAT' | 'UNKNOWN';

export interface ParsedTestResultData {
  readonly stage: TestStage;
  readonly testName: string;
  /** The result as the log states it; the official PASS/FAIL belongs to the manufacturing test system. */
  readonly result: 'PASS' | 'FAIL';
  readonly scope: 'TEST' | 'OVERALL';
  readonly evidence: EvidenceExcerpt;
}

export type UnparsedReason =
  | 'BINARY_CONTENT'
  | 'EMPTY_CONTENT'
  | 'NO_RECOGNIZED_CONTENT'
  | 'UNCLASSIFIED_SEL_EVENT'
  | 'LINE_TOO_LONG';

/** A part of the source the parsers could not interpret. Recorded, never dropped silently. */
export interface UnparsedSection {
  readonly reason: UnparsedReason;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface LogAnalysis {
  readonly lineCount: number;
  /** Lines that matched a parser rule (a finding, a test result or a recognised but uneventful record). */
  readonly recognizedLineCount: number;
  readonly detectedKinds: readonly FindingOrigin[];
  readonly testResults: readonly ParsedTestResultData[];
  readonly findings: readonly FindingDraftData[];
  readonly unparsed: readonly UnparsedSection[];
}

export const MAX_EXCERPT_LINE = 300;
export const MAX_EXCERPT_LINES = 3;
/** A line longer than this is not run through any pattern (bounded work per line). */
export const MAX_ANALYZED_LINE = 4000;

export interface LogLine {
  /** 1-based. */
  readonly number: number;
  readonly text: string;
}
