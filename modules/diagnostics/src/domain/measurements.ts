/**
 * Measurements in model prose or in evidence: a number together with the unit written next to it. Units are normalised for
 * NOTATION only (`megabytes per second`, `MBps` and `MB/s` are one unit) and never converted: `MB` and `MB/s` are different
 * units, `mb` is ambiguous (bits or bytes), and a bare `degrees` has no scale. Text is Unicode-NFKC-normalised first, so
 * full-width digits read as ASCII; other non-ASCII decimal digits are reported separately and rejected by the validator.
 */
export type QuantityRole = 'READING' | 'THRESHOLD' | 'REFERENCE' | 'METADATA' | 'UNKNOWN' | 'COUNT';
export type Dimension =
  | 'DATA'
  | 'RATE'
  | 'TIME'
  | 'TEMPERATURE'
  | 'VOLTAGE'
  | 'CURRENT'
  | 'POWER'
  | 'FREQUENCY'
  | 'PERCENT'
  | 'AMBIGUOUS'
  | 'OTHER';

export interface Measurement {
  /** The number as written WITH its sign (`-12` and `12` are different values). Thousands separators are removed by {@link valueForms}. */
  readonly value: string;
  readonly originalValue: string;
  readonly sign: '+' | '-' | null;
  readonly dimension: Dimension | null;
  /** Whether the local phrase can supply a source quantity (`eligibility.state === 'ELIGIBLE'`). */
  readonly sourceEligible: boolean;
  /** Tri-state source eligibility. Only ELIGIBLE candidates may enter the grounding index; INELIGIBLE and UNDETERMINED are sticky. */
  readonly eligibility: SourceEligibility;
  /** QUANTITY, or UNCLASSIFIED for a number whose syntax is not documented (it is checked as a claim but never supplies evidence). */
  readonly disposition: 'QUANTITY' | 'UNCLASSIFIED';
  /** How the sign (if any) was written. */
  readonly signSyntax: SignSyntax;
  /** Canonical unit, or an empty string when none is attached. */
  readonly unit: string;
  /** True for a value that is clearly a measurement: it has a unit, a decimal point or colon, or three or more digits. */
  readonly measurementLike: boolean;
  /** What the words next to the number say it is (a limit, a count, a reading), when they say so. Never inferred from the value. */
  readonly role: QuantityRole;
  /** Offsets in the original input, including the sign and written unit. */
  readonly span: readonly [start: number, end: number];
  /** The quantity the words next to the number name (latency, temperature ...), independent of any unit. */
  readonly hint: Dimension | null;
}

export interface MeasurementScan {
  readonly measurements: readonly Measurement[];
  /** Non-ASCII decimal digits remain after NFKC normalisation (for example Arabic-Indic digits): an obfuscated numeral. */
  readonly nonAsciiDigits: boolean;
  /**
   * Source spans of numbers written with a sign whose role cannot be determined safely (a spaced or bracketed sign after a word that
   * names no quantity, a doubled sign). Such a number is never read as unsigned: it yields no measurement, and a validator that reads
   * CLAIM text must reject it rather than skip it.
   */
  readonly ambiguous: readonly (readonly [start: number, end: number])[];
  /** Every numeric span of the input and its disposition: each digit belongs to exactly one candidate (accounting invariant). */
  readonly candidates: readonly NumericCandidate[];
}

/** The physical dimension a canonical unit measures, or null for no unit. A rate and a size are different dimensions. */
export function dimensionOfUnit(unit: string): Dimension | null {
  if (unit === '') return null;
  if (unit.startsWith('AMBIGUOUS:')) return 'AMBIGUOUS';
  if (/\/s$/.test(unit)) return 'RATE';
  if (/^[KMGTP]i?[Bb]$/.test(unit)) return 'DATA';
  if (/^°[CFK]$|^K$|^degrees$/.test(unit)) return 'TEMPERATURE';
  if (/^[mk]?V$/.test(unit)) return 'VOLTAGE';
  if (/^m?A$/.test(unit)) return 'CURRENT';
  if (/^[mk]?W$/.test(unit)) return 'POWER';
  if (/^(s|ms|µs|ns|min|h|d)$/.test(unit)) return 'TIME';
  if (/^[kMG]?Hz$/.test(unit)) return 'FREQUENCY';
  if (unit === '%') return 'PERCENT';
  return 'OTHER';
}

