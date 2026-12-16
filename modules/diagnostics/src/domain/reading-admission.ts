/**
 * Positive Reading admission (AI-01R-F16, R1). A source quantity whose words next to it name no role (`UNKNOWN`) may become a READING
 * only when the way it is written shows a COMPLETE measurement field. A label next to a number is not enough: `Voltage 24 V appears in
 * the inventory database` names the quantity `Voltage` and still says nothing about a measurement.
 *
 * Admitted shapes (everything else stays UNKNOWN and supports no READING claim). In every shape the label's LAST word must name a registered
 * quantity that the unit measures (`labelFitsUnit`): the shape alone never establishes a measurement:
 *  - R1-b `Label: Value Unit`   a bounded label (1 to 4 words), a colon, the value and its unit, and a complete tail;
 *  - R1-c `Label = Value Unit`  the same, with an equals sign;
 *  - R1-d `Label | Value Unit`  or `Value Unit | Label`: the value alone in its pipe cell, the label in the adjacent cell;
 *  - R1-e `Label Value Unit`    a terse clause: a short run of words that ends with a quantity noun (`voltage`, `temp`, `time` ...),
 *    the value and its unit, and a complete tail.
 * (R1-a, an explicit measurement cue bound to the value, is decided by the lexer, not here.)
 *
 * A tail is COMPLETE when nothing after the value (up to the end of its sentence) changes what the value is: it is empty or closing
 * punctuation, a list separator, the next labelled measurement of the same line (`temp 71 C volt 12.1 V time 812.3 s`), a measurement
 * cue after the value, a short prepositional place (`on rail`) or a short parenthesis. A predicate (`appears in the inventory`, `was
 * printed on a sticker`, `is listed as ...`) is not complete.
 *
 * Admission never overrides the identifier veto: only an ELIGIBLE candidate reaches this function, and nothing here can promote an
 * INELIGIBLE or UNDETERMINED one.
 */

import { chainFitsDimension, kindAccepts, labelDimensions, type ValueShape } from './labels';
import { dimensionOfUnit, isStatusCell } from './measurements';

/** The quantity words a tail may introduce as the NEXT labelled field of the same line (`temp 71 C volt 12.1 V time 812.3 s`). */
const DIMENSION_NOUN =
  '(?:temp(?:erature)?|volts?|voltage|latency|time|duration|power|frequency|throughput|bandwidth|size|capacity)';

// The closed label registry lives in `labels.ts` (AI-01R-F18): one authority for every source route and for the claim-side hint.
// In every admitted shape the label CHAIN (the trailing registered words) must name a quantity that the unit measures (`labelFitsUnit`): the shape
// alone never establishes a measurement, an unknown label fails closed, and a label whose quantity the unit contradicts is withheld.
export { labelDimensions };
const labelFitsUnit = (label: string, unit: string): boolean =>
  chainFitsDimension(label, dimensionOfUnit(unit));

/** A label that names a reference, a limit or a nameplate figure never names a reading. */
const NON_READING_LABEL =
  /\b(?:reference|baseline|threshold|limit|nominal|target|setting|expected|rated|rating|spec|specified|specification|typical|allowed)\b/i;

/** Words that start a predicate, never a label of a following measurement. */
const PREDICATE_WORD =
  '(?:is|was|are|were|appears?|appeared|listed|lists?|shown|shows?|stored|recorded|serves?|served|as|in|of|to|by|from|printed|written|found|used|labell?ed)';
/**
 * The next labelled measurement of the same line: an optional conjunction, up to two words that are not predicate words, a quantity
 * noun, an optional colon or equals sign, and a number.
 */
