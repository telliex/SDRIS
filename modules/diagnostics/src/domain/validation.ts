import { actionById } from './actions';
import { groupsForClass, groupsIn, type ComponentGroup } from './components';
import type { InputManifest, ManifestItem } from './input-manifest';
import {
  dimensionOfUnit,
  scanMeasurements,
  valueForms,
  type Dimension,
  type QuantityRole,
} from './measurements';
import {
  parseAnalysisOutput,
  type AnalysisOutput,
  type IssueClass,
  type IssueLevel,
  type ValidationIssue,
} from './output';
import { assessProse } from './prose-safety';
import { admitsReading, aloneInCell, neighbourKinds } from './reading-admission';
import { claimNumericText } from './sanitize';
import { classifyRow, splitRows } from './source-structure';
import type { ValueShape } from './labels';
import { jsonStringLeaves, screenModelPayload, screenSensitiveContent } from './screening';

export type ValidationStatus = 'NOT_VALIDATED' | 'VALID' | 'VALID_WITH_WARNINGS' | 'REJECTED';

export interface ValidationResult {
  readonly status: Exclude<ValidationStatus, 'NOT_VALIDATED'>;
  readonly issues: readonly ValidationIssue[];
  readonly notes: readonly string[];
}

/** Stored with every validation result: what these checks do and do not establish (AGENTS.md section 9). */
export const VALIDATION_NOTES: readonly string[] = [
  'Validation checks structure, citation keys, numbers with their sign, unit and quantity, component identities as whole identifiers, hardware topics, certainty, authority and release wording, action safety and sensitive content against the supplied evidence.',
  'A valid citation key shows that the evidence item exists, not that it supports the claim: measurements, identifiers and hardware topics are compared with the cited items, but semantic support is NOT verified.',
  'It does not establish that a hypothesis is true or that a causal link exists. All pattern checks are heuristic and incomplete; schema validity is independent of diagnostic correctness. Every prose field is untrusted advisory text.',
];

// ---- evidence scopes -----------------------------------------------------------------------------------------------

interface Entry {
  readonly source: ManifestItem;
  /** Candidate location in the original excerpt; typed counts have no text span. */
  readonly span: readonly [number, number] | null;
  readonly unit: string;
  readonly role: QuantityRole;
  /** The dimension the evidence gives this value: from its unit, otherwise from the words next to it. */
  readonly dimension: Dimension | null;
}

interface Scope {
  readonly values: Map<string, Entry[]>;
  /** Normalised component identifiers and labelled ids, compared as WHOLE identifiers. */
  readonly ids: Set<string>;
  /** Every whole token of the evidence text, normalised. */
  readonly words: Set<string>;
  readonly groups: Set<ComponentGroup>;
  /** Log line numbers of the cited items: the only numbers a claim may present as line references. */
  readonly lines: Set<number>;
}

/** A factual count: a non-negative integer, written plainly or with a valid thousands grouping. */
const COUNT_VALUE = /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)$/;