const ROLE_BEFORE: readonly [RegExp, QuantityRole][] = [
  [
    /^(threshold|limit|maximum|max|minimum|min|expected|target|setpoint|critical|warning|nominal)$/,
    'THRESHOLD',
  ],
  [/^(actual|measured|reading|observed|read|transferred)$/, 'READING'],
  [/^(reference|baseline)$/, 'REFERENCE'],
  [/^(count|counts|total)$/, 'COUNT'],
];
/** A role word AFTER the number ("85 degrees C is the threshold", "90 C was the reading"): word order never decides a role. */
const ROLE_AFTER: readonly [RegExp, QuantityRole][] = [
  [/^(threshold|limit|maximum|max|minimum|min|expected|target|setpoint|nominal)$/, 'THRESHOLD'],
  [/^(measured|observed|reading|actual)$/, 'READING'],
  [/^(reference|baseline)$/, 'REFERENCE'],
];
const COUNT_AFTER = /^(errors?|events?|occurrences?|times|corrected|uncorrectable|failures?)$/;
const HINTS: readonly [RegExp, Dimension][] = [
  [/^(latency|time|duration|delay|timeout|uptime|elapsed)$/, 'TIME'],
  [/^(temp|temperature|thermal)$/, 'TEMPERATURE'],
  [/^(volt|volts|voltage)$/, 'VOLTAGE'],
  [/^(power|watt|watts)$/, 'POWER'],
  [/^(throughput|bandwidth|rate|speed)$/, 'RATE'],
  [/^(frequency|clock)$/, 'FREQUENCY'],
  [/^(size|capacity)$/, 'DATA'],
];

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z]+/g) ?? [];

/** Split bounded lexical contexts without breaking decimal points or numeric group separators. */
const CLAUSE_SEPARATOR =
  /[|;]|\r\n|[\r\n\u2028\u2029]|[.,!?](?=\s|$)|[<>]=?|==|=(?=\s*(?:reading|threshold|reference)\b)|\b(?:and|but|whereas|while)\b/gi;

function roleAndHint(
  before: string,
  after: string,
): {
  role: QuantityRole;
  hint: Dimension | null;
} {
  const prev = wordsOf(before).slice(-3).reverse();
  const next = wordsOf(after).slice(0, 4);
  const beforeRole = prev
    .map((word) => ROLE_BEFORE.find(([re]) => re.test(word))?.[1])
    .find(Boolean);
  const afterRole = next.map((word) => ROLE_AFTER.find(([re]) => re.test(word))?.[1]).find(Boolean);
  const role =
    prev[0] === 'line' || prev[0] === 'lines'
      ? 'METADATA'
      : (beforeRole ??
        afterRole ??
        (next.slice(0, 2).some((word) => COUNT_AFTER.test(word)) ? 'COUNT' : 'UNKNOWN'));
  const hint =
    [...prev, ...next.slice(0, 2)]
      .map((word) => HINTS.find(([re]) => re.test(word))?.[1])
      .find(Boolean) ?? null;
  return { role, hint };
}

const END = '(?![A-Za-z0-9])';
const PER_SECOND = '(?:\\/s|\\/sec|ps| per (?:second|sec))';

const PREFIX_WORD: Record<string, string> = {
  kilo: 'K',
  mega: 'M',
  giga: 'G',
  tera: 'T',
  peta: 'P',
};

type UnitRule = readonly [RegExp, (m: RegExpExecArray) => string];

