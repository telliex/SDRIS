/**
 * Measurements in model prose or in evidence: a number together with the unit written next to it. Units are normalised for
 * NOTATION only (`megabytes per second`, `MBps` and `MB/s` are one unit) and never converted: `MB` and `MB/s` are different
 * units, `mb` is ambiguous (bits or bytes), and a bare `degrees` has no scale. Text is Unicode-NFKC-normalised first, so
 * full-width digits read as ASCII; other non-ASCII decimal digits are reported separately and rejected by the validator.
 */
export type QuantityRole = 'THRESHOLD' | 'COUNT' | 'MEASURED';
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
  /** Canonical unit, or an empty string when none is attached. */
  readonly unit: string;
  /** True for a value that is clearly a measurement: it has a unit, a decimal point or colon, or three or more digits. */
  readonly measurementLike: boolean;
  /** What the words next to the number say it is (a limit, a count, a reading), when they say so. Never inferred from the value. */
  readonly role: QuantityRole | null;
  /** The quantity the words next to the number name (latency, temperature ...), independent of any unit. */
  readonly hint: Dimension | null;
  /** The number is introduced by "line" or "lines": a position in a log, not a measured value. */
  readonly lineRef: boolean;
}

export interface MeasurementScan {
  readonly measurements: readonly Measurement[];
  /** Non-ASCII decimal digits remain after NFKC normalisation (for example Arabic-Indic digits): an obfuscated numeral. */
  readonly nonAsciiDigits: boolean;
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
  [/^(actual|measured|reading|observed)$/, 'MEASURED'],
  [/^(count|counts|total)$/, 'COUNT'],
];
/** A role word AFTER the number ("85 degrees C is the threshold", "90 C was the reading"): word order never decides a role. */
const ROLE_AFTER: readonly [RegExp, QuantityRole][] = [
  [/^(threshold|limit|maximum|max|minimum|min|expected|target|setpoint|nominal)$/, 'THRESHOLD'],
  [/^(measured|observed|reading|actual)$/, 'MEASURED'],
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

function roleAndHint(
  beforeText: string,
  after: string,
): { role: QuantityRole | null; hint: Dimension | null; lineRef: boolean } {
  // The words that describe a number lie between it and the neighbouring numbers, never beyond them, and never in another table cell.
  const before = beforeText.slice(beforeText.lastIndexOf('|') + 1);
  const lastDigit = Math.max(before.search(/\d(?!.*\d)/), -1);
  const firstDigit = after.search(/\d/);
  const prev = wordsOf(lastDigit >= 0 ? before.slice(lastDigit + 1) : before)
    .slice(-3)
    .reverse();
  const next = wordsOf(firstDigit >= 0 ? after.slice(0, firstDigit) : after).slice(0, 2);
  // Role words after the number, within its own sentence and table cell. A role word that stands right before the NEXT number belongs to that number
  // ("Reading 90 > Threshold 85": `Threshold` describes 85, not 90).
  const sentence = after.split(/[.;!?|](?:\s|$)|[|\n]/)[0] ?? '';
  const digitAt = sentence.search(/\d/);
  // The three words before the next number describe THAT number (the same window `prev` reads), so they are not read here.
  const later = (
    digitAt >= 0 ? wordsOf(sentence.slice(0, digitAt)).slice(0, -3) : wordsOf(sentence)
  ).slice(0, 4);
  let role: QuantityRole | null = null;
  for (const w of prev) {
    const hit = ROLE_BEFORE.find(([re]) => re.test(w));
    if (hit !== undefined) {
      role = hit[1];
      break;
    }
  }
  if (role === null && next.some((w) => COUNT_AFTER.test(w))) role = 'COUNT';
  if (role === null)
    for (const w of later) {
      const hit = ROLE_AFTER.find(([re]) => re.test(w));
      if (hit !== undefined) {
        role = hit[1];
        break;
      }
    }
  let hint: Dimension | null = null;
  for (const w of [...prev, ...next]) {
    const hit = HINTS.find(([re]) => re.test(w));
    if (hit !== undefined) {
      hint = hit[1];
      break;
    }
  }
  return { role, hint, lineRef: prev[0] === 'line' || prev[0] === 'lines' };
}

const HEX = /\b0x[0-9a-f]+\b/gi;
const NUMBER = /(?<![A-Za-z0-9_.])([+-]?\d+(?:[.,:]\d+)*)/g;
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

const MINUS_SIGN = String.fromCharCode(0x2212);

export function scanMeasurements(input: string): MeasurementScan {
  const text = input.normalize('NFKC').split(MINUS_SIGN).join('-');
  const nonAsciiDigits = [...text].some((ch) => ch.charCodeAt(0) > 127 && /\p{Nd}/u.test(ch));
  const found: Measurement[] = [];
  for (const hex of text.match(HEX) ?? [])
    found.push({
      value: hex.toLowerCase(),
      unit: '',
      measurementLike: true,
      role: null,
      hint: null,
      lineRef: false,
    });
  const withoutHex = text.replace(HEX, ' ');
  for (const m of withoutHex.matchAll(NUMBER)) {
    const raw = m[1] as string;
    const at = m.index ?? 0;
    const value = raw.startsWith('+') ? raw.slice(1) : raw;
    const { unit, length: unitLength } = unitAfter(withoutHex.slice(at + raw.length));
    const context = roleAndHint(
      withoutHex.slice(Math.max(0, at - 48), at),
      withoutHex.slice(at + raw.length + unitLength, at + raw.length + unitLength + 40),
    );
    found.push({
      value,
      unit,
      measurementLike: unit !== '' || /[.:]/.test(value) || value.replace(/\D/g, '').length >= 3,
      role: context.role,
      hint: context.hint,
      lineRef: context.lineRef,
    });
  }
  return { measurements: found, nonAsciiDigits };
}

/** Equivalent spellings of one value: thousands separators and trailing zero decimals do not make a different number. */
export function valueForms(value: string): string[] {
  const noCommas = value.replace(/,/g, '');
  const trimmed = /^[+-]?\d+\.\d+$/.test(noCommas) ? noCommas.replace(/\.?0+$/, '') : noCommas;
  return [...new Set([value, noCommas, trimmed])];
}
