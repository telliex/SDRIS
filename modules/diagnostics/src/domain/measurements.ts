/**
 * Measurements in model prose or in evidence: a number together with the unit written next to it. Units are normalised for
 * NOTATION only (`megabytes per second`, `MBps` and `MB/s` are one unit) and never converted: `MB` and `MB/s` are different
 * units, `mb` is ambiguous (bits or bytes), and a bare `degrees` has no scale. Text is Unicode-NFKC-normalised first, so
 * full-width digits read as ASCII; other non-ASCII decimal digits are reported separately and rejected by the validator.
 */
import { fieldVerdict, hintOfWord, labelDimensions } from './labels';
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
  /** Always QUANTITY: a number whose syntax is unsupported is never a measurement (see `MeasurementScan.unsupported`). */
  readonly disposition: 'QUANTITY';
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
  /**
   * Source spans of numeric expressions whose syntax is not supported (an unsupported sign character, scientific notation, a quantity
   * word or identifier glued to its number and unit). The whole expression is one candidate: it is never broken into a shorter,
   * supported quantity. It supplies no evidence, and a validator that reads CLAIM text must reject it.
   */
  readonly unsupported: readonly (readonly [start: number, end: number])[];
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
  // A revolution or an operation per minute or second is a rate (F17).
  if (unit === 'RPM' || unit === 'IOPS') return 'RATE';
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
/** The bounded noun-assignment form of a count (`errors: 12`, `errors = 12`): the noun directly before the colon or equals sign. */
const COUNT_ASSIGNMENT =
  /\b(?:errors?|events?|occurrences?|failures?|faults?|warnings?|retries)\s*[:=]\s*[([]?\s*$/i;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z]+/g) ?? [];

/** Split bounded lexical contexts without breaking decimal points or numeric group separators. */
const CLAUSE_SEPARATOR =
  /[|;]|\r\n|[\r\n\u2028\u2029]|[.,!?](?=\s|$)|[<>]=?|==|=(?=\s*(?:reading|threshold|reference)\b)|\b(?:and|but|whereas|while)\b/gi;

/**
 * Polarity words. A contraction is ONE negator word (`couldn't` reads as `never`, so a cue window is not widened), `n/a` reads as
 * `not available` and `fail(ed) to` as `never`; the phrase `test value` is a hypothetical marker. This is a bounded lexical normalisation,
 * not a negation engine.
 */
/**
 * The factual-status vocabularies as data (AI-01R-F21-C1): the regular expressions below are built from these lists, and the status
 * regression tests iterate every word of every list, so deleting one word is observable at the candidate, fact and runner boundaries.
 */
export const STATUS_VOCABULARY = {
  negator: [
    'not',
    'no',
    'never',
    'without',
    'cannot',
    'unable',
    'fail',
    'fails',
    'failed',
    'neither',
    'nor',
    'none',
    'nothing',
    'nobody',
  ],
  valueNegation: [
    'unavailable',
    'unknown',
    'missing',
    'invalid',
    'unreadable',
    'undetermined',
    'unmeasured',
    'unmeasurable',
    'unobserved',
  ],
  negationWord: [
    'not',
    'no',
    'never',
    'without',
    'cannot',
    'unable',
    'neither',
    'nor',
    'none',
    'nothing',
    'nobody',
  ],
  quantifierNegator: ['no', 'none', 'nothing', 'nobody', 'neither', 'nor', 'without'],
  unavailable: [
    'unavailable',
    'unknown',
    'missing',
    'invalid',
    'unreadable',
    'undetermined',
    'unmeasured',
    'unmeasurable',
    'unobserved',
    'rejected',
    'discarded',
    'ignored',
    'bogus',
    'corrupt',
    'corrupted',
    'erroneous',
  ],
  hypothetical: [
    'hypothetical',
    'hypothetically',
    'assumed',
    'presumed',
    'simulated',
    'simulation',
    'emulated',
    'mock',
    'mocked',
    'fake',
    'dummy',
    'placeholder',
    'example',
    'illustrative',
    'would',
    'if',
    'suppose',
  ],
  estimated: [
    'estimated',
    'estimate',
    'predicted',
    'forecast',
    'projected',
    'extrapolated',
    'inferred',
    'guessed',
    'approximated',
  ],
  preposition: [
    'at',
    'with',
    'without',
    'under',
    'for',
    'in',
    'on',
    'during',
    'from',
    'after',
    'before',
    'near',
    'via',
    'across',
    'than',
    'of',
    'by',
    'per',
    'within',
    'around',
  ],
  supportWord: [
    'measured',
    'observed',
    'read',
    'reading',
    'recorded',
    'reported',
    'available',
    'valid',
    'real',
    'actual',
    'confirmed',
    'verified',
    'detected',
    'taken',
    'obtained',
    'captured',
    'logged',
  ],
} as const;
const wordSet = (words: readonly string[]): RegExp => new RegExp(`^(?:${words.join('|')})$`);
// `NEGATOR` and `VALUE_NEGATION` feed only `negatesText`, which has no caller (F21-C1 preflight): they cannot change any candidate, fact or
// runner outcome. They are kept as they were; the status tests document their unreachability instead of asserting an end-to-end effect.
const NEGATOR = wordSet(STATUS_VOCABULARY.negator);
const VALUE_NEGATION = wordSet(STATUS_VOCABULARY.valueNegation);
const polarityWords = (text: string): string[] =>
  wordsOf(
    text
      .replace(/\b\w+n['’]t\b/gi, ' never ')
      .replace(/\bn\/a\b/gi, ' not available ')
      .replace(/\bfail(?:s|ed)?\s+to\b/gi, ' never ')
      .replace(/\btest\s+(?:value|data|reading|input)s?\b/gi, ' hypothetical '),
  );

/** Whether a piece of text (a pipe cell next to a value, a label) carries a negator or a value-negation word. */
export const negatesText = (text: string): boolean =>
  polarityWords(text).some(
    (word) => NEGATOR.test(word) || VALUE_NEGATION.test(word) || familyReason(word) !== null,
  );

/**
 * Whether a pipe CELL next to a value carries a status that is linked to it: a status cell (`not measured`, `n/a`, `estimated`) or a label
 * that is itself negated (`No voltage`). A label that merely holds a negator inside a prepositional phrase (`Voltage at no load`) is not.
 */
export const isStatusCell = (text: string): boolean => statusBefore(text) !== null;

/**
 * Candidate-bound factual status (AI-01R-F18, WP-B). A measurement is a fact only when it is AFFIRMED: a status word that belongs to it
 * (the value was not measured, is unavailable, rejected, hypothetical, simulated, estimated or predicted) makes it UNDETERMINED, sticky,
 * whatever route would otherwise admit it. A status word belongs to a candidate only through a bounded structure, never because it
 * merely stands in the same clause:
 *  - BEFORE the value (inside its clause and after the previous candidate): any negator not inside a prepositional phrase (`at no load`
 *    does not negate `measured voltage 24 V`, `No device ... measured voltage 24 V` does), and any status word;
 *  - AFTER the value, up to the first preposition that does not introduce a support word (`with no errors` and `at no load` end the
 *    zone; `without a measured value` does not), a parenthesis that holds another number, or the next quantity word: a predicate negator
 *    (`was not measured`, `: not available`, `(not measured)`), a quantifier negator followed by a support word, and any status word that
 *    does not pre-modify the next field (`estimated current 3A` belongs to the 3A, not to the value before it);
 *  - `Measured voltage 24 V, estimated current 3A` and every other clause boundary keep their own candidates independent.
 * Words are matched exactly; `calculated` and `computed` are NOT status words (firmware-computed readings are readings), and the modal
 * verbs `may`, `might`, `could` and `should` are not either (hypotheses and logs use them freely): only `would` and `if` are.
 */
const NEGATION_WORD = wordSet(STATUS_VOCABULARY.negationWord);
const QUANTIFIER_NEGATOR = wordSet(STATUS_VOCABULARY.quantifierNegator);
const STATUS_FAMILIES: readonly (readonly [RegExp, string])[] = [
  [wordSet(STATUS_VOCABULARY.unavailable), 'UNAVAILABLE_READING'],
  [wordSet(STATUS_VOCABULARY.hypothetical), 'HYPOTHETICAL_READING'],
  [wordSet(STATUS_VOCABULARY.estimated), 'ESTIMATED_READING'],
];
const PREPOSITION = wordSet(STATUS_VOCABULARY.preposition);
const SUPPORT_WORD = wordSet(STATUS_VOCABULARY.supportWord);
const familyReason = (word: string): string | null =>
  STATUS_FAMILIES.find(([re]) => re.test(word))?.[1] ?? null;
const isQuantityWord = (word: string): boolean => hintOfWord(word) !== null;

function statusBefore(text: string): string | null {
  const words = polarityWords(text);
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] as string;
    if (NEGATION_WORD.test(word)) {
      // `at no load`, `with no errors`: the negator belongs to the phrase, not to the measurement.
      const previous = words[i - 1] ?? '';
      if (PREPOSITION.test(previous) && word !== 'without') continue;
      return 'NEGATED_READING';
    }
    const reason = familyReason(word);
    if (reason !== null) return reason;
  }
  return null;
}

function statusAfter(text: string, endsAtCandidate: boolean): string | null {
  // A parenthesis still open where the zone ends because the NEXT candidate begins (`(simulated 5 W)`) describes that candidate. (Digits of
  // a candidate never remain in the masked text, so a closed parenthesis cannot hold a number here.)
  const words = polarityWords(endsAtCandidate ? text.replace(/[([{][^)\]}]*$/, ' ') : text);
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] as string;
    const support = words.slice(i + 1, i + 4).some((w) => SUPPORT_WORD.test(w));
    if (PREPOSITION.test(word) && !support) return null;
    if (isQuantityWord(word)) return null;
    if (NEGATION_WORD.test(word)) {
      if (!QUANTIFIER_NEGATOR.test(word) || support) return 'NEGATED_READING';
      continue;
    }
    const reason = familyReason(word);
    // A status word that pre-modifies the next field (`estimated current 3A`) is not about the value before it.
    if (reason !== null && !isQuantityWord(words[i + 1] ?? '')) return reason;
  }
  return null;
}