// Order matters: longer and more specific forms first. Symbols are case-sensitive; words are not.
const RULES: readonly UnitRule[] = [
  [new RegExp(`^\\s?([KMGTP])(i?)B${PER_SECOND}${END}`), (m) => `${m[1]}${m[2]}B/s`],
  [new RegExp(`^\\s?([KMGTP])(i?)B(?![A-Za-z0-9/])`), (m) => `${m[1]}${m[2]}B`],
  [new RegExp(`^\\s?([KMGT])(i?)(?:b|bit|bits)${PER_SECOND}${END}`), (m) => `${m[1]}${m[2]}b/s`],
  [new RegExp(`^\\s?([KMGT])(i?)(?:b|bits?)(?![A-Za-z0-9/])`), (m) => `${m[1]}${m[2]}b`],
  [
    new RegExp(`^\\s?(kilo|mega|giga|tera|peta)?bytes?( per (?:second|sec))?${END}`, 'i'),
    (m) => `${PREFIX_WORD[(m[1] ?? '').toLowerCase()] ?? ''}B${m[2] ? '/s' : ''}`,
  ],
  [
    new RegExp(`^\\s?(kilo|mega|giga|tera)?bits?( per (?:second|sec))?${END}`, 'i'),
    (m) => `${PREFIX_WORD[(m[1] ?? '').toLowerCase()] ?? ''}b${m[2] ? '/s' : ''}`,
  ],
  // Lower-case or mixed-case symbols such as `mb/s` cannot be told apart (megabits or megabytes): ambiguous, never equal to a real unit.
  [
    new RegExp(`^\\s?([kmgtp])i?(b)(\\/s|\\/sec|ps)?${END}`, 'i'),
    (m) =>
      `AMBIGUOUS:${(m[1] ?? '').toLowerCase()}${(m[2] ?? '').toLowerCase()}${m[3] ? '/s' : ''}`,
  ],
  [new RegExp(`^\\s?([kMG]?)Hz${END}`), (m) => `${m[1]}Hz`],
  [
    new RegExp(`^\\s?(kilo|mega|giga)?hertz${END}`, 'i'),
    (m) => `${PREFIX_WORD[(m[1] ?? '').toLowerCase()] ?? ''}Hz`,
  ],
  [/^\s?°\s?([CFK])(?![A-Za-z0-9])/, (m) => `°${m[1]}`],
  [
    /^\s?degrees?\s+(celsius|fahrenheit|c|f)(?![A-Za-z0-9])/i,
    (m) => (/^c/i.test(m[1] ?? '') ? '°C' : '°F'),
  ],
  [/^\s?(celsius|fahrenheit)(?![A-Za-z0-9])/i, (m) => (/^c/i.test(m[1] ?? '') ? '°C' : '°F')],
  [/^\s?kelvin(?![A-Za-z0-9])/i, () => 'K'],
  [/^\s?degrees?(?![A-Za-z0-9])/i, () => 'degrees'],
  [/^\s?([CF])(?![A-Za-z0-9])/, (m) => `°${m[1]}`],
  [/^\s?(milli)?volts?(?![A-Za-z0-9])/i, (m) => (m[1] ? 'mV' : 'V')],
  [/^\s?(m|k)?V(?![A-Za-z0-9])/, (m) => `${m[1] ?? ''}V`],
  [/^\s?(milli)?(?:amps?|amperes?)(?![A-Za-z0-9])/i, (m) => (m[1] ? 'mA' : 'A')],
  [/^(m)?A(?![A-Za-z0-9])/, (m) => `${m[1] ?? ''}A`],
  [
    /^\s?(milli|kilo)?watts?(?![A-Za-z0-9])/i,
    (m) => ({ milli: 'mW', kilo: 'kW' })[(m[1] ?? '').toLowerCase() as 'milli' | 'kilo'] ?? 'W',
  ],
  [/^\s?(m|k)?W(?![A-Za-z0-9])/, (m) => `${m[1] ?? ''}W`],
  [/^\s?(ms|µs|us|ns)(?![A-Za-z0-9])/, (m) => (m[1] === 'us' ? 'µs' : (m[1] as string))],
  [
    /^\s?(milli|micro|nano)?seconds?(?![A-Za-z0-9])/i,
    (m) => ({ milli: 'ms', micro: 'µs', nano: 'ns' })[(m[1] ?? '').toLowerCase() as 'milli'] ?? 's',
  ],
  [/^\s?secs?(?![A-Za-z0-9])/i, () => 's'],
  [/^\s(s)(?![A-Za-z0-9])/, () => 's'],
  [/^s(?![A-Za-z0-9])/, () => 's'],
  [/^\s?minutes?(?![A-Za-z0-9])/i, () => 'min'],
  [/^\s?hours?(?![A-Za-z0-9])/i, () => 'h'],
  [/^\s?days?(?![A-Za-z0-9])/i, () => 'd'],
  [/^\s?(RPM|rpm)(?![A-Za-z0-9])/, () => 'RPM'],
  [/^\s?(IOPS|iops)(?![A-Za-z0-9])/, () => 'IOPS'],
  [/^\s?(MT|GT)\/s(?![A-Za-z0-9])/, (m) => `${m[1]}/s`],
  [/^\s?%/, () => '%'],
  [/^\s?percent(?![A-Za-z0-9])/i, () => '%'],
];

function unitAfter(rest: string): { readonly unit: string; readonly length: number } {
  for (const [pattern, canonical] of RULES) {
    const m = pattern.exec(rest);
    if (m !== null) return { unit: canonical(m), length: m[0].length };
  }
  return { unit: '', length: 0 };
}

