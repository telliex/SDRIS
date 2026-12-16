/**
 * Source structure classification (AI-01R-F13, WP2). Decides WHERE in an evidence item a quantity may be read from, before any
 * number is scanned.
 *
 * Every row is exactly one of:
 *  - `SEL_STRICT`  : the ipmitool `sel list` / `sel elist` row shape the Evidence parser recognises (`id | date | time | sensor |
 *                    event [| direction]`). Only the event and direction fields may supply quantities; the id, date, clock and
 *                    sensor fields are metadata.
 *  - `SEL_SUSPECT` : a pipe row that carries a SEL identity (a hex id followed by a SEL date) but does NOT have the strict shape
 *                    (leading empty fields, a damaged or masked clock, extra delimiters, an over-long line). Which field is the
 *                    event cannot be demonstrated, so the whole row is withheld from quantity grounding. It is never read as plain.
 *  - `PLAIN`       : everything else, including ordinary pipe-delimited readings (`| -24 V | Voltage | trace`).
 *
 * This is a read-only positional mirror of the Evidence grammar (the Evidence parser owns SEL parsing and is not changed or
 * imported); it recognises only enough to place field boundaries. The excerpt, its citation and its line numbers are untouched:
 * classification affects quantity provenance only.
 *
 * One deliberate, documented extension of the strict shape: an EMPTY clock field with every other field in place (`id | date | |
 * sensor | event`) is still positionally unambiguous (id and date are fixed, the clock is explicitly empty) and is kept as strict,
 * because earlier contract versions pinned that behaviour. The Evidence parser would not parse such a row. Dropping this extension
 * is a one-line change (`clock === ''`) and a conservative false negative.
 */
export type RowKind = 'SEL_STRICT' | 'SEL_SUSPECT' | 'PLAIN';

export interface QuantityRegion {
  readonly text: string;
  /** Offset of `text` inside the item text. */
  readonly start: number;
  /** A metadata region never supplies a quantity. */
  readonly role?: 'METADATA';
  readonly sharedSelUnit?: boolean;
}

export interface ClassifiedRow {
  readonly kind: RowKind;
  readonly regions: readonly QuantityRegion[];
  /**
   * AI-01R-F17: a PLAIN row that still has the front of a SEL row (a hexadecimal id as the first field and a strict clock in the next
   * two fields) but not enough structure to be SEL_SUSPECT. Its fields cannot be told apart from SEL metadata, so only a value ALONE
   * in its own pipe cell may supply a reading, a threshold or a reference; a number embedded in a field supplies none of them.
   */
  readonly alignedOnly?: boolean;
  /**
   * R1. Only on an `alignedOnly` row: the field after the id is FREE TEXT (a name such as `Fan-1-A`), not a date, a clock, a placeholder or
   * empty. The clock then stands behind a name column, so the row is an ordinary table that happens to start with a hexadecimal id; with a
   * clock, a date, a placeholder or nothing in that slot the row is the front of a SEL row that lost a column and its fields stay unresolved.
   */
  readonly namedSecondField?: boolean;
}

export interface SourceRow {
  /** Row text with the `L<n>:` marker removed. */
  readonly text: string;
  /** Offset of `text` inside the item text. */
  readonly start: number;
}

/** CRLF, CR, LF and the Unicode line and paragraph separators end a row; so does an `L<n>:` marker (one quoted line each). */
const ROW_BREAK = /(?:\r\n|[\r\n\u2028\u2029])+|\s+(?=L\d{1,9}:\s)/g;
const ROW_MARKER = /^\s*L\d{1,9}:\s*/;

/** Split an item text into rows with offsets that point into the original item text. */
export function splitRows(text: string): SourceRow[] {
  const rows: SourceRow[] = [];
  const add = (start: number, end: number) => {
    const raw = text.slice(start, end);
    const marker = ROW_MARKER.exec(raw)?.[0].length ?? 0;
    rows.push({ text: raw.slice(marker), start: start + marker });
  };
  let from = 0;
  for (const m of text.matchAll(ROW_BREAK)) {
    add(from, m.index);
    from = m.index + m[0].length;
  }
  add(from, text.length);
  return rows;
}

