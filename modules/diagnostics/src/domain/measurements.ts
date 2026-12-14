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
  /** Whether the local phrase can supply a source quantity. */
  readonly sourceEligible: boolean;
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
  /[|;]|(?<![+-][ \t]*)\n|[.,!?](?=\s|$)|[<>]=?|==|=(?=\s*(?:reading|threshold|reference)\b)|\b(?:and|but|whereas|while)\b/gi;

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

const HEX = /\b0x[0-9a-f]+\b/gi;
// Never restart on the unsigned suffix of a signed candidate. A sign attached to a label
// can start a candidate, but needs measurement syntax before it is usable.
const NUMBER = /(?:(?<![A-Za-z0-9_.+-])|(?<=[A-Za-z])(?=[+-]))([+-]?\d+(?:[.,:]\d+)*)/g;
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
const MINUS_SIGNS = /[\u2212\u2010\u2011]/g;
// An identifier declaration is identifier SYNTAX, not a noun: `part`, `model`, `FRU`, `SKU`, `serial`, `inventory`, `P/N`, or a
// generic noun (`component`, `hardware`, `product`, `assembly`, `chassis`) only together with `number`, `id`, `label`, `code` or `name`.
const IDENTIFIER_NOUN =
  '(?:(?:product|component|assembly|hardware|chassis|part|model|serial|inventory|fru|sku)\\s*(?:number|no\\.?|id|identifier|label|code|name|tag)|inventory|parts?|model|fru|sku|serial|revision|rev|pn|p\\/n)';
const MEASURE_CUE = 'actual|measured|reading|observed|read|transferred';
const PREFIX_CUE = new RegExp(`\\b(${IDENTIFIER_NOUN}|${MEASURE_CUE})\\b`, 'gi');
/** The quantity is itself declared an identifier by what follows it in the same clause (`24 V is the model number`). */
const POSTFIX_DECLARATION = new RegExp(
  `^[\\s)\\]}]*(?:(?:is|was|are|were|as|called|named|labell?ed)\\s+)?(?:(?:the|a|an|our|its)\\s+)?${IDENTIFIER_NOUN}\\b`,
  'i',
);

/**
 * Source eligibility of one quantity candidate, decided inside its own clause: the last explicit role cue before it governs (a
 * measurement cue after an inventory cue starts a separate measurement; an identifier cue after it takes precedence), and a
 * declaration after it (`is the model number`) makes it an identifier whatever stands in front. No other candidate's role is borrowed.
 */
function sourceEligible(prefix: string, rest: string): boolean {
  let eligible = true;
  for (const cue of prefix.matchAll(PREFIX_CUE))
    eligible = new RegExp(`^(?:${MEASURE_CUE})$`, 'i').test(cue[0]);
  return eligible && !POSTFIX_DECLARATION.test(rest);
}

const QUANTITY_LABELS = [...HINTS, ...ROLE_BEFORE];
const isQuantityLabel = (label: string | undefined): boolean =>
  label !== undefined && QUANTITY_LABELS.some(([pattern]) => pattern.test(label));

/**
 * Relocate a potential unary sign next to its digits without changing scan length, keeping its original offset. Whitespace, line
 * breaks and opening brackets between the sign and the number belong to the same logical candidate (`-(24 V)`, `- 24 V`).
 */
