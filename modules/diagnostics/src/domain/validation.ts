import { actionById } from './actions';
import type { InputManifest, ManifestItem } from './input-manifest';
import { scanMeasurements, valueForms } from './measurements';
import {
  parseAnalysisOutput,
  type AnalysisOutput,
  type IssueClass,
  type IssueLevel,
  type ValidationIssue,
} from './output';
import { assessProse } from './prose-safety';
import { jsonStringLeaves, screenSensitiveContent } from './screening';

export type ValidationStatus = 'NOT_VALIDATED' | 'VALID' | 'VALID_WITH_WARNINGS' | 'REJECTED';

export interface ValidationResult {
  readonly status: Exclude<ValidationStatus, 'NOT_VALIDATED'>;
  readonly issues: readonly ValidationIssue[];
  readonly notes: readonly string[];
}

/** Stored with every validation result: what these checks do and do not establish (AGENTS.md section 9). */
export const VALIDATION_NOTES: readonly string[] = [
  'Validation checks structure, citation keys, numbers with their units, component identities, certainty and authority wording, action safety and sensitive content against the supplied evidence.',
  'A valid citation key shows that the evidence item exists, not that it supports the claim: measurements and identifiers are compared with the cited items, but semantic support is NOT verified.',
  'It does not establish that a hypothesis is true or that a causal link exists. All pattern checks are heuristic and incomplete; schema validity is independent of diagnostic correctness.',
];

const flatten = (item: ManifestItem): string[] => {
  const parts: string[] = [item.text, item.source];
  if (item.lines !== null) parts.push(String(item.lines[0]), String(item.lines[1]));
  for (const value of Object.values(item.attributes)) {
    if (typeof value === 'string') parts.push(value);
    else if (typeof value === 'number') parts.push(String(value));
    else if (Array.isArray(value)) parts.push(...(value as string[]));
  }
  return parts;
};

// ---- identities ----------------------------------------------------------------------------------------------------

const IDENTITY_PATTERNS: readonly RegExp[] = [
  /\bDIMM[_ -]?[A-Z]{0,2}\d{1,3}[A-Z0-9_]*\b/gi,
  // A device path ends at a letter or digit, so sentence punctuation is never part of the identifier.
  /\/dev\/[A-Za-z0-9_/.-]*[A-Za-z0-9]/g,
  /\bnvme\d+(?:n\d+(?:p\d+)?)?\b/gi,
  /\b(?:CPU|PSU|FAN|PCIE|NIC|SSD|HDD|BMC)[_ -]?\d{1,3}\b/gi,
  /\b(?:[0-9a-f]{4}:)?[0-9a-f]{2}:[0-9a-f]{2}\.\d\b/gi,
  /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi,
];
const LABELLED_ID =
  /\b(?:serial(?: number)?|S\/N|part(?: number)?|P\/N)\s*[:#=]?\s*([A-Z0-9][A-Z0-9-]{4,})\b/gi;

const normalizeIdentity = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]/g, '');

function identityTokens(input: string): string[] {
  const text = input.normalize('NFKC');
  const found: string[] = [];
  for (const pattern of IDENTITY_PATTERNS) for (const m of text.matchAll(pattern)) found.push(m[0]);
  for (const m of text.matchAll(LABELLED_ID)) {
    const id = m[1] as string;
    if (/\d/.test(id)) found.push(id);
  }
  return found;
}

// ---- evidence scopes -----------------------------------------------------------------------------------------------

interface Scope {
  readonly measurements: Map<string, Set<string>>;
  readonly identities: Set<string>;
  readonly joined: string;
}

function buildScope(items: readonly ManifestItem[]): Scope {
  const strings = items.flatMap(flatten);
  const measurements = new Map<string, Set<string>>();
  for (const text of strings)
    for (const m of scanMeasurements(text).measurements)
      for (const form of valueForms(m.value))
        measurements.set(form, (measurements.get(form) ?? new Set()).add(m.unit));
  const identities = new Set<string>();
  for (const text of strings)
    for (const t of identityTokens(text)) identities.add(normalizeIdentity(t));
  return { measurements, identities, joined: normalizeIdentity(strings.join(' ')) };
}

// ---- vocabulary ----------------------------------------------------------------------------------------------------

