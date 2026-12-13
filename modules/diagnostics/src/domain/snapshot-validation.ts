import type { EvidenceSnapshot } from './evidence-snapshot';
import { deepFreeze } from './freeze';
import { screenSensitiveContent } from './screening';

export interface SnapshotIssue {
  /** A JSON-path-like location (`$.logs[0].findings[2].lineStart`). Never contains a value from the snapshot. */
  readonly path: string;
  readonly code: string;
}

/** Thrown for a caller-supplied snapshot that does not match the contract. Carries paths and codes only, never content. */
export class SnapshotValidationError extends Error {
  constructor(readonly issues: readonly SnapshotIssue[]) {
    super(
      `The evidence snapshot is invalid (${issues.length} issue${issues.length === 1 ? '' : 's'}).`,
    );
    this.name = 'SnapshotValidationError';
  }
}

export const SNAPSHOT_LIMITS = {
  maxLogs: 500,
  maxRecordsPerLog: 20_000,
  maxTotalRecords: 50_000,
  maxExcerptChars: 4_000,
  maxShortChars: 500,
  maxLimitations: 20,
  maxIssues: 50,
} as const;

const SEVERITIES = ['CRITICAL', 'MAJOR', 'MINOR', 'INFO'];
const CONFIDENCES = ['HIGH', 'MEDIUM', 'LOW'];
const IDENTITY = ['UNKNOWN', 'DECLARED_UNVERIFIED'];
const METHODS = ['ZIP_UPLOAD', 'MULTI_FILE', 'RAW_TEXT'];
const STAGES = ['IST', 'SAT', 'UNKNOWN'];
const RESULTS = ['PASS', 'FAIL'];
const SCOPES = ['TEST', 'OVERALL'];
const LOG_STATUS = ['ANALYZED', 'UNSUPPORTED'];

/** Identifiers are opaque tokens: a caller-chosen id can never carry free text into a record. */
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A parser revision is an opaque version token (it may contain a slash, as in `sdris-evidence-rules/2`). */
const REVISION_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const hasOwn = (o: object, k: string | number): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);

/** The declared members of one object, each read ONCE (own members only). Anything that is not an object is returned as it is: validation reports it. */
const pickRecord = (
  v: unknown,
  keys: readonly string[],
  nested: Readonly<Record<string, (x: unknown) => unknown>> = {},
): unknown => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
  const out: Record<string, unknown> = {};
  for (const k of keys)
    if (hasOwn(v, k)) {
      const value = (v as Record<string, unknown>)[k];
      out[k] = nested[k] === undefined ? value : nested[k](value);
    }
  return out;
};

/** The items of one array, each read once, holes kept as holes (they are rejected by validation). An array over the limit keeps only its length. */
const pickArray = (v: unknown, max: number, item: (x: unknown) => unknown): unknown => {
  if (!Array.isArray(v)) return v;
  const out: unknown[] = new Array(v.length);
  if (v.length > max) return out;
  for (let i = 0; i < v.length; i += 1) if (hasOwn(v, i)) out[i] = item(v[i]);
  return out;
};

const L = SNAPSHOT_LIMITS;
const pickFinding = (x: unknown) =>
  pickRecord(
    x,
    [
      'id',
      'evidenceReferenceId',
      'ruleId',
      'origin',
      'category',
      'subcategory',
      'severity',
      'confidence',
      'description',
      'location',
      'occurrenceCount',
      'limitations',
      'lineStart',
      'lineEnd',
      'excerpt',
    ],
    { limitations: (l) => pickArray(l, L.maxLimitations, (e) => e) },
  );
const pickResult = (x: unknown) =>
  pickRecord(x, ['id', 'stage', 'testName', 'result', 'scope', 'lineStart', 'lineEnd', 'excerpt']);
const pickUnparsed = (x: unknown) => pickRecord(x, ['reason', 'lineStart', 'lineEnd', 'excerpt']);
const pickLog = (x: unknown) =>
  pickRecord(
    x,
    [
      'id',
      'name',
      'sha256',
      'parserRevision',
      'status',
      'lineCount',
      'recognizedLineCount',
      'duplicateOfLogId',
      'findings',
      'testResults',
      'unparsed',
    ],
    {
      findings: (f) => pickArray(f, L.maxRecordsPerLog, pickFinding),
      testResults: (f) => pickArray(f, L.maxRecordsPerLog, pickResult),
      unparsed: (f) => pickArray(f, L.maxRecordsPerLog, pickUnparsed),
    },
  );

/**
 * Projects caller input into the DECLARED EvidenceSnapshot contract BEFORE anything else touches it: only declared members are read
 * (each once), so an undeclared extension (a getter, a cyclic or a very deep object) is never enumerated, invoked or traversed, and
 * can neither crash canonicalisation nor reach a record. Only the projection is cloned, validated, hashed, screened and serialised, so
 * two snapshots with the same declared content have the same canonical identity.
 */
