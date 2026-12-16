/**
 * Typed source facts (AI-01R-F21-C1). ONE authoritative admission gate between the lexer and the source quantity index.
 *
 * Every numeric candidate the lexer finds in a source item becomes a {@link SourceFact} that records where it stands (item, line, row, span),
 * what it says (value, unit, dimension, role), where it was read (field kind and the role families its neighbouring cells name), the lexer's
 * factual status, the integrity of its row and an admission decision with a reason. Only an `ADMITTED` fact may ground a generated claim.
 * A candidate that is not admitted keeps its record and its reason, never enters the index, and no other parsing route can promote it.
 *
 * What the layer adds to the F20 lexer (everything else is the lexer's own decision, reused unchanged):
 *  - the retraction window crosses ROW boundaries of the SAME item (at most {@link FACT_WINDOW_ROWS} following rows, ended by a row that holds a
 *    numeral or a pipe cell, never across items);
 *  - a value alone in a pipe cell needs a UNIQUE role family among its naming neighbours (`Address | 48 | Count` names two);
 *  - a row that only has the front of a SEL row (`alignedOnly`) grounds a value only when it is a unit-bearing decimal alone in its cell next
 *    to a cell that names a compatible quantity: its Event field cannot be established, so ids, counts and hexadecimal values are quarantined;
 *  - integrity metadata (row cut, text cut, omitted tail rows, window rows) is recorded for audit. `tailOmitted` is evidence only.
 * Expression ownership (a numeral that belongs to an unsupported expression is never an independent quantity) is decided in the lexer BEFORE
 * any token is masked; this layer records those spans as unsupported expressions and never re-reads them.
 */
import type { ManifestItem } from './input-manifest';
import {
  dimensionOfUnit,
  scanMeasurements,
  valueForms,
  type Dimension,
  type QuantityRole,
} from './measurements';
import { admitsReading, aloneInCell } from './reading-admission';
import { fieldWords, kindAccepts, labelDimensions, type ValueShape } from './labels';
import { classifyRow, splitRows } from './source-structure';

export type FactAdmission = 'ADMITTED' | 'INELIGIBLE' | 'UNDETERMINED' | 'WITHHELD' | 'QUARANTINED';
export type FieldKind = 'PROSE' | 'CELL' | 'EVENT' | 'ALIGNED';

/** The maximum number of following rows of the same item that may carry a retraction or correction for a reading. */
export const FACT_WINDOW_ROWS = 3;

export interface SourceFact {
  readonly id: string;
  /** The opaque citation key of the evidence item: facts never cross items. */
  readonly itemKey: string;
  /** The `L<n>` line number quoted for the row, when the row carries one. */
  readonly line: number | null;
  readonly row: number;
  /** The span inside the ITEM text (sign and written unit included). */
  readonly span: readonly [start: number, end: number];
  readonly value: string;
  readonly unit: string;
  readonly dimension: Dimension | null;
  readonly role: QuantityRole;
  readonly fieldKind: FieldKind;
  /** The role families (QUANTITY, COUNT, ID_HEX, ID_INT) that the neighbouring pipe cells name. */
  readonly fieldFamilies: readonly string[];
  /** The lexer's own factual status: `ELIGIBLE`, or `INELIGIBLE:<reason>` / `UNDETERMINED:<reason>`. */
  readonly lexerStatus: string;
  readonly integrity: {
    /** The candidate lies in the incomplete last clause of a row that ends in a cut marker. */
    readonly rowCut: boolean;
    /** The item text was cut locally by the manifest builder. */
    readonly textCut: boolean;
    /** Lines of the item's range are not quoted in the excerpt (derivable only from the line range). Evidence only. */
    readonly tailOmitted: boolean;
    /** Following rows of the same item that were read for a retraction of this candidate. */
    readonly windowRows: number;
  };
  readonly admission: FactAdmission;
  readonly reason: string;
}

/** A numeric span the lexer owns as one unsupported expression or lexeme: its operands are never facts. */
export interface UnsupportedSpan {
  readonly itemKey: string;
  readonly line: number | null;
  readonly row: number;
  readonly span: readonly [start: number, end: number];
  readonly kind: string;
}