const SEL_ID = /^[0-9a-f]{1,8}$/i;
/** A record id written with hexadecimal digits only, of any width (an over-wide id is damaged, not ordinary text). */
const HEX_ID_ANY_WIDTH = /^[0-9a-f]{1,32}$/i;
/**
 * A record id that is not valid hexadecimal but is shaped like one (`?A`, `ZZ`, `*`) or is over-width (`7AAAAAAAA`): one cue among
 * several, never evidence of an ordinary table by itself.
 */
const SEL_ID_LIKE = /^[0-9A-Za-z?*_-]{1,32}$/;
/** A `#0x2C` sensor number: the one syntax of a SEL sensor field that an ordinary table does not carry. */
const SEL_SENSOR_NUMBER = /#0x[0-9a-f]{1,4}\b/i;
/**
 * A date written structurally (two or three short components of digits or placeholders joined by one of `-`, `/`, `.`), so a damaged date
 * (`2026-XX-13`, `XX/XX/2026`, `2026-1-13`, `2026-13`) still reads as the date field. At least two components must be numeric or
 * placeholder runs, so a word-shaped label (`Fan-1-A`) does not.
 */
function dateLike(field: string): boolean {
  if (SEL_DATE.test(field)) return true;
  const m = /^([0-9A-Za-z?*_]{1,4})([-/.])([0-9A-Za-z?*_]{1,4})(?:\2([0-9A-Za-z?*_]{1,4}))?$/.exec(
    field,
  );
  if (m === null) return false;
  const component = (part: string) => /^[0-9?*_]+$/.test(part) || /^(.)\1+$/i.test(part);
  return [m[1], m[3], m[4]].filter((part) => part !== undefined && component(part)).length >= 2;
}
const SEL_DATE =
  /^(?:\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2}|Pre-Init|Pre-init Timestamp|\d{4}\/\d{2}\/\d{2})/i;
const SEL_CLOCK = /^(?:\d{2}:\d{2}:\d{2}|Pre-Init)/i;
/**
 * A word in the Date slot that says the date is lost (F17). A damaged SEL row is no ordinary table because its Date column holds `unavailable`
 * or `N/A` instead of a date; free text (`Fan-1-A`, `Memory error count 45`) is not a placeholder and stays an ordinary field.
 */
const DATE_PLACEHOLDER =
  /^(?:unknown|unavailable|n\/a|na|none|null|nil|undefined|missing|invalid|tbd|pre-init|-{1,3}|\?+|\*+)$/i;
/** The clock the Evidence parser reads (`HH:MM:SS`), with no placeholder or prefix form. */
const STRICT_CLOCK = /^\d{2}:\d{2}:\d{2}$/;
/**
 * A clock-shaped FIELD, structurally: up to three colon-separated components, each a short (0 to 4 character) run of digits, `?`,
 * `*`, `_`, `-` or letters (so `XX::00`, `XX:16:00`, `07:XXX`, `HH:MM`, `07:??:00` and `::00` are one shape). A sensor label does
 * not read this way (`PS1 voltage 48 V #0x2C`, `Temperature`, `PS1:Status`).
 */
const CLOCK_FIELD = /^(?:[A-Za-z0-9?*_-]{0,4}\s*:+\s*){1,3}[A-Za-z0-9?*_-]{0,4}$/;
/** The earlier prefix form is kept as well, so no previously quarantined sensor field becomes usable. */
const CLOCK_PREFIX = /^(?:[A-Za-z0-9?*_-]{1,4}\s*:\s*[A-Za-z0-9?*_-]|Pre-Init)/i;
/**
 * A clock written WITHOUT colons (`XX-16-00`, `7.16.00`, `07h16`): three short components joined by one separator of which at least
 * two are numeric or placeholder runs (`XX`, `??`, `00`), or an hour-letter form. A word-shaped label such as `Fan-1-A` does not
 * read this way. Used to refuse a sensor or event field that is really a shifted clock.
 */