function projectSnapshot(input: unknown): unknown {
  return pickRecord(
    input,
    [
      'batchId',
      'identityStatus',
      'importMethod',
      'serialNumberDeclared',
      'partNumberDeclared',
      'rejectedEntryCount',
      'logs',
    ],
    { logs: (l) => pickArray(l, L.maxLogs, pickLog) },
  );
}

/**
 * Validates a caller-supplied snapshot at runtime and returns an APPLICATION-OWNED copy: only DECLARED members are read (each once) and
 * copied, the copy is validated, and the validated copy is deeply frozen and returned. Nothing the caller keeps a
 * reference to can change the data that was validated (a getter, a nested object or a later mutation). Collects up to 50 issues,
 * then throws one typed error.
 */
export function validateEvidenceSnapshot(input: unknown): EvidenceSnapshot {
  let value: unknown;
  try {
    value = structuredClone(projectSnapshot(input));
  } catch {
    // Functions, symbols, proxies and other non-data values cannot be copied: the snapshot is not plain data.
    throw new SnapshotValidationError([{ path: '$', code: 'NOT_PLAIN_DATA' }]);
  }
  const issues: SnapshotIssue[] = [];
  const bad = (path: string, code: string) => {
    // One issue per location: a hole in an array is reported once, not again as a missing object or string.
    if (issues.length < SNAPSHOT_LIMITS.maxIssues && !issues.some((i) => i.path === path))
      issues.push({ path, code });
  };
  const str = (v: unknown, path: string, max: number, allowEmpty = false): boolean => {
    if (typeof v !== 'string') return (bad(path, 'NOT_A_STRING'), false);
    if (!allowEmpty && v.trim() === '') return (bad(path, 'EMPTY_STRING'), false);
    if (v.length > max) return (bad(path, 'STRING_TOO_LONG'), false);
    return true;
  };
  const idStr = (v: unknown, path: string): boolean => {
    if (typeof v !== 'string' || !ID_PATTERN.test(v))
      return (bad(path, 'NOT_AN_IDENTIFIER'), false);
    // An identifier is copied into records: one that looks like a credential is refused (the code never echoes the value).
    if (screenSensitiveContent([v]).blocked) return (bad(path, 'SENSITIVE_IDENTIFIER'), false);
    return true;
  };
  const nullableStr = (v: unknown, path: string) => {
    if (v !== null) str(v, path, SNAPSHOT_LIMITS.maxShortChars, true);
  };
  const int = (v: unknown, path: string, min: number): v is number => {
    if (typeof v !== 'number' || !Number.isInteger(v)) return (bad(path, 'NOT_AN_INTEGER'), false);
    if (v < min) return (bad(path, 'OUT_OF_RANGE'), false);
    return true;
  };
  const oneOf = (v: unknown, path: string, allowed: readonly string[]) => {
    if (typeof v !== 'string' || !allowed.includes(v)) bad(path, 'NOT_AN_ALLOWED_VALUE');
  };
  const arr = (v: unknown, path: string, max: number): unknown[] => {
    if (!Array.isArray(v)) return (bad(path, 'NOT_AN_ARRAY'), []);
    if (v.length > max) {
      bad(path, 'TOO_MANY_ITEMS');
      return [];
    }
    // Every declared index is checked: array iteration skips holes, which would let an absent element through to later stages.
    const dense: unknown[] = [];
    for (let i = 0; i < v.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(v, i)) bad(`${path}[${i}]`, 'SPARSE_ARRAY_HOLE');
      dense.push(v[i]);
    }
    return dense;
  };
  const lines = (o: Record<string, unknown>, path: string, minStart: number) => {
    const startOk = int(o.lineStart, `${path}.lineStart`, minStart);
    const endOk = int(o.lineEnd, `${path}.lineEnd`, minStart);
    if (startOk && endOk && (o.lineEnd as number) < (o.lineStart as number))
      bad(`${path}.lineEnd`, 'RANGE_INVERTED');
  };
  const unique = (seen: Set<string>, id: unknown, path: string, code: string) => {
    if (typeof id !== 'string') return;
    if (seen.has(id)) bad(path, code);
    seen.add(id);
  };

  if (!isRecord(value)) {
    throw new SnapshotValidationError([{ path: '$', code: 'NOT_AN_OBJECT' }]);
  }
  idStr(value.batchId, '$.batchId');
  oneOf(value.identityStatus, '$.identityStatus', IDENTITY);
  oneOf(value.importMethod, '$.importMethod', METHODS);
  nullableStr(value.serialNumberDeclared, '$.serialNumberDeclared');
  nullableStr(value.partNumberDeclared, '$.partNumberDeclared');
  int(value.rejectedEntryCount, '$.rejectedEntryCount', 0);

  const logIds = new Set<string>();
  const findingIds = new Set<string>();
  const referenceIds = new Set<string>();
  const resultIds = new Set<string>();
  let total = 0;
  arr(value.logs, '$.logs', SNAPSHOT_LIMITS.maxLogs).forEach((raw, i) => {
    const p = `$.logs[${i}]`;
    if (!isRecord(raw)) return bad(p, 'NOT_AN_OBJECT');
    idStr(raw.id, `${p}.id`);
    unique(logIds, raw.id, `${p}.id`, 'DUPLICATE_ID');
    str(raw.name, `${p}.name`, SNAPSHOT_LIMITS.maxShortChars);
    if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256))
      bad(`${p}.sha256`, 'NOT_A_SHA256');
    if (typeof raw.parserRevision !== 'string' || !REVISION_PATTERN.test(raw.parserRevision))
      bad(`${p}.parserRevision`, 'NOT_AN_IDENTIFIER');
    else if (screenSensitiveContent([raw.parserRevision]).blocked)
      bad(`${p}.parserRevision`, 'SENSITIVE_IDENTIFIER');
    oneOf(raw.status, `${p}.status`, LOG_STATUS);
    const lc = int(raw.lineCount, `${p}.lineCount`, 0);
    const rc = int(raw.recognizedLineCount, `${p}.recognizedLineCount`, 0);
    if (lc && rc && (raw.recognizedLineCount as number) > (raw.lineCount as number))
      bad(`${p}.recognizedLineCount`, 'EXCEEDS_LINE_COUNT');
    if (raw.duplicateOfLogId !== null) idStr(raw.duplicateOfLogId, `${p}.duplicateOfLogId`);

    const findings = arr(raw.findings, `${p}.findings`, SNAPSHOT_LIMITS.maxRecordsPerLog);
    const results = arr(raw.testResults, `${p}.testResults`, SNAPSHOT_LIMITS.maxRecordsPerLog);
    const unparsed = arr(raw.unparsed, `${p}.unparsed`, SNAPSHOT_LIMITS.maxRecordsPerLog);
    total += findings.length + results.length + unparsed.length;
    if (total > SNAPSHOT_LIMITS.maxTotalRecords) bad('$', 'TOO_MANY_RECORDS');

    findings.forEach((f, j) => {
      const q = `${p}.findings[${j}]`;
      if (!isRecord(f)) return bad(q, 'NOT_AN_OBJECT');
      idStr(f.id, `${q}.id`);
      unique(findingIds, f.id, `${q}.id`, 'DUPLICATE_ID');
      idStr(f.evidenceReferenceId, `${q}.evidenceReferenceId`);
      unique(
        referenceIds,
        f.evidenceReferenceId,
        `${q}.evidenceReferenceId`,
        'DUPLICATE_EVIDENCE_REFERENCE',
      );
      for (const field of ['ruleId', 'origin', 'category', 'subcategory'] as const)
        str(f[field], `${q}.${field}`, SNAPSHOT_LIMITS.maxShortChars);
      oneOf(f.severity, `${q}.severity`, SEVERITIES);
      oneOf(f.confidence, `${q}.confidence`, CONFIDENCES);
      str(f.description, `${q}.description`, SNAPSHOT_LIMITS.maxExcerptChars);
      nullableStr(f.location, `${q}.location`);
      int(f.occurrenceCount, `${q}.occurrenceCount`, 0);
      arr(f.limitations, `${q}.limitations`, SNAPSHOT_LIMITS.maxLimitations).forEach((l, k) =>
        str(l, `${q}.limitations[${k}]`, SNAPSHOT_LIMITS.maxExcerptChars),
      );
      lines(f, q, 1);
      str(f.excerpt, `${q}.excerpt`, SNAPSHOT_LIMITS.maxExcerptChars, true);
    });
    results.forEach((r, j) => {
      const q = `${p}.testResults[${j}]`;
      if (!isRecord(r)) return bad(q, 'NOT_AN_OBJECT');
      idStr(r.id, `${q}.id`);
      unique(resultIds, r.id, `${q}.id`, 'DUPLICATE_ID');
      oneOf(r.stage, `${q}.stage`, STAGES);
      str(r.testName, `${q}.testName`, SNAPSHOT_LIMITS.maxShortChars);
      oneOf(r.result, `${q}.result`, RESULTS);
      oneOf(r.scope, `${q}.scope`, SCOPES);
      lines(r, q, 1);
      str(r.excerpt, `${q}.excerpt`, SNAPSHOT_LIMITS.maxExcerptChars, true);
    });
    unparsed.forEach((u, j) => {
      const q = `${p}.unparsed[${j}]`;
      if (!isRecord(u)) return bad(q, 'NOT_AN_OBJECT');
      str(u.reason, `${q}.reason`, SNAPSHOT_LIMITS.maxShortChars);
      lines(u, q, 0);
      str(u.excerpt, `${q}.excerpt`, SNAPSHOT_LIMITS.maxExcerptChars, true);
    });
  });

  if (issues.length > 0) throw new SnapshotValidationError(issues);
  return deepFreeze(value as unknown as EvidenceSnapshot);
}