// U+2212 MINUS SIGN and the hyphen forms U+2010/U+2011 (NFKC already maps U+FE63 and U+FF0D to a hyphen-minus).
const MINUS_SIGNS = /[−‐‑]/g;
// An identifier declaration is identifier SYNTAX, not a noun: `part`, `model`, `FRU`, `SKU`, `serial`, `inventory`, `P/N`, or a
// generic noun (`component`, `hardware`, `product`, `assembly`, `chassis`) only together with `number`, `id`, `label`, `code` or `name`.
const IDENTIFIER_NOUN =
  '(?:(?:product|component|assembly|hardware|chassis|part|model|serial|inventory|fru|sku)\\s*(?:number|no\\.?|id|identifier|label|code|name|tag)|inventory|parts?|model|fru|sku|serial|revision|rev|pn|p\\/n)';
const MEASURE_CUE = 'actual|measured|reading|observed|read|transferred';
const PREFIX_CUE = new RegExp(`\\b(${IDENTIFIER_NOUN}|${MEASURE_CUE})\\b`, 'gi');
const MEASURE_CUE_ONLY = new RegExp(`^(?:${MEASURE_CUE})$`, 'i');
/** The quantity is itself declared an identifier by what follows it in the same clause (`24 V is the model number`). */
const POSTFIX_DECLARATION = new RegExp(
  `^[\\s)\\]}]*(?:(?:is|was|are|were|as|called|named|labell?ed)\\s+)?(?:(?:the|a|an|our|its)\\s+)?${IDENTIFIER_NOUN}\\b`,
  'i',
);
/**
 * A comma or bracket apposition directly after the quantity (`24 V, the model number`, `24 V (part number)`). It is read across the
 * clause separator, up to the next HARD boundary, and only when the declaration is not itself followed by a value (`24 V, model
 * number X-24` declares X-24, not 24 V; `24 V, model 5 V` introduces another quantity).
 */
const APPOSITION = new RegExp(
  `^\\s*[,(\\[{]\\s*(?:(?:the|a|an|our|its)\\s+)?(?=(${IDENTIFIER_NOUN}\\b))\\1(?![\\s:=#]*[^\\s,.;)\\]}]*\\d)`,
  'i',
);
/** The same apposition BEFORE the quantity (`Part number, 24 V`): the identifier noun directly precedes the comma. */
const PRE_APPOSITION = new RegExp(`\\b${IDENTIFIER_NOUN}\\s*,\\s*$`, 'i');
/** A hard boundary ends a declaration's reach; a comma does not. */
const HARD_BOUNDARY = /[|;\r\n\u2028\u2029]|[.!?](?=\s|$)/;

export type NumericDisposition = 'QUANTITY' | 'NON_MEASUREMENT' | 'AMBIGUOUS' | 'UNCLASSIFIED';
export type SignSyntax =
  'NONE' | 'ATTACHED' | 'SPACED' | 'BRACKETED' | 'GLUED_TO_LABEL' | 'RANGE_OPERATOR';
export type SourceEligibility =
  | { readonly state: 'ELIGIBLE' }
  | { readonly state: 'INELIGIBLE'; readonly reason: string }
  | { readonly state: 'UNDETERMINED'; readonly reason: string };
const ELIGIBLE: SourceEligibility = { state: 'ELIGIBLE' };

/**
 * One numeric span of the text and what became of it. Every digit of the input belongs to exactly one candidate (the accounting
 * invariant `scanMeasurements` guarantees by construction): nothing numeric is silently skipped.
 */
export interface NumericCandidate {
  readonly disposition: NumericDisposition;
  /** Why: a quantity kind, the documented non-measurement syntax, or the reason the sign or number cannot be placed. */
  readonly kind: string;
  /** Offsets in the original input, including the sign and any bracket or line break between the sign and the digits. */
  readonly span: readonly [start: number, end: number];
  readonly signSyntax: SignSyntax;
  readonly eligibility: SourceEligibility;
}

const NUM = /\d+(?:[.,:]\d+)*/g;
const HEX = /\b0x[0-9a-f]+\b/gi;
// A recognised identifier is masked out before numbers are read, so its digits can never impersonate a quantity.
const PCI_ADDRESS = /\b(?:[0-9a-f]{4}:)?[0-9a-f]{2}:[0-9a-f]{2}\.\d\b/gi;
const MAC_ADDRESS = /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
const DATE_TOKEN = /\b(?:\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}|\d{4}\/\d{2}\/\d{2})\b/g;

