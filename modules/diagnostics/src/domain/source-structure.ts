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
const SEL_DATE =
  /^(?:\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2}|Pre-Init|Pre-init Timestamp|\d{4}\/\d{2}\/\d{2})/i;
const SEL_CLOCK = /^(?:\d{2}:\d{2}:\d{2}|Pre-Init)/i;
/**
 * A clock-shaped FIELD, structurally: up to three colon-separated components, each a short (0 to 4 character) run of digits, `?`,
 * `*`, `_`, `-` or letters (so `XX::00`, `XX:16:00`, `07:XXX`, `HH:MM`, `07:??:00` and `::00` are one shape). A sensor label does
 * not read this way (`PS1 voltage 48 V #0x2C`, `Temperature`, `PS1:Status`).
 */
const CLOCK_FIELD = /^(?:[A-Za-z0-9?*_-]{0,4}\s*:+\s*){1,3}[A-Za-z0-9?*_-]{0,4}$/;
/** The earlier prefix form is kept as well, so no previously quarantined sensor field becomes usable. */
const CLOCK_PREFIX = /^(?:[A-Za-z0-9?*_-]{1,4}\s*:\s*[A-Za-z0-9?*_-]|Pre-Init)/i;
const SHARED_SEL_UNIT =
  /\breading\s+[+-]?\d+(?:\.\d+)?\s*(?:[<>]=?|=)\s*threshold\s+[+-]?\d+(?:\.\d+)?\s+[A-Za-z%][A-Za-z%/ ]{0,30}$/i;
/** The Evidence parser rejects a line longer than this. */
const SEL_MAX_LINE = 1000;

const normal = (cell: string): string => cell.normalize('NFKC').trim();
const clockLike = (field: string): boolean => CLOCK_FIELD.test(field) || CLOCK_PREFIX.test(field);

export function classifyRow(row: string, start: number): ClassifiedRow {
  if (!/[|｜]/.test(row)) return { kind: 'PLAIN', regions: [{ text: row, start }] };
  let cellStart = start;
  const cells = row.split(/[|｜]/).map((text) => {
    const cell = { text, start: cellStart };
    cellStart += text.length + 1;
    return cell;
  });
  // A SEL identity: a hex id whose next non-empty field is a SEL date. Without it the row is ordinary pipe-delimited text.
  const idIndex = cells.findIndex((cell) => cell.text.trim() !== '');
  const dateIndex = cells.findIndex((cell, index) => index > idIndex && cell.text.trim() !== '');
  const selIdentity =
    SEL_ID.test(normal(cells[idIndex]?.text ?? '')) &&
    SEL_DATE.test(normal(cells[dateIndex]?.text ?? ''));
  if (!selIdentity) return { kind: 'PLAIN', regions: [{ text: row, start }] };
  const metadata: QuantityRegion = { text: row, start, role: 'METADATA' };
  const suspect: ClassifiedRow = { kind: 'SEL_SUSPECT', regions: [metadata] };
  // Strict shape: the id is the FIRST field and the date the second (Evidence reads `fields[0]`, `fields[1]`), at most six fields
  // (an extra delimiter means the event may have been split), ASCII delimiters only, and a line the Evidence parser would read.
  if (idIndex !== 0 || dateIndex !== 1 || cells.length < 5 || cells.length > 6) return suspect;
  if (/｜/.test(row) || row.length > SEL_MAX_LINE) return suspect;
  const [, , clock, sensor, event, direction] = cells;
  const clockText = normal(clock?.text ?? '');
  if (clockText !== '' && !SEL_CLOCK.test(clockText)) return suspect;
  const sensorText = normal(sensor?.text ?? '');
  // A clock-like sensor field means the clock column has shifted: the fields after it cannot be told apart.
  if (sensorText === '' || clockLike(sensorText) || normal(event?.text ?? '') === '')
    return suspect;
  if (!event || !sensor) return suspect;
  return {
    kind: 'SEL_STRICT',
    regions: [
      { ...metadata, text: row.slice(0, event.start - start) },
      { ...event, sharedSelUnit: SHARED_SEL_UNIT.test(normal(event.text)) },
      ...(direction ? [direction] : []),
    ],
  };
}
