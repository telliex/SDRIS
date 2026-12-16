/**
 * The one measurement-label authority (AI-01R-F18, WP-A). Every source route that turns a number into a measurement (an explicit cue, a
 * `Label: Value` assignment, an aligned pipe cell, a terse clause, an abbreviated field, a strict SEL event) and the claim-side numeric
 * hint read this registry, so one label can no longer be a quantity on one route and nothing on another (`Measured DTS 24 V` used to
 * pass through the cue route, which did not know DTS, while `DTS: 24 V` failed through the admission route, which did).
 *
 * A label names a quantity ONLY when its word is registered here. A registered word carries the dimensions its unit may measure. An
 * unregistered word names nothing: an unknown label fails closed on every route. The registry is internal; it adds no public type.
 *
 * Ambiguous words (`speed`, `load`, `rail`, `power`, `capacity`) are listed with the narrowest dimensions they can carry, so they ground
 * a reading only with a compatible unit; `load`, `usage`, `utilization` and `rail` are never a numeric HINT (they name a measurement
 * only together with a unit), so they cannot manufacture a dimension mismatch on the claim side.
 */
import type { Dimension } from './measurements';

const LABEL_FAMILIES: readonly (readonly [RegExp, readonly Dimension[]])[] = [
  [
    /^(?:volts?|voltage|vcore|vcc[a-z]*|vdd[a-z]*|vddq|vbat|vin|vout|vsa|vpp|vtt|vbus|vref|rail)$/i,
    ['VOLTAGE'],
  ],
  [
    /^(?:temps?|temperature|thermal|dts|tj|tcase|tctl|tdie|inlet|exhaust|ambient)$/i,
    ['TEMPERATURE'],
  ],
  [/^(?:power|pwr|watts?|wattage)$/i, ['POWER']],
  [/^(?:current|amps?|amperage|iout)$/i, ['CURRENT']],
  [/^(?:time|duration|latency|uptime|delay|timeout|elapsed)$/i, ['TIME']],
  [/^(?:throughput|bandwidth|rate)$/i, ['RATE']],
  [/^speed$/i, ['RATE', 'FREQUENCY']],
  [/^(?:frequency|freq|clock)$/i, ['FREQUENCY']],
  [/^(?:size|capacity)$/i, ['DATA']],
  [/^(?:load|utili[sz]ation|usage)$/i, ['PERCENT']],
];

/** Words that name a measurement only together with a unit: never a numeric hint on their own, and never decisive next to another label. */
const NOT_A_HINT = /^(?:rail|load|utili[sz]ation|usage)$/i;
export const isAmbiguousLabelWord = (word: string): boolean => NOT_A_HINT.test(word);

export const familyOf = (word: string): readonly Dimension[] | null =>
  LABEL_FAMILIES.find(([pattern]) => pattern.test(word))?.[1] ?? null;

const LAST_WORD = /([A-Za-z][A-Za-z0-9_-]*)\s*[:=]?\s*$/;

/**
 * The dimensions the LAST word of a label names, or null when the label names no registered quantity. A hardware sensor name written as one
 * token (`P0_DTS_Margin`, `CPU-Temp`) names the quantity of its registered parts, provided they all name the SAME dimensions: a part that
 * is not registered is part of the name, and two different quantities in one name (`Temp_Volt`) name none.
 */
export function labelDimensions(label: string): readonly Dimension[] | null {
  const word = LAST_WORD.exec(label.trim())?.[1];
  if (word === undefined) return null;
  const whole = familyOf(word);
  if (whole !== null) return whole;
  const named = word
    .split(/[_-]/)
    .map(familyOf)
    .filter((dimensions): dimensions is readonly Dimension[] => dimensions !== null);
  const first = named[0];
  if (first === undefined || named.some((dimensions) => dimensions.join() !== first.join()))
    return null;
  return first;
}

/** Whether the label names a quantity that a unit of dimension `unitDimension` measures. */
export function labelFitsDimension(label: string, unitDimension: Dimension | null): boolean {
  const dimensions = labelDimensions(label);
  return dimensions !== null && unitDimension !== null && dimensions.includes(unitDimension);
}

/** The quantity one WORD names, for the claim-side numeric hint; null for an ambiguous or unregistered word. */
export function hintOfWord(word: string): Dimension | null {
  if (NOT_A_HINT.test(word)) return null;
  return familyOf(word)?.[0] ?? null;
}

/**
 * Sensor ALIASES (AI-01R-F20, WP-1). An alias names the quantity a sensor measures (`DTS` is a temperature, `Vcore` a voltage), so it always
 * votes on the dimension of the field it stands in, whatever unknown word separates it from the quantity noun. Compound sensor names written
 * as one token (`P0_DTS_Margin`, `CPU-Temp`) vote for the registered parts they contain.
 */