/** Cue words, filler words and the label the words between an explicit cue and its number must name. */
const CUE_WORD = /^(?:actual|measured|reading|observed|read|transferred)$/;
const LABEL_FILLER =
  /^(?:a|an|the|of|at|on|in|for|by|from|as|to|is|was|are|were|it|that|this|about|approximately|value|values|reading|readings|level|levels)$/;
const nameTokens = (text: string): string[] => text.toLowerCase().match(/[a-z][a-z0-9_-]*/g) ?? [];

/**
 * WP-1 (F20). FIELD-WIDE dimension integrity of an explicit measurement. The label region is the words between the last cue and the number
 * (or the words before the cue, or the last five words before the number for a cue after it), fillers removed. Every registered alias and
 * every quantity noun that is not a component modifier votes; an unknown word is a component name and hides nothing (`DTS controller
 * voltage 24 V` holds a temperature alias and a voltage noun and is a CONFLICT). An explicit label of unknown words alone (`Foo: 24 V was
 * measured`) names no quantity and fails closed; a reading with NO label word is unlabeled and the unit decides. See `fieldVerdict`.
 */
function cueLabelReason(before: string, unit: string, cueBefore: boolean): string | null {
  const unitDimension = dimensionOfUnit(unit);
  if (
    unit === '' ||
    unitDimension === null ||
    unitDimension === 'OTHER' ||
    unitDimension === 'AMBIGUOUS'
  )
    return null;
  const tokens = nameTokens(before);
  const cue = tokens.map((t) => CUE_WORD.test(t)).lastIndexOf(true);
  let words: string[];
  let labelBeforeCue = false;
  if (cueBefore) {
    words = tokens.slice(cue + 1).filter((t) => !LABEL_FILLER.test(t));
    if (words.length === 0) {
      words = tokens.slice(Math.max(0, cue - 3), cue).filter((t) => !LABEL_FILLER.test(t));
      labelBeforeCue = true;
    }
  } else words = tokens.slice(-5).filter((t) => !LABEL_FILLER.test(t) && !CUE_WORD.test(t));
  const verdict = fieldVerdict(words, unitDimension);
  if (verdict !== 'NONE') return verdict === 'FIT' ? null : 'LABEL_UNIT_CONFLICT';
  return !labelBeforeCue && words.length > 0 ? 'LABEL_UNKNOWN' : null;
}

/**
 * WP-B and WP-D (F19). A RETRACTION clause says that the reading just before it was invalid, rejected, unavailable, withdrawn, corrected
 * or not measured. It is a closed vocabulary: every word must come from RETRACTION_VOCAB (demonstratives, the nouns `reading`, `value`,
 * `measurement` and `result`, copulas, and the status and correction words), it holds no digit, and at least one word is a status or
 * correction word. One word outside the set (`The CURRENT reading was not valid`, `The FAN reading was invalid`) makes the sentence about
 * something else, and a merely positive or neutral statement (`The reading was valid`, `The value was recorded`) retracts nothing.
 */
const RETRACTION_VOCAB = new Set(
  (
    'the this that it its reading readings value values measurement measurements result results was is were be been as not never no ' +
    'invalid invalidated rejected unavailable unknown missing discarded ignored bogus corrupt corrupted erroneous valid real available ' +
    'measured recorded observed correction corrected retracted retraction withdrawn rescinded void voided ' +
    'inaccurate incorrect wrong unreliable faulty suspect questionable dubious spurious stale bad accurate reliable correct trustworthy'
  ).split(' '),
);
const RETRACTION_WORD =
  /^(?:correction|corrected|retracted|retraction|withdrawn|rescinded|void|voided|invalid|invalidated|rejected|unavailable|unknown|missing|discarded|ignored|bogus|corrupt|corrupted|erroneous|inaccurate|incorrect|wrong|unreliable|faulty|suspect|questionable|dubious|spurious|stale|bad|not|never|no)$/;
/**
 * Referent adjectives (R1): `the PREVIOUS reading was retracted` points back at the reading before it. They carry no retraction meaning of
 * their own (a retraction word is still required) and are not part of the cut-tail prefix rule.
 */
const RETRACTION_REFERENT = new Set(['previous', 'prior', 'preceding', 'earlier', 'last', 'above']);
function isRetractionClause(text: string): boolean {
  if (/\d/.test(text)) return false;
  const words = polarityWords(text);
  return (
    words.length > 0 &&
    words.every((w) => RETRACTION_VOCAB.has(w) || RETRACTION_REFERENT.has(w)) &&
    words.some((w) => RETRACTION_WORD.test(w))
  );
}
/**
 * Numbered metadata (R1). A finite set of labels that put an ORDINAL or an identifier number next to a word (`Note 2`, `Error 2`, `Row 7`,
 * `Step 3`), and clock times and ISO dates, are metadata: they are not measurements, they do not end a retraction search and they never
 * ground a claim. A label with a unit or a count noun (`Errors 2`, `Note 2 V`) is NOT covered: only the singular label directly before the
 * number. Anything else with a digit stays a possible new measurement.
 */
export const ORDINAL_LABELS = [
  'note',
  'error',
  'err',
  'warning',
  'warn',
  'step',
  'row',
  'line',
  'item',
  'entry',
  'record',
  'event',
  'case',
  'test',
  'run',
  'trial',
  'attempt',
  'section',
  'page',
  'ref',
  'ticket',
  'issue',
  'footnote',
] as const;
/**
 * R2: identifier and revision labels. They are headers only at the START of a sentence or row (`Id 2: display reviewed`): in the middle of a
 * sentence (`Record ID 2 was logged`) the existing identifier rules keep governing them.
 */
export const HEADER_LABELS = ['id', 'index', 'seq', 'rev', 'revision'] as const;
/**
 * The header grammar (R2), finite: LABEL [`#` | `no.`] NUMBER [`(` REVISION-LABEL NUMBER `)`] [`)`] [`:` | `;`]. The revision parenthetical
 * (`Note 2 (rev 3):`) is part of the header; the terminator is a colon or a semicolon. Nothing else is a header: an unknown label, a label
 * with a unit or a decimal after the number, and a count noun (`Errors 2`) are not covered.
 */
const labelNumber = (labels: readonly string[]) =>
  new RegExp(
    `\\b(?:${labels.join('|')})\\s*(?:#|no\\.?\\s*)?\\d{1,9}(?:\\s*\\(\\s*(?:rev|revision|ver|version|v)\\.?\\s*\\d{1,9}\\s*\\))?\\)?[:;]?`,
    'gi',
  );
/**
 * A bare `#N` identifier is a header only at the START of a sentence or row (`#2: display reviewed`), is not followed by a word character
 * (`#0x1F` and `#2A` are identifiers of their own) and is subject to the same unit guard. The capture group is the header itself.
 */
const HASH_HEADER = new RegExp(
  `(?:^|[.!?;]\\s+|\\n\\s*)((?:#|\\b(?:${HEADER_LABELS.join('|')})\\s*(?:#|no\\.?\\s*)?)\\d{1,9}(?![\\w.])(?:\\s*\\(\\s*(?:rev|revision|ver|version|v)\\.?\\s*\\d{1,9}\\s*\\))?\\)?[:;]?)`,
  'gi',
);
// `record` and `event` numbers keep the identifier rules that already govern them (`Record 12` is a number that exists but is no count), so
// the SOURCE mask leaves them alone; the retraction search still steps over them.
const LABEL_NUMBER = labelNumber(ORDINAL_LABELS.filter((l) => l !== 'record' && l !== 'event'));
const LABEL_NUMBER_ALL = labelNumber(ORDINAL_LABELS);
/** A unit (or a decimal or clock continuation) right after the number makes it a measurement, not an ordinal. Case-sensitive on purpose. */
const UNIT_AHEAD =
  /^(?:[.:]\d|\s*(?:[kKmMGTµμ]?(?:V|A|W|Hz|Ω|B|s|C|F)|%|°|rpm|RPM|[Oo]hms?|[Vv]olts?|[Aa]mps?|[Ww]atts?|[Dd]egrees?|[KMGT]iB)(?![A-Za-z]))/;
/** Every numbered-metadata occurrence of `text` (already NFKC-normalised): the whole `Note 2:` label and the offset of its digits. */
export function numberedMetadata(
  text: string,
  all = false,
): {
  readonly index: number;
  readonly length: number;
  readonly digits: readonly [number, number];
}[] {
  const found: { index: number; length: number; digits: readonly [number, number] }[] = [];
  const add = (index: number, matched: string) => {
    const digits = /\d{1,9}/.exec(matched);
    if (digits === null) return;
    const numEnd = index + digits.index + digits[0].length;
    if (UNIT_AHEAD.test(text.slice(numEnd))) return;
    found.push({ index, length: matched.length, digits: [index + digits.index, numEnd] });
  };
  for (const m of text.matchAll(all ? LABEL_NUMBER_ALL : LABEL_NUMBER)) add(m.index, m[0]);
  for (const m of text.matchAll(HASH_HEADER)) {
    const header = m[1] as string;
    add(m.index + m[0].length - header.length, header);
  }
  found.sort((a, b) => a.index - b.index);
  // Overlapping hits (a label inside another header) keep the first, so a blanked range is never blanked twice.
  return found.filter(
    (h, i) =>
      i === 0 || h.index >= (found[i - 1] as typeof h).index + (found[i - 1] as typeof h).length,
  );
}
const TIMESTAMP =
  /\b\d{4}-\d{1,2}-\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?)?\b|\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\b/g;
