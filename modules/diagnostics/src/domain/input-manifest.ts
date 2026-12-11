import { canonicalJson, sha256Hex } from './canonical';
import type { EvidenceSnapshot } from './evidence-snapshot';
import { DEFAULT_ANALYSIS_LIMITS, type AnalysisLimits } from './limits';
import { MANIFEST_REVISION } from './revisions';
import { sanitizeText } from './sanitize';
import { deepCopy, deepFreeze } from './freeze';
import {
  jsonStringLeaves,
  screenSensitiveContent,
  type ScreeningResult,
  type SensitiveHit,
} from './screening';
import { validateEvidenceSnapshot } from './snapshot-validation';

export type ManifestItemKind = 'BATCH_CONTEXT' | 'FINDING' | 'TEST_RESULT' | 'UNPARSED_SECTION';

/** Batch metadata describes the import; a source observation is something a log or test summary actually says. */
export type EvidenceClass = 'BATCH_METADATA' | 'SOURCE_OBSERVATION';
export type AttributeValue = string | number | boolean | null | readonly string[];

export interface ManifestItem {
  /** Opaque citation key `E1…En`, issued per run. The model cites keys, never database ids. */
  readonly key: string;
  readonly kind: ManifestItemKind;
  readonly evidenceClass: EvidenceClass;
  /**
   * Opaque identifiers (never sent to the model) that let a result be traced back to the evidence inside SDRIS. They carry NO raw
   * artifact hash: a hash of the full log would be derived from content that was never screened (omitted lines may hold secrets).
   * Identifiers must not embed or be deterministically derived from sensitive raw values.
   */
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

/** Phantom brand: a manifest that went through `createScreenedManifest`. Raw manifests do not have this type. */
export declare const SCREENED: unique symbol;
export type ScreenedManifest = InputManifest & { readonly [SCREENED]?: true };

/** Runtime proof of screening: only manifests created by `createScreenedManifest` are registered, so a hand-made object is refused. */
const screenedManifests = new WeakSet<object>();
export const isScreenedManifest = (manifest: object): boolean => screenedManifests.has(manifest);

export type ScreenedManifestResult =
  | { readonly ok: true; readonly manifest: ScreenedManifest }
  | { readonly ok: false; readonly hits: readonly SensitiveHit[] };

/**
 * The ONLY public way to obtain manifest content. The snapshot is validated and every string that could reach the manifest is
 * screened (the original strings and the finished, serialised manifest). A snapshot that matches a sensitive-content pattern
 * yields categories and counts, never content, a manifest or a fingerprint. The result is deeply frozen and registered.
 */
export function createScreenedManifest(
  snapshot: EvidenceSnapshot,
  limits: AnalysisLimits = DEFAULT_ANALYSIS_LIMITS,
): ScreenedManifestResult {
  const valid = validateEvidenceSnapshot(snapshot);
  const prepared = prepareInput(valid, limits);
  const net = screenSensitiveContent([
    JSON.stringify(prepared.manifest),
    ...jsonStringLeaves(prepared.manifest),
  ]);
  const hits = new Map<string, SensitiveHit>();
  for (const h of [...prepared.screening.hits, ...net.hits])
    hits.set(h.category, {
      category: h.category,
      count: Math.max(h.count, hits.get(h.category)?.count ?? 0),
    });
  if (hits.size > 0) return { ok: false, hits: [...hits.values()] };
  const manifest = deepFreeze(deepCopy(prepared.manifest)) as ScreenedManifest;
  screenedManifests.add(manifest);
  return { ok: true, manifest };
}

/**
 * INTERNAL key for idempotency: it hashes the whole snapshot, including fields that are never screened or sent. It is never
 * published in a record.
 */
export const fingerprintSnapshot = (snapshot: EvidenceSnapshot): string =>
  sha256Hex(canonicalJson(snapshot));

/**
 * The PUBLISHED fingerprint of what an analysis was about. It is derived only from content that passed screening (the manifest)
 * and from opaque, validated identifiers, counts and presence flags. Declared serial and part numbers, unselected items and
 * every other unscreened snapshot field contribute nothing to it.
 */
export function projectionFingerprint(
  snapshot: EvidenceSnapshot,
  manifestFingerprint: string,
): string {
  const count = (pick: (l: EvidenceSnapshot['logs'][number]) => number) =>
    snapshot.logs.reduce((n, l) => n + pick(l), 0);
  return sha256Hex(
    canonicalJson({
      batchId: snapshot.batchId,
      identityStatus: snapshot.identityStatus,
      importMethod: snapshot.importMethod,
      serialDeclared: snapshot.serialNumberDeclared !== null,
      partDeclared: snapshot.partNumberDeclared !== null,
      logs: snapshot.logs.length,
      findings: count((l) => l.findings.length),
      testResults: count((l) => l.testResults.length),
      unparsed: count((l) => l.unparsed.length),
      manifestFingerprint,
    }),
  );
}

interface Candidate {
  readonly priority: number;
  readonly order: number;
  /** The original, unsanitised and untruncated strings of this item, screened before anything is cut or serialised. */
  readonly raw: readonly string[];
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
  return prepareInput(snapshot, limits).manifest;
}

export interface PreparedInput {
  readonly manifest: InputManifest;
  /** Screening of the ORIGINAL strings of the selected items, done before sanitising, truncating or serialising. */
  readonly screening: ScreeningResult;
}

export function prepareInput(
  snapshot: EvidenceSnapshot,
  limits: AnalysisLimits = DEFAULT_ANALYSIS_LIMITS,
): PreparedInput {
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
        raw: [
          log.name,
          finding.excerpt,
          finding.description,
          finding.ruleId,
          finding.origin,
          finding.category,
          finding.subcategory,
          ...(finding.location === null ? [] : [finding.location]),
          ...finding.limitations.slice(0, 5),
        ],
        kind: 'FINDING',
        build: (key) => ({
          key,
          kind: 'FINDING',
          evidenceClass: 'SOURCE_OBSERVATION',
          refs: {
            findingId: finding.id,
            evidenceReferenceId: finding.evidenceReferenceId,
            logId: log.id,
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
        raw: [log.name, result.excerpt, result.testName],
        kind: 'TEST_RESULT',
        build: (key) => ({
          key,
          kind: 'TEST_RESULT',
          evidenceClass: 'SOURCE_OBSERVATION',
          refs: { testResultId: result.id, logId: log.id },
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
        raw: [log.name, section.excerpt, section.reason],
        kind: 'UNPARSED_SECTION',
        build: (key) => ({
          key,
          kind: 'UNPARSED_SECTION',
          evidenceClass: 'SOURCE_OBSERVATION',
          refs: { logId: log.id, lineStart: section.lineStart },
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
  const unsupported = snapshot.logs.filter((l) => l.status === 'UNSUPPORTED').length;
  const duplicates = snapshot.logs.filter((l) => l.duplicateOfLogId !== null).length;
  const coverage = snapshot.logs.slice(0, 20).map((l) => {
    const name = clean(l.name, 80).text;
    return `${name}: ${l.recognizedLineCount} of ${l.lineCount} lines recognised${l.duplicateOfLogId === null ? '' : '; duplicate of an earlier log'}${l.status === 'UNSUPPORTED' ? '; unsupported' : ''}`;
  });
  const contextText =
    `Identity status: ${snapshot.identityStatus}. Import method: ${snapshot.importMethod}. ` +
    `Logs: ${snapshot.logs.length} (${unsupported} unsupported, ${duplicates} duplicate). Rejected entries: ${snapshot.rejectedEntryCount}. ` +
    `Declared serial number: ${snapshot.serialNumberDeclared === null ? 'no' : 'yes, value withheld'}. ` +
    `Declared part number: ${snapshot.partNumberDeclared === null ? 'no' : 'yes, value withheld'}. ` +
    'Only bounded excerpts of each log are provided; most log lines are not shown.';
  const context: ManifestItem = {
    key: 'E1',
    kind: 'BATCH_CONTEXT',
    evidenceClass: 'BATCH_METADATA',
    refs: { batchId: snapshot.batchId },
    source: 'batch',
    lines: null,
    text: contextText,
    textCut: false,
    attributes: {
      identityStatus: snapshot.identityStatus,
      serialNumberDeclared: snapshot.serialNumberDeclared !== null,
      partNumberDeclared: snapshot.partNumberDeclared !== null,
      parserRevisions,
      logCoverage: coverage,
    },
  };
  const items = [context, ...selected.map((c, index) => c.build(`E${index + 2}`))];
  const truncated =
    omittedCandidates.length > 0 ||
    items.some((item) => item.textCut && item.kind !== 'BATCH_CONTEXT');
  const body = {
    manifestRevision: MANIFEST_REVISION,
    batchId: snapshot.batchId,
    parserRevisions,
    truncated,
    omitted,
    items,
  };
  const manifest: InputManifest = { ...body, fingerprint: sha256Hex(canonicalJson(body)) };
  const raw = [...selected.flatMap((c) => c.raw), ...snapshot.logs.slice(0, 20).map((l) => l.name)];
  // The strings are also screened as one stream, so a credential split across two items (a key at the end of one excerpt, its value at
  // the start of the next) is seen whole.
  return { manifest, screening: screenSensitiveContent([...raw, raw.join('\n')]) };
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