const SENSOR_ALIAS =
  /^(?:dts|tj|tcase|tctl|tdie|vcore|vcc[a-z]*|vdd[a-z]*|vddq|vbat|vin|vout|vsa|vpp|vtt|vbus|vref|iout|inlet|exhaust|ambient)$/i;
/**
 * COMPONENT nouns. A quantity NOUN directly followed by one (`power supply`, `temperature controller`, `clock generator`'s `clock`) names a
 * component, not the quantity of the field, so it does not vote. An alias is never a component modifier.
 */
const COMPONENT_NOUN =
  /^(?:supply|supplies|sensor|sensors|controller|regulator|module|unit|domain|plane|bus|board|card|converter|circuit|chip|ic|device)$/i;
const FIELD_TOKEN = /[a-z][a-z0-9_-]*/g;

export type FieldVerdict = 'NONE' | 'FIT' | 'CONFLICT';
/**
 * FIELD-WIDE dimension integrity (F20 WP-1). The field is every word of the label region; an unknown word qualifies a component and never
 * hides a recognised word. Votes: each registered alias, each compound sensor token, each quantity noun that is not a component modifier. An
 * ambiguous word (`load`, `rail`, `usage`) votes only when no other word does, and then for its own dimensions only (never as a wildcard).
 *  - NONE: no registered word at all (an unknown label names no quantity);
 *  - FIT: every vote includes the unit's dimension;
 *  - CONFLICT: some vote does not.
 */
export function fieldVerdict(
  words: readonly string[],
  unitDimension: Dimension | null,
): FieldVerdict {
  if (unitDimension === null)
    return words.some((w) => labelDimensions(w) !== null) ? 'CONFLICT' : 'NONE';
  const votes: (readonly Dimension[])[] = [];
  const ambiguous: (readonly Dimension[])[] = [];
  words.forEach((word, i) => {
    const dimensions = labelDimensions(word);
    if (dimensions === null) return;
    if (isAmbiguousLabelWord(word)) ambiguous.push(dimensions);
    else if (
      SENSOR_ALIAS.test(word) ||
      /[_-]/.test(word) ||
      !COMPONENT_NOUN.test(words[i + 1] ?? '')
    )
      votes.push(dimensions);
  });
  const judged = votes.length > 0 ? votes : ambiguous;
  if (judged.length === 0) return 'NONE';
  return judged.every((dimensions) => dimensions.includes(unitDimension)) ? 'FIT' : 'CONFLICT';
}

/** The words of a label text, lower-cased. */
export const fieldWords = (label: string): string[] => label.toLowerCase().match(FIELD_TOKEN) ?? [];

/**
 * Whether the label names a quantity that a unit of dimension `unitDimension` measures, judged field-wide (see {@link fieldVerdict}). The name
 * is kept: the independent review pinned `chainFitsDimension('load', 'VOLTAGE')` as the direct regression of the ambiguity rule.
 */
export const chainFitsDimension = (label: string, unitDimension: Dimension | null): boolean =>
  fieldVerdict(fieldWords(label), unitDimension) === 'FIT';

export type ValueShape = 'HEX' | 'INT' | 'UNIT_DECIMAL' | 'OTHER';
/** Value-naming nouns of a pipe CELL (F20 WP-5): what a neighbouring cell says the value is, and the shapes it accepts. */
const COUNT_NOUN = /^(?:count|counts|total|errors?|occurrences?|failures?|retries)$/i;
const ID_HEX_NOUN = /^(?:address|addr|offset|register|reg|code|mask|id)$/i;
const ID_INT_NOUN = /^(?:slot|bay|port|channel|rank|index)$/i;
/**
 * Whether a neighbouring cell accepts a value of this shape: `true` (it names the value and the shape suits it), `false` (it names the value
 * and the shape does not suit it: a hexadecimal under `Count`, a unit under `Slot`), or `null` (it names nothing: a sensor name, `Event`, a
 * note). A registered quantity accepts a decimal with a compatible unit only; a count noun a non-negative integer; an identifier-hex noun a
 * hexadecimal literal or an integer; an identifier-int noun an integer. No unit is accepted by any noun except a registered quantity.
 */
export function kindAccepts(
  cell: string,
  shape: ValueShape,
  unitDimension: Dimension | null,
): boolean | null {
  const words = fieldWords(cell);
  const last = words.at(-1);
  if (last === undefined) return null;
  if (labelDimensions(last) !== null)
    return shape === 'UNIT_DECIMAL' && fieldVerdict(words, unitDimension) === 'FIT';
  if (COUNT_NOUN.test(last)) return shape === 'INT';
  if (ID_HEX_NOUN.test(last)) return shape === 'HEX' || shape === 'INT';
  if (ID_INT_NOUN.test(last)) return shape === 'INT';
  return null;
}