const NEXT_FIELD = new RegExp(
  `^(?:(?:and|but)\\s+)?(?:the\\s+)?(?:(?!${PREDICATE_WORD}\\b)[A-Za-z][A-Za-z0-9_.-]*\\s+){0,2}${DIMENSION_NOUN}\\s*[:=]?\\s*[+\\-\\u2212]?\\d`,
  'i',
);
/** After a list separator any new labelled value starts the next field (`, fan 3000 RPM`); a predicate does not. */
const LISTED_FIELD = new RegExp(
  `^(?:(?:and|but)\\s+)?(?:the\\s+)?(?:(?!${PREDICATE_WORD}\\b)[A-Za-z][A-Za-z0-9_.-]*\\s+){1,3}[:=]?\\s*[+\\-\\u2212]?\\d`,
  'i',
);
const CUE_AFTER =
  /^(?:(?:and|but)\s+)?(?:(?:was|were|is|are)\s+)?(?:measured|observed|read|reading|actual)\b/i;
/** A short prepositional place that does not name an inventory, a label or a catalogue. */
const PLACE_WORDS = '[A-Za-z0-9_.+-]+';
const PLACE_BLOCK =
  /\b(?:inventory|database|catalog(?:ue)?|records?|listing|labels?|stickers?|nameplate|manifest|spec|datasheet|bom|model|serial|part|sku|fru)\b/i;
const PLACE_TAIL = new RegExp(
  `^\\s+(?:on|at|across|during|under|via|for|over)\\s+(?:the\\s+|rail\\s+)?${PLACE_WORDS}(?:\\s+${PLACE_WORDS}){0,2}\\s*[)\\]}]*\\s*$`,
  'i',
);
const PAREN_TAIL = /^\s*\([^()]{0,40}\)\s*$/;

/** The tail of a value, cut at the end of its sentence. */
function sentenceTail(tail: string): string {
  const cut = /[.!?](?=\s|$)/.exec(tail);
  return cut === null ? tail : tail.slice(0, cut.index);
}

/** Whether nothing after the value changes what it is (see the module comment). */
export function tailIsComplete(rawTail: string): boolean {
  const tail = sentenceTail(rawTail);
  if (/^[\s)\]}]*$/.test(tail)) return true;
  const separated = /^[\s)\]}]*[,;]\s*([\s\S]*)$/.exec(tail);
  if (separated !== null) {
    const rest = separated[1] ?? '';
    return (
      rest.trim() === '' || NEXT_FIELD.test(rest) || LISTED_FIELD.test(rest) || CUE_AFTER.test(rest)
    );
  }
  if (/^\s/.test(tail) && NEXT_FIELD.test(tail.trimStart())) return true;
  if (CUE_AFTER.test(tail.trimStart()) && /^\s/.test(tail)) return true;
  if (PAREN_TAIL.test(tail)) return !PLACE_BLOCK.test(tail);
  return PLACE_TAIL.test(tail) && !PLACE_BLOCK.test(tail);
}

export interface ReadingAdmissionInput {
  /** The text of the quantity's region (a row, or the event field of a strict SEL row). */
  readonly text: string;
  /** The span of the quantity (sign and written unit included) inside `text`. */
  readonly span: readonly [start: number, end: number];
  readonly unit: string;
}

