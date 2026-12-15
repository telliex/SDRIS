/**
 * AI-01R-F16 contract tests, part 2: atomic fractions and slash dates (WP3), grapheme-aligned numeric ownership (WP4),
 * date-independent SEL suspect classification (WP5) and the bounded generated corpora (WP6). Behavioural (through the runner and the
 * validator) with direct scanner and classifier assertions beside them. Local fake providers and synthetic fixtures only; no live
 * inference. Every negative test has a paired positive control.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
import { classifyRow } from '../../domain/source-structure';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';

const withLog = (over: Record<string, unknown>) => {
  const s = dimmEccSnapshot();
  return { ...s, logs: [{ ...s.logs[0]!, findings: [], testResults: [], unparsed: [], ...over }] };
};
const unparsedSnapshot = (excerpts: readonly string[]) =>
  withLog({
    unparsed: excerpts.map((excerpt, i) => ({
      reason: 'NO_RULE',
      lineStart: 5 + i,
      lineEnd: 5 + i,
      excerpt,
    })),
  });
const run = async (snapshot: unknown, output: Record<string, unknown>) => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(output)]),
    model: 'm',
    pricing: PRICING,
  }).run(snapshot as never, declared);
  return {
    status: record.validationStatus,
    issues: (record.validation?.issues ?? []).map((i) => `${i.code}:${i.level}`),
    codes: (record.validation?.issues ?? []).map((i) => i.code),
  };
};
const claim = (source: string, text: string) =>
  run(
    unparsedSnapshot([`${FILLER}\n${source}`]),
    validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }),
  );
const rejected = async (source: string, text: string, code: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'REJECTED', `${text} | ${source} -> ${r.status} ${r.issues}`);
  assert.ok(r.codes.includes(code), `${text} | ${source} -> expected ${code}, got ${r.issues}`);
};
const valid = async (source: string, text: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'VALID', `${text} | ${source} -> ${r.status} ${r.issues}`);
};

const FRAC = String.fromCodePoint(0x2044);
const KEYCAP = `2${String.fromCodePoint(0xfe0f, 0x20e3)}`;
const ACUTE = `2${String.fromCodePoint(0x0301)}`;
const VULGAR_QUARTER = String.fromCodePoint(0xbc);
const CIRCLED = String.fromCodePoint(0x2461);
const SUPER_TWO = String.fromCodePoint(0xb2);
const FULL_24 = String.fromCodePoint(0xff12, 0xff14);

const quantities = (text: string) =>
  scanMeasurements(text).measurements.map((m) => `${m.value}${m.unit}`);
const graphemeBoundaries = (text: string): Set<number> => {
  const boundaries = new Set<number>([text.length]);
  for (const { index } of new Intl.Segmenter().segment(text)) boundaries.add(index);
  return boundaries;
};

// ===================================================================================================================
// WP3: atomic fractions and slash dates
// ===================================================================================================================

test('F16 WP3: a fraction is one unsupported lexeme and no part of it is a quantity', () => {
  for (const fraction of ['1/4', '3/4', '12/24', `1${FRAC}4`, VULGAR_QUARTER]) {
    const text = `Measured voltage ${fraction} V`;
    const scan = scanMeasurements(text);
    assert.deepEqual(scan.measurements, [], text);
    assert.equal(scan.unsupported.length, 1, text);
    const [start, end] = scan.unsupported[0] as readonly [number, number];
    assert.equal(text.slice(start, end), fraction, text);
  }
  // Paired control: the supported neighbour is an ordinary quantity.
  assert.deepEqual(quantities('Measured voltage 4 V'), ['4V']);
  // F17 migration (authorised by the Owner): the operand a fraction depends on (`of 8 GB`) belongs to the unsupported expression.
  // Before F17: `['8GB']` (the operand was an ordinary quantity). After F17: nothing is a quantity and the whole expression is one lexeme.
  assert.deepEqual(quantities('Measured voltage 3/4 of 8 GB'), []);
  const dependent = scanMeasurements('Measured voltage 3/4 of 8 GB');
  assert.equal(dependent.unsupported.length, 1);
});

test('F16 WP3: a fraction in the source grounds neither its numerator nor its denominator', async () => {
  for (const source of ['L5: Measured voltage 1/4 V.', 'L5: Measured voltage 12/24 V.'])
    for (const text of [
      'Measured voltage 1.',
      'Measured voltage 4 V.',
      'Measured voltage 12 V.',
      'Measured voltage 24 V.',
      'Measured voltage 1 V.',
    ])
      await rejected(source, text, 'FABRICATED_MEASUREMENT');
  // Paired control: the supported value grounds itself.
  await valid('L5: Measured voltage 4 V.', 'Measured voltage 4 V.');
  await valid('L5: Observed voltage 1 V. Observed voltage 4 V.', 'Measured voltage 4 V.');
});

test('F16 WP3: a fraction in the claim is rejected whatever the source holds', async () => {
  for (const text of [
    'Measured voltage 1/4 V.',
    'Measured voltage 12/24 V.',
    `Measured voltage 1${FRAC}4 V.`,
    `Measured voltage ${VULGAR_QUARTER} V.`,
  ])
    await rejected(
      'L5: Observed voltage 1 V. Observed voltage 4 V. Observed voltage 12 V. Observed voltage 24 V.',
      text,
      'UNSUPPORTED_NUMERIC_SYNTAX',
    );
  // Paired control: the independent legitimate source values stay usable.
  await valid(
    'L5: Observed voltage 1 V. Observed voltage 4 V. Observed voltage 12 V.',
    'Measured voltage 12 V.',
  );
});

test('F16 WP3: the reading admission cannot resurrect a fraction', async () => {
  for (const source of [
    'L5: Voltage: 1/4 V',
    'L5: Voltage = 1/4 V',
    'L5: Voltage | 1/4 V',
    'L5: Voltage 1/4 V',
    'L5: PSU0 Voltage: 12/24 V',
    'L5: Observed voltage 1/4 V',
  ])
    await rejected(source, 'Measured voltage 4 V.', 'FABRICATED_MEASUREMENT');
  await valid('L5: Voltage: 4 V', 'Measured voltage 4 V.');
  await valid('L5: Voltage | 4 V', 'Measured voltage 4 V.');
});

test('F16 WP3: slash dates are NON_MEASUREMENT; units, hardware names and paths are untouched', async () => {
  for (const date of ['12/13/2026', '13/12/2026', '2026/12/13']) {
    const scan = scanMeasurements(`Seen on ${date}`);
    assert.deepEqual(scan.measurements, [], date);
    assert.deepEqual(
      scan.candidates.map((c) => [c.disposition, c.kind]),
      [['NON_MEASUREMENT', 'DATE']],
      date,
    );
  }
  assert.deepEqual(quantities('speed 100 MB/s'), ['100MB/s']);
  assert.deepEqual(quantities('link 8 GT/s'), ['8GT/s']);
  assert.deepEqual(quantities('path /dev/nvme0n1 at 24 MB/s'), ['24MB/s']);
  assert.deepEqual(quantities('Fan1/Fan2 spin 3000 RPM'), ['3000RPM']);
  assert.deepEqual(quantities('DIMM_A1/DIMM_B1 errors 3'), ['3']);
  // A date never grounds a measurement; a measurement beside a date still does.
  await rejected('L5: Seen on 12/13/2026', 'Measured voltage 13 V.', 'FABRICATED_MEASUREMENT');
  await valid('L5: Measured voltage 24 V on 12/13/2026', 'Measured voltage 24 V.');
});

// ===================================================================================================================
// WP4: grapheme-aligned original-source ownership
// ===================================================================================================================

test('F16 WP4: a decorated digit is one atomic unsupported lexeme covering its whole grapheme', () => {
  for (const [name, numeral] of [
    ['keycap', KEYCAP],
    ['combining acute', ACUTE],
    ['circled digit', CIRCLED],
    ['superscript', SUPER_TWO],
    ['vulgar fraction', VULGAR_QUARTER],
  ] as const) {
    const text = `Measured voltage ${numeral} V`;
    const scan = scanMeasurements(text);
    assert.deepEqual(scan.measurements, [], name);
    assert.equal(scan.unsupported.length, 1, name);
    const [start, end] = scan.unsupported[0] as readonly [number, number];
    assert.equal(text.slice(start, end), numeral, name);
  }
  // A multi-digit numeral whose last digit is decorated is one lexeme, never `2` plus a decorated `4`.
  const text = `Measured voltage 2${ACUTE.replace('2', '4')} V`;
  const scan = scanMeasurements(text);
  assert.deepEqual(scan.measurements, []);
  assert.equal(scan.unsupported.length, 1);
  const [start, end] = scan.unsupported[0] as readonly [number, number];
  assert.equal(text.slice(start, end), `2${ACUTE.replace('2', '4')}`);
  // Paired controls: plain ASCII and full-width digits stay ordinary quantities.
  assert.deepEqual(quantities('Measured voltage 2 V'), ['2V']);
  assert.deepEqual(quantities(`Measured voltage ${FULL_24} V`), ['24V']);
});

test('F16 WP4: source and claim handle a decorated digit symmetrically, and it cannot ground a shorter value', async () => {
  for (const numeral of [KEYCAP, ACUTE])
    for (const text of ['Measured voltage 2 V.', 'Measured voltage 2.'])
      await rejected(`L5: Measured voltage ${numeral} V`, text, 'FABRICATED_MEASUREMENT');
  for (const numeral of [KEYCAP, ACUTE])
    await rejected(
      'L5: Measured voltage 2 V and 24 V',
      `Measured voltage ${numeral} V.`,
      'UNSUPPORTED_NUMERIC_SYNTAX',
    );
  // Paired controls: the plain digit grounds itself; a full-width numeral is read as ASCII on both sides.
  await valid('L5: Measured voltage 2 V', 'Measured voltage 2 V.');
  await valid(`L5: Measured voltage ${FULL_24} V`, 'Measured voltage 24 V.');
  await valid('L5: Measured voltage 24 V', `Measured voltage ${FULL_24} V.`);
});

test('F16 WP4 (generated): every numeric span of a mixed-script text aligns with grapheme boundaries and no candidates overlap', () => {
  const decorations = [
    '',
    String.fromCodePoint(0x0301),
    String.fromCodePoint(0xfe0f),
    String.fromCodePoint(0xfe0f, 0x20e3),
    String.fromCodePoint(0x20e3),
    String.fromCodePoint(0x0308, 0x0301),
  ];
  const digits = ['2', '24', '7', '1/4', '12/24', VULGAR_QUARTER, CIRCLED, SUPER_TWO, FULL_24, '٣'];
  const prefixes = ['Measured voltage ', 'é ', 'Fan ', 'áb '];
  const units = [' V', ' MB/s', ' °C', ' V́', ''];
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let i = 0; i < 400; i += 1) {
    const text = `${prefixes[next(prefixes.length)]}${digits[next(digits.length)]}${decorations[next(decorations.length)]}${units[next(units.length)]}.`;
    const scan = scanMeasurements(text);
    const boundaries = graphemeBoundaries(text);
    let lastEnd = -1;
    for (const candidate of [...scan.candidates].sort((a, b) => a.span[0] - b.span[0])) {
      assert.ok(
        boundaries.has(candidate.span[0]),
        `${JSON.stringify(text)} start ${candidate.span}`,
      );
      assert.ok(boundaries.has(candidate.span[1]), `${JSON.stringify(text)} end ${candidate.span}`);
      assert.ok(candidate.span[0] >= lastEnd, `${JSON.stringify(text)} overlap ${candidate.span}`);
      lastEnd = candidate.span[1];
    }
    for (const m of scan.measurements) {
      assert.ok(boundaries.has(m.span[0]) && boundaries.has(m.span[1]), JSON.stringify(text));
      // A decorated digit never supplies a shorter supported value.
      assert.ok(!/[̀-ͯ️⃣]/.test(m.originalValue), JSON.stringify(text));
    }
  }
});

// ===================================================================================================================
// WP5: date-independent SEL suspect classification
// ===================================================================================================================

const SENSOR = 'PS1 voltage 48 V #0x2C';
const sel = (cells: readonly string[]) => cells.join(' | ');
const kindOf = (row: string) => classifyRow(row, 0).kind;
const readableText = (row: string) =>
  classifyRow(row, 0)
    .regions.filter((r) => r.role !== 'METADATA')
    .map((r) => r.text)
    .join(' ');

test('F16 WP5: a SEL-shaped row without a usable date is SEL_SUSPECT and supplies no quantity', async () => {
  const rows = [
    // no date column
    sel(['7A', '07:16:00', SENSOR, 'Discrete state changed', 'Asserted']),
    // Unknown date
    sel(['7A', 'Unknown', '07:16:00', SENSOR, 'Discrete state changed', 'Asserted']),
    // a 17-character record id
    sel([
      '7AAAAAAAAAAAAAAAA',
      '2026-12-13',
      '07:16:00',
      SENSOR,
      'Discrete state changed',
      'Asserted',
    ]),
    // malformed date, malformed clock, empty clock
    sel(['7A', '2026-XX-13', '07:16:00', SENSOR, 'Discrete state changed', 'Asserted']),
    sel(['7A', '2026-12-13', 'XX:16:00', SENSOR, 'Discrete state changed', 'Asserted']),
    sel(['7A', '2026-12-13', '', SENSOR, 'Discrete state changed', 'Asserted']),
    // leading empty field, missing and extra separators
    ` | ${sel(['7A', '2026-12-13', '07:16:00', SENSOR, 'Discrete state changed', 'Asserted'])}`,
    sel(['7A', '07:16:00', SENSOR, 'Discrete state changed', 'Asserted', '', '']),
    '7A | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed Asserted',
    // direction with numeric-looking text, sensor label with a voltage number and a hex id
    sel(['7A', 'Unknown', '07:16:00', SENSOR, 'Discrete state changed', 'Asserted 48']),
    sel(['7A', '07:16:00', 'PS1 48 V #0x2C', 'event', 'Deasserted']),
  ];
  for (const row of rows) {
    assert.equal(kindOf(row), 'SEL_SUSPECT', row);
    assert.equal(readableText(row), '', row);
    await rejected(`L5: ${row}`, 'Measured voltage 48 V.', 'FABRICATED_MEASUREMENT');
  }
});

test('F16 WP5: the strict row, plain pipe tables and date-bearing tables keep their classification (paired controls)', async () => {
  const strict = sel(['7A', '2026-12-13', '07:16:00', 'PS1', 'Voltage measured 48 V', 'Asserted']);
  assert.equal(kindOf(strict), 'SEL_STRICT');
  await valid(`L5: ${strict}`, 'Measured voltage 48 V.');
  // The sensor field of a STRICT row is metadata too.
  const strictSensor = sel([
    '7A',
    '2026-12-13',
    '07:16:00',
    SENSOR,
    'Discrete state changed',
    'Asserted',
  ]);
  assert.equal(kindOf(strictSensor), 'SEL_STRICT');
  await rejected(`L5: ${strictSensor}`, 'Measured voltage 48 V.', 'FABRICATED_MEASUREMENT');
  for (const row of [
    '1 | 07:16:00 | Voltage | 12 V',
    'Name | 2026-12-13 | Voltage: 24 V',
    'Voltage | 24 V',
    'PSU0 Voltage | 12.1 V',
    '-24 V | Voltage | Device trace',
    'Rail | Voltage | Current | Power',
    '7A | Unknown | PS1 voltage 48 V | event',
  ])
    assert.equal(kindOf(row), 'PLAIN', row);
  await valid('L5: Voltage | 24 V', 'Measured voltage 24 V.');
  await valid('L5: PSU0 Voltage | 12.1 V', 'Measured voltage 12.1 V.');
  await valid('L5: -24 V | Voltage | Device trace', 'Measured voltage -24 V.');
});

test('F16 WP5 (generated): a SEL-shaped row with a sensor number and one more SEL cue is never read as plain', () => {
  const ids = ['7A', '7AAAAAAAAAAAAAAAA', 'ZZ', '?A', '*', '0000000000000000000000000'];
  const dates = ['2026-12-13', 'Unknown', '', '2026-XX-13', '13/12/2026', null] as const;
  const clocks = ['07:16:00', '', 'XX:16:00', '07:XXX', 'Pre-Init', null] as const;
  const directions = ['Asserted', 'Deasserted', '', 'Asserted 48', null] as const;
  const leads = ['', ' | ', ' | | '] as const;
  let checked = 0;
  for (const id of ids)
    for (const date of dates)
      for (const clock of clocks)
        for (const direction of directions)
          for (const lead of leads) {
            const cells = [id, date, clock, SENSOR, 'Discrete state changed', direction].filter(
              (c): c is string => c !== null,
            );
            const row = `${lead}${cells.join(' | ')}`;
            const clockShaped = clock !== null && clock !== '';
            const directionShaped = direction === 'Asserted' || direction === 'Deasserted';
            const dateShaped = date !== null && date !== '2026-XX-13' && date !== '13/12/2026';
            // The cues independent of the date column: a clock-shaped field, a direction, an exact date or `Unknown`.
            const hasSecondCue = clockShaped || directionShaped || dateShaped;
            if (!hasSecondCue) continue;
            checked += 1;
            assert.notEqual(kindOf(row), 'PLAIN', row);
            const text = readableText(row);
            assert.ok(!text.includes('48 V'), row);
          }
  assert.ok(checked > 500);
});

// ===================================================================================================================
// WP6: bounded generated R1 corpus (shapes x tails x declarations)
// ===================================================================================================================

interface Head {
  readonly text: string;
  /** True when an explicit measurement cue binds the value (R1-a): admitted whatever follows. */
  readonly cue: boolean;
}
const HEADS: readonly Head[] = [
  { text: 'Measured voltage', cue: true },
  { text: 'Observed voltage', cue: true },
  { text: 'Voltage:', cue: false },
  { text: 'Voltage =', cue: false },
  { text: 'Voltage', cue: false },
  { text: 'PSU0 Voltage:', cue: false },
  { text: 'CPU0 Vcore =', cue: false },
  { text: 'kernel: voltage', cue: false },
];
const TAILS: readonly { text: string; complete: boolean }[] = [
  { text: '', complete: true },
  { text: ' on rail', complete: true },
  { text: ', fan 3000 RPM', complete: true },
  { text: ', measured', complete: true },
  { text: ' (rail A)', complete: true },
  { text: ' appears in the inventory database', complete: false },
  { text: ' was printed on a sticker', complete: false },
  { text: ' is listed in the catalog', complete: false },
  { text: ' shows in the report', complete: false },
];
const DECLARATIONS: readonly { text: string; veto: boolean }[] = [
  { text: '', veto: false },
  { text: ' It is the model number.', veto: true },
  { text: '\nL6: It is the model number.', veto: true },
  { text: ' The inventory database lists it as the model number.', veto: true },
  { text: '\nL6: The model number is the same value.', veto: true },
  { text: ' The value serves as the model number.', veto: true },
  { text: ' The model number is PSU-X7.', veto: false },
  { text: '\nL6: Model number: ABC-12', veto: false },
  { text: ' The vendor assigned the model number.', veto: false },
];

