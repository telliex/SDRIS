/**
 * AI-01R-F15 structural and generated tests: original-coordinate numeric ownership (a deterministic corpus checked against
 * `Intl.Segmenter` of the ORIGINAL text, not the normalised text) and multi-cue SEL suspicion. Pure functions and the fake-provider
 * runner only; fixed seeds, no dependency.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
import { classifyRow } from '../../domain/source-structure';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, validOutput } from '../../testing/fixtures';

const sequence = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T>(next: () => number, items: readonly T[]): T =>
  items[Math.floor(next() * items.length)] as T;

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';
const claim = async (source: string, text: string) => {
  const s = dimmEccSnapshot();
  const snapshot = {
    ...s,
    logs: [
      {
        ...s.logs[0]!,
        findings: [],
        testResults: [],
        unparsed: [
          { reason: 'NO_RULE', lineStart: 5, lineEnd: 5, excerpt: `${FILLER}\n${source}` },
        ],
      },
    ],
  };
  const record = await createAnalysisRunner({
    provider: new FakeProvider([
      completed(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] })),
    ]),
    model: 'm',
    pricing: PRICING,
  }).run(snapshot as never, { syntheticDataDeclared: true } as never);
  return {
    status: record.validationStatus,
    codes: (record.validation?.issues ?? []).map((i) => i.code),
    issues: (record.validation?.issues ?? []).map((i) => `${i.code}:${i.level}`),
  };
};

// ---------------------------------------------------------------------------------------------------------------------------------
// Original-coordinate ownership (generated)
// ---------------------------------------------------------------------------------------------------------------------------------

const PREFIXES = ['Measured voltage ', 'Rail ', 'Range ', 'Total ', 'Value: '] as const;
const NUMERALS = [
  // ASCII and one-to-one full-width forms
  '24',
  '2.4',
  '１２３',
  '２４',
  '１，２３４',
  // valid and invalid groupings
  '1,234',
  '1,234,567',
  '1,234.5',
  '12,5',
  '1,2345',
  '1,23,456',
  '1.234,5',
  '0,123',
  // compatibility expansions and digit-bearing compatibility characters
  '¼',
  '½',
  '¾',
  '2²',
  '²',
  '①',
  '⑴',
  '𝟐',
  '1⁄4',
  // other scripts' digits
  '٣',
  '1٣',
  // exponents, complete and incomplete
  '24e3',
  '24e+',
  '24E',
  '2.4E1',
  '24E+3',
  '1e',
  '24e-',
  // signs and ranges
  '-24',
  '+24',
  '−24',
  '–24',
  '—24',
  '24-48',
  '24–48',
  '-(24)',
  // identifiers
  'railX24',
  'P12V_STBY',
  '0x2C',
  '12ab',
] as const;
const UNITS = ['', ' V', 'V', ' A', ' degrees C', ' errors'] as const;
const SUFFIXES = ['', ' seen', '.', ', model PSU.', ' | note'] as const;

const segmenter = new Intl.Segmenter();
const graphemesOf = (text: string) =>
  [...segmenter.segment(text)].map((g) => ({
    start: g.index,
    end: g.index + g.segment.length,
    text: g.segment,
  }));
const digitBearing = (grapheme: string) =>
  /\p{Nd}/u.test(grapheme) || /\d/.test(grapheme.normalize('NFKC'));

test('F15 ownership (generated): candidate spans are disjoint and grapheme-aligned in ORIGINAL coordinates, and every digit-bearing grapheme has exactly one owner', () => {
  const next = sequence(1515);
  let digitGraphemes = 0;
  let unsupportedTexts = 0;
  for (let n = 0; n < 900; n += 1) {
    const text = `${pick(next, PREFIXES)}${pick(next, NUMERALS)}${pick(next, UNITS)}${pick(next, SUFFIXES)}`;
    const scan = scanMeasurements(text);
    const graphemes = graphemesOf(text);
    const starts = new Set(graphemes.map((g) => g.start));
    const ends = new Set(graphemes.map((g) => g.end));
    const spans = scan.candidates.map((c) => c.span);
    for (const [start, end] of spans) {
      assert.ok(start < end, `${JSON.stringify(text)} empty span ${start}-${end}`);
      assert.ok(
        starts.has(start) && ends.has(end),
        `${JSON.stringify(text)} span ${start}-${end} splits a grapheme`,
      );
    }
    const sorted = [...spans].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i += 1)
      assert.ok(
        (sorted[i - 1] as readonly [number, number])[1] <=
          (sorted[i] as readonly [number, number])[0],
        `${JSON.stringify(text)} overlapping candidates ${JSON.stringify(sorted)}`,
      );
    for (const grapheme of graphemes.filter((g) => digitBearing(g.text))) {
      digitGraphemes += 1;
      const owners = spans.filter(([s, e]) => s <= grapheme.start && grapheme.end <= e);
      assert.equal(
        owners.length,
        1,
        `${JSON.stringify(text)} grapheme ${JSON.stringify(grapheme.text)} owners ${owners.length}`,
      );
    }
    // An unsupported candidate never coexists with a shorter eligible value inside its span.
    for (const [us, ue] of scan.unsupported)
      for (const m of scan.measurements)
        assert.ok(
          m.span[1] <= us || ue <= m.span[0],
          `${JSON.stringify(text)} measurement ${m.value} overlaps unsupported ${us}-${ue}`,
        );
    if (scan.unsupported.length > 0) unsupportedTexts += 1;
    // Original spans select the exact substring that was read.
    for (const m of scan.measurements) {
      const slice = text.slice(...m.span);
      assert.ok(slice.length > 0, JSON.stringify(text));
      if (!/^0x/i.test(m.value))
        assert.ok(
          slice.normalize('NFKC').includes(m.value.replace(/^[+-]/, '').replace(/,/g, '')) ||
            slice
              .normalize('NFKC')
              .replace(/,/g, '')
              .includes(m.value.replace(/^[+-]/, '').replace(/,/g, '')),
          `${JSON.stringify(text)} span ${JSON.stringify(slice)} does not hold ${m.value}`,
        );
    }
  }
  assert.ok(
    digitGraphemes > 800 && unsupportedTexts > 200,
    `${digitGraphemes}/${unsupportedTexts}`,
  );
});

const UNSUPPORTED_ONLY = [
  '¼',
  '½',
  '2²',
  '①',
  '⑴',
  '𝟐',
  '1⁄4',
  '٣',
  '24e3',
  '24e+',
  '24E',
  '2.4E1',
  '1e',
  '12,5',
  '1,2345',
  '1,23,456',
  '1.234,5',
  '0,123',
] as const;

test('F15 symmetry (generated): an unsupported numeral is unsupported on both sides; the evidence never grounds the claim, and no shorter value does', async () => {
  const next = sequence(2515);
  for (let n = 0; n < 60; n += 1) {
    const numeral = pick(next, UNSUPPORTED_ONLY);
    const unit = pick(next, [' V', ' A', ''] as const);
    const text = `Measured voltage ${numeral}${unit}.`;
    const same = await claim(`L5: ${text}`, text);
    assert.equal(same.status, 'REJECTED', `${text} -> ${same.issues}`);
    assert.ok(same.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), `${text} -> ${same.issues}`);
    const shorter = numeral.normalize('NFKC').match(/\d+/g) ?? [];
    for (const digits of shorter) {
      const lazy = await claim(`L5: ${text}`, `Measured voltage ${digits}${unit}.`);
      assert.equal(lazy.status, 'REJECTED', `${text} / ${digits} -> ${lazy.issues}`);
      assert.ok(
        lazy.codes.includes('FABRICATED_MEASUREMENT'),
        `${text} / ${digits} -> ${lazy.issues}`,
      );
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// SEL multi-cue suspicion
// ---------------------------------------------------------------------------------------------------------------------------------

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
const fullWidth = (s: string) =>
  s.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));

test('F15 SEL: a damaged but recognisable SEL row is SEL_SUSPECT and exposes no region', () => {
  const damaged = [
    sel({ id: '7AAAAAAAA' }),
    sel({ id: '7AAAAAAAAAAAAAAA' }),
    sel({ id: 'ABCDEFGHI' }),
    sel({ date: '2026-XX-13' }),
    sel({ date: 'XX/XX/2026' }),
    sel({ date: '2026-1-13' }),
    sel({ id: '7AAAAAAAA', date: '2026-XX-13' }),
    sel({ id: '7AAAAAAAA', date: '2026-XX-13', clock: '' }),
    sel({ id: '?A' }),
    sel({ id: 'ZZ' }),
    sel({ date: '' }),
    sel({ clock: 'XX::00' }),
    sel({ clock: 'XX-16-00' }),
    sel({ clock: '' }),
    sel({ sensor: 'XX-16-00', event: 'PS1 voltage 48 V #0x2C' }),
    sel({ direction: 'Reading 48 V' }),
    `| ${sel()}`,
    sel().replace(' | ', ' || '),
    sel({ id: '7AAAAAAAA' }).replace(/ \| /g, ' ｜ '),
    fullWidth(sel({ id: '7AAAAAAAA' })),
    fullWidth(sel({ date: '2026-XX-13' })),
    fullWidth(sel({ id: '?A' })),
    // A SEL row that lost its clock column still carries an id, a damaged date and a sensor number.
    '7A | 2026-XX-13 | PS1 voltage 48 V #0x2C | Voltage 48 V',
  ];
  for (const row of damaged) {
    assert.equal(classifyRow(row, 0).kind, 'SEL_SUSPECT', row);
    assert.deepEqual(usable(row), [], row);
  }
});

test('F15 SEL: the suspect thresholds are explicit (cues and strong cues)', () => {
  // cues: id-shaped first field, date-shaped second field, clock-shaped or empty field after the date, five or more fields,
  // an Asserted/Deasserted field, a `#0x` sensor number. Strong cues: a hex id of 1-8 characters, an exact SEL date, the direction
  // word, the `#0x` sensor number. SUSPECT: 4 or more cues with 1 strong, or 3 cues with 2 strong (or the earlier id and date rule).
  const rows: readonly (readonly [string, 'PLAIN' | 'SEL_SUSPECT'])[] = [
    ['Name | 2026-12-13 | Voltage: 24 V', 'PLAIN'],
    ['Run | 2026-12-13 | PASS | 12 V | note', 'PLAIN'],
    ['Test 12 | PASS | 3 errors', 'PLAIN'],
    ['| -24 V | Voltage | Device trace', 'PLAIN'],
    ['Voltage: 12 V | nominal rail', 'PLAIN'],
    ['Rail | Measured voltage 24 V | note', 'PLAIN'],
    ['Run | 2026-12-13 | Measured voltage 12 V | note', 'PLAIN'],
    ['?A | 2026-12-13 | 07:16:00 | PS1', 'PLAIN'],
    ['Run | 2026-12-13 | 10:00:00 | Voltage | 12 V', 'SEL_SUSPECT'],
    ['7A | 2026-XX-13 | PS1 voltage 48 V #0x2C | Voltage 48 V', 'SEL_SUSPECT'],
    ['7A | 2026-12-13 | note | 12 V', 'SEL_SUSPECT'],
    // Cue-by-cue: each of these reaches (or misses) the threshold through exactly one cue.
    ['Run | 2026-1-13 | 10:00:00 | Voltage | 12 V', 'PLAIN'],
    ['7A | Fan-1-A | 07:16:00 | PS1 | note', 'PLAIN'],
    ['Run | 2026-1-13 | 10:00:00 | Voltage 12 V | Asserted', 'SEL_SUSPECT'],
    ['Run | 2026-1-13 | 10:00:00 | PS1 #0x2C | 12 V', 'SEL_SUSPECT'],
    ['7A | 2026-1-13 | 10:00:00 | PS1 | note', 'SEL_SUSPECT'],
    ['7A | | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed | Asserted', 'SEL_SUSPECT'],
  ];
  for (const [row, kind] of rows) assert.equal(classifyRow(row, 0).kind, kind, row);
});

test('F15 SEL: strict rows keep exactly their event; positive controls stay usable', async () => {
  for (const row of [
    sel(),
    sel({ clock: 'Pre-Init' }),
    sel({ direction: null }),
    sel({ direction: 'Deasserted' }),
  ]) {
    assert.equal(classifyRow(row, 0).kind, 'SEL_STRICT', row);
    assert.equal(usable(row).length, 1, row);
    assert.equal(usable(row)[0]!.text.trim(), EVENT, row);
  }
  const strictThreshold =
    '7A | 2026-12-13 | 07:16:00 | Temperature #0x2C | Reading 90 > Threshold 85 degrees C | Asserted';
  assert.equal(
    (await claim(`L5: ${strictThreshold}`, 'Measured temperature 90 degrees C.')).status,
    'VALID',
  );
  assert.equal((await claim(`L5: ${sel()}`, 'Measured voltage -24 V.')).status, 'VALID');
  assert.equal(
    (await claim('L5: Run | 2026-12-13 | Measured voltage 12 V | note', 'Measured voltage 12 V.'))
      .status,
    'VALID',
  );
  assert.equal(
    (await claim('L5: Rail | Measured voltage 24 V | note', 'Measured voltage 24 V.')).status,
    'VALID',
  );
});

test('F15 SEL: a damaged row never lets its sensor label or direction ground a measurement', async () => {
  for (const row of [
    sel({ id: '7AAAAAAAA', event: 'Discrete state changed' }),
    sel({ date: '2026-XX-13', event: 'Discrete state changed' }),
    sel({ id: '?A', event: 'Discrete state changed' }),
    sel({ clock: '', event: 'Discrete state changed' }),
    sel({ direction: 'Reading 48 V', event: 'Discrete state changed' }),
  ]) {
    const r = await claim(`L5: ${row}`, 'Measured voltage 48 V.');
    assert.equal(r.status, 'REJECTED', `${row} -> ${r.issues}`);
    assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), `${row} -> ${r.issues}`);
  }
  // The same sensor label in a strict row is metadata too: only the event supplies a quantity.
  const strictRow = sel({ event: 'Discrete state changed' });
  assert.equal(classifyRow(strictRow, 0).kind, 'SEL_STRICT');
  const r = await claim(`L5: ${strictRow}`, 'Measured voltage 48 V.');
  assert.equal(r.status, 'REJECTED');
  assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), r.issues.join());
});

test('F15 SEL (generated): every damaged family of a full-shape SEL row is withheld; strict controls expose exactly their event', () => {
  const next = sequence(3515);
  const badIds = [
    '7AAAAAAAA',
    '7AAAAAAAAAAAA',
    'ABCDEFGHI',
    '?A',
    'ZZ',
    '*',
    'G1',
    '1234567890',
  ] as const;
  const badDates = [
    '2026-XX-13',
    'XX/XX/2026',
    '2026-1-13',
    '2026/XX/XX',
    'XX-XX-XXXX',
    '2026-13',
  ] as const;
  const badClocks = ['', 'XX:16:00', 'XX::00', 'XX-16-00', '7.16.00', '07h16', '::'] as const;
  const events = [EVENT, 'Reading 90 > Threshold 85 degrees C', 'Discrete state changed'] as const;
  let strict = 0;
  let damaged = 0;
  for (let n = 0; n < 600; n += 1) {
    const event = pick(next, events);
    const family = Math.floor(next() * 5);
    if (family === 0) {
      const row = sel({ event, clock: pick(next, ['07:16:00', 'Pre-Init'] as const) });
      assert.equal(classifyRow(row, 0).kind, 'SEL_STRICT', row);
      assert.equal(usable(row)[0]!.text.trim(), event, row);
      strict += 1;
      continue;
    }
    const row =
      family === 1
        ? sel({ id: pick(next, badIds), event })
        : family === 2
          ? sel({ date: pick(next, badDates), event })
          : family === 3
            ? sel({ clock: pick(next, badClocks), event })
            : sel({
                id: pick(next, badIds),
                date: pick(next, badDates),
                clock: pick(next, badClocks),
                event,
              });
    damaged += 1;
    const shaped = next() < 0.5 ? row : fullWidth(row);
    assert.equal(classifyRow(shaped, 0).kind, 'SEL_SUSPECT', shaped);
    assert.deepEqual(usable(shaped), [], shaped);
  }
  assert.ok(strict > 60 && damaged > 300, `${strict}/${damaged}`);
});

test('F15 SEL (generated): ordinary pipe tables without enough SEL structure stay PLAIN and keep their regions', () => {
  const next = sequence(4515);
  const heads = ['Name', 'Run', 'Rail', 'Device', 'Test 12', 'Voltage', '-24 V'] as const;
  const mids = ['PASS', 'Measured voltage 12 V', 'nominal', 'Voltage: 24 V', 'trace'] as const;
  for (let n = 0; n < 300; n += 1) {
    const head = pick(next, heads);
    const date = pick(next, ['2026-12-13', '2026-12-13', '', 'n/a'] as const);
    const row =
      date === ''
        ? `${head} | ${pick(next, mids)} | ${pick(next, mids)}`
        : `${head} | ${date} | ${pick(next, mids)} | ${pick(next, mids)}`;
    const c = classifyRow(row, 3);
    assert.equal(c.kind, 'PLAIN', row);
    assert.deepEqual(c.regions, [{ text: row, start: 3 }], row);
  }
});
