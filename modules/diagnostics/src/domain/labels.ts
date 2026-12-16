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
 * The LABEL CHAIN of a label text: the trailing run of registered words (an unregistered word, a component name, ends it). Every
 * non-ambiguous word must measure the dimension; an ambiguous word (`load`, `rail`, `usage`) is judged against its own dimensions and only
 * when it is alone in the chain. An empty chain names no quantity (F19 WP-A).
 */
export function chainFitsDimension(label: string, unitDimension: Dimension | null): boolean {
  if (unitDimension === null) return false;
  const tokens = label.toLowerCase().match(/[a-z][a-z0-9_-]*/g) ?? [];
  const chain: string[] = [];
  for (let i = tokens.length - 1; i >= 0 && labelDimensions(tokens[i] as string) !== null; i -= 1)
    chain.unshift(tokens[i] as string);
  if (chain.length === 0) return false;
  const decisive = chain.filter((word) => !isAmbiguousLabelWord(word));
  return (decisive.length > 0 ? decisive : chain).every((word) =>
    labelFitsDimension(word, unitDimension),
  );
}

/**
 * Words of a CELL that name what the neighbouring value is, beyond a registered quantity: a count noun, or an identifier-value noun. A
 * sensor name (`PS1`), `Sensor`, `Event` (a SEL column) and `Note` are not value-naming (F19 WP-E).
 */
const VALUE_NOUN =
  /^(?:count|counts|total|errors?|occurrences?|failures?|retries|slot|bay|port|channel|rank|id|address|addr|offset|register|reg|code|mask|index)$/i;
export function namesAValue(cell: string): boolean {
  const word = /([A-Za-z][A-Za-z0-9_-]*)\s*[:=]?\s*$/.exec(cell.trim())?.[1];
  return word !== undefined && (labelDimensions(word) !== null || VALUE_NOUN.test(word));
}