const LABEL_TOKEN = /^[A-Za-z0-9_#./-]+$/;
/**
 * Words that make a run of words a statement or a command, not a label (`Let x = 24 V`, `if x = 24 V then ...`, `set voltage = 24 V`,
 * `the rail is 24 V`): a bounded label is a name, never a clause. Articles are allowed (`the voltage 24 V`).
 */
const CLAUSE_WORD =
  /^(?:is|was|are|were|be|been|if|then|else|let|set|sets|when|while|that|which|to|by|with|and|or|not|has|have|had|should|must|will|would|can|could|may|might|please)$/i;

export function admitsReading({ text, span, unit }: ReadingAdmissionInput): boolean {
  if (unit === '') return false;
  const head = text.slice(0, span[0]).normalize('NFKC');
  const tail = text.slice(span[1]).normalize('NFKC');
  const headCells = head.split('|');
  const tailCells = tail.split('|');
  const ownHead = headCells.at(-1) ?? '';
  const ownTail = tailCells[0] ?? '';

  // R1-d: the value alone in its pipe cell, the label in the previous or the next cell.
  if (ownHead.trim() === '' && ownTail.trim() === '') {
    const labels = [headCells.at(-2) ?? '', tailCells[1] ?? ''];
    if (labels.some((label) => NON_READING_LABEL.test(label))) return false;
    // F17: a neighbouring cell that negates (`not measured`, `n/a`, `unavailable`) says the value in this cell was not measured.
    if (labels.some((label) => isStatusCell(label))) return false;
    return labels.some((label) => label.trim().length <= 60 && labelFitsUnit(label, unit));
  }

  // R1-b, R1-c and R1-e: the value shares its cell with its label. The label is what stands after the last digit and the last
  // clause boundary, and it is bounded.
  const before = ownHead.trim().replace(/^.*\d/, '').trimEnd();
  const marker = /[:=]$/.exec(before)?.[0] ?? null;
  const labelText = marker === null ? before : before.slice(0, -1).trimEnd();
  const segment = (labelText.split(/[,;:.!?()[\]{}]/).at(-1) ?? '').trim();
  const tokens = segment.split(/\s+/).filter((token) => token !== '');
  if (tokens.length === 0 || tokens.length > 4) return false;
  if (NON_READING_LABEL.test(segment)) return false;
  if (tokens.some((token) => CLAUSE_WORD.test(token))) return false;
  const last = tokens.at(-1) as string;
  if (marker !== null) {
    // An explicit assignment: a bounded label that names the field, never ends in a digit or a slash (a fraction's numerator).
    if (!tokens.every((token) => LABEL_TOKEN.test(token))) return false;
    if (!/[A-Za-z]/.test(last) || /[\d/]$/.test(last)) return false;
  }
  // F17: an assignment or a terse clause is a measurement only when its last word names a REGISTERED quantity that the unit measures.
  // The shape of an assignment alone (`Foo: 24 V`) establishes nothing, and a label whose quantity the unit contradicts
  // (`Temperature: 24 V`) is withheld.
  if (!labelFitsUnit(segment, unit)) return false;
  return tailIsComplete(ownTail);
}

/** Whether the quantity is the only thing in its pipe cell (a value-only cell, whose label stands in a neighbouring cell). */
/**
 * F19 WP-E and F20 WP-5. A value alone in its pipe cell establishes lexical alignment, not field provenance. Only the PREVIOUS and the NEXT
 * cell are consulted (a label is never borrowed across another cell). A neighbouring cell that names what the value is either ACCEPTS the
 * value's kind (a registered quantity accepts a decimal with a compatible unit, a count noun a non-negative integer, an identifier noun an
 * integer or a hexadecimal literal) or REJECTS it (a hexadecimal under `Count`, a unit under `Slot`). `names` is true when at least one
 * neighbour names the value; `rejects` when one of them rejects its kind, which also covers two neighbours that imply incompatible kinds.
 */
export function neighbourKinds(
  text: string,
  span: readonly [start: number, end: number],
  shape: ValueShape,
  unit: string,
): { readonly names: boolean; readonly rejects: boolean } {
  const head = text.slice(0, span[0]).normalize('NFKC').split('|');
  const tail = text.slice(span[1]).normalize('NFKC').split('|');
  const verdicts = [head.at(-2) ?? '', tail[1] ?? ''].map((cell) =>
    kindAccepts(cell, shape, dimensionOfUnit(unit)),
  );
  return { names: verdicts.some((v) => v !== null), rejects: verdicts.some((v) => v === false) };
}

export function aloneInCell(text: string, span: readonly [start: number, end: number]): boolean {
  const own = (side: string, edge: 0 | -1): string => side.split('|').at(edge) ?? '';
  return (
    own(text.slice(0, span[0]).normalize('NFKC'), -1).trim() === '' &&
    own(text.slice(span[1]).normalize('NFKC'), 0).trim() === ''
  );
}