export interface ItemFacts {
  readonly facts: readonly SourceFact[];
  readonly unsupported: readonly UnsupportedSpan[];
}

/** What the grounding index stores for an admitted fact. */
export interface AdmittedQuantity {
  readonly value: string;
  readonly span: readonly [start: number, end: number];
  readonly unit: string;
  readonly dimension: Dimension | null;
  readonly role: QuantityRole;
}

// ---- role families of pipe cells -----------------------------------------------------------------------------------------------
const COUNT_NOUN = /^(?:count|counts|total|errors?|occurrences?|failures?|retries)$/i;
const ID_HEX_NOUN = /^(?:address|addr|offset|register|reg|code|mask|id)$/i;
const ID_INT_NOUN = /^(?:slot|bay|port|channel|rank|index)$/i;
/** The role family a cell names by its last word, or null when it names none (a sensor name, `Event`, a note). */
function familyOfCell(cell: string): string | null {
  const last = fieldWords(cell).at(-1);
  if (last === undefined) return null;
  if (labelDimensions(last) !== null) return 'QUANTITY';
  if (COUNT_NOUN.test(last)) return 'COUNT';
  if (ID_HEX_NOUN.test(last)) return 'ID_HEX';
  if (ID_INT_NOUN.test(last)) return 'ID_INT';
  return null;
}
/** Only the PREVIOUS and the NEXT cell are consulted: a label is never borrowed across another cell. */
function neighbourCells(text: string, span: readonly [number, number]): string[] {
  const head = text.slice(0, span[0]).normalize('NFKC').split('|');
  const tail = text.slice(span[1]).normalize('NFKC').split('|');
  return [head.at(-2) ?? '', tail[1] ?? ''];
}
/** Whether at least one neighbour names the value and none rejects its kind (see `kindAccepts`). */
function kindsAgree(
  text: string,
  span: readonly [number, number],
  shape: ValueShape,
  unit: string,
): boolean {
  const verdicts = neighbourCells(text, span).map((cell) =>
    kindAccepts(cell, shape, dimensionOfUnit(unit)),
  );
  return verdicts.some((v) => v !== null) && !verdicts.some((v) => v === false);
}
const valueShape = (value: string, unit: string): ValueShape =>
  /^0x/i.test(value) ? 'HEX' : unit !== '' ? 'UNIT_DECIMAL' : /^\d+$/.test(value) ? 'INT' : 'OTHER';

// ---- integrity ------------------------------------------------------------------------------------------------------------------
/**
 * A region that ends in an ellipsis may have been CUT (the Evidence excerpt builder cuts a line at 300 characters; the manifest cuts an item
 * at 600): an authored `24...` cannot be told from a cut. What lies in its LAST clause is incomplete. Returns the offset of that clause, or
 * `Infinity` when the region does not end in a cut marker. A heuristic, not proof of upstream truncation provenance.
 */
const CUT_MARKER = new RegExp(`${String.fromCodePoint(0x2026)}\\s*$`);
const CLAUSE_END = /[.;,!?|](?=\s|$)|\b(?:and|but|whereas|while)\b/gi;
function incompleteTerminalClause(regionText: string): number {
  if (!CUT_MARKER.test(regionText)) return Number.POSITIVE_INFINITY;
  let start = 0;
  for (const m of regionText.matchAll(CLAUSE_END)) start = m.index + m[0].length;
  return start;
}