function normalizedSource(input: string) {
  const text = input.normalize('NFKC').replace(MINUS_SIGNS, '-');
  if (text === input) return { text, span: (start: number, end: number) => [start, end] as const };
  const starts: number[] = [];
  const ends: number[] = [];
  // Normalize graphemes for offset mapping so expansions and composed characters retain their source coordinates.
  for (const { segment, index } of new Intl.Segmenter().segment(input)) {
    for (let i = 0; i < segment.normalize('NFKC').length; i += 1) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  return {
    text,
    span: (start: number, end: number) => [starts[start] ?? start, ends[end - 1] ?? end] as const,
  };
}

const QUANTITY_LABELS = [...HINTS, ...ROLE_BEFORE];
const isQuantityLabel = (label: string | undefined): boolean =>
  label !== undefined && QUANTITY_LABELS.some(([pattern]) => pattern.test(label));
const mask = (text: string, pattern: RegExp): string =>
  text.replace(pattern, (m) => ' '.repeat(m.length));

/**
 * Source eligibility of one quantity candidate, decided from its own local context: the last explicit role cue before it governs
 * (a measurement cue after an identifier cue starts a separate measurement; an identifier cue after it takes precedence), and a
 * declaration after it (`is the model number`, `, the model number`) makes it an identifier whatever stands in front. No other
 * candidate's role is borrowed. The result is sticky: nothing downstream may promote an INELIGIBLE candidate.
 */
function eligibilityOf(
  prefix: string,
  rest: string,
  hardPrefix: string,
  hardRest: string,
): SourceEligibility {
  let cue: 'MEASURE' | 'IDENTIFIER' | null = null;
  for (const m of prefix.matchAll(PREFIX_CUE))
    cue = MEASURE_CUE_ONLY.test(m[0]) ? 'MEASURE' : 'IDENTIFIER';
  if (cue === 'IDENTIFIER') return { state: 'INELIGIBLE', reason: 'IDENTIFIER_DECLARED_BEFORE' };
  if (POSTFIX_DECLARATION.test(rest) || APPOSITION.test(hardRest))
    return { state: 'INELIGIBLE', reason: 'IDENTIFIER_DECLARED_AFTER' };
  if (cue === null && PRE_APPOSITION.test(hardPrefix))
    return { state: 'INELIGIBLE', reason: 'IDENTIFIER_DECLARED_BEFORE' };
  return ELIGIBLE;
}

type Plan =
  | {
      readonly type: 'MEASURE';
      /** Where the candidate begins (the sign when one is kept, otherwise the digits). */
      readonly start: number;
      readonly ns: number;
      readonly ne: number;
      readonly signed: boolean;
      readonly syntax: SignSyntax;
      readonly disposition: 'QUANTITY' | 'UNCLASSIFIED';
      readonly neighbor: true;
    }
  | {
      readonly type: 'OTHER';
      readonly start: number;
      readonly ns: number;
      readonly ne: number;
      readonly disposition: 'NON_MEASUREMENT' | 'AMBIGUOUS';
      readonly kind: string;
      readonly syntax: SignSyntax;
      readonly neighbor: boolean;
    };

export interface ScanOptions {
  /** The text continues a previous row that ended in a sign: a number that opens this text has an unknown sign. */
  readonly continuesSign?: boolean;
}

export function scanMeasurements(input: string, options: ScanOptions = {}): MeasurementScan {
  const { text, span: sourceSpan } = normalizedSource(input);
  const nonAsciiDigits = [...text].some((ch) => ch.charCodeAt(0) > 127 && /\p{Nd}/u.test(ch));
  const candidates: NumericCandidate[] = [];
  const found: Measurement[] = [];
  const candidate = (
    disposition: NumericDisposition,
    kind: string,
    start: number,
    end: number,
    signSyntax: SignSyntax,
    eligibility: SourceEligibility,
  ) =>
    candidates.push({ disposition, kind, span: sourceSpan(start, end), signSyntax, eligibility });

  // 1. Recognised identifiers are masked at the same offsets (never read as numbers) and recorded as NON_MEASUREMENT.
  let masked = text;
  const hexes = [...text.matchAll(HEX)];
  masked = mask(masked, HEX);
  for (const [pattern, kind] of [
    [PCI_ADDRESS, 'PCI_ADDRESS'],
    [MAC_ADDRESS, 'MAC_ADDRESS'],
  ] as const) {
    for (const m of masked.matchAll(pattern))
      candidate('NON_MEASUREMENT', kind, m.index, m.index + m[0].length, 'NONE', ELIGIBLE);
    masked = mask(masked, pattern);
  }
  const dates = [...masked.matchAll(DATE_TOKEN)].map(
    (m) => [m.index, m.index + m[0].length] as const,
  );

  // 2. Clause boundaries are POSITIONS, not cuts: the text is never split before a candidate is read, so a sign, its brackets and
  // its digits stay one span whatever separator (line break, comma) lies between them.
  const separators = [...masked.matchAll(CLAUSE_SEPARATOR)].map(
    (m) => [m.index, m.index + m[0].length] as const,
  );
  const windowOf = (from: number, to: number): readonly [number, number] => {
    let start = 0;
    let end = masked.length;
    for (const [s, e] of separators) {
      if (e <= from) start = e;
      else if (s >= to) {
        end = s;
        break;
      }
    }
    return [start, end];
  };
  // A declaration reaches at most this far, so a very long text with no boundary cannot make the scan quadratic.
  const REACH = 256;
  const hardWindow = (from: number, to: number): readonly [number, number] => {
    const base = Math.max(0, from - REACH);
    let start = base;
    for (const m of masked.slice(base, from).matchAll(new RegExp(HARD_BOUNDARY, 'g')))
      start = base + m.index + m[0].length;
    const after = HARD_BOUNDARY.exec(masked.slice(to, to + REACH));
    return [start, after === null ? Math.min(masked.length, to + REACH) : to + after.index];
  };

  // 3. Every number token gets exactly one plan (accounting invariant).
  const tokens = [...masked.matchAll(NUM)];
  const plans: Plan[] = [];
  const glued = new Set<number>();
  for (const match of tokens) {
    const ns = match.index;
    const ne = ns + match[0].length;
    let g = ns;
    while (g > 0 && /[\s([{]/.test(masked[g - 1] as string)) g -= 1;
    const signIdx = g > 0 && /[+-]/.test(masked[g - 1] as string) ? g - 1 : -1;
    const other = (
      disposition: 'NON_MEASUREMENT' | 'AMBIGUOUS',
      kind: string,
      start: number,
      syntax: SignSyntax,
      neighbor = false,
    ): Plan => ({ type: 'OTHER', start, ns, ne, disposition, kind, syntax, neighbor });
    const measure = (
      start: number,
      signed: boolean,
      syntax: SignSyntax,
      disposition: 'QUANTITY' | 'UNCLASSIFIED' = 'QUANTITY',
    ): Plan => ({ type: 'MEASURE', start, ns, ne, signed, syntax, disposition, neighbor: true });
    const unit = unitAfter(masked.slice(ne)).unit;
    const [windowStart] = windowOf(signIdx >= 0 ? signIdx : ns, ne);
    const gluedToWord = (): Plan => {
      const word = /[A-Za-z0-9_]*$/.exec(masked.slice(Math.max(0, ns - 64), ns))?.[0] ?? '';
      const alpha = /[A-Za-z]+$/.exec(word)?.[0];
      glued.add(ns);
      // A quantity word written directly against its number (`temp24C`) is a measurement syntax we cannot place: not an identifier.
      return alpha !== undefined && isQuantityLabel(alpha.toLowerCase())
        ? measure(ns, false, 'NONE', 'UNCLASSIFIED')
        : other('NON_MEASUREMENT', 'ALPHANUMERIC_IDENTIFIER', ns - word.length, 'NONE');
    };
    if (signIdx === -1) {
      const prev = masked[ns - 1] ?? '';
      if (/[A-Za-z_]/.test(prev)) plans.push(gluedToWord());
      else if (prev === '.') plans.push(measure(ns, false, 'NONE', 'UNCLASSIFIED'));
      else plans.push(measure(ns, false, 'NONE'));
      continue;
    }
    const sign = masked[signIdx] as string;
    const attached = signIdx === ns - 1;
    const before = masked[signIdx - 1] ?? '';
    if (/[+-]/.test(before)) {
      plans.push(other('AMBIGUOUS', 'DOUBLED_SIGN', signIdx, 'ATTACHED'));
      continue;
    }
    if (attached && /[0-9]/.test(before)) {
      // `2026-12-13`, `24-48 V`, `A12-34`: a date part, an identifier continuation, or the end of a range.
      const inDate = dates.some(([s, e]) => s <= signIdx && ne <= e);
      const leftToken = tokens.find((t) => t.index + t[0].length === signIdx);
      if (inDate) plans.push(other('NON_MEASUREMENT', 'DATE', signIdx, 'RANGE_OPERATOR'));
      else if (leftToken !== undefined && glued.has(leftToken.index))
        plans.push(other('NON_MEASUREMENT', 'ALPHANUMERIC_IDENTIFIER', signIdx, 'NONE'));
      else plans.push(measure(ns, false, 'RANGE_OPERATOR'));
      continue;
    }
    if (attached && /[A-Za-z]/.test(before)) {
      // A sign glued to a word needs a quantity label and a unit (`Reading-24 V`); anything else is withheld or an identifier.
      const label = /(?:^|[\s:(])([A-Za-z]+)$/.exec(masked.slice(windowStart, signIdx))?.[1];
      const labelled = isQuantityLabel(label?.toLowerCase());
      const beforeLabel = masked.slice(windowStart, signIdx - (label ?? '').length);
      const affirmative = wordsOf(beforeLabel)
        .slice(-3)
        .some((w) => /^(?:actual|measured|reading|observed|read)$/.test(w));
      // `VOLTAGE-24V`: an upper-case label glued to a number with its unit attached is a part name, not a reading.
      const partName =
        label !== undefined &&
        label === label.toUpperCase() &&
        unit !== '' &&
        !/^\s/.test(masked.slice(ne));
      if (labelled && unit !== '' && !(partName && !affirmative))
        plans.push(measure(signIdx, true, 'GLUED_TO_LABEL'));
      else if (labelled && unit !== '')
        plans.push(other('NON_MEASUREMENT', 'PART_NAME', signIdx, 'GLUED_TO_LABEL', true));
      else if (!labelled && sign === '-' && unit === '')
        plans.push(
          other('NON_MEASUREMENT', 'HYPHENATED_IDENTIFIER', signIdx, 'GLUED_TO_LABEL', true),
        );
      else plans.push(other('AMBIGUOUS', 'SIGN_GLUED_TO_WORD', signIdx, 'GLUED_TO_LABEL', true));
      continue;
    }
    if (attached && /[_.]/.test(before)) {
      plans.push(measure(ns, false, 'NONE', 'UNCLASSIFIED'));
      continue;
    }
    if (attached) {
      plans.push(measure(signIdx, true, 'ATTACHED'));
      continue;
    }
    // A sign written apart from its number (whitespace, a line break or an opening bracket between them).
    const lead = masked.slice(windowStart, signIdx);
    const syntax: SignSyntax = /[([{]/.test(masked.slice(signIdx + 1, ns)) ? 'BRACKETED' : 'SPACED';
    // After a number (with or without its unit) on the same clause, the sign is a range or a difference, never a unary sign.
    const tail = /\d\s*([A-Za-z%°/]{0,8})\s*$/.exec(lead)?.[1];
    if (tail !== undefined && (tail === '' || unitAfter(tail).length === tail.length)) {
      plans.push(measure(ns, false, 'RANGE_OPERATOR'));
      continue;
    }
    const label = /([A-Za-z]+)(?:\s|[=:(]|\[|\{)*$/.exec(lead)?.[1];
    if (unit === '' || !isQuantityLabel(label?.toLowerCase()))
      plans.push(other('AMBIGUOUS', 'SIGN_WITHOUT_QUANTITY_LABEL', signIdx, syntax, true));
    else plans.push(measure(signIdx, true, syntax));
  }

  const first = plans[0];
  if (
    options.continuesSign === true &&
    first?.type === 'MEASURE' &&
    !first.signed &&
    /^[\s([{]*$/.test(masked.slice(0, first.ns))
  )
    plans[0] = {
      type: 'OTHER',
      start: first.ns,
      ns: first.ns,
      ne: first.ne,
      disposition: 'AMBIGUOUS',
      kind: 'SIGN_ENDS_PREVIOUS_ROW',
      syntax: 'NONE',
      neighbor: true,
    };

  // 4. Build the measurements: role and hint from the local window, eligibility from the local context.
  const measureStart = (plan: Plan): number => plan.start;
  const buildMeasurement = (plan: Extract<Plan, { type: 'MEASURE' }>, index: number): void => {
    const raw = masked.slice(plan.ns, plan.ne);
    const value = plan.signed ? `${masked[plan.start]}${raw}` : raw;
    const { unit, length } = unitAfter(masked.slice(plan.ne));
    const unitEnd = plan.ne + length;
    const [windowStart, windowEnd] = windowOf(plan.start, plan.ne);
    const previous = plans
      .slice(0, index)
      .reverse()
      .find((p) => p.neighbor && p.ne <= plan.start && p.ne >= windowStart);
    const next = plans
      .slice(index + 1)
      .find((p) => p.neighbor && p.ns >= plan.ne && p.ns <= windowEnd);
    const previousEnd = previous === undefined ? 0 : previous.ne;
    const nextStart = next === undefined ? windowEnd : measureStart(next);
    // Before and after the same number must not compete for another number's prefix.
    const after = masked.slice(unitEnd, Math.min(nextStart, unitEnd + 40, windowEnd));
    const context = roleAndHint(
      masked.slice(Math.max(previousEnd, windowStart, plan.start - 48), plan.start),
      next !== undefined && !/^\s+(?:was|is|were|are)\b/i.test(after) ? '' : after,
    );
    const [hardStart, hardEnd] = hardWindow(plan.start, unitEnd);
    const eligibility: SourceEligibility =
      plan.disposition === 'UNCLASSIFIED'
        ? { state: 'UNDETERMINED', reason: 'UNCLASSIFIED_NUMERIC_SYNTAX' }
        : eligibilityOf(
            masked.slice(windowStart, plan.start),
            masked.slice(unitEnd, windowEnd),
            masked.slice(hardStart, plan.start),
            masked.slice(unitEnd, hardEnd),
          );
    const span = sourceSpan(plan.start, unitEnd);
    found.push({
      value,
      originalValue: input.slice(...sourceSpan(plan.start, plan.ne)),
      sign: plan.signed ? (masked[plan.start] === '-' ? '-' : '+') : null,
      dimension: dimensionOfUnit(unit) ?? context.hint,
      sourceEligible: eligibility.state === 'ELIGIBLE',
      eligibility,
      disposition: plan.disposition,
      signSyntax: plan.syntax,
      unit,
      measurementLike: unit !== '' || /[.:]/.test(value) || value.replace(/\D/g, '').length >= 3,
      ...context,
      span,
    });
    candidates.push({
      disposition: plan.disposition,
      kind: 'DECIMAL',
      span: sourceSpan(plan.start, unitEnd),
      signSyntax: plan.syntax,
      eligibility,
    });
  };
  plans.forEach((plan, index) => {
    if (plan.type === 'MEASURE') buildMeasurement(plan, index);
    else
      candidate(
        plan.disposition,
        plan.kind,
        plan.start,
        plan.ne,
        plan.syntax,
        plan.disposition === 'AMBIGUOUS' ? { state: 'UNDETERMINED', reason: plan.kind } : ELIGIBLE,
      );
  });

  // 5. Hexadecimal literals: factual, never decimal digits (role unknown, eligibility from the same local rules).
  for (const match of hexes) {
    const end = match.index + match[0].length;
    const [windowStart, windowEnd] = windowOf(match.index, end);
    const [hardStart, hardEnd] = hardWindow(match.index, end);
    const eligibility = eligibilityOf(
      masked.slice(windowStart, match.index),
      masked.slice(end, windowEnd),
      masked.slice(hardStart, match.index),
      masked.slice(end, hardEnd),
    );
    found.push({
      value: match[0].toLowerCase(),
      originalValue: input.slice(...sourceSpan(match.index, end)),
      sign: null,
      dimension: null,
      sourceEligible: eligibility.state === 'ELIGIBLE',
      eligibility,
      disposition: 'QUANTITY',
      signSyntax: 'NONE',
      unit: '',
      measurementLike: true,
      role: 'UNKNOWN',
      hint: null,
      span: sourceSpan(match.index, end),
    });
    candidates.push({
      disposition: 'QUANTITY',
      kind: 'HEX',
      span: sourceSpan(match.index, end),
      signSyntax: 'NONE',
      eligibility,
    });
  }

  // Ambiguous candidates are not measurements (never read as unsigned); the validator reads them from `ambiguous`.
  const measurements = [...found].sort((a, b) => a.span[0] - b.span[0]);
  return {
    measurements,
    nonAsciiDigits,
    ambiguous: candidates.filter((c) => c.disposition === 'AMBIGUOUS').map((c) => c.span),
    candidates,
  };
}

/** Equivalent spellings of one value: thousands separators and trailing zero decimals do not make a different number. */
export function valueForms(value: string): string[] {
  const noCommas = value.replace(/^\+/, '').replace(/,/g, '');
  const trimmed = /^[+-]?\d+\.\d+$/.test(noCommas) ? noCommas.replace(/\.?0+$/, '') : noCommas;
  return [...new Set([value, noCommas, trimmed])];
}
