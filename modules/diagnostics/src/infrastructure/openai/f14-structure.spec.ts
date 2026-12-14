/**
 * AI-01R-F14 structural and generated tests: SEL provenance (classification, damaged-record families, strict controls) and the
 * numeric syntax families (signs, notation, identifiers). Pure functions only; deterministic generators with fixed seeds and no
 * dependency.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scanMeasurements } from '../../domain/measurements';
import { classifyRow } from '../../domain/source-structure';

const sequence = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T>(next: () => number, items: readonly T[]): T =>
  items[Math.floor(next() * items.length)] as T;

const SENSOR = 'PS1 voltage 48 V #0x2C';
const EVENT = 'Voltage measured -24 V';
const sel = (
  over: Partial<{
    id: string;
    date: string;
    clock: string;
    sensor: string;
    event: string;
    direction: string | null;
  }> = {},
) => {
  const f = {
    id: '7A',
    date: '2026-12-13',
    clock: '07:16:00',
    sensor: SENSOR,
    event: EVENT,
    direction: 'Asserted',
    ...over,
  };
  return [
    f.id,
    f.date,
    f.clock,
    f.sensor,
    f.event,
    ...(f.direction === null ? [] : [f.direction]),
  ].join(' | ');
};
const usable = (row: string) => classifyRow(row, 0).regions.filter((r) => r.role !== 'METADATA');

// ---------------------------------------------------------------------------------------------------------------------------------
// SEL provenance
// ---------------------------------------------------------------------------------------------------------------------------------

test('F14 SEL: a strict row supplies its event field and nothing else', () => {
  for (const row of [
    sel(),
    sel({ clock: 'Pre-Init' }),
    sel({ direction: null }),
    sel({ direction: 'Deasserted' }),
    sel({ direction: '' }),
  ]) {
    const c = classifyRow(row, 0);
    assert.equal(c.kind, 'SEL_STRICT', row);
    const regions = usable(row);
    assert.equal(regions.length, 1, row);
    assert.equal(regions[0]!.text.trim(), EVENT, row);
  }
});

test('F14 SEL: an empty clock, a malformed id and an unrecognised direction are SEL_SUSPECT and expose nothing', () => {
  const damaged = [
    sel({ clock: '' }),
    sel({ clock: '   ' }),
    sel({ clock: '', sensor: 'XX-16-00', event: 'PS1 voltage 48 V #0x2C' }),
    sel({ id: '?A' }),
    sel({ id: 'ZZ' }),
    sel({ id: 'zz' }),
    sel({ id: '*' }),
    sel({ id: 'ＺＺ' }),
    sel({ direction: 'Reading 48 V' }),
    sel({ direction: '48 V' }),
    sel({ direction: 'Asserted after 17 retries' }),
    sel({ clock: 'XX-16-00' }),
    sel({ clock: '07h16' }),
    sel({ clock: '7.16.00' }),
    sel({ sensor: 'XX-16-00', event: 'PS1 voltage 48 V #0x2C' }),
    sel({ sensor: '07h16', event: 'PS1 voltage 48 V #0x2C' }),
  ];
  for (const row of damaged) {
    const c = classifyRow(row, 0);
    assert.equal(c.kind, 'SEL_SUSPECT', row);
    assert.deepEqual(usable(row), [], row);
  }
});

test('F14 SEL: ordinary pipe tables stay PLAIN; a table with a short first word, a date and a clock column is withheld (documented)', () => {
  for (const row of [
    'Name | 2026-12-13 | Voltage: 24 V',
    'Test 12 | PASS | 3 errors',
    '| -24 V | Voltage | Device trace',
    'Voltage: 12 V | nominal rail',
    'Run | 2026-12-13 | PASS | 12 V | note',
  ]) {
    const c = classifyRow(row, 3);
    assert.equal(c.kind, 'PLAIN', row);
    assert.deepEqual(c.regions, [{ text: row, start: 3 }], row);
  }
  // A malformed id needs several indicators together: a short row is ordinary text.
  for (const row of ['?A | 2026-12-13 | 07:16:00 | PS1', 'ZZ | 2026-12-13 | 07:16:00'])
    assert.equal(classifyRow(row, 0).kind, 'PLAIN', row);
  // Conservative false negative: it has the structural indicators of a SEL row (id-like first field, date, clock-like field, five fields).
  assert.equal(classifyRow('Run | 2026-12-13 | 10:00:00 | Voltage | 12 V', 0).kind, 'SEL_SUSPECT');
});

test('F14 SEL (generated): damaged records of every family expose no region; strict controls expose exactly their event', () => {
  const next = sequence(1414);
  const ids = ['7A', '0', '1F', 'ffffffff'] as const;
  const badIds = ['?A', 'ZZ', 'xx', '*', '__', 'G1', 'ＺＺ'] as const;
  const clocks = ['07:16:00', '23:59:59', 'Pre-Init'] as const;
  const badClocks = [
    '',
    ' ',
    'XX:16:00',
    'XX::00',
    '07:XXX',
    '07:??:00',
    'HH:MM',
    'XX-16-00',
    '7.16.00',
    '07h16',
    '::',
  ] as const;
  const events = [
    EVENT,
    'Reading 90 > Threshold 85 degrees C',
    'Discrete state changed',
    'Upper Critical going high',
  ] as const;
  const directions = ['Asserted', 'Deasserted', '', null] as const;
  const badDirections = [
    'Reading 48 V',
    '48 V',
    'Threshold 85 degrees C',
    'Asserted 17',
    'event data',
  ] as const;
  let strict = 0;
  let damaged = 0;
  for (let n = 0; n < 400; n += 1) {
    const event = pick(next, events);
    const family = Math.floor(next() * 7);
    let row: string;
    if (family === 0) {
      row = sel({
        id: pick(next, ids),
        clock: pick(next, clocks),
        event,
        direction: pick(next, directions),
      });
      const c = classifyRow(row, 0);
      assert.equal(c.kind, 'SEL_STRICT', row);
      assert.equal(usable(row).length, 1, row);
      assert.equal(usable(row)[0]!.text.trim(), event, row);
      strict += 1;
      continue;
    }
    if (family === 1)
      row = sel({ id: pick(next, badIds), event, direction: pick(next, directions) });
    else if (family === 2) row = sel({ clock: pick(next, badClocks), event });
    else if (family === 3) row = sel({ direction: pick(next, badDirections), event });
    else if (family === 4) row = `| ${sel({ event })}`;
    else if (family === 5) row = sel({ event }).replace(' | ', ' || ');
    else row = sel({ event }).replace(/ \| /g, ' ｜ ');
    damaged += 1;
    assert.notEqual(classifyRow(row, 0).kind, 'SEL_STRICT', row);
    assert.deepEqual(usable(row), [], row);
  }
  assert.ok(strict > 20 && damaged > 100, `${strict}/${damaged}`);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Numeric syntax families (generated)
// ---------------------------------------------------------------------------------------------------------------------------------

const UNSUPPORTED = ['–', '—', '‒', '―', '−–', '±'] as const;
const GAPS = ['', '\n', '\r\n', ' \n '] as const;
const OPEN = ['', '(', '[', '{', '( '] as const;
const SUPPORTED_SIGNS = ['-', '−', '‐', '‑', '+'] as const;

test('F14 sign (generated): an unsupported sign character yields one UNSUPPORTED candidate and never an eligible quantity', () => {
  const next = sequence(2014);
  for (let n = 0; n < 300; n += 1) {
    const sign = pick(next, UNSUPPORTED);
    const gap = pick(next, GAPS);
    const open = pick(next, OPEN);
    const close =
      open.trim() === '' ? '' : open.trim() === '(' ? ')' : open.trim() === '[' ? ']' : '}';
    const unit = pick(next, ['V', ' V', 'A', ' degrees C', ' MB/s'] as const);
    const text = `Measured voltage ${sign}${gap}${open}${(1 + Math.floor(next() * 90)).toString()}${unit}${close}`;
    const scan = scanMeasurements(text);
    assert.ok(scan.unsupported.length >= 1, JSON.stringify(text));
    assert.deepEqual(
      scan.measurements.filter((m) => m.eligibility.state === 'ELIGIBLE'),
      [],
      JSON.stringify(text),
    );
  }
});

test('F14 sign (generated): supported signs stay one quantity with the sign in its span', () => {
  const next = sequence(3014);
  for (let n = 0; n < 200; n += 1) {
    const sign = pick(next, SUPPORTED_SIGNS);
    const open = pick(next, OPEN);
    const gap = open === '' ? pick(next, ['', ' '] as const) : pick(next, GAPS);
    const value = String(1 + Math.floor(next() * 90));
    const text = `Measured voltage ${sign}${gap}${open}${value} V`;
    const scan = scanMeasurements(text);
    assert.equal(scan.unsupported.length, 0, JSON.stringify(text));
    assert.equal(scan.measurements.length, 1, JSON.stringify(text));
    assert.equal(scan.measurements[0]!.sign, sign === '+' ? '+' : '-', JSON.stringify(text));
  }
});

test('F14 notation (generated): scientific notation is one unsupported candidate; no shorter number survives', () => {
  const next = sequence(4014);
  for (let n = 0; n < 200; n += 1) {
    const base = pick(next, ['24', '2.4', '1,5', '240', '7'] as const);
    const e = pick(next, ['e', 'E'] as const);
    const exp = pick(next, ['3', '+3', '-3', '12', '0'] as const);
    const unit = pick(next, [' V', 'V', ' MB', ''] as const);
    const sign = pick(next, ['', '-', '+'] as const);
    const text = `Measured value ${sign}${base}${e}${exp}${unit} seen`;
    const scan = scanMeasurements(text);
    assert.ok(scan.unsupported.length >= 1, JSON.stringify(text));
    assert.deepEqual(
      scan.measurements.map((m) => m.value),
      [],
      JSON.stringify(text),
    );
  }
});

test('F14 identifier (generated): a word glued to a number and a unit is unsupported; a plain identifier is not a quantity', () => {
  const next = sequence(5014);
  for (let n = 0; n < 200; n += 1) {
    const word = pick(next, ['rail', 'railX', 'bus', 'temp', 'volt', 'fanA', 'lane_'] as const);
    const digits = String(Math.floor(next() * 100));
    const withUnit = scanMeasurements(`Measured ${word}${digits} V.`);
    assert.ok(withUnit.unsupported.length >= 1, `${word}${digits} V`);
    assert.deepEqual(withUnit.measurements, [], `${word}${digits} V`);
    const bare = scanMeasurements(`The ${word}${digits} board was seen.`);
    assert.deepEqual(bare.measurements, [], `${word}${digits}`);
    // A rail name whose unit letter does not end its word is an identifier, not a measurement.
    assert.equal(scanMeasurements(`Rail P${digits}V_STBY was seen.`).unsupported.length, 0);
  }
});
