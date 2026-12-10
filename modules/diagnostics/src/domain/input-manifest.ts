import { canonicalJson, sha256Hex } from './canonical';
import type { EvidenceSnapshot } from './evidence-snapshot';
import { DEFAULT_ANALYSIS_LIMITS, type AnalysisLimits } from './limits';
import { MANIFEST_REVISION } from './revisions';
import { sanitizeText } from './sanitize';

export type ManifestItemKind = 'BATCH_CONTEXT' | 'FINDING' | 'TEST_RESULT' | 'UNPARSED_SECTION';
export type AttributeValue = string | number | boolean | null | readonly string[];

export interface ManifestItem {
  /** Opaque citation key `E1…En`, issued per run. The model cites keys, never database ids. */
  readonly key: string;
  readonly kind: ManifestItemKind;
  /** Internal references (never sent to the model) that let a result be traced back to the exact evidence. */
  readonly refs: Readonly<Record<string, string | number | null>>;
  readonly source: string;
  readonly lines: readonly [number, number] | null;
  readonly text: string;
  readonly textCut: boolean;
  readonly attributes: Readonly<Record<string, AttributeValue>>;
}

export interface InputManifest {
  readonly manifestRevision: string;
  readonly batchId: string;
  readonly snapshotFingerprint: string;
  readonly parserRevisions: readonly string[];
  readonly truncated: boolean;
  readonly omitted: {
    readonly findings: number;
    readonly testResults: number;
    readonly unparsedSections: number;
  };
  readonly items: readonly ManifestItem[];
  readonly fingerprint: string;
}

export const fingerprintSnapshot = (snapshot: EvidenceSnapshot): string =>
  sha256Hex(canonicalJson(snapshot));

interface Candidate {
  readonly priority: number;
  readonly order: number;
  readonly kind: Exclude<ManifestItemKind, 'BATCH_CONTEXT'>;
  readonly build: (key: string) => ManifestItem;
}

const SEVERITY_PRIORITY = { CRITICAL: 0, MAJOR: 1, MINOR: 3, INFO: 4 } as const;

/**
 * Selects, sanitises and keys the evidence that will be sent. Order of importance: CRITICAL and MAJOR findings, failed test
 * results, MINOR and INFO findings, unparsed excerpts, passed test results. Anything that does not fit is counted in
 * `omitted` and `truncated` is set; nothing is dropped silently.
 */