test('F16 WP6 (generated): admission shape x value tail x identifier declaration has exactly the specified outcome', async () => {
  let valids = 0;
  let rejections = 0;
  for (const head of HEADS)
    for (const tail of TAILS)
      for (const declaration of DECLARATIONS) {
        const sentenceEnd = declaration.text === '' ? '.' : '.';
        const source = `L5: ${head.text} 24 V${tail.text}${sentenceEnd}${declaration.text}`;
        const expectedValid = !declaration.veto && (head.cue || tail.complete);
        const r = await claim(source, 'Measured voltage 24 V.');
        assert.equal(
          r.status,
          expectedValid ? 'VALID' : 'REJECTED',
          `${JSON.stringify(source)} -> ${r.status} ${r.issues}`,
        );
        if (expectedValid) valids += 1;
        else {
          rejections += 1;
          // A vetoed candidate has no supporting quantity at all; a merely unadmitted one is an UNKNOWN-role number.
          assert.ok(
            r.codes.includes(
              declaration.veto ? 'FABRICATED_MEASUREMENT' : 'QUANTITY_ROLE_MISMATCH',
            ) || r.codes.includes('FABRICATED_MEASUREMENT'),
            `${JSON.stringify(source)} -> ${r.issues}`,
          );
        }
      }
  assert.ok(valids > 40 && rejections > 100, `${valids}/${rejections}`);
});
