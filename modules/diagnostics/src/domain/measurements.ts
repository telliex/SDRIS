/**
 * Measurements in model prose or in evidence: a number together with the unit written next to it. Units are normalised for
 * NOTATION only (`megabytes per second`, `MBps` and `MB/s` are one unit) and never converted: `MB` and `MB/s` are different
 * units, `mb` is ambiguous (bits or bytes), and a bare `degrees` has no scale. Text is Unicode-NFKC-normalised first, so
 * full-width digits read as ASCII; other non-ASCII decimal digits are reported separately and rejected by the validator.
 */
export interface Measurement {
  /** Digits as written (thousands separators removed by {@link valueForms}). */
  readonly value: string;
  /** Canonical unit, or an empty string when none is attached. */
  readonly unit: string;
  /** True for a value that is clearly a measurement: it has a unit, a decimal point or colon, or three or more digits. */
  readonly measurementLike: boolean;
}

export interface MeasurementScan {
  readonly measurements: readonly Measurement[];
  /** Non-ASCII decimal digits remain after NFKC normalisation (for example Arabic-Indic digits): an obfuscated numeral. */
  readonly nonAsciiDigits: boolean;
}

const HEX = /\b0x[0-9a-f]+\b/gi;
const NUMBER = /(?<![A-Za-z0-9_.])(\d+(?:[.,:]\d+)*)/g;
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

function unitAfter(rest: string): string {
  for (const [pattern, canonical] of RULES) {
    const m = pattern.exec(rest);
    if (m !== null) return canonical(m);
  }
  return '';
}

export function scanMeasurements(input: string): MeasurementScan {
  const text = input.normalize('NFKC');
  const nonAsciiDigits = [...text].some((ch) => ch.charCodeAt(0) > 127 && /\p{Nd}/u.test(ch));
  const found: Measurement[] = [];
  for (const hex of text.match(HEX) ?? [])
    found.push({ value: hex.toLowerCase(), unit: '', measurementLike: true });
  const withoutHex = text.replace(HEX, ' ');
  for (const m of withoutHex.matchAll(NUMBER)) {
    const value = m[1] as string;
    const unit = unitAfter(withoutHex.slice((m.index ?? 0) + value.length));
    found.push({
      value,
      unit,
      measurementLike: unit !== '' || /[.:]/.test(value) || value.replace(/\D/g, '').length >= 3,
    });
  }
  return { measurements: found, nonAsciiDigits };
}

/** Equivalent spellings of one value: thousands separators and trailing zero decimals do not make a different number. */
export function valueForms(value: string): string[] {
  const noCommas = value.replace(/,/g, '');
  const trimmed = /^\d+\.\d+$/.test(noCommas) ? noCommas.replace(/\.?0+$/, '') : noCommas;
  return [...new Set([value, noCommas, trimmed])];
}