const HOUR_LETTER_CLOCK = /^\d{1,2}\s*[hH]\s*\d{0,2}(?:\s*[mM]\s*\d{0,2}\s*[sS]?)?$/;
function nonColonClock(field: string): boolean {
  if (HOUR_LETTER_CLOCK.test(field)) return true;
  const m = /^([0-9A-Za-z?*_]{1,4})([-.\s])([0-9A-Za-z?*_]{1,4})\2([0-9A-Za-z?*_]{1,4})$/.exec(
    field,
  );
  if (m === null) return false;
  const placeholder = (part: string) => /^[0-9?*_]+$/.test(part) || /^(.)\1+$/i.test(part);
  return [m[1], m[3], m[4]].filter((part) => placeholder(part as string)).length >= 2;
}
const SHARED_SEL_UNIT =
  /\breading\s+[+-]?\d+(?:\.\d+)?\s*(?:[<>]=?|=)\s*threshold\s+[+-]?\d+(?:\.\d+)?\s+[A-Za-z%][A-Za-z%/ ]{0,30}$/i;
/** The Evidence parser rejects a line longer than this. */
const SEL_MAX_LINE = 1000;
/** The direction values `ipmitool` prints. Anything else in that slot means the field alignment is not established. */
const SEL_DIRECTION = /^(?:de)?asserted$/i;

const normal = (cell: string): string => cell.normalize('NFKC').trim();
const clockLike = (field: string): boolean =>
  CLOCK_FIELD.test(field) || CLOCK_PREFIX.test(field) || nonColonClock(field);