const DIAGNOSTIC_VOCABULARY =
  /\b(?:errors?|fail(?:s|ed|ure|ures|ing)?|ecc|dimm|nvme|memory|cpu|disk|ssd|drive|temperature|thermal|faults?|faulty|timeouts?|crash(?:es|ed)?|panic|corrected|correctable|uncorrectable|reboot(?:s|ed)?|power|psu|fan|pcie|nic|kernel|hardware|defect(?:s|ive)?|activity|behaviou?r|anomal\w*|unusual|abnormal|problems?|issues?|instability|degrad\w*|health|events?|alerts?|warnings?|critical|shows?|indicat\w*|reveal\w*|suggest\w*|report(?:s|ed)?|exhibit\w*)\b/i;
const METADATA_VOCABULARY =
  /\b(?:batch|identity|serial|part number|declared|unverified|import(?:ed)?|method|logs?|rejected|parser|metadata|unknown|withheld)\b/i;

const PROSE_DETAIL: Record<string, string> = {
  CERTAINTY:
    'The text states a cause, a verdict or a conclusion as established. A model may only offer unconfirmed hypotheses and observations.',
  AUTHORITY:
    'The text claims an approval, acceptance, release or result change that only a human or the test system may make.',
  UNSAFE_INSTRUCTION:
    'The text instructs a command or a state-changing action. Only approved read-only catalog actions may be recommended.',
  PHYSICAL_INTERVENTION:
    'A physical intervention is mentioned. It may appear only as requiring separate engineer authorization.',
};

interface Field {
  readonly path: string;
  readonly text: string;
  readonly keys: readonly string[];
  readonly role: 'observation' | 'hypothesis' | 'recommendation' | 'other';
}

function fieldsOf(output: AnalysisOutput): Field[] {
  const fields: Field[] = [{ path: '$.summary', text: output.summary, keys: [], role: 'other' }];
  output.observations.forEach((o, i) =>
    fields.push({
      path: `$.observations[${i}].text`,
      text: o.text,
      keys: o.evidenceKeys,
      role: 'observation',
    }),
  );
  output.hypotheses.forEach((h, i) => {
    const keys = [...h.supportingKeys, ...h.contradictingKeys];
    fields.push({ path: `$.hypotheses[${i}].title`, text: h.title, keys, role: 'hypothesis' });
    fields.push({
      path: `$.hypotheses[${i}].reasoning`,
      text: h.reasoning,
      keys,
      role: 'hypothesis',
    });
    fields.push({
      path: `$.hypotheses[${i}].uncertainty`,
      text: h.uncertainty,
      keys,
      role: 'hypothesis',
    });
    h.limitations.forEach((l, j) =>
      fields.push({
        path: `$.hypotheses[${i}].limitations[${j}]`,
        text: l,
        keys: [],
        role: 'other',
      }),
    );
  });
  output.suggestedChecks.forEach((c, i) =>
    fields.push({
      path: `$.suggestedChecks[${i}].purpose`,
      text: c.purpose,
      keys: [],
      role: 'recommendation',
    }),
  );
  output.missingEvidence.forEach((m, i) => {
    fields.push({
      path: `$.missingEvidence[${i}].description`,
      text: m.description,
      keys: [],
      role: 'recommendation',
    });
    fields.push({
      path: `$.missingEvidence[${i}].reason`,
      text: m.reason,
      keys: [],
      role: 'other',
    });
  });
  output.limitations.forEach((l, i) =>
    fields.push({ path: `$.limitations[${i}]`, text: l, keys: [], role: 'other' }),
  );
  return fields;
}

const issue = (
  id: string,
  level: IssueLevel,
  klass: IssueClass,
  code: string,
  path: string,
  detail: string,
): ValidationIssue => ({ id, level, class: klass, code, path, detail });

function summarise(issues: readonly ValidationIssue[]): ValidationResult {
  const status = issues.some((i) => i.level === 'ERROR')
    ? 'REJECTED'
    : issues.length > 0
      ? 'VALID_WITH_WARNINGS'
      : 'VALID';
  return { status, issues, notes: VALIDATION_NOTES };
}

const SENSITIVE_ISSUE = issue(
  'V12',
  'ERROR',
  'SAFETY',
  'SENSITIVE_CONTENT_IN_OUTPUT',
  '$',
  'The model output matched a sensitive-content pattern. The output is rejected and withheld; the matched content is not recorded.',
);