/** The text with numbered metadata and timestamps removed: what is left shows whether the text holds a number that could be a measurement. */
export function stripMetadataNumerals(text: string): string {
  let out = text.normalize('NFKC');
  for (const m of numberedMetadata(out, true).reverse())
    out = out.slice(0, m.index) + ' ' + out.slice(m.index + m.length);
  return out.replace(TIMESTAMP, ' ');
}

/** The retraction window: after the candidate's sentence, up to two NEUTRAL sentences and then the retraction sentence (three sentences examined). */
const RETRACTION_WINDOW = 3;
const RETRACTION_WORDS = [...RETRACTION_VOCAB];
/**
 * WP-4 (F20). A CUT tail withholds the reading before it exactly when it could still become a retraction clause: it holds no digit, every
 * complete word of it is in the retraction vocabulary, and its last (possibly partial) word is the beginning of a vocabulary word. One rule,
 * derived from the same vocabulary as {@link isRetractionClause}: there is no list of prefixes. A tail that already shows a number, or a word
 * that no retraction clause can contain (`fan 30`, `current 3A`, `which`, `xxxxxxxx`), is independent. An empty tail (a cut right after the
 * separator) could become anything and withholds. Authored ellipses cannot be told from cuts and are treated alike.
 */
function isCutCorrectionTail(text: string): boolean {
  if (/\d/.test(text)) return false;
  const all = text.toLowerCase().match(/[a-z][a-z0-9_-]*/g) ?? [];
  // A conjunction that opens the tail (`, and ...`, `; but ...`) joins it to the clause before and says nothing of its own.
  let from = 0;
  while (from < all.length && /^(?:and|but)$/.test(all[from] as string)) from += 1;
  const words = all.slice(from);
  const last = words.at(-1);
  if (last === undefined) return true;
  return (
    words.slice(0, -1).every((w) => RETRACTION_VOCAB.has(w)) &&
    RETRACTION_WORDS.some((w) => w.startsWith(last))
  );
}
/** The sentences after the one that ends at the start of `text`. */
function laterSentences(text: string): string[] {
  return text
    .replace(/^[.!?;]\s*/, '')
    .split(/(?<=[.!?;])\s+/)
    .map((sentence) => sentence.replace(/[.!?;]+\s*$/, ''))
    .filter((sentence) => sentence.trim() !== '');
}
/** A NEUTRAL sentence holds no number, no registered quantity word and no measurement cue: it may stand between a reading and its retraction. */
function isNeutralSentence(text: string): boolean {
  if (/\d/.test(text)) return false;
  return !(text.toLowerCase().match(/[a-z][a-z0-9_-]*/g) ?? []).some(
    (w) => labelDimensions(w) !== null || CUE_WORD.test(w),
  );
}
/** NFKC turns the ellipsis (U+2026) into three full stops: the cut marker as the lexer sees it. */
const SCAN_CUT_MARKER = /(?:…|\.\.\.)\s*$/;