function attachSpacedSigns(clause: string): {
  text: string;
  spaced: Map<number, { offset: number; label: string | undefined }>;
} {
  const spaced = new Map<number, { offset: number; label: string | undefined }>();
  const text = clause.replace(
    /([+-])([\s([{]+)(?=\d)/g,
    (m, sign: string, ws: string, offset: number) => {
      const before = clause.slice(0, offset);
      // After a number (with or without its unit), preserve range or difference syntax.
      const tail = /\d\s*([A-Za-z%°/]{0,8})\s*$/.exec(before)?.[1];
      if (tail !== undefined && (tail === '' || unitAfter(tail).length === tail.length)) return m;
      const label = /([A-Za-z]+)(?:\s|[=:(]|\[|\{)*$/.exec(before)?.[1];
      spaced.set(offset + ws.length, { offset, label });
      return `${' '.repeat(ws.length)}${sign}`;
    },
  );
  return { text, spaced };
}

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

export function scanMeasurements(input: string): MeasurementScan {
  const { text, span: sourceSpan } = normalizedSource(input);
  const nonAsciiDigits = [...text].some((ch) => ch.charCodeAt(0) > 127 && /\p{Nd}/u.test(ch));
  const found: Measurement[] = [];
  const ambiguous: (readonly [number, number])[] = [];
  let start = 0;
  const scanClause = (end: number) => {
    // Mask hexadecimal values at the same offsets so decimal scanning cannot pick up their digits.
    const attached = attachSpacedSigns(text.slice(start, end));
    const clause = attached.text;
    const withoutHex = clause.replace(HEX, (hex) => ' '.repeat(hex.length));
    const decimals = [...withoutHex.matchAll(NUMBER)];
    for (const doubled of clause.matchAll(/[+-]{2,}\s*\d/g))
      ambiguous.push(sourceSpan(start + doubled.index, start + doubled.index + doubled[0].length));
    for (const match of clause.matchAll(HEX))
      found.push({
        value: match[0].toLowerCase(),
        originalValue: input.slice(
          ...sourceSpan(start + match.index, start + match.index + match[0].length),
        ),
        sign: null,
        dimension: null,
        sourceEligible: sourceEligible(
          clause.slice(0, match.index),
          clause.slice(match.index + match[0].length),
        ),
        unit: '',
        measurementLike: true,
        role: 'UNKNOWN',
        hint: null,
        span: sourceSpan(start + match.index, start + match.index + match[0].length),
      });
    for (const [i, match] of decimals.entries()) {
      const raw = match[1] as string;
      const at = match.index;
      const value = raw;
      const { unit, length } = unitAfter(clause.slice(at + raw.length));
      const signed = /^[+-]/.test(raw);
      const glued = signed && /[A-Za-z]/.test(clause[at - 1] ?? '');
      const spaced = attached.spaced.get(at);
      const originalStart = start + (spaced?.offset ?? at);
      if (signed && (glued || spaced !== undefined)) {
        // A sign that is attached to a word or was written apart from its number needs a quantity label and a unit. Anything else
        // is ambiguous (a hyphenated identifier, a dash) and the candidate is withheld rather than read as an unsigned value.
        const label = glued
          ? /(?:^|[\s:(])([A-Za-z]+)$/.exec(clause.slice(0, at))?.[1]
          : spaced?.label;
        const glue = glued ? (label ?? '').length : 0;
        const beforeLabel = clause.slice(0, at - glue);
        const affirmative = wordsOf(beforeLabel)
          .slice(-3)
          .some((w) => /^(?:actual|measured|reading|observed|read)$/.test(w));
        // `VOLTAGE-24V`: an upper-case label glued to a number with its unit attached is a part name, not a reading.
        const partName =
          glued &&
          label !== undefined &&
          label === label.toUpperCase() &&
          length > 0 &&
          !/^\s/.test(clause.slice(at + raw.length));
        if (unit === '' || !isQuantityLabel(label?.toLowerCase()) || (partName && !affirmative)) {
          // A glued hyphen is a hyphenated identifier (`PSU-24`); a spaced or bracketed sign is a sign that could not be placed.
          if (spaced !== undefined)
            ambiguous.push(sourceSpan(originalStart, start + at + raw.length));
          continue;
        }
      }
      const unitEnd = at + raw.length + length;
      const beforeNumber = decimals[i - 1];
      const afterNumber = decimals[i + 1];
      const previousEnd = beforeNumber ? beforeNumber.index + beforeNumber[0].length : 0;
      const nextStart = afterNumber?.index ?? clause.length;
      // Before and after the same number must not compete for another number's prefix.
      const after = withoutHex.slice(unitEnd, Math.min(nextStart, unitEnd + 40));
      const context = roleAndHint(
        withoutHex.slice(Math.max(previousEnd, at - 48), at),
        afterNumber && !/^\s+(?:was|is|were|are)\b/i.test(after) ? '' : after,
      );
      found.push({
        value,
        originalValue: input.slice(...sourceSpan(originalStart, start + at + raw.length)),
        sign: raw.startsWith('-') ? '-' : raw.startsWith('+') ? '+' : null,
        dimension: dimensionOfUnit(unit) ?? context.hint,
        sourceEligible: sourceEligible(clause.slice(0, at), clause.slice(unitEnd)),
        unit,
        measurementLike: unit !== '' || /[.:]/.test(value) || value.replace(/\D/g, '').length >= 3,
        ...context,
        span: sourceSpan(originalStart, start + unitEnd),
      });
    }
  };
  for (const separator of text.matchAll(CLAUSE_SEPARATOR)) {
    scanClause(separator.index);
    start = separator.index + separator[0].length;
  }
  scanClause(text.length);
  return { measurements: found, nonAsciiDigits, ambiguous };
}

/** Equivalent spellings of one value: thousands separators and trailing zero decimals do not make a different number. */
export function valueForms(value: string): string[] {
  const noCommas = value.replace(/^\+/, '').replace(/,/g, '');
  const trimmed = /^[+-]?\d+\.\d+$/.test(noCommas) ? noCommas.replace(/\.?0+$/, '') : noCommas;
  return [...new Set([value, noCommas, trimmed])];
}