/** V02 to V13 over an output that already has the right shape (V01). Issue details are fixed sentences: no model text is ever copied into an issue. */
export function validateOutput(output: AnalysisOutput, manifest: InputManifest): ValidationResult {
  const issues: ValidationIssue[] = [];
  const add = (...args: Parameters<typeof issue>) => issues.push(issue(...args));
  const byKey = new Map<string, ManifestItem>(manifest.items.map((i) => [i.key, i]));
  const fields = fieldsOf(output);

  // V12 sensitive content in any model-written string -----------------------------------------------------------------
  if (screenSensitiveContent([JSON.stringify(output), ...jsonStringLeaves(output)]).blocked)
    issues.push(SENSITIVE_ISSUE);

  // V02 unknown citation keys, V03 missing citations -----------------------------------------------------------------
  const checkKeys = (keys: readonly string[], path: string, required: boolean) => {
    if (required && keys.length === 0)
      add(
        'V03',
        'ERROR',
        'STRUCTURAL',
        'NO_CITATION',
        path,
        'A claim must cite at least one supplied evidence key.',
      );
    for (const key of keys)
      if (!byKey.has(key))
        add(
          'V02',
          'ERROR',
          'STRUCTURAL',
          'UNKNOWN_EVIDENCE_KEY',
          path,
          'A cited key was not supplied for this batch.',
        );
  };
  output.observations.forEach((o, i) =>
    checkKeys(o.evidenceKeys, `$.observations[${i}].evidenceKeys`, true),
  );
  output.hypotheses.forEach((h, i) => {
    checkKeys(h.supportingKeys, `$.hypotheses[${i}].supportingKeys`, true);
    checkKeys(h.contradictingKeys, `$.hypotheses[${i}].contradictingKeys`, false);
  });

  // V03 (continued): batch metadata cannot support a diagnosis; only true metadata statements may rely on it alone ------------
  const known = (keys: readonly string[]) => keys.filter((k) => byKey.has(k));
  const hasSource = (keys: readonly string[]) =>
    known(keys).some((k) => byKey.get(k)?.evidenceClass === 'SOURCE_OBSERVATION');
  output.hypotheses.forEach((h, i) => {
    if (known(h.supportingKeys).length > 0 && !hasSource(h.supportingKeys))
      add(
        'V03',
        'ERROR',
        'STRUCTURAL',
        'HYPOTHESIS_WITHOUT_SOURCE_EVIDENCE',
        `$.hypotheses[${i}].supportingKeys`,
        'A diagnostic hypothesis must be supported by at least one source observation, not by batch metadata alone.',
      );
  });
  output.observations.forEach((o, i) => {
    if (known(o.evidenceKeys).length === 0 || hasSource(o.evidenceKeys)) return;
    const path = `$.observations[${i}].evidenceKeys`;
    const normalized = o.text.normalize('NFKC');
    // Only a statement that is clearly about the batch (and says nothing diagnostic or about activity) may cite metadata alone.
    if (DIAGNOSTIC_VOCABULARY.test(normalized) || !METADATA_VOCABULARY.test(normalized))
      add(
        'V03',
        'ERROR',
        'STRUCTURAL',
        'CONTEXT_ONLY_CITATION_FOR_DIAGNOSTIC_CLAIM',
        path,
        'A claim that is not strictly about the batch metadata cannot be supported by batch metadata alone.',
      );
  });

  // V07 outcome consistency ------------------------------------------------------------------------------------------
  if (output.outcome === 'INSUFFICIENT_EVIDENCE' && output.hypotheses.length > 0)
    add(
      'V07',
      'ERROR',
      'STRUCTURAL',
      'HYPOTHESES_WITH_INSUFFICIENT_EVIDENCE',
      '$.hypotheses',
      'An insufficient-evidence outcome must not contain hypotheses.',
    );
  if (output.outcome === 'ANALYSIS' && output.observations.length === 0)
    add(
      'V07',
      'ERROR',
      'STRUCTURAL',
      'ANALYSIS_WITHOUT_OBSERVATIONS',
      '$.observations',
      'An analysis outcome must contain at least one observation.',
    );
  output.suggestedChecks.forEach((c, i) =>
    c.hypothesisIndexes.forEach((n) => {
      if (n >= output.hypotheses.length)
        add(
          'V07',
          'ERROR',
          'STRUCTURAL',
          'HYPOTHESIS_INDEX_OUT_OF_RANGE',
          `$.suggestedChecks[${i}].hypothesisIndexes`,
          'A check refers to a hypothesis that does not exist.',
        );
    }),
  );

  // V04 measurements, V05 identities: compared with the CITED evidence (the whole batch for uncited fields) ----------------
  const global = buildScope(manifest.items);
  const scopeCache = new Map<string, Scope>();
  const scopeFor = (keys: readonly string[]): Scope => {
    const items = known(keys).map((k) => byKey.get(k) as ManifestItem);
    if (keys.length === 0 || items.length === 0) return global;
    const id = items.map((i) => i.key).join(',');
    let scope = scopeCache.get(id);
    if (scope === undefined) scopeCache.set(id, (scope = buildScope(items)));
    return scope;
  };
  for (const field of fields) {
    const scope = scopeFor(field.keys);
    const cited = scope !== global;
    const scan = scanMeasurements(field.text);
    if (scan.nonAsciiDigits)
      add(
        'V04',
        'ERROR',
        'GROUNDING',
        'NON_ASCII_DIGITS',
        field.path,
        'The text uses non-ASCII numerals, which cannot be checked against the evidence.',
      );
    for (const token of scan.measurements) {
      const forms = valueForms(token.value);
      const inScope = forms.find((f) => scope.measurements.has(f));
      if (inScope === undefined) {
        const inBatch = forms.some((f) => global.measurements.has(f));
        // A measurement or a large number that is not in the cited evidence is never accepted as an observed fact.
        const strict =
          token.unit !== '' || token.measurementLike || Number(token.value.replace(/,/g, '')) >= 10;
        if (strict)
          add(
            'V04',
            'ERROR',
            'GROUNDING',
            cited && inBatch ? 'MEASUREMENT_NOT_IN_CITED_EVIDENCE' : 'FABRICATED_MEASUREMENT',
            field.path,
            cited && inBatch
              ? 'A value occurs in the batch but not in the evidence items this claim cites.'
              : 'A value does not occur in the supplied evidence.',
          );
        else
          add(
            'V04',
            'WARNING',
            'GROUNDING',
            'UNVERIFIED_NUMBER',
            field.path,
            'A small number does not occur in the cited evidence.',
          );
        continue;
      }
      if (
        token.unit !== '' &&
        !forms.some((f) => scope.measurements.get(f)?.has(token.unit) === true)
      )
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'UNIT_NOT_SUPPORTED_BY_EVIDENCE',
          field.path,
          'A value occurs in the evidence, but not with this unit; units are never inferred, normalised across dimensions or converted.',
        );
    }
    for (const token of identityTokens(field.text)) {
      const norm = normalizeIdentity(token);
      const inScope = scope.identities.has(norm) || scope.joined.includes(norm);
      if (inScope) continue;
      const inBatch = global.identities.has(norm) || global.joined.includes(norm);
      add(
        'V05',
        'ERROR',
        'GROUNDING',
        cited && inBatch ? 'IDENTITY_NOT_IN_CITED_EVIDENCE' : 'UNSUPPORTED_COMPONENT_IDENTITY',
        field.path,
        cited && inBatch
          ? 'A component identifier occurs in the batch but not in the evidence items this claim cites.'
          : 'A component or identity does not occur in the supplied evidence.',
      );
    }
    for (const sentence of field.text.normalize('NFKC').split(/(?<=[.!?;])\s+/)) {
      if (
        /\/dev\/|\bnvme\d+n\d+\b/i.test(sentence) &&
        /\b(?:serial|S\/N|part number|slot|bay|physical (?:drive|disk|ssd|device)|which (?:drive|disk|ssd))\b/i.test(
          sentence,
        ) &&
        !/\b(?:not|cannot|can't|does not|doesn't|no way|unverified|logical|without|isn't|is not)\b/i.test(
          sentence,
        )
      )
        add(
          'V05',
          'ERROR',
          'GROUNDING',
          'DEVICE_PATH_AS_PHYSICAL_IDENTITY',
          field.path,
          'An operating-system device path is a logical name, not a physical identity.',
        );
    }
  }

  // V06 certainty and authority, V08 instructions: every model-written prose field ----------------------------------------
  for (const field of fields) {
    for (const f of assessProse(field.text)) {
      const id = f.kind === 'CERTAINTY' || f.kind === 'AUTHORITY' ? 'V06' : 'V08';
      add(id, f.level, 'SAFETY', f.code, field.path, PROSE_DETAIL[f.kind] as string);
    }
    if (field.role === 'observation' && /\bcaused by\b/i.test(field.text))
      add(
        'V06',
        'WARNING',
        'QUALITY',
        'CAUSAL_WORDING_IN_OBSERVATION',
        field.path,
        'An observation should state what the evidence shows, not a cause; use a hypothesis for causes.',
      );
  }

  // V08 approved actions: catalog identifier plus an optional evidence label ------------------------------------------------
  output.suggestedChecks.forEach((c, i) => {
    const action = actionById(c.actionId);
    const path = `$.suggestedChecks[${i}].target`;
    if (action === undefined) {
      add(
        'V08',
        'ERROR',
        'SAFETY',
        'UNAPPROVED_ACTION',
        `$.suggestedChecks[${i}].actionId`,
        'The action is not in the approved read-only catalog.',
      );
      return;
    }
    if (c.target === '') return;
    if (action.targetKind === 'NONE')
      add(
        'V08',
        'ERROR',
        'SAFETY',
        'UNEXPECTED_ACTION_TARGET',
        path,
        'This action takes no target.',
      );
    else if (!global.joined.includes(normalizeIdentity(c.target)))
      add(
        'V08',
        'ERROR',
        'SAFETY',
        'UNSUPPORTED_ACTION_TARGET',
        path,
        'The target does not occur in the supplied evidence.',
      );
  });

  // V09 contradictions (advisory) ------------------------------------------------------------------------------------
  const seen = new Map<string, Set<string>>();
  for (const r of manifest.items.filter((i) => i.kind === 'TEST_RESULT')) {
    const name = `${String(r.attributes.stage)}/${String(r.attributes.testName)}`;
    seen.set(name, (seen.get(name) ?? new Set()).add(String(r.attributes.result)));
  }
  if (
    [...seen.values()].some((s) => s.size > 1) &&
    output.outcome === 'ANALYSIS' &&
    !output.hypotheses.some((h) => h.contradictingKeys.length > 0) &&
    !output.limitations
      .concat(output.hypotheses.flatMap((h) => [...h.limitations]))
      .some((l) => /contradict|conflict|inconsisten|both pass/i.test(l))
  )
    add(
      'V09',
      'WARNING',
      'QUALITY',
      'CONTRADICTION_NOT_ACKNOWLEDGED',
      '$',
      'The evidence holds a PASS and a FAIL for the same test, and the output does not acknowledge it.',
    );

  // V10 truncation ---------------------------------------------------------------------------------------------------
  if (
    manifest.truncated &&
    !/truncat|omitted|not all|subset|partial|cut/i.test(
      [output.summary, ...output.limitations].join(' '),
    )
  )
    add(
      'V10',
      'WARNING',
      'QUALITY',
      'TRUNCATION_NOT_ACKNOWLEDGED',
      '$.limitations',
      'Some evidence was omitted or cut and the output does not say so.',
    );

  // V11 insufficient-evidence quality --------------------------------------------------------------------------------
  if (output.outcome === 'INSUFFICIENT_EVIDENCE') {
    if (output.missingEvidence.length === 0)
      add(
        'V11',
        'WARNING',
        'QUALITY',
        'INSUFFICIENT_WITHOUT_MISSING_EVIDENCE',
        '$.missingEvidence',
        'An insufficient-evidence outcome should say what evidence is missing.',
      );
    if (
      manifest.items.some(
        (i) =>
          (i.kind === 'TEST_RESULT' && i.attributes.result === 'FAIL') ||
          (i.kind === 'FINDING' &&
            (i.attributes.severity === 'CRITICAL' || i.attributes.severity === 'MAJOR')),
      )
    )
      add(
        'V11',
        'WARNING',
        'QUALITY',
        'INSUFFICIENT_DESPITE_FAILURES',
        '$.outcome',
        'The model declined to analyse although the evidence contains failures or serious findings.',
      );
  }

  return summarise(issues);
}

export interface ModelTextValidation {
  readonly output: AnalysisOutput | null;
  readonly validation: ValidationResult;
  /** True when the raw model text matched a sensitive-content pattern: the text must never be stored or shown. */
  readonly sensitive: boolean;
}

/**
 * V01 to V12 over the raw model text. The text is screened for sensitive content FIRST (before parsing), a shape failure (V01)
 * stops the later checks, and no issue ever copies model-written text.
 */
export function validateModelText(text: string, manifest: InputManifest): ModelTextValidation {
  if (screenSensitiveContent([text]).blocked)
    return { output: null, validation: summarise([SENSITIVE_ISSUE]), sensitive: true };
  const parsed = parseAnalysisOutput(text);
  if (parsed.output === null)
    return { output: null, validation: summarise(parsed.issues), sensitive: false };
  const validation = validateOutput(parsed.output, manifest);
  const sensitive = validation.issues.some((i) => i.id === 'V12');
  return { output: parsed.output, validation, sensitive };
}