/** A row that ends in a sign (supported or not) hands it to the next row's first number. */
const SIGN_THEN_OPENER = /[+\-−\p{Pd}±∓][\s([{]*$/u;

/**
 * The following rows of the SAME item that may carry a retraction for a reading of `rows[index]`: at most {@link FACT_WINDOW_ROWS} rows with
 * letters, ended (not included) by a row that holds a numeral (a new measurement) or a pipe cell. They are appended as further sentences; the
 * lexer's own sentence rules decide whether and to which candidate they apply, so no unrestricted multi-row search exists.
 */
function followingRows(rows: readonly { readonly text: string }[], index: number, own: string) {
  let tail = '';
  let used = 0;
  let previous = own;
  for (let j = index + 1; j < rows.length && used < FACT_WINDOW_ROWS; j += 1) {
    const text = (rows[j] as { text: string }).text;
    if (!/[A-Za-z]/.test(text)) continue;
    if (/\d/.test(text) || /[|｜]/.test(text)) break;
    tail += (/[.!?;]\s*$/.test(previous) ? ' ' : '. ') + text;
    previous = text;
    used += 1;
  }
  return { tail, used };
}

/** Every fact and unsupported span of one source item. Items that are not source observations carry none. */
export function factsOfItem(item: ManifestItem): ItemFacts {
  if (item.evidenceClass !== 'SOURCE_OBSERVATION') return { facts: [], unsupported: [] };
  const facts: SourceFact[] = [];
  const unsupported: UnsupportedSpan[] = [];
  const rows = splitRows(item.text);
  const lineOf = (start: number): number | null => {
    const m = /L(\d{1,9}):\s*$/.exec(item.text.slice(Math.max(0, start - 16), start));
    return m === null ? null : Number(m[1]);
  };
  const lastLine = lineOf(rows.at(-1)?.start ?? 0);
  const tailOmitted = item.lines !== null && lastLine !== null && item.lines[1] > lastLine;
  // Layer 2 of the identifier veto: quantities of this item that an identifier declaration claims (their value and unit).
  const declared: { readonly forms: readonly string[]; readonly unit: string }[] = [];
  let signPending = false;
  rows.forEach((row, rowIndex) => {
    const body = row.text;
    if (!/[A-Za-z]/.test(body.normalize('NFKC'))) return;
    const continuesSign = signPending;
    signPending = SIGN_THEN_OPENER.test(body);
    const classified = classifyRow(body, row.start);
    // A declaration that opens the NEXT row of this item refers to the quantity that ends this row (never across items).
    const nextText = rows.slice(rowIndex + 1).find((r) => /[A-Za-z]/.test(r.text))?.text;
    for (const region of classified.regions) {
      if (region.role === 'METADATA') continue;
      const piped = /[|｜]/.test(region.text);
      const whole = classified.kind === 'PLAIN' && region.start === row.start;
      const { tail, used } = whole ? followingRows(rows, rowIndex, body) : { tail: '', used: 0 };
      const scanned =
        region.text + (tail !== '' && !/[.!?;]\s*$/.test(region.text) ? '.' : '') + tail;
      const terminalStart = incompleteTerminalClause(region.text);
      const scan = scanMeasurements(scanned, {
        continuesSign,
        ...(whole && tail === '' && nextText !== undefined ? { nextText } : {}),
      });
      for (const candidate of scan.candidates)
        if (candidate.disposition === 'UNSUPPORTED' && candidate.span[0] < region.text.length)
          unsupported.push({
            itemKey: item.key,
            line: lineOf(row.start),
            row: rowIndex,
            span: [region.start + candidate.span[0], region.start + candidate.span[1]],
            kind: candidate.kind,
          });
      const sharedUnit = region.sharedSelUnit
        ? scan.measurements.find((quantity) => quantity.role === 'THRESHOLD')?.unit
        : undefined;
      const fieldKind: FieldKind =
        classified.kind === 'SEL_STRICT'
          ? 'EVENT'
          : classified.alignedOnly === true
            ? 'ALIGNED'
            : piped
              ? 'CELL'
              : 'PROSE';
      for (const quantity of scan.measurements) {
        if (quantity.span[0] >= region.text.length) continue;
        const state = quantity.eligibility.state;
        const lexerStatus =
          state === 'ELIGIBLE'
            ? 'ELIGIBLE'
            : `${state}:${(quantity.eligibility as { reason: string }).reason}`;
        const families = neighbourCells(region.text, quantity.span)
          .map(familyOfCell)
          .filter((f): f is string => f !== null);
        const base = {
          id: `${item.key}:${region.start + quantity.span[0]}`,
          itemKey: item.key,
          line: lineOf(row.start),
          row: rowIndex,
          span: [region.start + quantity.span[0], region.start + quantity.span[1]] as const,
          value: quantity.value,
          unit: quantity.unit,
          dimension: quantity.dimension,
          role: quantity.role,
          fieldKind,
          fieldFamilies: families,
          lexerStatus,
          integrity: {
            rowCut: quantity.span[0] >= terminalStart,
            textCut: item.textCut,
            tailOmitted,
            windowRows: used,
          },
        };
        const record = (
          admission: FactAdmission,
          reason: string,
          extra: Partial<SourceFact> = {},
        ) => facts.push({ ...base, ...extra, admission, reason });
        if (state === 'INELIGIBLE')
          declared.push({ forms: valueForms(quantity.value), unit: quantity.unit });
        // 1. Only an ELIGIBLE lexer status can ever be admitted. Nothing below can promote an INELIGIBLE or UNDETERMINED candidate.
        if (quantity.role === 'METADATA') {
          record('INELIGIBLE', 'METADATA');
          continue;
        }
        if (state !== 'ELIGIBLE') {
          record(
            state === 'INELIGIBLE' ? 'INELIGIBLE' : 'UNDETERMINED',
            (quantity.eligibility as { reason: string }).reason,
          );
          continue;
        }
        // 2. The last clause of a row that ends in a cut marker grounds nothing.
        if (base.integrity.rowCut) {
          record('WITHHELD', 'ROW_CUT');
          continue;
        }
        // 3. Role admission (R1): an UNKNOWN-role candidate becomes a READING only through a positive admission shape.
        const unit =
          quantity.role === 'READING' && quantity.unit === '' ? (sharedUnit ?? '') : quantity.unit;
        const dimension =
          unit === quantity.unit ? quantity.dimension : (dimensionOfUnit(unit) ?? quantity.hint);
        const role =
          quantity.role === 'UNKNOWN' &&
          admitsReading({ text: region.text, span: quantity.span, unit })
            ? 'READING'
            : quantity.role;
        const refined = { role, unit, dimension };
        // 4. Field-role provenance: a value alone in a pipe cell needs a UNIQUE role family among the cells that name it.
        const alone = aloneInCell(region.text, quantity.span);
        const shape = valueShape(quantity.value, quantity.unit);
        if (alone && piped && new Set(families).size > 1) {
          record('QUARANTINED', 'ROLE_FAMILY_AMBIGUOUS', refined);
          continue;
        }
        if (classified.alignedOnly === true) {
          // The Event field of a row that has only the front of a SEL row cannot be established.
          if (!alone || shape !== 'UNIT_DECIMAL') {
            record('QUARANTINED', 'EVENT_FIELD_UNRESOLVED', refined);
            continue;
          }
          if (!kindsAgree(region.text, quantity.span, shape, quantity.unit)) {
            record('QUARANTINED', 'FIELD_ROLE_UNPROVEN', refined);
            continue;
          }
        } else if (
          /^0x/i.test(quantity.value) &&
          alone &&
          piped &&
          !kindsAgree(region.text, quantity.span, shape, quantity.unit)
        ) {
          record('QUARANTINED', 'FIELD_ROLE_UNPROVEN', refined);
          continue;
        }
        record(
          'ADMITTED',
          role !== quantity.role ? 'READING_SHAPE_ADMITTED' : 'QUALIFIED',
          refined,
        );
      }
    }
  });
  // Layer 2 of the identifier veto: a reading whose value and unit the SAME item also presents as an identifier cannot be told apart from
  // it. Only that candidate is withheld; other values and other items are untouched.
  const vetted = facts.map((fact) =>
    fact.admission === 'ADMITTED' &&
    fact.role === 'READING' &&
    declared.some(
      (d) => d.unit === fact.unit && valueForms(fact.value).some((form) => d.forms.includes(form)),
    )
      ? { ...fact, admission: 'INELIGIBLE' as const, reason: 'IDENTIFIER_DECLARED' }
      : fact,
  );
  return { facts: vetted, unsupported };
}

/** The ONLY quantities of an item that may ground a generated claim. */
export function admittedQuantities(item: ManifestItem): AdmittedQuantity[] {
  return factsOfItem(item)
    .facts.filter((fact) => fact.admission === 'ADMITTED')
    .map((fact) => ({
      value: fact.value,
      span: fact.span,
      unit: fact.unit,
      dimension: fact.dimension,
      role: fact.role,
    }));
}
