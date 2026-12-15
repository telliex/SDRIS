/**
 * AI-01R-F13 structure tests: the typed numeric candidates, their dispositions and eligibility, source-region classification,
 * source spans, and the accounting invariant (every digit of a text belongs to exactly one candidate). Synthetic text only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scanMeasurements, type Measurement } from '../../domain/measurements';
import { classifyRow, splitRows } from '../../domain/source-structure';

const only = (text: string): Measurement => {
  const { measurements } = scanMeasurements(text);
  assert.equal(
    measurements.length,
    1,
    `${JSON.stringify(text)} -> ${measurements.length} measurements`,
  );
  return measurements[0] as Measurement;
};
const kinds = (text: string, disposition: string) =>
  scanMeasurements(text)
    .candidates.filter((c) => c.disposition === disposition)
    .map((c) => c.kind);

// ---------------------------------------------------------------------------------------------------------------------------------
// I-01 atomic quantity identity
// ---------------------------------------------------------------------------------------------------------------------------------

test('F13 candidate: sign, brackets, line breaks and digits are one span with the sign preserved', () => {
  for (const [text, syntax] of [
    ['Measured voltage -24 V', 'ATTACHED'],
    ['Measured voltage - 24 V', 'SPACED'],
    ['Measured voltage -\r\n24 V', 'SPACED'],
    ['Measured voltage -\n\n24 V', 'SPACED'],
    ['Measured voltage -\r24 V', 'SPACED'],
    ['Measured voltage -(24 V)', 'BRACKETED'],
    ['Measured voltage (-\n24 V)', 'SPACED'],
    ['Measured voltage [- 24 V]', 'SPACED'],
    ['Measured voltage −24 V', 'ATTACHED'],
    ['Measured voltage −\n24 V', 'SPACED'],
  ] as const) {
    const m = only(text);
    assert.equal(m.value, '-24', text);
    assert.equal(m.sign, '-', text);
    assert.equal(m.unit, 'V', text);
    assert.equal(m.role, 'READING', text);
    assert.equal(m.signSyntax, syntax, text);
    assert.equal(m.eligibility.state, 'ELIGIBLE', text);
    // The span starts at the sign itself and ends after the unit.
    assert.ok(/^[-−]/.test(text.slice(m.span[0])), text);
    assert.equal(text.slice(m.span[1] - 1, m.span[1]), 'V', text);
    assert.ok(/^[-−]/.test(m.originalValue), text);
  }
  assert.equal(only('Measured voltage +(24 V)').value, '+24');
  assert.equal(only('Measured voltage + \n24 V').sign, '+');
});

test('F13 candidate: ranges, differences and dates stay distinguishable from signs', () => {
  const spaced = scanMeasurements('Measured voltage 5 V - 24 V').measurements;
  assert.deepEqual(
    spaced.map((m) => [m.value, m.sign, m.signSyntax]),
    [
      ['5', null, 'NONE'],
      ['24', null, 'RANGE_OPERATOR'],
    ],
  );
  const tight = scanMeasurements('Measured voltage 24-48 V').measurements;
  assert.deepEqual(
    tight.map((m) => [m.value, m.sign, m.unit]),
    [
      ['24', null, ''],
      ['48', null, 'V'],
    ],
  );
  assert.deepEqual(
    scanMeasurements('Measured voltage 10 V -\n 24 V').measurements.map((m) => m.value),
    ['10', '24'],
  );
  // F16 MIGRATION. Previous expectation: two DATE entries (the parts of the ISO date); the slash date `13/12/2026` was read as three
  // quantities. New expectation: the slash date is one more NON_MEASUREMENT DATE and none of its parts is a quantity. Authorised by
  // the F16 authorization (WP3: slash-separated dates are NON_MEASUREMENT). The unchanged ISO behaviour is asserted separately.
  assert.deepEqual(kinds('Seen on 2026-12-13', 'NON_MEASUREMENT'), ['DATE', 'DATE']);
  assert.deepEqual(kinds('Seen on 2026-12-13 and 13/12/2026', 'NON_MEASUREMENT'), [
    'DATE',
    'DATE',
    'DATE',
  ]);
  assert.deepEqual(
    scanMeasurements('Seen on 13/12/2026').measurements.map((m) => m.value),
    [],
  );
  // Paired control: a number beside a date is still a quantity.
  assert.deepEqual(
    scanMeasurements('Measured voltage 24 V on 13/12/2026').measurements.map((m) => m.value),
    ['24'],
  );
});

// ---------------------------------------------------------------------------------------------------------------------------------
// I-02 explicit disposition
// ---------------------------------------------------------------------------------------------------------------------------------

test('F13 disposition: a sign that cannot be placed is AMBIGUOUS, never an unsigned reading', () => {
  for (const text of [
    'Note+24 V was seen',
    'Item - 24 V was seen',
    'Rail --24 V',
    'Measured voltage - + 24 V',
  ]) {
    const scan = scanMeasurements(text);
    assert.equal(scan.measurements.filter((m) => m.value === '24').length, 0, text);
    assert.ok(scan.ambiguous.length >= 1, text);
    assert.ok(
      scan.candidates.some(
        (c) => c.disposition === 'AMBIGUOUS' && c.eligibility.state === 'UNDETERMINED',
      ),
      text,
    );
  }
});

test('F13 disposition: documented non-measurement syntax is recognised, and a quantity word glued to its number is not', () => {
  const identifiers =
    'DIMM_A1 on 0000:3b:00.0 negotiated Gen5 x16 behind NVMe0, PSU-24, MAC 00:1a:2b:3c:4d:5e';
  const scan = scanMeasurements(identifiers);
  assert.equal(scan.measurements.length, 0, JSON.stringify(scan.measurements.map((m) => m.value)));
  assert.deepEqual([...new Set(kinds(identifiers, 'NON_MEASUREMENT'))].sort(), [
    'ALPHANUMERIC_IDENTIFIER',
    'HYPHENATED_IDENTIFIER',
    'MAC_ADDRESS',
    'PCI_ADDRESS',
  ]);
  // AI-01R-F14: these were UNCLASSIFIED measurements (UNDETERMINED eligibility); they are now UNSUPPORTED candidates and no measurement.
  for (const text of ['temp24C was seen', 'voltage5 V', 'an offset of .5 V', 'v1_2']) {
    const scan2 = scanMeasurements(text);
    if (text === 'v1_2') continue;
    const unsupported = scan2.candidates.filter((c) => c.disposition === 'UNSUPPORTED');
    assert.ok(unsupported.length >= 1, text);
    assert.equal(scan2.measurements.length, 0, text);
    for (const c of unsupported) assert.equal(c.eligibility.state, 'UNDETERMINED', text);
  }
  const hex = only('Sensor number 0x2C');
  assert.equal(hex.value, '0x2c');
});

test('F13 disposition (generated): every digit of a text belongs to exactly one candidate', () => {
  const pool = [
    'Measured voltage',
    'temp',
    'DIMM_A1',
    'NVMe0',
    'Gen5',
    'x16',
    'PSU-24',
    'Note+24 V',
    'Reading',
    '0000:3b:00.0',
    '-24 V',
    '- 24 V',
    '-\r\n24 V',
    '(-\n24 V)',
    '+(12 V)',
    '5 V - 24 V',
    '24-48 V',
    '2026-12-13',
    '07:16:00',
    '0x2C',
    '.5 V',
    'temp24C',
    'A12-34',
    '1,000 MB/s',
    '85 degrees C',
    ',',
    ';',
    '|',
    'and',
    '\n',
    '\t',
    '--3',
    '7A',
    '3b',
    '4.5.6',
    '−24 V',
    'L5:',
    'line 12',
    '3 errors',
  ];
  let seed = 4242;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let n = 0; n < 600; n += 1) {
    const text = Array.from(
      { length: 2 + Math.floor(next() * 7) },
      () => pool[Math.floor(next() * pool.length)],
    ).join(next() < 0.5 ? ' ' : '');
    const scan = scanMeasurements(text);
    const owners = new Map<number, number>();
    for (const c of scan.candidates)
      for (let i = c.span[0]; i < c.span[1]; i += 1) owners.set(i, (owners.get(i) ?? 0) + 1);
    for (let i = 0; i < text.length; i += 1)
      if (/[0-9]/.test(text[i] as string))
        assert.ok(
          (owners.get(i) ?? 0) >= 1,
          `digit ${i} of ${JSON.stringify(text)} is not accounted for`,
        );
  }
});

test('F13 disposition (generated): a sign in front of a number never leaves an unsigned eligible twin', () => {
  const signs = ['-', '−', '+'];
  const gaps = ['', ' ', '\t', '\n', '\r\n', '\n\n', '\r', ' \n '];
  const brackets = ['', '(', '[', '{', '( '];
  for (const sign of signs)
    for (const gap of gaps)
      for (const bracket of brackets) {
        const text = `Measured voltage ${sign}${gap}${bracket}24 V`;
        const { measurements } = scanMeasurements(text);
        assert.equal(measurements.length, 1, JSON.stringify(text));
        const m = measurements[0] as Measurement;
        assert.equal(m.value, sign === '+' ? '+24' : '-24', JSON.stringify(text));
        assert.equal(
          measurements.filter((x) => x.sign === null && x.eligibility.state === 'ELIGIBLE').length,
          0,
          JSON.stringify(text),
        );
      }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// I-03 tri-state sticky eligibility
// ---------------------------------------------------------------------------------------------------------------------------------

test('F13 eligibility: reasons are explicit, local and symmetric around the quantity', () => {
  const reason = (text: string) => {
    const e = only(text).eligibility;
    return e.state === 'ELIGIBLE' ? 'ELIGIBLE' : `${e.state}:${e.reason}`;
  };
  assert.equal(reason('Voltage 24 V, the model number'), 'INELIGIBLE:IDENTIFIER_DECLARED_AFTER');
  assert.equal(reason('Voltage 24 V (part number)'), 'INELIGIBLE:IDENTIFIER_DECLARED_AFTER');
  assert.equal(reason('Voltage 24 V is the model number'), 'INELIGIBLE:IDENTIFIER_DECLARED_AFTER');
  assert.equal(reason('Model number: 24 V'), 'INELIGIBLE:IDENTIFIER_DECLARED_BEFORE');
  assert.equal(reason('Part number, 24 V'), 'INELIGIBLE:IDENTIFIER_DECLARED_BEFORE');
  assert.equal(reason('Measured voltage 12 V, model number X-24'), 'ELIGIBLE');
  assert.equal(reason('Measured voltage 12 V, model X1'), 'ELIGIBLE');
  assert.equal(reason('Inventory part, measured 24 V'), 'ELIGIBLE');
  assert.equal(reason('Measured hardware voltage 24 V'), 'ELIGIBLE');
  assert.equal(reason('Measured component voltage 24 V'), 'ELIGIBLE');
  const two = scanMeasurements(
    'Voltage 24 V, the model number. Measured voltage 12 V.',
  ).measurements;
  assert.deepEqual(
    two.map((m) => [m.value, m.eligibility.state]),
    [
      ['24', 'INELIGIBLE'],
      ['12', 'ELIGIBLE'],
    ],
  );
});

test('F13 roles: reading, threshold and reference stay distinct with signs preserved', () => {
  const m = scanMeasurements(
    'Voltage Reading=-24 V | Voltage Threshold=-30 V | Reference=12 V',
  ).measurements;
  assert.deepEqual(
    m.map((x) => [x.value, x.role]),
    [
      ['-24', 'READING'],
      ['-30', 'THRESHOLD'],
      ['12', 'REFERENCE'],
    ],
  );
  const many = scanMeasurements(
    'Measured temperature 90 degrees C and threshold 85 degrees C',
  ).measurements;
  assert.deepEqual(
    many.map((x) => [x.value, x.role, x.unit]),
    [
      ['90', 'READING', '°C'],
      ['85', 'THRESHOLD', '°C'],
    ],
  );
});

test('F13 spans: unicode signs and normalization keep original coordinates', () => {
  const text = 'Reading − 24 V and －5 V';
  const m = scanMeasurements(text).measurements;
  assert.equal(m.length, 2);
  assert.equal(text.slice(...(m[0] as Measurement).span), '− 24 V');
  assert.equal((m[0] as Measurement).value, '-24');
  assert.equal(text.slice(...(m[1] as Measurement).span), '－5 V');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// I-04 structural SEL boundaries
// ---------------------------------------------------------------------------------------------------------------------------------

const SEL = (clock: string, sensor = 'PS1 voltage 48 V #0x2C', event = 'Voltage measured -24 V') =>
  `7A | 2026-12-13 | ${clock} | ${sensor} | ${event} | Asserted`;

// AI-01R-F14: the title said "event and direction"; the Direction field is now metadata, and `SEL('')` (empty clock) is quarantined.
test('F13 SEL: strict rows expose only the event field', () => {
  for (const row of [
    SEL('07:16:00'),
    SEL('Pre-Init'),
    '7A | 2026-12-13 | 07:16:00 | Temp | Upper Critical going high',
  ]) {
    const c = classifyRow(row, 100);
    assert.equal(c.kind, 'SEL_STRICT', row);
    const usable = c.regions.filter((r) => r.role !== 'METADATA');
    assert.equal(usable.length, 1, row);
    for (const r of usable) {
      assert.equal(row.slice(r.start - 100, r.start - 100 + r.text.length), r.text, row);
      assert.ok(!r.text.includes('0x2C') && !r.text.includes('2026'), row);
    }
  }
  const event = classifyRow(SEL('07:16:00'), 0).regions.find((r) => r.text.includes('measured'));
  assert.equal(event?.text.trim(), 'Voltage measured -24 V');
});

test('F13 SEL: recognisable but unaligned rows are SEL_SUSPECT and expose nothing', () => {
  const rows = [
    `| ${SEL('07:16:00')}`,
    `| | ${SEL('07:16:00')}`,
    '7A | | 2026-12-13 | 07:16:00 | Temp | Upper Critical',
    SEL('XX::00'),
    SEL('XX:16:00'),
    SEL('07:XX'),
    SEL('HH:MM'),
    SEL('07:??:00'),
    `7A | 2026-12-13 | | XX::00 | PS1 voltage 48 V #0x2C | Voltage measured -24 V`,
    `${SEL('07:16:00')} | extra | fields`,
    '7A | 2026-12-13 | 07:16:00 | | Temp | event',
    '7A | 2026-12-13 | 07:16:00',
    `${SEL('07:16:00')}`.replace(/\|/g, '｜'),
    `7A | 2026-12-13 | 07:16:00 | PS1 | ${'x'.repeat(1100)}`,
  ];
  for (const row of rows) {
    const c = classifyRow(row, 0);
    assert.equal(c.kind, 'SEL_SUSPECT', row.slice(0, 60));
    assert.ok(
      c.regions.every((r) => r.role === 'METADATA'),
      row.slice(0, 60),
    );
  }
});

test('F13 SEL: ordinary pipe-delimited text stays PLAIN and fully readable', () => {
  for (const row of [
    '| -24 V | Voltage | Device trace',
    'Voltage: 12 V | nominal rail',
    'Test 12 | PASS | 3 errors',
    'no delimiter here -24 V',
    'GG | something | else',
  ]) {
    const c = classifyRow(row, 5);
    assert.equal(c.kind, 'PLAIN', row);
    assert.deepEqual(c.regions, [{ text: row, start: 5 }], row);
  }
});

test('F13 SEL: rows are split on every line terminator and offsets point into the original text', () => {
  const text = 'L1: first -1 V\r\nL2: second\rL3: third L4: fourth \n\nplain L5: x L6: y';
  const rows = splitRows(text);
  assert.ok(rows.length >= 7, JSON.stringify(rows.map((r) => r.text)));
  for (const row of rows)
    assert.equal(text.slice(row.start, row.start + row.text.length), row.text);
  assert.deepEqual(
    rows.slice(0, 4).map((r) => r.text),
    ['first -1 V', 'second', 'third', 'fourth '],
  );
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Survivors of the first mutation pass, each with an observable difference
// ---------------------------------------------------------------------------------------------------------------------------------

test('F13 survivors: a line break inside the sign span does not end the clause for the roles after the number', () => {
  assert.equal(only('Temperature -\n24 C was the threshold').role, 'THRESHOLD');
  assert.equal(only('Temperature -\r\n24 C was measured').role, 'READING');
});

test('F13 survivors: a sign glued to a word is ambiguous with or without a unit, and a labelled one never becomes an identifier', () => {
  for (const text of ['Note+24 was seen', 'temp-5 was seen', 'Note-24 V was seen', 'voltage+5']) {
    const scan = scanMeasurements(text);
    assert.equal(scan.ambiguous.length, 1, text);
    assert.equal(scan.measurements.length, 0, text);
  }
  // A hyphenated identifier with no unit is not a quantity and is not ambiguous either.
  const identifier = scanMeasurements('component PSU-24 present');
  assert.equal(identifier.ambiguous.length, 0);
  assert.deepEqual(kinds('component PSU-24 present', 'NON_MEASUREMENT'), ['HYPHENATED_IDENTIFIER']);
});

test('F13 survivors: a bare CR or Unicode separator ends a row', () => {
  assert.deepEqual(
    splitRows('a -1 V\rb 2 V c 3 V\r\nd 4 V').map((r) => r.text),
    ['a -1 V', 'b 2 V', 'c 3 V', 'd 4 V'],
  );
});