export function buildInputManifest(
  snapshot: EvidenceSnapshot,
  limits: AnalysisLimits = DEFAULT_ANALYSIS_LIMITS,
): InputManifest {
  const clean = (value: string, max: number) => sanitizeText(value, max);
  const attr = (value: string) => clean(value, limits.maxAttributeChars).text;
  const candidates: Candidate[] = [];
  let order = 0;

  for (const log of snapshot.logs) {
    const source = clean(log.name, 120).text;
    for (const finding of log.findings) {
      const text = clean(finding.excerpt, limits.maxItemChars);
      candidates.push({
        priority: SEVERITY_PRIORITY[finding.severity],
        order: order++,
        kind: 'FINDING',
        build: (key) => ({
          key,
          kind: 'FINDING',
          refs: {
            findingId: finding.id,
            evidenceReferenceId: finding.evidenceReferenceId,
            logId: log.id,
            contentSha256: log.sha256,
          },
          source,
          lines: [finding.lineStart, finding.lineEnd],
          text: text.text,
          textCut: text.cut,
          attributes: {
            severity: finding.severity,
            confidence: finding.confidence,
            ruleId: attr(finding.ruleId),
            origin: attr(finding.origin),
            category: attr(finding.category),
            subcategory: attr(finding.subcategory),
            description: attr(finding.description),
            location: finding.location === null ? null : attr(finding.location),
            occurrenceCount: finding.occurrenceCount,
            limitations: finding.limitations.slice(0, 5).map(attr),
          },
        }),
      });
    }
    for (const result of log.testResults) {
      const text = clean(result.excerpt, limits.maxItemChars);
      candidates.push({
        priority: result.result === 'FAIL' ? 2 : 6,
        order: order++,
        kind: 'TEST_RESULT',
        build: (key) => ({
          key,
          kind: 'TEST_RESULT',
          refs: { testResultId: result.id, logId: log.id, contentSha256: log.sha256 },
          source,
          lines: [result.lineStart, result.lineEnd],
          text: text.text,
          textCut: text.cut,
          attributes: {
            stage: result.stage,
            testName: attr(result.testName),
            result: result.result,
            scope: result.scope,
          },
        }),
      });
    }
    for (const section of log.unparsed) {
      const text = clean(section.excerpt, limits.maxItemChars);
      candidates.push({
        priority: 5,
        order: order++,
        kind: 'UNPARSED_SECTION',
        build: (key) => ({
          key,
          kind: 'UNPARSED_SECTION',
          refs: { logId: log.id, contentSha256: log.sha256, lineStart: section.lineStart },
          source,
          lines: [section.lineStart, section.lineEnd],
          text: text.text,
          textCut: text.cut,
          attributes: { reason: attr(section.reason) },
        }),
      });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || a.order - b.order);
  const capacity = Math.max(0, limits.maxItems - 1);
  const selected = candidates.slice(0, capacity);
  const omittedCandidates = candidates.slice(capacity);
  const omitted = {
    findings: omittedCandidates.filter((c) => c.kind === 'FINDING').length,
    testResults: omittedCandidates.filter((c) => c.kind === 'TEST_RESULT').length,
    unparsedSections: omittedCandidates.filter((c) => c.kind === 'UNPARSED_SECTION').length,
  };

  const parserRevisions = [...new Set(snapshot.logs.map((l) => l.parserRevision))].sort();
  const contextText =
    `Identity status: ${snapshot.identityStatus}. Import method: ${snapshot.importMethod}. ` +
    `Logs: ${snapshot.logs.length}. Unsupported logs: ${snapshot.logs.filter((l) => l.status === 'UNSUPPORTED').length}. ` +
    `Rejected entries: ${snapshot.rejectedEntryCount}.`;
  const context: ManifestItem = {
    key: 'E1',
    kind: 'BATCH_CONTEXT',
    refs: { batchId: snapshot.batchId },
    source: 'batch',
    lines: null,
    text: contextText,
    textCut: false,
    attributes: {
      identityStatus: snapshot.identityStatus,
      serialNumberDeclared:
        snapshot.serialNumberDeclared === null
          ? null
          : clean(snapshot.serialNumberDeclared, 64).text,
      partNumberDeclared:
        snapshot.partNumberDeclared === null ? null : clean(snapshot.partNumberDeclared, 64).text,
      parserRevisions,
    },
  };
  const items = [context, ...selected.map((c, index) => c.build(`E${index + 2}`))];
  const truncated =
    omittedCandidates.length > 0 ||
    items.some((item) => item.textCut && item.kind !== 'BATCH_CONTEXT');
  const snapshotFingerprint = fingerprintSnapshot(snapshot);
  const body = {
    manifestRevision: MANIFEST_REVISION,
    batchId: snapshot.batchId,
    snapshotFingerprint,
    parserRevisions,
    truncated,
    omitted,
    items,
  };
  return { ...body, fingerprint: sha256Hex(canonicalJson(body)) };
}

export type MissingEvidenceCategory = 'DETERMINISTIC_FINDINGS' | 'TEST_RESULTS' | 'LOG_EXCERPTS';

export interface SufficiencyAssessment {
  readonly sufficient: boolean;
  readonly missingCategories: readonly MissingEvidenceCategory[];
  readonly detail: string;
}

const UNUSABLE_UNPARSED_REASONS = new Set(['EMPTY_CONTENT', 'BINARY_CONTENT']);

/** An excerpt is analysable when it carries readable text: at least three words and sixteen letters or digits. */
function isSubstantiveExcerpt(item: ManifestItem): boolean {
  if (item.kind !== 'UNPARSED_SECTION') return false;
  const reason = item.attributes.reason;
  if (typeof reason === 'string' && UNUSABLE_UNPARSED_REASONS.has(reason)) return false;
  const alnum = (item.text.match(/[A-Za-z0-9]/g) ?? []).length;
  const words = item.text.split(' ').filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return alnum >= 16 && words >= 3;
}

/**
 * Decides whether there is anything for the model to analyse. It is NOT "zero findings": a batch with no deterministic
 * finding but readable, unrecognised log excerpts is sufficient. Insufficient means the prepared evidence holds no
 * finding, no test result and no readable excerpt, so a model call could only invent content.
 */
export function assessSufficiency(manifest: InputManifest): SufficiencyAssessment {
  const hasFindings = manifest.items.some((i) => i.kind === 'FINDING');
  const hasResults = manifest.items.some((i) => i.kind === 'TEST_RESULT');
  const hasExcerpts = manifest.items.some(isSubstantiveExcerpt);
  if (hasFindings || hasResults || hasExcerpts) {
    return {
      sufficient: true,
      missingCategories: [],
      detail: 'The prepared evidence is analysable.',
    };
  }
  return {
    sufficient: false,
    missingCategories: ['DETERMINISTIC_FINDINGS', 'TEST_RESULTS', 'LOG_EXCERPTS'],
    detail:
      'The prepared evidence contains no deterministic finding, no parsed test result and no readable log excerpt, ' +
      'so no provider call was made.',
  };
}