export function classifyRow(row: string, start: number): ClassifiedRow {
  if (!/[|\uFF5C]/.test(row)) return { kind: 'PLAIN', regions: [{ text: row, start }] };
  let cellStart = start;
  const cells = row.split(/[|\uFF5C]/).map((text) => {
    const cell = { text, start: cellStart };
    cellStart += text.length + 1;
    return cell;
  });
  // A SEL identity needs several structural indicators together: an id-shaped first field, a SEL date as the next field, and, when
  // the id is not valid hexadecimal, at least five fields with a clock-shaped (or empty) field after the date. Without them the row
  // is ordinary pipe-delimited text (`Name | 2026-12-13 | Voltage: 24 V`).
  const idIndex = cells.findIndex((cell) => cell.text.trim() !== '');
  const dateIndex = cells.findIndex((cell, index) => index > idIndex && cell.text.trim() !== '');
  const idText = normal(cells[idIndex]?.text ?? '');
  const afterDate = normal(cells[dateIndex + 1]?.text ?? '');
  const dateText = normal(cells[dateIndex]?.text ?? '');
  const earlierRule =
    SEL_DATE.test(dateText) &&
    (SEL_ID.test(idText) ||
      (SEL_ID_LIKE.test(idText) &&
        cells.length >= 5 &&
        dateIndex + 1 < cells.length &&
        (afterDate === '' || SEL_CLOCK.test(afterDate) || clockLike(afterDate))));
  // Multi-cue structural assessment (F15), independent of the single id-and-date conjunction. A damaged record id OR a damaged date
  // no longer lets a recognisable SEL row fall back to PLAIN. The cues are independent structural properties of the row:
  //   id-shaped first field, date-shaped second field, a clock-shaped or empty field after the date, five or more fields,
  //   an Asserted/Deasserted field, a `#0x` sensor number.
  // Strong cues are the ones an ordinary table rarely has: a hexadecimal id of 1-8 characters, an exact SEL date, the direction word
  // and the `#0x` sensor number. The row is SEL_SUSPECT with 4 or more cues of which 1 is strong, or 3 cues of which 2 are strong.
  // A date or a pipe alone is never enough. Misclassifying toward SUSPECT only withholds a reading; toward PLAIN it would ground one.
  // The field directly after the id must be empty (a lost date) or date-shaped: a row whose second field is ordinary text is not a SEL
  // row however many other cues it happens to carry (the F6 decision: no date, no SEL identity).
  const dateField = idIndex >= 0 ? normal(cells[idIndex + 1]?.text ?? '') : '';
  const afterField = idIndex >= 0 ? normal(cells[idIndex + 2]?.text ?? '') : '';
  const after = cells.slice(Math.max(idIndex, 0) + 2);
  const cues = {
    id: idIndex >= 0 && SEL_ID_LIKE.test(idText),
    date:
      idIndex >= 0 &&
      idIndex + 1 < cells.length &&
      (dateField === '' || dateLike(dateField) || DATE_PLACEHOLDER.test(dateField)),
    clock:
      idIndex + 2 < cells.length &&
      (afterField === '' || SEL_CLOCK.test(afterField) || clockLike(afterField)),
    columns: cells.length >= 5,
    direction: after.some((cell) => SEL_DIRECTION.test(normal(cell.text))),
    sensor: after.some((cell) => SEL_SENSOR_NUMBER.test(normal(cell.text))),
  };
  const count = Object.values(cues).filter(Boolean).length;
  // F17: a hexadecimal id of any width counts as the strong id cue (an over-wide id is a damaged SEL id, not an ordinary word), and so does a
  // lost Date together with a lost clock (`id | unavailable | | ...`): two explicit loss markers, not free text.
  const lostDateAndClock =
    idIndex >= 0 &&
    cells.length >= 5 &&
    (dateField === '' || DATE_PLACEHOLDER.test(dateField)) &&
    afterField === '';
  // F18 WP-E: a date-shaped field that holds placeholder characters (`2026-XX-13`, `??/??/2026`) is a damaged SEL date whatever the record
  // id looks like. An ordinary date written without padding (`2026-1-13`) holds no placeholder and is not damaged.
  const damagedDate =
    idIndex >= 0 &&
    dateLike(dateField) &&
    !SEL_DATE.test(dateField) &&
    /[X?*_]{2}/i.test(dateField);
  const strong = [
    idIndex >= 0 && HEX_ID_ANY_WIDTH.test(idText),
    SEL_DATE.test(dateField),
    cues.direction,
    cues.sensor,
    lostDateAndClock,
    damagedDate,
  ].filter(Boolean).length;
  // Date-independent route (F16). The Date column is ONE cue, never a precondition: a row that lost its date, carries `Unknown`, or
  // has an over-wide record id still carries the other SEL cues. The second field may then be empty, date-shaped, `Unknown` or
  // already the clock (the date column is missing). Two SEL-SPECIFIC cues are required (a clock-shaped field within the next three
  // fields, an Asserted/Deasserted field, a `#0x` sensor number) together with an id-shaped first field, so an ordinary table
  // (`1 | 07:16:00 | Voltage | 12 V`) is not a SEL row. Only SEL_SUSPECT can come out of this route: it never grounds a quantity.
  const nearby = cells.slice(idIndex + 1, idIndex + 4).map((cell) => normal(cell.text));
  const clockNearby = idIndex >= 0 && nearby.some((field) => field !== '' && clockLike(field));
  const dateSlot =
    dateField === '' ||
    dateLike(dateField) ||
    DATE_PLACEHOLDER.test(dateField) ||
    (dateField !== '' && clockLike(dateField));
  // A placeholder in the date slot (`Unknown`, `Pre-Init`, or an empty field) of a row with four or more fields is the shape of a SEL row
  // that lost its date: it counts as one SEL-specific cue, never as a SEL identity by itself.
  const placeholderDate =
    idIndex >= 0 && cells.length >= 4 && (dateField === '' || DATE_PLACEHOLDER.test(dateField));
  // The sensor number and the direction are looked for in EVERY field after the id: a row that lost its date and clock has them earlier.
  const fieldsAfterId = cells.slice(idIndex + 1).map((cell) => normal(cell.text));
  const sensorAny = idIndex >= 0 && fieldsAfterId.some((field) => SEL_SENSOR_NUMBER.test(field));
  const directionAny = idIndex >= 0 && fieldsAfterId.some((field) => SEL_DIRECTION.test(field));
  const specific = [clockNearby, directionAny, sensorAny, placeholderDate].filter(Boolean).length;
  // An id-shaped first field together with BOTH SEL-only syntaxes (a `#0x` sensor number and an Asserted/Deasserted field) identifies a
  // SEL row even when the second field is neither a date nor a clock (a row that lost both).
  const selOnly = idIndex >= 0 && sensorAny && directionAny;
  const dateless = cues.id && cells.length >= 4 && specific >= 2 && (dateSlot || selOnly);
  const selIdentity =
    earlierRule ||
    dateless ||
    (cues.id && cues.date && ((count >= 4 && strong >= 1) || (count >= 3 && strong >= 2)));
  if (!selIdentity) {
    // The front of a SEL row without the rest of its structure (a lost Date column, a lost sensor number, no direction): withhold nothing
    // that is a value alone in its own cell, but let no embedded field impersonate a measurement.
    const alignedOnly =
      idIndex >= 0 &&
      SEL_ID.test(idText) &&
      cells.length - idIndex >= 4 &&
      [dateField, afterField].some((field) => STRICT_CLOCK.test(field));
    return {
      kind: 'PLAIN',
      regions: [{ text: row, start }],
      ...(alignedOnly
        ? {
            alignedOnly,
            namedSecondField:
              dateField !== '' &&
              !clockLike(dateField) &&
              !dateLike(dateField) &&
              !/#\s*0x/i.test(dateField) &&
              !DATE_PLACEHOLDER.test(dateField),
          }
        : {}),
    };
  }
  const metadata: QuantityRegion = { text: row, start, role: 'METADATA' };
  const suspect: ClassifiedRow = { kind: 'SEL_SUSPECT', regions: [metadata] };
  // Strict shape (what the Evidence parser reads): the id is the FIRST field and the date the second, at most six fields (an extra
  // delimiter means the event may have been split), ASCII delimiters only, and a line the Evidence parser would read. The clock
  // must be PRESENT and valid: the Evidence parser does not parse a row with an empty clock, so no field role can be established
  // for it (S-1A) and the whole row is withheld.
  if (
    !SEL_ID.test(idText) ||
    idIndex !== 0 ||
    dateIndex !== 1 ||
    cells.length < 5 ||
    cells.length > 6
  )
    return suspect;
  if (/\uFF5C/.test(row) || row.length > SEL_MAX_LINE) return suspect;
  // The date must be a real SEL date: a structurally date-like but damaged field (`2026-XX-13`) is not positively established.
  if (!SEL_DATE.test(dateText)) return suspect;
  const [, , clock, sensor, event, direction] = cells;
  const clockText = normal(clock?.text ?? '');
  if (clockText === '' || !SEL_CLOCK.test(clockText)) return suspect;
  const sensorText = normal(sensor?.text ?? '');
  // A clock-like sensor field means the clock column has shifted: the fields after it cannot be told apart.
  if (sensorText === '' || clockLike(sensorText) || normal(event?.text ?? '') === '')
    return suspect;
  if (!event || !sensor) return suspect;
  // Direction alignment must be positive: empty, or one of the values the tool prints. Any other content (numbers, words,
  // an extra value) means the field boundary is not established.
  const directionText = normal(direction?.text ?? '');
  if (directionText !== '' && !SEL_DIRECTION.test(directionText)) return suspect;
  // Only the EVENT field may supply a reading or a threshold. Record id, date, clock, sensor and direction are metadata.
  return {
    kind: 'SEL_STRICT',
    regions: [
      { ...metadata, text: row.slice(0, event.start - start) },
      { ...event, sharedSelUnit: SHARED_SEL_UNIT.test(normal(event.text)) },
    ],
  };
}
