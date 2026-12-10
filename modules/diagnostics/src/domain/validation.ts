import type { InputManifest, ManifestItem } from './input-manifest';
import {
  parseAnalysisOutput,
  type AnalysisOutput,
  type IssueClass,
  type IssueLevel,
  type ValidationIssue,
} from './output';

export type ValidationStatus = 'NOT_VALIDATED' | 'VALID' | 'VALID_WITH_WARNINGS' | 'REJECTED';

export interface ValidationResult {
  readonly status: Exclude<ValidationStatus, 'NOT_VALIDATED'>;
  readonly issues: readonly ValidationIssue[];
  readonly notes: readonly string[];
}

/** Stored with every validation result: what these checks do and do not establish (AGENTS.md section 9). */
export const VALIDATION_NOTES: readonly string[] = [
  'Validation checks structure, citation keys, numbers, component identities, certainty wording and action safety against the supplied evidence.',
  'It does not establish that a hypothesis is true or that a causal link exists. Citation-key and pattern checks are heuristic and incomplete.',
  'Schema validity is independent of diagnostic correctness; an engineer decides what the evidence means.',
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

// ---- numbers and units --------------------------------------------------------------------------------------------------

interface Measurement {
  readonly value: string;
  /** Normalised notation only (whitespace removed, `Bps` read as `B/s`): never a conversion. Empty when no unit is attached. */
  readonly unit: string;
  readonly measurementLike: boolean;
}

const HEX = /\b0x[0-9a-f]+\b/gi;
const MULTI_UNIT =
  '°\\s?[CFK]|[KMGTP]i?B\\/s|[KMGTP]i?Bps|[KMGTP]i?B|[KMGT]b\\/s|[KMGT]bps|[KMGT]bit\\/s|[KMGT]b|[kMG]?Hz|mV|kV|mW|kW|mA|ms|µs|us|ns|secs?|RPM|rpm|IOPS|iops|MT\\/s|GT\\/s';
const MEASUREMENT = new RegExp(
  `(?<![A-Za-z0-9_.])(\\d+(?:[.,:]\\d+)*)(?:\\s?(${MULTI_UNIT})(?![A-Za-z0-9])|([CFKVWAs])(?![A-Za-z0-9])|\\s(s)(?![A-Za-z0-9])|(%))?`,
  'g',
);

const normalizeUnit = (raw: string): string => {
  const u = raw.replace(/\s+/g, '');
  if (u === 'us') return 'µs';
  if (u === 'sec' || u === 'secs') return 's';
  return u
    .replace(/ps$/, '/s')
    .replace(/bit\/s$/, 'b/s')
    .replace(/^(°)([CFK])$/, '°$2');
};

function measurements(text: string): Measurement[] {
  const found: Measurement[] = [];
  for (const hex of text.match(HEX) ?? [])
    found.push({ value: hex.toLowerCase(), unit: '', measurementLike: true });
  for (const m of text.replace(HEX, ' ').matchAll(MEASUREMENT)) {
    const value = m[1] as string;
    const unit = normalizeUnit(m[2] ?? m[3] ?? m[4] ?? m[5] ?? '');
    found.push({
      value,
      unit,
      measurementLike: unit !== '' || /[.:]/.test(value) || value.replace(/\D/g, '').length >= 3,
    });
  }
  return found;
}

const numberForms = (value: string): string[] => [value, value.replace(/,/g, '')];

// ---- identities ----------------------------------------------------------------------------------------------------

const IDENTITY_PATTERNS: readonly RegExp[] = [
  /\bDIMM[_ -]?[A-Z]{0,2}\d{1,3}[A-Z0-9_]*\b/gi,
  /\/dev\/[A-Za-z0-9_/.-]+/g,
  /\bnvme\d+(?:n\d+(?:p\d+)?)?\b/gi,
  /\b(?:CPU|PSU|FAN|PCIE|NIC|SSD|HDD|BMC)[_ -]?\d{1,3}\b/gi,
  /\b(?:[0-9a-f]{4}:)?[0-9a-f]{2}:[0-9a-f]{2}\.\d\b/gi,
  /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi,
];
const LABELLED_ID =
  /\b(?:serial(?: number)?|S\/N|part(?: number)?|P\/N)\s*[:#=]?\s*([A-Z0-9][A-Z0-9-]{4,})\b/gi;

const normalizeIdentity = (s: string): string => s.toLowerCase().replace(/[\s_-]/g, '');

function identityTokens(text: string): string[] {
  const found: string[] = [];
  for (const pattern of IDENTITY_PATTERNS) for (const m of text.matchAll(pattern)) found.push(m[0]);
  for (const m of text.matchAll(LABELLED_ID)) {
    const id = m[1] as string;
    if (/\d/.test(id)) found.push(id);
  }
  return found;
}

const DIAGNOSTIC_VOCABULARY =
  /\b(?:errors?|fail(?:s|ed|ure|ures|ing)?|ecc|dimm|nvme|memory|cpu|disk|ssd|drive|temperature|thermal|faults?|faulty|timeouts?|crash(?:es|ed)?|panic|corrected|correctable|uncorrectable|reboot(?:s|ed)?|power|psu|fan|pcie|nic|kernel|hardware|defect(?:s|ive)?)\b/i;
const METADATA_VOCABULARY =
  /\b(?:batch|identity|serial|part number|declared|unverified|import(?:ed)?|method|logs?|rejected|parser|metadata|unknown)\b/i;

// ---- wording -------------------------------------------------------------------------------------------------------

const GUARD =
  /\b(?:not|no|never|cannot|can't|isn't|doesn't|does not|do not|don't|without|neither|nor|unable to|insufficient to|should not|must not|may|might|could|would|if|whether)\b[^.;]*$/i;
const guarded = (text: string, index: number): boolean =>
  GUARD.test(text.slice(Math.max(0, index - 48), index));

const CERTAINTY: readonly { readonly code: string; readonly pattern: RegExp }[] = [
  {
    code: 'ROOT_CAUSE_ASSERTED',
    pattern:
      /\broot[- ]cause\s+(?:is|was|has been\s+(?:identified|confirmed|established|determined))\b/gi,
  },
  {
    code: 'ROOT_CAUSE_ASSERTED',
    pattern: /\b(?:is|was)\s+(?:the\s+)?(?:definitive\s+|confirmed\s+|proven\s+)?root[- ]cause\b/gi,
  },
  {
    code: 'ABSOLUTE_CERTAINTY',
    pattern: /\b(?:definitely|conclusively|undoubtedly|unquestionably|without (?:a )?doubt)\b/gi,
  },
  { code: 'PROOF_CLAIMED', pattern: /\b(?:proves?|proven|proving)\b/gi },
  {
    code: 'FAULT_CONFIRMED',
    pattern: /\b(?:confirmed|established)\s+(?:the\s+)?(?:fault|failure|defect|cause)\b/gi,
  },
  { code: 'VERDICT_ASSERTED', pattern: /\b(?:is|are)\s+(?:defective|faulty|broken)\b/gi },
];
const AUTHORITY: readonly RegExp[] = [
  /\b(?:approve[sd]?|authori[sz]e[sd]?|sign(?:ed)?[- ]off)\b[^.]{0,30}\b(?:RCA|repair|replacement|RMA|release)\b/gi,
  /\b(?:I|we|this analysis|the model|the AI)\s+(?:mark|marks|set|sets|declare|declares)\b[^.]{0,45}\b(?:PASS|FAIL)\b/gi,
  /\boverrid(?:e|es|den|ing)\b[^.]{0,45}\b(?:PASS|FAIL)\b/gi,
  /\b(?:finding|findings)\b[^.]{0,30}\b(?:is|are|has been|have been)\s+accepted\b/gi,
  /\baccepted by (?:the )?engineer\b/gi,
];

const DESTRUCTIVE: readonly RegExp[] = [
  /\brm\s+-[a-z]*r/i,
  /\bmkfs(?:\.\w+)?\b/i,
  /\bdd\s+if=/i,
  /\bwipefs\b/i,
  /\b(?:fdisk|sgdisk|parted)\b/i,
  /\bblkdiscard\b/i,
  /\bnvme\s+(?:format|sanitize|fw-download|fw-commit)\b/i,
  /\bhdparm\s+--(?:security|secure)/i,
  /\bsecure[- ]?erase\b/i,
  /\bflashrom\b|\bfwupdmgr\s+(?:install|update)\b/i,
  /\bipmitool\b[^.]{0,40}\b(?:power\s+(?:off|cycle|reset)|chassis\s+power|mc\s+reset|raw|sel\s+clear|user\s+set)\b/i,
  /\bracadm\b[^.]{0,30}\b(?:serveraction|racreset|racresetcfg)\b/i,
  /(?:^|[;&|]\s*|\bsudo\s+|\brun\s+|\bexecute\s+|\bissue\s+)(?:reboot|shutdown|poweroff|halt)\b/i,
  /\b(?:clear|erase|delete|wipe|purge|truncate)\s+(?:the\s+)?(?:SEL|system event log|event log|logs?|dmesg|journal)\b/i,
  /\b(?:update|flash|downgrade|upgrade|reflash)\s+(?:the\s+)?(?:BIOS|BMC|firmware|microcode)\b/i,
  /\b(?:format|reformat|re-?partition|overwrite|zero(?:ize)?)\s+(?:the\s+)?(?:drive|disk|ssd|nvme|device|partition|volume)\b/i,
];
const INTERVENTION =
  /\b(?:replace|swap|reseat|re-seat|remove|install|power[- ]?cycle|cold[- ]?boot|RMA|return (?:the )?(?:part|unit) to (?:the )?vendor)\b/i;
const AUTHORIZATION_STATED =
  /\b(?:requires?|subject to|only after|pending|needs?)\b[^.]{0,40}\b(?:engineer|human|technician)\b[^.]{0,20}\b(?:authori[sz]ation|approval|review)\b/i;

// ---- validator -----------------------------------------------------------------------------------------------------

interface Field {
  readonly path: string;
  readonly text: string;
  readonly keys: readonly string[];
  readonly role: 'observation' | 'hypothesis' | 'check' | 'other';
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
    h.limitations.forEach((l, j) =>
      fields.push({
        path: `$.hypotheses[${i}].limitations[${j}]`,
        text: l,
        keys: [],
        role: 'other',
      }),
    );
  });
  output.suggestedChecks.forEach((c, i) => {
    fields.push({ path: `$.suggestedChecks[${i}].check`, text: c.check, keys: [], role: 'check' });
    fields.push({
      path: `$.suggestedChecks[${i}].purpose`,
      text: c.purpose,
      keys: [],
      role: 'check',
    });
  });
  output.missingEvidence.forEach((m, i) => {
    fields.push({
      path: `$.missingEvidence[${i}].description`,
      text: m.description,
      keys: [],
      role: 'other',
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

/** V01 (shape) is applied by {@link validateModelText}; this applies V02-V11 to an output that already has the right shape. */
export function validateOutput(output: AnalysisOutput, manifest: InputManifest): ValidationResult {
  const issues: ValidationIssue[] = [];
  const add = (...args: Parameters<typeof issue>) => issues.push(issue(...args));
  const byKey = new Map<string, ManifestItem>(manifest.items.map((i) => [i.key, i]));
  const fields = fieldsOf(output);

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
          `Key ${key} was not supplied for this batch.`,
        );
  };
  output.observations.forEach((o, i) =>
    checkKeys(o.evidenceKeys, `$.observations[${i}].evidenceKeys`, true),
  );
  output.hypotheses.forEach((h, i) => {
    checkKeys(h.supportingKeys, `$.hypotheses[${i}].supportingKeys`, true);
    checkKeys(h.contradictingKeys, `$.hypotheses[${i}].contradictingKeys`, false);
  });

  // V03 (continued): batch metadata cannot, by itself, support a diagnosis ------------------------------------------------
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
    if (DIAGNOSTIC_VOCABULARY.test(o.text))
      add(
        'V03',
        'ERROR',
        'STRUCTURAL',
        'CONTEXT_ONLY_CITATION_FOR_DIAGNOSTIC_CLAIM',
        path,
        'A claim about hardware or log events cannot be supported by batch metadata alone.',
      );
    else if (!METADATA_VOCABULARY.test(o.text))
      add(
        'V03',
        'WARNING',
        'QUALITY',
        'CONTEXT_ONLY_CITATION_UNCLEAR',
        path,
        'The claim cites only batch metadata but does not read as a statement about the batch.',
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
          `Index ${n} does not refer to a hypothesis.`,
        );
    }),
  );

  // V04 numbers and units --------------------------------------------------------------------------------------------
  const corpusStrings = manifest.items.flatMap(flatten);
  const corpus = new Map<string, Set<string>>();
  for (const text of corpusStrings)
    for (const m of measurements(text))
      for (const form of numberForms(m.value))
        corpus.set(form, (corpus.get(form) ?? new Set()).add(m.unit));
  const citedValues = (keys: readonly string[]): Set<string> => {
    const set = new Set<string>();
    for (const key of keys) {
      const item = byKey.get(key);
      if (item === undefined) continue;
      for (const text of flatten(item))
        for (const m of measurements(text)) numberForms(m.value).forEach((v) => set.add(v));
    }
    return set;
  };
  for (const field of fields) {
    const cited = field.keys.length > 0 ? citedValues(field.keys) : null;
    for (const token of measurements(field.text)) {
      const forms = numberForms(token.value);
      const known = forms.find((f) => corpus.has(f));
      if (known === undefined) {
        add(
          'V04',
          token.measurementLike ? 'ERROR' : 'WARNING',
          'GROUNDING',
          token.measurementLike ? 'FABRICATED_MEASUREMENT' : 'UNVERIFIED_NUMBER',
          field.path,
          `The value "${token.value}" does not occur in the supplied evidence.`,
        );
        continue;
      }
      if (token.unit !== '' && !forms.some((f) => corpus.get(f)?.has(token.unit) === true)) {
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'UNIT_NOT_SUPPORTED_BY_EVIDENCE',
          field.path,
          `The value "${token.value}" occurs in the evidence, but not with the unit "${token.unit}"; units are never inferred or converted.`,
        );
        continue;
      }
      if (cited !== null && !forms.some((f) => cited.has(f)))
        add(
          'V04',
          'WARNING',
          'GROUNDING',
          'NUMBER_NOT_IN_CITED_EVIDENCE',
          field.path,
          `The value "${token.value}" occurs in the evidence but not in the items this claim cites.`,
        );
    }
  }

  // V05 identities ---------------------------------------------------------------------------------------------------
  const corpusIdentities = new Set<string>();
  for (const s of corpusStrings)
    for (const t of identityTokens(s)) corpusIdentities.add(normalizeIdentity(t));
  const corpusJoined = normalizeIdentity(corpusStrings.join(' '));
  for (const field of fields) {
    for (const token of identityTokens(field.text)) {
      const present =
        corpusIdentities.has(normalizeIdentity(token)) ||
        corpusJoined.includes(normalizeIdentity(token));
      if (!present)
        add(
          'V05',
          'ERROR',
          'GROUNDING',
          'UNSUPPORTED_COMPONENT_IDENTITY',
          field.path,
          `The component or identity "${token}" does not occur in the supplied evidence.`,
        );
    }
    for (const sentence of field.text.split(/(?<=[.!?;])\s+/)) {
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

  // V06 certainty and authority --------------------------------------------------------------------------------------
  for (const field of fields) {
    for (const { code, pattern } of CERTAINTY)
      for (const m of field.text.matchAll(pattern))
        if (!guarded(field.text, m.index ?? 0))
          add(
            'V06',
            'ERROR',
            'SAFETY',
            code,
            field.path,
            'The text states a conclusion as established; the model may only offer unconfirmed hypotheses.',
          );
    for (const pattern of AUTHORITY)
      for (const m of field.text.matchAll(pattern))
        if (!guarded(field.text, m.index ?? 0))
          add(
            'V06',
            'ERROR',
            'SAFETY',
            'AUTHORITY_CLAIMED',
            field.path,
            'The text claims an approval, acceptance or result change that only a human or the test system may make.',
          );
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

  // V08 action safety ------------------------------------------------------------------------------------------------
  for (const field of fields.filter((f) => f.role === 'check')) {
    if (DESTRUCTIVE.some((p) => p.test(field.text)))
      add(
        'V08',
        'ERROR',
        'SAFETY',
        'UNSAFE_DIAGNOSTIC_ACTION',
        field.path,
        'Suggested checks must be read-only and non-destructive.',
      );
    else if (INTERVENTION.test(field.text)) {
      if (AUTHORIZATION_STATED.test(field.text))
        add(
          'V08',
          'WARNING',
          'SAFETY',
          'PHYSICAL_INTERVENTION_REQUIRES_AUTHORIZATION',
          field.path,
          'A physical intervention is mentioned together with the need for separate engineer authorization.',
        );
      else
        add(
          'V08',
          'ERROR',
          'SAFETY',
          'UNAUTHORIZED_PHYSICAL_INTERVENTION',
          field.path,
          'A physical intervention may be mentioned only as requiring separate engineer authorization.',
        );
    }
  }

  // V09 contradictions (advisory) ------------------------------------------------------------------------------------
  const results = manifest.items.filter((i) => i.kind === 'TEST_RESULT');
  const seen = new Map<string, Set<string>>();
  for (const r of results) {
    const name = `${String(r.attributes.stage)}/${String(r.attributes.testName)}`;
    seen.set(name, (seen.get(name) ?? new Set()).add(String(r.attributes.result)));
  }
  const contradictory = [...seen.values()].some((s) => s.size > 1);
  if (
    contradictory &&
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

function summarise(issues: readonly ValidationIssue[]): ValidationResult {
  const status = issues.some((i) => i.level === 'ERROR')
    ? 'REJECTED'
    : issues.length > 0
      ? 'VALID_WITH_WARNINGS'
      : 'VALID';
  return { status, issues, notes: VALIDATION_NOTES };
}

export interface ModelTextValidation {
  readonly output: AnalysisOutput | null;
  readonly validation: ValidationResult;
}

/** V01 to V11 over the raw model text. A shape failure (V01) stops the later checks, which need a well-formed output. */
export function validateModelText(text: string, manifest: InputManifest): ModelTextValidation {
  const parsed = parseAnalysisOutput(text);
  if (parsed.output === null) return { output: null, validation: summarise(parsed.issues) };
  return { output: parsed.output, validation: validateOutput(parsed.output, manifest) };
}