const normalizeId = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]/g, '');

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
  /\b(?:serial(?: number)?|S\/N|part(?: number)?|P\/N)\s*[:#=]?\s*([A-Za-z0-9][A-Za-z0-9-]{4,})\b/gi;
/** Words that follow "serial number" in ordinary sentences and are not identifiers. */
const NOT_AN_ID = new Set([
  'number',
  'value',
  'values',
  'withheld',
  'unknown',
  'declared',
  'missing',
  'absent',
  'available',
  'present',
  'recorded',
  'reported',
  'verified',
  'unverified',
  'information',
  'identity',
  'status',
  'label',
  'provided',
  'given',
  'shown',
  'listed',
  'visible',
  'stated',
  'supplied',
  'empty',
  'blank',
  'unclear',
  'known',
  'noted',
]);

interface IdentityToken {
  readonly text: string;
  readonly labelled: boolean;
}

function identityTokens(input: string): IdentityToken[] {
  const text = input.normalize('NFKC');
  const found: IdentityToken[] = [];
  for (const pattern of IDENTITY_PATTERNS)
    for (const m of text.matchAll(pattern)) found.push({ text: m[0], labelled: false });
  for (const m of text.matchAll(LABELLED_ID)) {
    const value = m[1] as string;
    // An identifier is written in capitals and digits; ordinary words after "serial number" are not identifiers.
    if (NOT_AN_ID.has(value.toLowerCase()) || !/^[A-Z0-9-]+$/.test(value)) continue;
    found.push({ text: value, labelled: true });
  }
  return found;
}

const wordTokens = (text: string): string[] =>
  text
    .normalize('NFKC')
    .split(/[^A-Za-z0-9_\-/.#]+/)
    .map((w) => w.replace(/^[.\-/#]+|[.\-/#]+$/g, ''))
    .filter((w) => w !== '');

/** The evidence text of an item. File names and line numbers are NOT evidence of a value or an identity. */
function scopeStrings(item: ManifestItem): string[] {
  const parts: string[] = [item.text];
  for (const [key, value] of Object.entries(item.attributes)) {
    if (typeof value === 'string') parts.push(value);
    else if (Array.isArray(value)) parts.push(...(value as string[]));
    else if (typeof value === 'boolean' || typeof value === 'number' || value === null) void key;
  }
  return parts;
}

/**
 * WP-D. A region that ends in an ellipsis may have been CUT, by the Evidence excerpt builder (300 characters per line) or by the local
 * 600-character item cap; an authored `24...` cannot be told apart from a cut. What lies in its LAST clause is incomplete: a numeral may
 * be a fragment, a unit may be missing, and a negation, a status word or a dependent operand may have been lost after the cut. Every
 * candidate that starts at or after the returned offset is withheld; earlier clauses, earlier sentences and other rows are intact.
 * Returns `Infinity` when the region does not end in a cut marker. This is a heuristic, not proof of upstream truncation provenance.
 */
const CUT_MARKER = new RegExp(`${String.fromCodePoint(0x2026)}\\s*$`);
const CLAUSE_END = /[.;,!?|](?=\s|$)|\b(?:and|but|whereas|while)\b/gi;
function incompleteTerminalClause(regionText: string): number {
  if (!CUT_MARKER.test(regionText)) return Number.POSITIVE_INFINITY;
  let start = 0;
  for (const m of regionText.matchAll(CLAUSE_END)) start = m.index + m[0].length;
  return start;
}

/**
 * The ONE source-index gate for every numeric role (READING, COUNT, THRESHOLD, REFERENCE, role-less and hexadecimal values), AI-01R-F18
 * WP-D and WP-E. A candidate may enter the index only if
 *  - it does not start in the incomplete terminal clause of a cut row, and
 *  - in a row that has only the FRONT of a SEL row (`alignedOnly`: its fields cannot be told apart from SEL metadata) it is a value ALONE in
 *    its own pipe cell, whatever its role.
 * SEL_STRICT rows reach this gate with their event field only, and SEL_SUSPECT rows with no region at all (see `classifyRow`).
 */
/** The shape of a source value for the kind gate: a hexadecimal literal, a non-negative integer, a decimal with a unit, or anything else. */
const valueShape = (value: string, unit: string): ValueShape =>
  /^0x/i.test(value) ? 'HEX' : unit !== '' ? 'UNIT_DECIMAL' : /^\d+$/.test(value) ? 'INT' : 'OTHER';

function mayGround(
  classified: ReturnType<typeof classifyRow>,
  regionText: string,
  span: readonly [number, number],
  terminalStart: number,
  hex = false,
  shape: ValueShape = 'OTHER',
  unit = '',
): boolean {
  if (span[0] >= terminalStart) return false;
  const alone = aloneInCell(regionText, span);
  // F19/F20 WP-5. In an aligned-only row (its fields cannot be told from SEL metadata) EVERY numeric role needs a value that stands alone in
  // its cell next to a cell that names its kind and accepts it; a neighbour that names a different kind withholds it. In any other pipe
  // row the same holds for a bare hexadecimal literal (a hexadecimal value is never a reading, and next to a sensor name it is a SEL
  // sensor number). Plain decimals in plain rows are unchanged.
  if (classified.alignedOnly === true) {
    if (!alone) return false;
    const kinds = neighbourKinds(regionText, span, shape, unit);
    return kinds.names && !kinds.rejects;
  }
  if (hex && alone && regionText.includes('|')) {
    const kinds = neighbourKinds(regionText, span, shape, unit);
    return kinds.names && !kinds.rejects;
  }
  return true;
}

/** A row that ends in a sign (supported or not), possibly followed by opening brackets, hands it to the next row's first number. */
const SIGN_THEN_OPENER = /[+\-\u2212\p{Pd}\u00B1\u2213][\s([{]*$/u;

function sourceQuantities(item: ManifestItem): EntryWithValue[] {
  if (item.evidenceClass !== 'SOURCE_OBSERVATION') return [];
  const entries: EntryWithValue[] = [];
  // Quantities of this item that an identifier declaration claims (Layer 2 of the veto): their value and unit.
  const declared: { readonly forms: readonly string[]; readonly unit: string }[] = [];
  let signPending = false;
  const rows = splitRows(item.text);
  rows.forEach((row, rowIndex) => {
    const body = row.text;
    if (!/[A-Za-z]/.test(body.normalize('NFKC'))) return;
    // A row that ends in a sign hands it to the next row's first number: the pair is one quantity of unknown sign, never an unsigned one.
    const continuesSign = signPending;
    signPending = SIGN_THEN_OPENER.test(body);
    // A declaration that opens the NEXT row of this item refers to the quantity that ends this row (never across items).
    const nextText = rows.slice(rowIndex + 1).find((r) => /[A-Za-z]/.test(r.text))?.text;
    const classified = classifyRow(body, row.start);
    for (const region of classified.regions) {
      if (region.role === 'METADATA') continue;
      const terminalStart = incompleteTerminalClause(region.text);
      const { measurements } = scanMeasurements(region.text, {
        continuesSign,
        ...(classified.kind === 'PLAIN' && nextText !== undefined ? { nextText } : {}),
      });
      const sharedUnit = region.sharedSelUnit
        ? measurements.find((quantity) => quantity.role === 'THRESHOLD')?.unit
        : undefined;
      for (const quantity of measurements) {
        if (quantity.eligibility.state === 'INELIGIBLE')
          declared.push({ forms: valueForms(quantity.value), unit: quantity.unit });
        // Only an ELIGIBLE candidate enters the grounding index. Nothing below (shared SEL units, labelled-cell inference) can
        // promote an INELIGIBLE or UNDETERMINED one.
        if (quantity.role === 'METADATA' || quantity.eligibility.state !== 'ELIGIBLE') continue;
        const unit =
          quantity.role === 'READING' && quantity.unit === '' ? (sharedUnit ?? '') : quantity.unit;
        const dimension =
          unit === quantity.unit ? quantity.dimension : (dimensionOfUnit(unit) ?? quantity.hint);
        // R1: an UNKNOWN-role quantity becomes a READING only when it is written as a complete measurement field (a label, a value,
        // its unit and a tail that changes nothing). A label next to a number is never enough.
        const admitted =
          quantity.role === 'UNKNOWN' &&
          admitsReading({ text: region.text, span: quantity.span, unit });
        const role = admitted ? 'READING' : quantity.role;
        if (
          !mayGround(
            classified,
            region.text,
            quantity.span,
            terminalStart,
            /^0x/i.test(quantity.value),
            valueShape(quantity.value, quantity.unit),
            quantity.unit,
          )
        )
          continue;
        entries.push({
          value: quantity.value,
          source: item,
          span: [region.start + quantity.span[0], region.start + quantity.span[1]],
          unit,
          dimension,
          role,
        });
      }
    }
  });
  // Layer 2 of the identifier veto: a reading whose value and unit the SAME item also presents as an identifier cannot be told apart
  // from it. Only that candidate is withheld; other values and other items are untouched.
  return entries.filter(
    (entry) =>
      entry.role !== 'READING' ||
      !declared.some(
        (d) => d.unit === entry.unit && valueForms(entry.value).some((f) => d.forms.includes(f)),
      ),
  );
}

type EntryWithValue = Entry & { readonly value: string };

function buildScope(items: readonly ManifestItem[]): Scope {
  const values = new Map<string, Entry[]>();
  const add = (value: string, entry: Entry) => {
    for (const form of valueForms(value)) {
      const list = values.get(form);
      if (list === undefined) values.set(form, [entry]);
      else list.push(entry);
    }
  };
  const ids = new Set<string>();
  const words = new Set<string>();
  const lines = new Set<number>();
  const all: string[] = [];
  for (const item of items) {
    const strings = scopeStrings(item);
    all.push(...strings);
    for (const quantity of sourceQuantities(item)) add(quantity.value, quantity);
    for (const text of strings) {
      for (const t of identityTokens(text)) ids.add(normalizeId(t.text));
      for (const w of wordTokens(text)) words.add(normalizeId(w));
    }
    if (
      item.evidenceClass === 'SOURCE_OBSERVATION' &&
      typeof item.attributes.occurrenceCount === 'number'
    )
      add(String(item.attributes.occurrenceCount), {
        source: item,
        span: null,
        unit: '',
        role: 'COUNT',
        dimension: null,
      });
    if (item.lines !== null)
      for (let n = item.lines[0]; n <= Math.min(item.lines[1], item.lines[0] + 1000); n += 1)
        lines.add(n);
  }
  return { values, ids, words, groups: groupsIn(all.join(' ')), lines };
}

const PROSE_DETAIL: Record<string, string> = {
  CERTAINTY:
    'The text states a cause, a verdict or a conclusion as established. A model may only offer unconfirmed hypotheses and observations.',
  AUTHORITY:
    'The text claims an approval, acceptance, release, shipment clearance or result change that only a human or the test system may make.',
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

  // V03 (continued): batch metadata is application knowledge, never evidence for a claim. Every observation and hypothesis
  // must cite at least one SOURCE observation; metadata may accompany a source citation but can never stand alone.
  const known = (keys: readonly string[]) => keys.filter((k) => byKey.has(k));
  const hasSource = (keys: readonly string[]) =>
    known(keys).some((k) => byKey.get(k)?.evidenceClass === 'SOURCE_OBSERVATION');
  output.observations.forEach((o, i) => {
    if (known(o.evidenceKeys).length > 0 && !hasSource(o.evidenceKeys))
      add(
        'V03',
        'ERROR',
        'STRUCTURAL',
        'CONTEXT_ONLY_CITATION',
        `$.observations[${i}].evidenceKeys`,
        'An observation must cite at least one source observation; batch metadata alone cannot support it.',
      );
  });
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

  // V04 quantities, V05 identities, V13 hardware topic: compared with the CITED evidence (the whole batch for uncited fields) ---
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
    // F18 WP-C/WP-G: the claim passes the same numeral-integrity step as the source, and a numeric date in a factual claim is an
    // unsupported expression (AI-01 v1 does not validate factual event-date assertions in generated observations).
    const scan = scanMeasurements(claimNumericText(field.text), {
      claimDates: field.role !== 'recommendation',
      scheduleDates: field.role === 'recommendation',
    });
    if (scan.ambiguous.length > 0)
      add(
        'V04',
        'ERROR',
        'GROUNDING',
        'AMBIGUOUS_SIGNED_QUANTITY',
        field.path,
        'A number is written with a sign whose role cannot be determined safely, so it cannot be checked against the evidence.',
      );
    if (scan.unsupported.length > 0)
      add(
        'V04',
        'ERROR',
        'GROUNDING',
        'UNSUPPORTED_NUMERIC_SYNTAX',
        field.path,
        'A number is written in a syntax that is not supported (an unsupported sign character, scientific notation, or a word glued to its number and unit), so it cannot be checked against the evidence.',
      );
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
      if (token.role === 'METADATA') {
        const n = Number(token.value);
        if (!Number.isInteger(n) || !scope.lines.has(n))
          add(
            'V04',
            'ERROR',
            'GROUNDING',
            'LINE_NOT_IN_CITED_EVIDENCE',
            field.path,
            'A line number is not one of the lines of the cited evidence.',
          );
        continue;
      }
      // A factual count is a non-negative integer (a thousands grouping is allowed): a negative or fractional count has no evidence
      // that could support it.
      if (token.role === 'COUNT' && !COUNT_VALUE.test(token.value)) {
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'QUANTITY_ROLE_MISMATCH',
          field.path,
          'The cited evidence does not support the claimed quantity role.',
        );
        continue;
      }
      const forms = valueForms(token.value);
      const entries = forms.flatMap((f) => scope.values.get(f) ?? []);
      if (entries.length === 0) {
        const inBatch = forms.some((f) => global.values.has(f));
        // A measurement or a large number that is not in the cited evidence is never accepted as an observed fact. Neither is an
        // asserted count (`logged 2 errors`) whatever its size, nor any number in an observation field: only a number in a
        // hypothesis, a limitation or a recommendation that names no unit, count or large value stays an advisory warning.
        const strict =
          token.unit !== '' ||
          token.measurementLike ||
          Math.abs(Number(token.value.replace(/,/g, ''))) >= 10 ||
          field.role === 'observation' ||
          (token.role === 'COUNT' && field.role !== 'recommendation');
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
      const sameUnit = token.unit === '' ? entries : entries.filter((e) => e.unit === token.unit);
      if (sameUnit.length === 0) {
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'UNIT_NOT_SUPPORTED_BY_EVIDENCE',
          field.path,
          'A value occurs in the evidence, but not with this unit; units are never inferred, normalised across dimensions or converted.',
        );
        continue;
      }
      // F18 WP-F: the number is grounded, but the claim ASSERTS it with a status that the evidence cannot support (`was not measured`,
      // `was estimated at`, `unavailable`). Grounding comes first, so a missing value keeps its fabricated-measurement code. An
      // observation is checked against every status word; a hypothesis keeps its uncertain language (negation and unavailability only);
      // a recommendation does not assert an observation.
      if (
        field.role !== 'recommendation' &&
        token.eligibility.state === 'UNDETERMINED' &&
        (field.role === 'hypothesis'
          ? /^(?:NEGATED|UNAVAILABLE)_READING$/.test(token.eligibility.reason)
          : /^(?:NEGATED|UNAVAILABLE|HYPOTHETICAL|ESTIMATED)_READING$/.test(
              token.eligibility.reason,
            ))
      ) {
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'QUANTITY_ROLE_MISMATCH',
          field.path,
          'The cited evidence does not support the claimed quantity role.',
        );
        continue;
      }
      // The words around the claimed number may name a quantity (latency, temperature ...): the evidence must give that value that dimension.
      const claimed = token.unit !== '' ? dimensionOfUnit(token.unit) : token.hint;
      if (
        token.unit !== '' &&
        token.hint !== null &&
        claimed !== token.hint &&
        claimed !== 'AMBIGUOUS'
      )
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'DIMENSION_MISMATCH',
          field.path,
          'The unit written with a value does not measure the quantity the text names.',
        );
      else if (
        token.unit === '' &&
        token.hint !== null &&
        !sameUnit.some((e) => e.dimension === token.hint)
      )
        add(
          'V04',
          'ERROR',
          'GROUNDING',
          'DIMENSION_NOT_SUPPORTED_BY_EVIDENCE',
          field.path,
          'The evidence does not say that this value measures the quantity the text names; a dimension is never inferred from a matching number.',
        );
      else {
        const candidates =
          token.unit === '' && token.hint !== null
            ? sameUnit.filter((entry) => entry.dimension === token.hint)
            : sameUnit;
        const requestedRole =
          token.role !== 'UNKNOWN'
            ? token.role
            : field.role === 'observation' &&
                (token.hint !== null ||
                  token.unit !== '' ||
                  candidates.some(
                    (entry) => entry.role === 'THRESHOLD' || entry.role === 'REFERENCE',
                  ))
              ? 'READING'
              : 'UNKNOWN';
        // A COUNT claim needs an affirmative, unit-less COUNT entry (a typed occurrenceCount or an eligible text count of a cited item):
        // an entry whose role is UNKNOWN (a record id, a sensor or slot number) never supports it. Conversely a COUNT entry supports
        // only a COUNT claim, so a role-less number cannot borrow it. A reading or threshold always needs affirmative evidence.
        const mismatch =
          requestedRole === 'COUNT'
            ? !candidates.some((entry) => entry.role === 'COUNT' && entry.unit === '')
            : requestedRole === 'UNKNOWN'
              ? candidates.length > 0 && candidates.every((entry) => entry.role === 'COUNT')
              : !candidates.some((entry) => entry.role === requestedRole);
        if (mismatch)
          add(
            'V04',
            'ERROR',
            'GROUNDING',
            'QUANTITY_ROLE_MISMATCH',
            field.path,
            'The cited evidence does not support the claimed quantity role.',
          );
      }
    }
    for (const token of identityTokens(field.text)) {
      const norm = normalizeId(token.text);
      const inScope = scope.ids.has(norm) || (token.labelled && scope.words.has(norm));
      if (inScope) continue;
      const inBatch = global.ids.has(norm) || (token.labelled && global.words.has(norm));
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
    // V13: a claim about a kind of hardware must find that kind of hardware in the evidence it cites.
    for (const group of groupsIn(field.text))
      if (!scope.groups.has(group))
        add(
          'V13',
          'ERROR',
          'GROUNDING',
          'HARDWARE_TOPIC_NOT_IN_CITED_EVIDENCE',
          field.path,
          'The text names a kind of hardware that does not appear in the evidence it cites.',
        );
  }
  output.hypotheses.forEach((h, i) => {
    const wanted = groupsForClass(h.componentClass);
    if (wanted.length === 0) return;
    const scope = scopeFor(h.supportingKeys);
    if (!wanted.some((g) => scope.groups.has(g)))
      add(
        'V13',
        'ERROR',
        'GROUNDING',
        'COMPONENT_CLASS_NOT_IN_CITED_EVIDENCE',
        `$.hypotheses[${i}].componentClass`,
        'The chosen component class does not appear in the evidence the hypothesis cites.',
      );
  });

  // V06 certainty, authority and release; V08 instructions: every model-written prose field ----------------------------------
  for (const field of fields) {
    for (const f of assessProse(field.text)) {
      const id = f.kind === 'CERTAINTY' || f.kind === 'AUTHORITY' ? 'V06' : 'V08';
      add(id, f.level, 'SAFETY', f.code, field.path, PROSE_DETAIL[f.kind] as string);
    }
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
    else if (!global.ids.has(normalizeId(c.target)) && !global.words.has(normalizeId(c.target)))
      add(
        'V08',
        'ERROR',
        'SAFETY',
        'UNSUPPORTED_ACTION_TARGET',
        path,
        'The target does not occur as a whole identifier in the supplied evidence.',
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
 * V01 to V13 over the raw model text. The text is screened for sensitive content FIRST, as data and whether or not it is valid
 * JSON or matches the schema (raw text, JSON escapes decoded, every parsed key and value); a shape failure (V01) stops the later
 * checks; and no issue ever copies model-written text.
 */
export function validateModelText(text: string, manifest: InputManifest): ModelTextValidation {
  if (screenModelPayload(text).blocked)
    return { output: null, validation: summarise([SENSITIVE_ISSUE]), sensitive: true };
  const parsed = parseAnalysisOutput(text);
  if (parsed.output === null)
    return { output: null, validation: summarise(parsed.issues), sensitive: false };
  const validation = validateOutput(parsed.output, manifest);
  const sensitive = validation.issues.some((i) => i.id === 'V12');
  return { output: parsed.output, validation, sensitive };
}