function roleAndHint(
  before: string,
  after: string,
): {
  role: QuantityRole;
  hint: Dimension | null;
  /** The explicit measurement cue stands BEFORE the number. */
  cueBefore: boolean;
} {
  const prev = polarityWords(before).slice(-3).reverse();
  const next = polarityWords(after).slice(0, 4);
  const beforeRole = prev
    .map((word) => ROLE_BEFORE.find(([re]) => re.test(word))?.[1])
    .find(Boolean);
  const afterRole = next.map((word) => ROLE_AFTER.find(([re]) => re.test(word))?.[1]).find(Boolean);
  const role =
    prev[0] === 'line' || prev[0] === 'lines'
      ? 'METADATA'
      : (beforeRole ??
        afterRole ??
        (COUNT_ASSIGNMENT.test(before) || next.slice(0, 2).some((word) => COUNT_AFTER.test(word))
          ? 'COUNT'
          : 'UNKNOWN'));
  const hint = [...prev, ...next.slice(0, 2)].map((word) => hintOfWord(word)).find(Boolean) ?? null;
  return { role, hint, cueBefore: beforeRole === 'READING' };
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
// An identifier declaration is identifier SYNTAX, not a noun. A STRONG declaration noun is a compound (`part number`, `model id`,
// `serial no`, `FRU label` ...) or an unambiguous abbreviation (`FRU`, `SKU`, `P/N`). A BARE noun (`model`, `part`, `serial`, `label`,
// `tag`, `code`, `id`, `inventory`) declares an identifier only when it closes its clause (`24 V is the part.`, `24 V (label)`):
// `12 V, part of the rail` and `12 V, model PSU` declare nothing.
const COMPOUND_HEAD =
  'product|component|assembly|hardware|chassis|part|model|serial|inventory|fru|sku';
const COMPOUND_TAIL = 'number|no\\.?|id|identifier|label|code|name|tag';
const STRONG_NOUN = `(?:(?:${COMPOUND_HEAD})\\s*(?:${COMPOUND_TAIL})|fru|sku|pn|p\\/n)`;
const BARE_NOUN = '(?:inventory|parts?|model|serial|label|tag|code|id|identifier|revision|rev)';
const IDENTIFIER_NOUN = `(?:${STRONG_NOUN}|inventory|parts?|model|fru|sku|serial|revision|rev|pn|p\\/n)`;
const MEASURE_CUE = 'actual|measured|reading|observed|read|transferred';
const PREFIX_CUE = new RegExp(`\\b(${IDENTIFIER_NOUN}|${MEASURE_CUE})\\b`, 'gi');
const MEASURE_CUE_ONLY = new RegExp(`^(?:${MEASURE_CUE})$`, 'i');
const ARTICLE = '(?:(?:the|a|an|our|its|this|that)\\s+)?';
/**
 * Declaration frame AFTER the quantity: a short run of plain words (at most FILLER_WORDS, no digit, no punctuation, no measurement
 * cue, so it can never cross another quantity, a clause boundary or a new reading) followed by a declaration noun. The words in
 * between are not enumerated (`is`, `is listed as`, `was recorded as`, `is also known as`, `is stored in the ... field` all read
 * the same way): the frame is the noun's position, not a verb list.
 */
const FILLER_WORDS = 5;
const FILLER = `(?:(?!(?:${MEASURE_CUE})\\b)[A-Za-z]+\\s+){0,${FILLER_WORDS}}?`;
const POSTFIX_DECLARATION = new RegExp(
  `^[\\s)\\]}]*${FILLER}${ARTICLE}(?:${STRONG_NOUN}\\b|${BARE_NOUN}\\b(?=\\s*$|\\s*[)\\]}]))`,
  'i',
);
/**
 * A comma or bracket apposition directly after the quantity (`24 V, the model number`, `24 V (part number)`). It is read across the
 * clause separator, up to the next HARD boundary, and only when the declaration is not itself followed by a value (`24 V, model
 * number X-24` declares X-24, not 24 V; `24 V, model 5 V` introduces another quantity).
 */
const APPOSITION = new RegExp(
  `^\\s*[,(\\[{]\\s*${ARTICLE}(?:(?=(${STRONG_NOUN}\\b))\\1(?![\\s:=#]*[^\\s,.;)\\]}]*\\d)|${BARE_NOUN}\\b(?=\\s*[)\\]}]|\\s*$))`,
  'i',
);
/** The same apposition BEFORE the quantity (`Part number, 24 V`): the identifier noun directly precedes the comma. */
const PRE_APPOSITION = new RegExp(`\\b${IDENTIFIER_NOUN}\\s*,\\s*$`, 'i');
/**
 * A STRONG declaration noun anywhere in the rest of the SAME hard sentence declares the quantity an identifier (`24 V is recorded in
 * the inventory database as the model number`): the frame is the sentence, not a count of words, so no phrasing length defeats it.
 * What stands between the quantity and the noun must carry no digit (another quantity), no measurement cue (a new reading) and no
 * clause conjunction (a new clause); a noun followed by a value declares that value, not this quantity.
 */
const STRONG_ANYWHERE = new RegExp(`\\b${STRONG_NOUN}\\b`, 'gi');
const SENTENCE_BLOCKER = new RegExp(`\\d|\\b(?:${MEASURE_CUE}|and|but|while|whereas)\\b`, 'i');
const VALUE_FOLLOWS = /^[\s:=#]*[^\s,.;)\]}]*\d/;
function declaredInSentence(rest: string): boolean {
  for (const m of rest.matchAll(STRONG_ANYWHERE)) {
    if (SENTENCE_BLOCKER.test(rest.slice(0, m.index))) return false;
    if (!VALUE_FOLLOWS.test(rest.slice(m.index + m[0].length))) return true;
  }
  return false;
}
/**
 * The open declaration (F16 Layer 1, the C7 case). A sentence or row that DECLARES an identifier (it holds a STRONG identifier noun)
 * but carries no identifier value of its own declares something that was said just before it: `It is the model number.`, `The
 * inventory database lists it as the model number.`, `The value serves as the model number.`, `The model number is the same value.`
 * No pronoun is resolved and no verb is enumerated: the frame is the noun, the ABSENCE of a value and the PRESENCE of a reference. A declaration is CLOSED, and
 * so says nothing about an earlier quantity, when it carries its own identifier value:
 *  - a digit anywhere before the noun (`PSU-X7 is the model number`) or in the token that follows it (`model number 7701`);
 *  - an assignment of a token (`model number: ABC-12`);
 *  - a copula followed by an identifier-shaped token (`the model number is PSU-X7`: a digit, an all-capital or hyphenated token).
 * `The model number is not recorded` and `The model number is the same value` are open. Every quantity of the immediately
 * preceding sentence or row (the candidate the declaration can refer to) is withheld, within the same source item only. A genuine
 * reading that is followed by an open declaration is withheld too (a conservative false negative): without a value the two cannot be
 * told apart.
 */
const NOT_A_VALUE =
  /^(?:the|a|an|this|that|it|its|same|not|no|none|unknown|unavailable|missing|empty|blank|n\/a|na|tbd|recorded|listed|stored|shown|value|number|figure|reading|quantity|above|below|also|as|in|on|of)$/i;
function carriesOwnValue(before: string, after: string): boolean {
  if (/\d/.test(before)) return true;
  if (VALUE_FOLLOWS.test(after)) return true;
  const assigned = /^\s*[:=#]\s*([^\s,.;)\]}]+)/.exec(after)?.[1];
  if (assigned !== undefined) return !NOT_A_VALUE.test(assigned);
  const copular =
    /^\s+(?:is|was|are|were|equals?)\s+(?:also\s+)?(?:(?:recorded|listed|stored|shown)\s+as\s+)?([A-Za-z0-9_][A-Za-z0-9_-]*)/.exec(
      after,
    )?.[1];
  if (copular === undefined || NOT_A_VALUE.test(copular)) return false;
  return /\d/.test(copular) || /^[A-Z][A-Z0-9_-]+$/.test(copular) || /[-_]/.test(copular);
}
/**
 * The declaration must REFER to something said before it: a pronoun (`it`, `this`, `that`), `the same`, a reference noun (`the value`,
 * `the reading`, `the figure`, `the voltage`, `the number`). A sentence that declares an identifier and refers to nothing
 * (`The vendor assigned the model number.`) is a statement about the identifier, not about the quantity before it. This is a
 * presence test on the whole sentence, not pronoun resolution.
 */
const REFERENCE =
  /\b(?:it|this|that|they|them|these|those|same|above|preceding|previous)\b|\b(?:value|figure|reading|quantity|measurement)\b|\b(?:the|this|that)\s+(?:number|voltage|temperature|rail)\b/i;
export function declaresIdentifierWithoutValue(sentence: string): boolean {
  if (!REFERENCE.test(sentence)) return false;
  for (const m of sentence.matchAll(STRONG_ANYWHERE))
    if (!carriesOwnValue(sentence.slice(0, m.index), sentence.slice(m.index + m[0].length)))
      return true;
  return false;
}
/** A hard boundary ends a declaration's reach; a comma does not. */
const HARD_BOUNDARY = /[|;\r\n\u2028\u2029]|[.!?](?=\s|$)/;
const HARD_BOUNDARY_ALL = new RegExp(HARD_BOUNDARY, 'g');

export type NumericDisposition = 'QUANTITY' | 'NON_MEASUREMENT' | 'AMBIGUOUS' | 'UNSUPPORTED';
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
/**
 * Scientific notation, COMPLETE or INCOMPLETE (`24e3`, `2.4E1`, `24E+3`, `24e+`, `24E`, `1e`): one unsupported expression, consumed
 * whole so no shorter number is ever read from it. An exponent marker directly followed by letters (`24eV`) is not an exponent.
 */
const SCIENTIFIC = /(?<![A-Za-z0-9_.])\d+(?:[.,]\d+)*[eE](?:[+-]\d*|\d+(?!\d)|(?![A-Za-z0-9_]))/g;
/**
 * Numeric EXPRESSION ownership (AI-01R-F20, WP-3), in two stages and ONE LINEAR PASS.
 *
 *  Stage 1, recognition: a numeral followed, across a run of CONNECTOR characters (whitespace, brackets, signs, the integrity marker) that
 *  holds an OPERATOR, by another numeral is one expression. The connector set and the operator set are explicit and finite.
 *  Stage 2, ownership: the whole run, from the first numeral (and its opening brackets) to the last (and its closing brackets), is ONE
 *  unsupported lexeme. No numerator, denominator or operand of it is ever read as a quantity.
 *
 * The run is read once from left to right, so cost is O(n) and no length bound exists that could turn an over-long expression into two
 * independent quantities. A connector run that holds no operator is not an expression (`24 - 48 V`, `5 V`), and a letter, a unit, a comma, a
 * full stop, a semicolon or a pipe ends the run, so independent quantities stay independent. A numeral glued to a word, a path or a version
 * (`Fan1/2`, `/dev/nvme0n1`, `v1.2/3`) never starts an expression.
 */
const OPERATOR_CHARS = new Set(
  [
    0x2f, 0x2044, 0x2215, 0x29f8, 0x2571, 0xff0f, 0xf7, 0x2236, 0x2797, 0xd7, 0x2715, 0x2716, 0x2a,
    0xb7, 0x5e,
  ].map((c) => String.fromCodePoint(c)),
);
const CONNECTOR_CHAR = new RegExp(String.raw`[\s()[\]{}+\-${String.fromCodePoint(0xfffd)}]`);
const isDigitChar = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const NUMERAL = /\d+(?:[.,]\d+)*/y;
/**
 * The length of a unit written right after a numeral at `i`: a plain unit (` V`) or a bracketed one (` [V]`, `(V)`, R2). Brackets around a
 * unit are a supported spelling for OWNERSHIP only: they let the numeral stay attached to the operator behind them; the unit itself is
 * still read by the existing unit rules, and a connected expression is withheld whole either way.
 */
function unitLength(m: string, i: number): number {
  const rest = m.slice(i, i + 24);
  const plain = unitAfter(rest).length;
  const bracketed = /^\s*[[(]\s*/.exec(rest);
  if (bracketed === null) return plain;
  const unit = unitAfter(rest.slice(bracketed[0].length));
  const closing = /^\s*[\])]/.exec(rest.slice(bracketed[0].length + unit.length));
  return unit.length > 0 && closing !== null
    ? bracketed[0].length + unit.length + closing[0].length
    : plain;
}
/** True when the text before `end` is a numeral followed only by one unit (`1 V`, `1 [V]`): the left operand of an operator written after it. */
function numeralThenUnit(m: string, end: number): boolean {
  for (let k = end - 1; k >= 0 && end - k <= 16; k -= 1) {
    if (!isDigitChar(m[k])) continue;
    const rest = m.slice(k + 1, end);
    return rest === '' || unitLength(rest, 0) === rest.length;
  }
  return false;
}
/**
 * `x` or `X` between two operands (`1 x 4`, `1x4`, `1 V x 4 V`) is a multiplication sign; anywhere else it is a letter. The left operand
 * may carry one unit (R2): `1 V x 4` is an expression exactly like `1 x 4`.
 */
function isTimesSign(m: string, j: number): boolean {
  const c = m[j];
  if (c !== 'x' && c !== 'X') return false;
  let before = j - 1;
  while (before >= 0 && /[\s)\]}]/.test(m[before] as string)) before -= 1;
  let after = j + 1;
  while (after < m.length && /[\s([{+-]/.test(m[after] as string)) after += 1;
  if (!isDigitChar(m[after])) return false;
  if (isDigitChar(m[before])) return true;
  let trimmed = j;
  while (trimmed > 0 && /\s/.test(m[trimmed - 1] as string)) trimmed -= 1;
  return numeralThenUnit(m, trimmed);
}
/** A `+` written between spaces is an addition operator; a sign attached to its number (`+5`) is not (AI-01R-F21-C1). */
function isPlusOperator(m: string, j: number): boolean {
  // R2: the end of the text counts as the space after it (`4 V +` cut right after the operator is an incomplete expression).
  return m[j] === '+' && /\s/.test(m[j - 1] ?? '') && /\s/.test(m[j + 1] ?? ' ');
}
/** The index of the numeral that follows the run of connectors and operators that starts at `i` and holds an operator, or -1. */
function operandAfter(m: string, i: number): number {
  // R1: a unit written right after the left operand (`1 V * 4`, `1 MT/s / 4`) does not detach it from the operator.
  let j = i + unitLength(m, i);
  let operator = false;
  while (j < m.length) {
    const c = m[j] as string;
    if (OPERATOR_CHARS.has(c) || isTimesSign(m, j) || isPlusOperator(m, j)) operator = true;
    else if (!CONNECTOR_CHAR.test(c)) break;
    j += 1;
  }
  return operator && isDigitChar(m[j]) ? j : -1;
}
/** The index just after the numeral that precedes the run of connectors and operators that ends at `i`, or -1. */
function operandBefore(m: string, i: number): number {
  let j = i - 1;
  let operator = false;
  while (j >= 0) {
    const c = m[j] as string;
    if (OPERATOR_CHARS.has(c) || isTimesSign(m, j) || isPlusOperator(m, j)) operator = true;
    else if (!CONNECTOR_CHAR.test(c)) break;
    j -= 1;
  }
  if (!operator) return -1;
  if (isDigitChar(m[j])) return j + 1;
  // R1/R2: the left operand may carry a unit (`1 V * 4`, `1 [V] * 4`): look back over at most one short unit to its numeral.
  let end = j + 1;
  while (end < m.length && /[\])]/.test(m[end] as string)) end += 1;
  for (let k = j; k >= 0 && end - k <= 16; k -= 1) {
    if (!isDigitChar(m[k])) continue;
    const rest = m.slice(k + 1, end);
    return unitLength(rest, 0) === rest.length ? k + 1 : -1;
  }
  return -1;
}
function expressionSeeds(m: string): [number, number][] {
  const out: [number, number][] = [];
  let consumed = 0;
  for (const numeral of m.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const first = numeral.index;
    if (first < consumed) continue;
    let start = first;
    while (start > 0 && /[([{+-]/.test(m[start - 1] as string)) start -= 1;
    if (start > 0 && /[\w./]/.test(m[start - 1] as string)) continue;
    let end = first + numeral[0].length;
    let operands = 1;
    for (let next = operandAfter(m, end); next >= 0; next = operandAfter(m, end)) {
      NUMERAL.lastIndex = next;
      end = next + (NUMERAL.exec(m)?.[0].length ?? 1);
      operands += 1;
    }
    if (operands < 2) continue;
    while (end < m.length && /[)\]}]/.test(m[end] as string)) end += 1;
    out.push([start, end]);
    consumed = end;
  }
  return out;
}
/**
 * AI-01R-F21-C1. An operator written after a numeral with NO operand after it (`1 / V`, `1 ^`) is an incomplete expression: the numeral
 * and its operator are one unsupported lexeme and the numeral is never read on its own. A bracket, a sign or a digit after the operator
 * means an operand follows and the complete-expression scan above owns it.
 */
function danglingSeeds(m: string): [number, number][] {
  const out: [number, number][] = [];
  for (const numeral of m.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const first = numeral.index;
    if (first > 0 && /[\w./]/.test(m[first - 1] as string)) continue;
    let j = first + numeral[0].length;
    // R2: a unit written between the numeral and its operator (`1 V / -`) does not detach the operator.
    j += unitLength(m, j);
    while (j < m.length && /\s/.test(m[j] as string)) j += 1;
    if (j >= m.length || !(OPERATOR_CHARS.has(m[j] as string) || isPlusOperator(m, j))) continue;
    const operatorAt = j;
    j += 1;
    // Signs and opening brackets after the operator are skipped: an operand must still follow them (`1 / - V` has none).
    let k = j;
    while (k < m.length && /[\s([{+-]/.test(m[k] as string)) k += 1;
    if (isDigitChar(m[k])) continue;
    out.push([first, Math.max(operatorAt + 1, k)]);
  }
  return out;
}
/** A ratio written in words (`3 out of 4`): ONE unsupported lexeme, like a slash fraction. */
const RATIO_WORDS = /(?<![\w./])\d+(?:[.,]\d+)*\s+out\s+of\s+\d+(?:[.,]\d+)*(?![\d/])/gi;
/**
 * The operand a fraction depends on (`3/4 of 8 GB`, `3 out of 4 of 8 GB`): the number after `of` belongs to the unsupported
 * expression, so `8 GB` can never ground a claim on its own.
 */
const DEPENDENT_OPERAND =
  /^\s+(?:out\s+)?of\s+(?:(?:the|about|around|approximately|roughly|a|an)\s+)?[\s([{]*[+-]?\s*(?=\d)/i;
/** A slash-separated date (`12/13/2026`, `2026/12/13`): a date, not three numbers. Recognised before fractions. */
const SLASH_DATE = /(?<![\w./])(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}\/\d{1,2}\/\d{1,2})(?![\w/])/g;
/**
 * The only supported use of a comma inside a number: thousands grouping (`1,234`, `1,234,567`, `1,234.5`). Every other
 * digit-comma-digit form (`12,5`, `1,2345`, `1,23,456`, `1.234,5`, `0,123`) is UNSUPPORTED: a decimal comma is a locale convention
 * the MVP does not interpret, and commas are never stripped from a malformed grouping.
 */
const GROUPED_NUMBER = /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
const validNumberSyntax = (token: string): boolean =>
  !token.includes(',') || (!token.includes(':') && GROUPED_NUMBER.test(token));
/**
 * Sign-like punctuation that is NOT a supported sign (en dash, em dash, figure dash, horizontal bar and every other dash
 * punctuation, plus plus-minus). Recognised by Unicode category, so the set is bounded by the standard and not by a list of
 * observed characters. The supported signs are `+`, `-` and the three minus forms normalised above.
 */
const UNSUPPORTED_SIGN = /[\p{Pd}\u00B1\u2213]/u;
const HEX = /\b0x[0-9a-f]+\b/gi;
// A recognised identifier is masked out before numbers are read, so its digits can never impersonate a quantity.
const PCI_ADDRESS = /\b(?:[0-9a-f]{4}:)?[0-9a-f]{2}:[0-9a-f]{2}\.\d\b/gi;
const MAC_ADDRESS = /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
const DATE_TOKEN = /\b(?:\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}|\d{4}\/\d{2}\/\d{2})\b/g;

/**
 * NFKC-normalises the input and maps every normalised character back to the ORIGINAL grapheme it came from. `compat` marks the
 * normalised characters that come from a digit-bearing grapheme whose reading is NOT a plain one-to-one digit: a compatibility
 * numeral (`¼` becomes a digit, the fraction slash and a digit, `²` becomes `2`, `①` becomes `1`) AND a decorated digit that NFKC leaves unchanged (a keycap `2️⃣`, a digit
 * plus a combining mark `2́`, a digit plus a variation selector). Such a grapheme is one atomic numeral and is never split into
 * several quantities, and its original span always covers the whole grapheme. Full-width digits (`２４`) normalise one-to-one and
 * stay ordinary digits.
 *
 * The identity fast path is limited to pure ASCII input (a grapheme there is one code unit, except CR LF, which carries no digit):
 * a text that is NFKC-stable but not ASCII (`2` + U+0301) must still be read grapheme by grapheme, or a numeral would be cut in
 * the middle of its grapheme (F16 P2).
 */
const NON_ASCII = /[\u0080-\uFFFF]/;
function normalizedSource(input: string) {
  const text = input.normalize('NFKC').replace(MINUS_SIGNS, '-');
  if (text === input && !NON_ASCII.test(input))
    return {
      text,
      compat: null,
      runs: [] as readonly (readonly [number, number])[],
      span: (start: number, end: number) => [start, end] as const,
    };
  const starts: number[] = [];
  const ends: number[] = [];
  const compat: boolean[] = [];
  // One run per digit-bearing grapheme, in NORMALISED coordinates: an atomic numeral seed.
  const runs: [number, number][] = [];
  // Normalize graphemes for offset mapping so expansions and composed characters retain their source coordinates.
  for (const { segment, index } of new Intl.Segmenter().segment(input)) {
    const normalized = segment.normalize('NFKC');
    const digitCompat = /\d/.test(normalized) && !/^[0-9\uFF10-\uFF19]+$/.test(segment);
    if (digitCompat) runs.push([starts.length, starts.length + normalized.length]);
    for (let i = 0; i < normalized.length; i += 1) {
      starts.push(index);
      ends.push(index + segment.length);
      compat.push(digitCompat);
    }
  }
  return {
    text,
    compat,
    runs,
    span: (start: number, end: number) => [starts[start] ?? start, ends[end - 1] ?? end] as const,
  };
}

const isQuantityLabel = (label: string | undefined): boolean =>
  label !== undefined &&
  (hintOfWord(label) !== null || ROLE_BEFORE.some(([pattern]) => pattern.test(label)));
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
  nextSentence: string,
): SourceEligibility {
  let cue: 'MEASURE' | 'IDENTIFIER' | null = null;
  for (const m of prefix.matchAll(PREFIX_CUE))
    cue = MEASURE_CUE_ONLY.test(m[0]) ? 'MEASURE' : 'IDENTIFIER';
  if (cue === 'IDENTIFIER') return { state: 'INELIGIBLE', reason: 'IDENTIFIER_DECLARED_BEFORE' };
  if (POSTFIX_DECLARATION.test(rest) || APPOSITION.test(hardRest) || declaredInSentence(hardRest))
    return { state: 'INELIGIBLE', reason: 'IDENTIFIER_DECLARED_AFTER' };
  if (declaresIdentifierWithoutValue(nextSentence))
    return { state: 'INELIGIBLE', reason: 'IDENTIFIER_DECLARED_NEXT_SENTENCE' };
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
      readonly neighbor: true;
    }
  | {
      readonly type: 'OTHER';
      readonly start: number;
      readonly ns: number;
      readonly ne: number;
      readonly disposition: 'NON_MEASUREMENT' | 'AMBIGUOUS' | 'UNSUPPORTED';
      readonly kind: string;
      readonly syntax: SignSyntax;
      readonly neighbor: boolean;
    };

/** Dates written as numbers in a CLAIM (`2026-12-13`, `13-12-2026`): never grounded, never validated (F18 WP-G). */
const CLAIM_ISO_DATE = /(?<![\w./-])\d{4}-\d{1,2}-\d{1,2}(?!\d)/g;
const CLAIM_DMY_DATE = /(?<![\w./-])\d{1,2}-\d{1,2}-\d{4}(?!\d)/g;
const CLAIM_DOTTED_DATE = /(?<![\w./-])\d{1,2}\.\d{1,2}\.\d{4}(?!\d)/g;
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
// A month name next to a number is a date unless a unit follows the number (`May 24 V` is not a date).
const DAY_UNIT = String.raw`(?:mV|kV|V|mA|A|kW|mW|W|°|C|F|K|[kMG]?Hz|ms|µs|ns|s|%|[KMGT]i?B)`;
/**
 * The finite recognizer of a calendar date written in a CLAIM (F19 WP-G): month name and day (`Dec. 13`, `December 13, 2026`, `Sept 3rd`),
 * day and month name (`13 December 2026`, `13th of December`) and month name and year (`Dec 2026`). It is a closed list of month names
 * and four shapes, not a date parser: relative dates (`yesterday`, `last week`), a bare month name and free-form phrases are NOT
 * recognised, and `may` is a date only next to a day or a year.
 */
const CLAIM_MONTH_DATES: readonly RegExp[] = [
  new RegExp(
    String.raw`\b${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?!\d)(?!\s?${DAY_UNIT}\b)(?:,?\s+\d{4}(?!\d))?`,
    'gi',
  ),
  new RegExp(
    String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\b\.?(?:,?\s+\d{4}(?!\d))?`,
    'gi',
  ),
  new RegExp(String.raw`\b${MONTH}\.?,?\s+\d{4}(?!\d)`, 'gi'),
];
const CLAIM_DATE_PATTERNS: readonly RegExp[] = [
  CLAIM_ISO_DATE,
  CLAIM_DMY_DATE,
  CLAIM_DOTTED_DATE,
  ...CLAIM_MONTH_DATES,
];
/**
 * RELATIVE and weekday times (F20 WP-6): a closed list, not a temporal parser. `yesterday`, `last week`, `this morning`, `two days ago`,
 * `earlier today`, `on Monday` and `at noon` assert WHEN a quantity was measured, which nothing in the evidence can verify. They are
 * unsupported only in a sentence that carries a quantity; a numberless sentence asserts no quantity and is not certified either way.
 */
const WEEKDAY = String.raw`(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)`;
const CLAIM_RELATIVE_TIMES: readonly RegExp[] = [
  /\b(?:yesterday|today|tonight|tomorrow)\b/gi,
  /\b(?:last|this|next|previous)\s+(?:week|weekend|month|year|night|morning|afternoon|evening)\b/gi,
  /\b(?:earlier|later)\s+today\b/gi,
  /\b(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|several|few)\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago\b/gi,
  new RegExp(String.raw`\b(?:on\s+)?${WEEKDAY}\b`, 'gi'),
  /\bat\s+(?:noon|midnight)\b/gi,
];
/** A prospective cue directly before a date makes it a SCHEDULING date; a past-fact word in its sentence makes it a factual one. */
const SCHEDULING_CUE =
  /\b(?:before|by|until|after|within|no later than|on or before|next)\s+(?:the\s+)?(?:end\s+of\s+)?$/i;
const PAST_FACT =
  /\b(?:was|were|measured|recorded|observed|read|reported|logged|detected|captured|taken|ago|yesterday|last)\b/i;
/** The sentence of `masked` that holds the span, and whether it carries a digit outside the span (a quantity). */
function sentenceAround(
  masked: string,
  from: number,
  to: number,
): { text: string; quantity: boolean } {
  const before = masked.slice(0, from);
  const start =
    Math.max(
      before.lastIndexOf('. '),
      before.lastIndexOf('; '),
      before.lastIndexOf('! '),
      before.lastIndexOf('? '),
      -1,
    ) + 1;
  const afterMatch = /[.!?;]\s/.exec(masked.slice(to));
  const end = afterMatch === null ? masked.length : to + afterMatch.index;
  return {
    text: masked.slice(start, end),
    quantity: /\d/.test(masked.slice(start, from) + masked.slice(to, end)),
  };
}

export interface ScanOptions {
  /**
   * The text is a FACTUAL CLAIM whose dates cannot be verified (AI-01 v1 does not validate factual event-date assertions): a numeric date
   * in it (slash, ISO or day-month-year with dashes) is ONE unsupported lexeme, never date metadata and never its component numbers.
   */
  readonly claimDates?: boolean;
  /**
   * The text is an ADVISORY field (a recommendation): a calendar date in it is a scheduling date, not a historical fact. It is recognised
   * as date metadata (`SCHEDULED_DATE`) and masked, so its component numbers neither ground nor fail; every other number is checked.
   */
  readonly scheduleDates?: boolean;
  /**
   * SOURCE text only (R1): a bare number behind an ordinal label (`Note 2`, `Error 2`, `Row 7`) is numbered metadata. It is masked, recorded as
   * a NON_MEASUREMENT `NUMBERED_METADATA` candidate, and so neither a measurement nor a boundary of the retraction search. The claim side keeps
   * its own reading of such words.
   */
  readonly numberedMetadata?: boolean;
  /** The text continues a previous row that ended in a sign: a number that opens this text has an unknown sign. */
  readonly continuesSign?: boolean;
  /**
   * The text of the NEXT row of the same source item. When the scanned text ends the row, a declaration that opens that row refers to
   * the quantity before it (`L5: Voltage 24 V ...` / `L6: It is the model number.`). It is read only for that, and never from
   * another source item.
   */
  readonly nextText?: string;
}

export function scanMeasurements(input: string, options: ScanOptions = {}): MeasurementScan {
  const { text, compat, runs, span: sourceSpan } = normalizedSource(input);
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
  let hexes = [...text.matchAll(HEX)];
  masked = mask(masked, HEX);
  for (const [pattern, kind] of [
    [PCI_ADDRESS, 'PCI_ADDRESS'],
    [MAC_ADDRESS, 'MAC_ADDRESS'],
    [SLASH_DATE, 'DATE'],
    ...(options.claimDates === true || options.scheduleDates === true
      ? [
          ...CLAIM_DATE_PATTERNS.map((pattern) => [pattern, 'DATE'] as const),
          ...CLAIM_RELATIVE_TIMES.map((pattern) => [pattern, 'TEMPORAL'] as const),
        ]
      : []),
  ] as const) {
    for (const m of masked.matchAll(pattern)) {
      const end = m.index + m[0].length;
      // A slash date with a unit written after it (`12/13/2026 V`) is a number used as a measurement, not date metadata (F17).
      if (kind === 'TEMPORAL') {
        const { text, quantity } = sentenceAround(masked, m.index, end);
        const prospective =
          options.scheduleDates === true &&
          SCHEDULING_CUE.test(masked.slice(Math.max(0, m.index - 30), m.index)) &&
          !PAST_FACT.test(text);
        if (prospective)
          candidate('NON_MEASUREMENT', 'SCHEDULED_TIME', m.index, end, 'NONE', ELIGIBLE);
        else if (quantity)
          candidate('UNSUPPORTED', 'CLAIMED_TIME', m.index, end, 'NONE', {
            state: 'UNDETERMINED',
            reason: 'CLAIMED_TIME',
          });
        else candidate('NON_MEASUREMENT', 'TEMPORAL_PHRASE', m.index, end, 'NONE', ELIGIBLE);
      } else if (kind === 'DATE' && options.claimDates === true)
        candidate('UNSUPPORTED', 'CLAIMED_DATE', m.index, end, 'NONE', {
          state: 'UNDETERMINED',
          reason: 'CLAIMED_DATE',
        });
      else if (kind === 'DATE' && options.scheduleDates === true) {
        // A date in a recommendation is a scheduling date ONLY when a prospective cue governs it directly and its sentence states no past
        // fact; otherwise it is a factual date like any other. Only the date span is masked, never the field.
        const prospective =
          SCHEDULING_CUE.test(masked.slice(Math.max(0, m.index - 30), m.index)) &&
          !PAST_FACT.test(sentenceAround(masked, m.index, end).text);
        if (prospective)
          candidate('NON_MEASUREMENT', 'SCHEDULED_DATE', m.index, end, 'NONE', ELIGIBLE);
        else
          candidate('UNSUPPORTED', 'CLAIMED_DATE', m.index, end, 'NONE', {
            state: 'UNDETERMINED',
            reason: 'CLAIMED_DATE',
          });
      } else if (kind === 'DATE' && unitAfter(masked.slice(end)).length > 0)
        candidate('UNSUPPORTED', 'DATE_WITH_UNIT', m.index, end, 'NONE', {
          state: 'UNDETERMINED',
          reason: 'DATE_WITH_UNIT',
        });
      else candidate('NON_MEASUREMENT', kind, m.index, end, 'NONE', ELIGIBLE);
    }
    masked = mask(masked, pattern);
  }
  if (options.numberedMetadata === true)
    for (const m of numberedMetadata(masked)) {
      const [start, end] = m.digits;
      candidate('NON_MEASUREMENT', 'NUMBERED_METADATA', start, end, 'NONE', ELIGIBLE);
      // The whole label (`Note 2:`) is blanked: it is not a cue, and the sentence that follows it is read on its own.
      masked = masked.slice(0, m.index) + ' '.repeat(m.length) + masked.slice(m.index + m.length);
    }
  // Ownership BEFORE masking (AI-01R-F21-C1). A scientific literal is a numeral for expression recognition, so `1e3 / 4 V` is ONE
  // expression and `4` is never released as an independent quantity when the literal is masked. Expressions are recognised on a view
  // in which each scientific literal is a run of digits; a literal inside an expression is owned by it (not masked, not a separate
  // candidate), and a standalone literal is consumed whole (unsupported) so neither `24` nor an `e3` remainder is read on its own.
  // A hexadecimal literal is a numeral for recognition too (`0x1 / 4 V`): it was masked above, so its text is restored in the VIEW only.
  let restored = masked;
  for (const h of hexes)
    restored = restored.slice(0, h.index) + h[0] + restored.slice(h.index + h[0].length);
  const expressionView = restored
    .replace(HEX, (m) => '9'.repeat(m.length))
    .replace(SCIENTIFIC, (m) => '9'.repeat(m.length));
  const expressions: [number, number][] = [
    ...expressionSeeds(expressionView),
    ...danglingSeeds(expressionView),
  ];
  // A hexadecimal literal inside an expression is owned by it: it is un-masked for the lexeme and is not a standalone hex candidate.
  hexes = hexes.filter((h) => {
    const end = h.index + h[0].length;
    if (!expressions.some(([from, to]) => from < end && h.index < to)) return true;
    masked = masked.slice(0, h.index) + h[0] + masked.slice(end);
    return false;
  });
  for (const m of masked.matchAll(SCIENTIFIC)) {
    const end = m.index + m[0].length;
    if (expressions.some(([from, to]) => from < end && m.index < to)) continue;
    candidate('UNSUPPORTED', 'SCIENTIFIC_NOTATION', m.index, end, 'NONE', {
      state: 'UNDETERMINED',
      reason: 'SCIENTIFIC_NOTATION',
    });
    masked = masked.slice(0, m.index) + ' '.repeat(m[0].length) + masked.slice(end);
  }
  // A digit-bearing compatibility grapheme (`¼`, `²`, `①`), a non-ASCII numeral (`٣`) or a fraction slash makes the numeral around
  // it ONE unsupported lexeme in ORIGINAL coordinates. It is never split into several eligible quantities and never loses a
  // neighbouring digit (`2²` is not 22).
  const seeds: [number, number, string][] = [];
  for (const [a, b] of runs) seeds.push([a, b, 'COMPATIBILITY_NUMERAL']);
  for (const m of masked.matchAll(/\p{Nd}/gu))
    if (m[0].charCodeAt(0) > 127 && !(compat?.[m.index] ?? false))
      seeds.push([m.index, m.index + m[0].length, 'NON_ASCII_NUMERAL']);
  for (const [from, to] of expressions) seeds.push([from, to, 'FRACTION_SYNTAX']);
  for (const m of masked.matchAll(RATIO_WORDS))
    seeds.push([m.index, m.index + m[0].length, 'RATIO_SYNTAX']);
  // A numeral that touches the integrity marker is not a number the original text contained (F17).
  for (const m of masked.matchAll(/(?<=\p{Nd})\uFFFD|\uFFFD(?=\p{Nd})/gu))
    seeds.push([m.index, m.index + 1, 'TAINTED_NUMERAL']);
  seeds.sort((a, b) => a[0] - b[0]);
  const numeralChar = /[\d.,\u2044\u2215\uFFFD]/;
  const lexemes: [number, number, string][] = [];
  for (const [seedStart, seedEnd, kind] of seeds) {
    if (/^\s*$/.test(masked.slice(seedStart, seedEnd))) continue;
    let a = seedStart;
    let b = seedEnd;
    // Grow over every connected numeral part: digits, separators, the marker, and a slash (one space either side) that joins two
    // numeral parts, and the operand a fraction depends on (`3/4 of 8`). The lexeme is ONE candidate whatever joins its parts.
    for (let grown = true; grown;) {
      grown = false;
      while (a > 0 && numeralChar.test(masked[a - 1] as string)) {
        a -= 1;
        grown = true;
      }
      while (b < masked.length && numeralChar.test(masked[b] as string)) {
        b += 1;
        grown = true;
      }
      const rightOperand = operandAfter(masked, b);
      if (rightOperand >= 0) {
        b = rightOperand;
        grown = true;
      }
      const leftOperand = operandBefore(masked, a);
      if (leftOperand >= 0) {
        a = leftOperand;
        grown = true;
      }
      const closing = /^[)\]}]+/.exec(masked.slice(b, b + 40));
      if (!grown && closing !== null && /[([{]/.test(masked.slice(a, b))) {
        b += closing[0].length;
        grown = true;
      }
      if (!grown && /FRACTION|RATIO|COMPATIBILITY/.test(kind)) {
        const operand = DEPENDENT_OPERAND.exec(masked.slice(b, b + 120));
        if (operand !== null && /\d/.test(masked[b + operand[0].length] ?? '')) {
          b += operand[0].length;
          grown = true;
        }
      }
    }
    while (a < seedStart && /[.,]/.test(masked[a] as string)) a += 1;
    while (b > seedEnd && /[.,]/.test(masked[b - 1] as string)) b -= 1;
    const last = lexemes.at(-1);
    if (last !== undefined && a < last[1]) last[1] = Math.max(last[1], b);
    else lexemes.push([a, b, kind]);
  }
  for (const [a, b, kind] of lexemes) {
    candidate('UNSUPPORTED', kind, a, b, 'NONE', { state: 'UNDETERMINED', reason: kind });
    masked = masked.slice(0, a) + ' '.repeat(b - a) + masked.slice(b);
  }
  const dates = [...masked.matchAll(DATE_TOKEN)].map(
    (m) => [m.index, m.index + m[0].length] as const,
  );

  // 2. Clause boundaries are POSITIONS, not cuts: the text is never split before a candidate is read, so a sign, its brackets and
  // its digits stay one span whatever separator (line break, comma) lies between them.
  const separators = [...masked.matchAll(CLAUSE_SEPARATOR)].map(
    (m) => [m.index, m.index + m[0].length] as const,
  );
  // Separators are sorted and disjoint, so a window is two binary searches (the last one ending at or before `from`, the first one
  // starting at or after `to`), not a scan of every separator for every number.
  const windowOf = (from: number, to: number): readonly [number, number] => {
    let lo = 0;
    let hi = separators.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((separators[mid] as readonly [number, number])[1] <= from) lo = mid + 1;
      else hi = mid;
    }
    const start = lo === 0 ? 0 : (separators[lo - 1] as readonly [number, number])[1];
    lo = 0;
    hi = separators.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((separators[mid] as readonly [number, number])[0] < to) lo = mid + 1;
      else hi = mid;
    }
    const end =
      lo < separators.length ? (separators[lo] as readonly [number, number])[0] : masked.length;
    return [start, end];
  };
  // A declaration reaches at most this far, so a very long text with no boundary cannot make the scan quadratic.
  const REACH = 256;
  const hardWindow = (from: number, to: number): readonly [number, number, string] => {
    const base = Math.max(0, from - REACH);
    let start = base;
    for (const m of masked.slice(base, from).matchAll(HARD_BOUNDARY_ALL))
      start = base + m.index + m[0].length;
    const after = HARD_BOUNDARY.exec(masked.slice(to, to + REACH));
    // The sentence that follows is read only when this one ends with `.`, `!`, `?` or `;` (never across a pipe cell). When the
    // quantity's sentence is the LAST of the row, the first sentence of the next row of the same item follows it.
    let following = '';
    if (after !== null && /[.!?;]/.test(after[0])) {
      const from2 = to + after.index + after[0].length;
      const text2 = masked.slice(from2, from2 + REACH);
      const end2 = HARD_BOUNDARY.exec(text2);
      following = end2 === null ? text2 : text2.slice(0, end2.index);
    }
    // The quantity's sentence is the last of the row when no hard boundary follows it, or when the only one is a closing `.`, `!`, `?`
    // or `;` with nothing after it (a pipe or a line break is not the end of the row).
    const endsRow =
      after === null
        ? masked.length - to <= REACH
        : /[.!?;]/.test(after[0]) && masked.slice(to + after.index + after[0].length).trim() === '';
    if (endsRow && following.trim() === '' && options.nextText !== undefined) {
      const next = options.nextText.slice(0, REACH);
      const end3 = HARD_BOUNDARY.exec(next);
      following = end3 === null ? next : next.slice(0, end3.index);
    }
    return [
      start,
      after === null ? Math.min(masked.length, to + REACH) : to + after.index,
      following,
    ];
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
      disposition: 'NON_MEASUREMENT' | 'AMBIGUOUS' | 'UNSUPPORTED',
      kind: string,
      start: number,
      syntax: SignSyntax,
      neighbor = false,
    ): Plan => ({ type: 'OTHER', start, ns, ne, disposition, kind, syntax, neighbor });
    const measure = (start: number, signed: boolean, syntax: SignSyntax): Plan => ({
      type: 'MEASURE',
      start,
      ns,
      ne,
      signed,
      syntax,
      neighbor: true,
    });
    const { unit, length: unitLength } = unitAfter(masked.slice(ne));
    const [windowStart] = windowOf(signIdx >= 0 ? signIdx : ns, ne);
    const gluedToWord = (): Plan => {
      const word = /[A-Za-z0-9_]*$/.exec(masked.slice(Math.max(0, ns - 64), ns))?.[0] ?? '';
      const alpha = /[A-Za-z]+$/.exec(word)?.[0];
      glued.add(ns);
      // A quantity word written directly against its number (`temp24C`), or a word-shaped token whose digits are followed by a
      // unit (`railX24 V`), is a measurement syntax we cannot place: one unsupported expression, neither a quantity nor an
      // identifier. A unit counts only when it ends its word, so `P12V_STBY` stays a rail name.
      const unitAdjacent = unitLength > 0 && !/[A-Za-z0-9_]/.test(masked[ne + unitLength] ?? '');
      if (alpha !== undefined && isQuantityLabel(alpha.toLowerCase()))
        return other('UNSUPPORTED', 'GLUED_QUANTITY_LABEL', ns - word.length, 'NONE', true);
      if (unitAdjacent)
        return other('UNSUPPORTED', 'IDENTIFIER_WITH_UNIT', ns - word.length, 'NONE', true);
      return other('NON_MEASUREMENT', 'ALPHANUMERIC_IDENTIFIER', ns - word.length, 'NONE');
    };
    if (signIdx === -1) {
      const prev = masked[ns - 1] ?? '';
      // An unsupported sign character (en dash, em dash ...) directly before the number, across brackets or a line break, or
      // spaced after a quantity word with a unit: the whole token is unsupported, never an unsigned number.
      const usIdx = g > 0 && UNSUPPORTED_SIGN.test(masked[g - 1] as string) ? g - 1 : -1;
      if (usIdx >= 0) {
        const attached = usIdx === ns - 1;
        const syntax: SignSyntax = /[([{]/.test(masked.slice(usIdx + 1, ns))
          ? 'BRACKETED'
          : attached
            ? 'ATTACHED'
            : 'SPACED';
        const leadBefore = masked.slice(windowOf(usIdx, usIdx + 1)[0], usIdx);
        const afterNumber = /\d\s*([A-Za-z%°/]{0,8})\s*$/.exec(leadBefore)?.[1];
        const label = /([A-Za-z]+)(?:\s|[=:(]|\[|\{)*$/.exec(leadBefore)?.[1];
        if (
          afterNumber !== undefined &&
          (afterNumber === '' || unitAfter(afterNumber).length === afterNumber.length)
        ) {
          // After a number on the same clause the character is a range or a difference operator.
          plans.push(measure(ns, false, 'RANGE_OPERATOR'));
          continue;
        }
        // Another sign character directly before it (`-\u2013`) is a doubled sign.
        const doubled =
          UNSUPPORTED_SIGN.test(masked[usIdx - 1] ?? '') || /[+-]/.test(masked[usIdx - 1] ?? '');
        if (
          syntax !== 'SPACED' ||
          doubled ||
          (unit !== '' && isQuantityLabel(label?.toLowerCase()))
        ) {
          plans.push(other('UNSUPPORTED', 'UNSUPPORTED_SIGN', usIdx, syntax, true));
          continue;
        }
      }
      if (/[A-Za-z_]/.test(prev)) plans.push(gluedToWord());
      else if (prev === '.') plans.push(other('UNSUPPORTED', 'NUMBER_AFTER_DOT', ns, 'NONE', true));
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
      plans.push(other('UNSUPPORTED', 'SIGN_AFTER_SEPARATOR', signIdx, 'ATTACHED', true));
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

  // 3a. A comma inside a number is a thousands grouping or nothing: an invalid grouping is one unsupported token, never a smaller
  // number and never a number with its commas stripped.
  plans.forEach((plan, i) => {
    if (plan.type === 'MEASURE' && !validNumberSyntax(masked.slice(plan.ns, plan.ne)))
      plans[i] = {
        type: 'OTHER',
        start: plan.start,
        ns: plan.ns,
        ne: plan.ne,
        disposition: 'UNSUPPORTED',
        kind: 'INVALID_GROUPING',
        syntax: plan.syntax,
        neighbor: true,
      };
  });

  // 3b. Unique ownership. A word-level owner (an identifier or an unsupported word) owns every digit of its word: the plans of the
  // shorter numeric tokens inside it are discarded, and overlapping word owners of one word merge into a single owner (an
  // unsupported part makes the whole word unsupported). Digits are owned exactly once.
  const wordOwner = (plan: Plan): plan is Extract<Plan, { type: 'OTHER' }> =>
    plan.type === 'OTHER' &&
    (plan.kind === 'ALPHANUMERIC_IDENTIFIER' ||
      plan.kind === 'GLUED_QUANTITY_LABEL' ||
      plan.kind === 'IDENTIFIER_WITH_UNIT');
  const owned: Plan[] = [];
  const owners = plans.filter(wordOwner);
  for (const plan of plans) {
    if (!wordOwner(plan)) {
      // A shorter numeric token of a word that has an owner: not its own candidate.
      if (!owners.some((o) => o.start <= plan.ns && plan.ne <= o.ne)) owned.push(plan);
      continue;
    }
    const last = owned.at(-1);
    if (last !== undefined && wordOwner(last) && plan.start < last.ne) {
      const unsupported = last.disposition === 'UNSUPPORTED' || plan.disposition === 'UNSUPPORTED';
      owned[owned.length - 1] = {
        ...last,
        ne: Math.max(last.ne, plan.ne),
        disposition: unsupported ? 'UNSUPPORTED' : 'NON_MEASUREMENT',
        kind: unsupported
          ? last.disposition === 'UNSUPPORTED'
            ? last.kind
            : plan.kind
          : last.kind,
      };
    } else owned.push(plan);
  }
  plans.length = 0;
  plans.push(...owned);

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
    let previous: Plan | undefined;
    for (let i = index - 1; i >= 0; i -= 1) {
      const p = plans[i] as Plan;
      if (p.neighbor && p.ne <= plan.start && p.ne >= windowStart) {
        previous = p;
        break;
      }
    }
    let next: Plan | undefined;
    for (let i = index + 1; i < plans.length; i += 1) {
      const p = plans[i] as Plan;
      if (p.neighbor && p.ns >= plan.ne && p.ns <= windowEnd) {
        next = p;
        break;
      }
    }
    const previousEnd = previous === undefined ? 0 : previous.ne;
    const nextStart = next === undefined ? windowEnd : measureStart(next);
    // Before and after the same number must not compete for another number's prefix.
    const after = masked.slice(unitEnd, Math.min(nextStart, unitEnd + 40, windowEnd));
    const beforeText = masked.slice(
      Math.max(previousEnd, windowStart, plan.start - 200),
      plan.start,
    );
    const { cueBefore, ...context } = roleAndHint(
      masked.slice(Math.max(previousEnd, windowStart, plan.start - 48), plan.start),
      next !== undefined && !/^\s+(?:was|is|were|are)\b/i.test(after) ? '' : after,
    );
    const [hardStart, hardEnd, following] = hardWindow(plan.start, unitEnd);
    const identity = eligibilityOf(
      masked.slice(windowStart, plan.start),
      masked.slice(unitEnd, windowEnd),
      masked.slice(hardStart, plan.start),
      masked.slice(unitEnd, hardEnd),
      following,
    );
    // F17/F18: an identifier verdict stays as it is. Otherwise a status word that BELONGS to the measurement (negated, unavailable,
    // hypothetical, estimated) or an explicit cue whose label is unregistered or contradicted by the unit withholds it, and the verdict
    // is sticky: nothing downstream may promote it. Status applies to a candidate that carries a unit or a role (a bare record number
    // such as `Slot 2 failed` is not a status-bearing assertion).
    const statusReason =
      unit !== '' || context.role !== 'UNKNOWN'
        ? (statusBefore(beforeText) ??
          statusAfter(
            masked.slice(unitEnd, Math.min(nextStart, windowEnd, unitEnd + 200)),
            next !== undefined,
          ))
        : null;
    // F19 WP-B/WP-D: a retraction tail (`, correction: it was not measured`), a cut tail that may be one (`, corr...`) and a next
    // sentence that only says THE reading was invalid belong to the candidate just before them. Several candidates of the sentence
    // that precedes a retraction sentence are all withheld: the referent cannot be told apart.
    let retraction: string | null = null;
    if (unit !== '' || context.role !== 'UNKNOWN') {
      const cut = SCAN_CUT_MARKER.test(masked);
      const bodyEnd = masked.replace(SCAN_CUT_MARKER, '').length;
      // (1) A retraction or correction TAIL after a comma, a semicolon or a conjunction, complete or cut (WP-2, WP-4).
      const sep = separators.find((p) => p[0] >= windowEnd);
      if (sep !== undefined && /^(?:[,;]|and|but)$/i.test(masked.slice(sep[0], sep[1]).trim())) {
        const nextSep = separators.find((p) => p[0] >= sep[1] && p[0] < bodyEnd);
        const tail = masked.slice(sep[1], nextSep === undefined ? bodyEnd : nextSep[0]);
        if (isRetractionClause(tail)) retraction = 'UNAVAILABLE_READING';
        else if (cut && isCutCorrectionTail(masked.slice(sep[1], bodyEnd)))
          retraction = 'UNAVAILABLE_READING';
      }
      // (2) A retraction SENTENCE within the three-sentence window: the candidate's sentence, up to two NEUTRAL sentences, then the
      // retraction. A sentence with a number, a quantity word or a cue ends the search (a new measurement is the nearer referent).
      if (retraction === null && following.trim() !== '') {
        const later = laterSentences(masked.slice(hardEnd));
        const sentences = later.length > 0 ? later : [following];
        for (const raw of sentences.slice(0, RETRACTION_WINDOW)) {
          // Numbered metadata and timestamps neither retract nor end the search: only a number that could be a measurement does.
          const sentence = stripMetadataNumerals(raw);
          if (isRetractionClause(sentence)) {
            retraction = 'UNAVAILABLE_READING';
            break;
          }
          if (!isNeutralSentence(sentence)) break;
        }
      }
      // (3) A terminal SENTENCE cut by an ellipsis that could still become a retraction.
      if (retraction === null && cut) {
        const body = masked.slice(unitEnd, bodyEnd);
        const boundary = /[.!?;]\s+/.exec(body);
        if (boundary !== null) {
          const fragment = body.slice(boundary.index + boundary[0].length);
          if (fragment.trim() !== '' && !/[.!?;]\s/.test(fragment) && isCutCorrectionTail(fragment))
            retraction = 'UNAVAILABLE_READING';
        }
      }
    }
    const labelReason =
      context.role === 'READING' ? cueLabelReason(beforeText, unit, cueBefore) : null;
    const eligibility: SourceEligibility =
      identity.state !== 'ELIGIBLE'
        ? identity
        : (statusReason ?? retraction) !== null
          ? { state: 'UNDETERMINED', reason: (statusReason ?? retraction) as string }
          : labelReason !== null
            ? { state: 'UNDETERMINED', reason: labelReason }
            : identity;
    const span = sourceSpan(plan.start, unitEnd);
    found.push({
      value,
      originalValue: input.slice(...sourceSpan(plan.start, plan.ne)),
      sign: plan.signed ? (masked[plan.start] === '-' ? '-' : '+') : null,
      dimension: dimensionOfUnit(unit) ?? context.hint,
      sourceEligible: eligibility.state === 'ELIGIBLE',
      eligibility,
      disposition: 'QUANTITY',
      signSyntax: plan.syntax,
      unit,
      measurementLike: unit !== '' || /[.:]/.test(value) || value.replace(/\D/g, '').length >= 3,
      ...context,
      span,
    });
    candidates.push({
      disposition: 'QUANTITY',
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
        plan.disposition === 'NON_MEASUREMENT'
          ? ELIGIBLE
          : { state: 'UNDETERMINED', reason: plan.kind },
      );
  });

  // 5. Hexadecimal literals: factual, never decimal digits (role unknown, eligibility from the same local rules).
  for (const match of hexes) {
    const end = match.index + match[0].length;
    const [windowStart, windowEnd] = windowOf(match.index, end);
    const [hardStart, hardEnd, following] = hardWindow(match.index, end);
    const eligibility = eligibilityOf(
      masked.slice(windowStart, match.index),
      masked.slice(end, windowEnd),
      masked.slice(hardStart, match.index),
      masked.slice(end, hardEnd),
      following,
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
    unsupported: candidates.filter((c) => c.disposition === 'UNSUPPORTED').map((c) => c.span),
    candidates,
  };
}

/** Equivalent spellings of one value: thousands separators and trailing zero decimals do not make a different number. */
export function valueForms(value: string): string[] {
  // Commas are stripped from a valid thousands grouping only; a malformed grouping keeps them and so matches nothing.
  const unsigned = value.replace(/^\+/, '');
  const noCommas = GROUPED_NUMBER.test(unsigned.replace(/^-/, ''))
    ? unsigned.replace(/,/g, '')
    : unsigned;
  const trimmed = /^[+-]?\d+\.\d+$/.test(noCommas) ? noCommas.replace(/\.?0+$/, '') : noCommas;
  return [...new Set([value, noCommas, trimmed])];
}
