/**
 * AI-01R-F17 contract tests: end-to-end numeric and Reading provenance.
 *
 *  WP1  recognised measurement labels and compatible units (no reading from an assignment shape alone);
 *  WP2  affirmative polarity (a negated cue grounds nothing);
 *  WP3  atomic slash expressions and the operands that depend on them;
 *  WP4  numeral integrity through the sanitizer (invisible characters, the U+FFFD marker, truncation);
 *  WP5  damaged SEL rows never become plain text.
 *
 * Every defect is asserted at the scanner or classifier level AND through the whole runner (sanitizer, manifest, validator) with the exact
 * issue code, and every negative has a paired positive control that differs only in the property under test. Local fake providers and
 * synthetic fixtures only; no live inference.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
import { admitsReading, labelDimensions } from '../../domain/reading-admission';
import { NUMERAL_INTEGRITY_MARK, sanitizeText } from '../../domain/sanitize';
import { classifyRow } from '../../domain/source-structure';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';

const ZWJ = String.fromCodePoint(0x200d);
const ZWSP = String.fromCodePoint(0x200b);
const BEL = String.fromCodePoint(0x07);
const LRM = String.fromCodePoint(0x200e);
const BOM = String.fromCodePoint(0xfeff);
const MARK = NUMERAL_INTEGRITY_MARK;
const DIV = String.fromCodePoint(0x2215); // division slash
const FRAC = String.fromCodePoint(0x2044); // fraction slash
const VULGAR_QUARTER = String.fromCodePoint(0xbc);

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
const claimAcross = (sources: readonly string[], text: string, keys: readonly string[]) =>
  run(
    unparsedSnapshot(sources.map((s) => `${FILLER}\n${s}`)),
    validOutput({ observations: [{ text, evidenceKeys: [...keys] }] }),
  );
const rejected = async (source: string, text: string, code: string) => {
  const r = await claim(source, text);
  assert.equal(
    r.status,
    'REJECTED',
    `${text} | ${JSON.stringify(source)} -> ${r.status} ${r.issues}`,
  );
  assert.ok(
    r.codes.includes(code),
    `${text} | ${JSON.stringify(source)} -> expected ${code}, got ${r.issues}`,
  );
};
const valid = async (source: string, text: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'VALID', `${text} | ${JSON.stringify(source)} -> ${r.status} ${r.issues}`);
};

const V24 = 'Measured voltage 24 V.';
const quantities = (text: string) =>
  scanMeasurements(text).measurements.map((m) => `${m.value}${m.unit}`);

// =====================================================================================================================
// WP1: recognised labels and compatible units
// =====================================================================================================================

test('F17 WP1: an unregistered label, whatever the delimiter, is not a measurement field (the three F16 survivors)', async () => {
  // Survivor 1, "Foo assignment": a bounded label with a colon or an equals sign names nothing.
  for (const source of ['L5: Foo: 24 V', 'L5: Foo = 24 V', 'L5: x = 24 V', 'L5: Rack: 24 V'])
    for (const text of [V24, 'The device recorded a 24 V reading.'])
      await rejected(source, text, 'QUANTITY_ROLE_MISMATCH');
  // Survivor 2, "label grammar": a label with punctuation or a digit-ended name is not a name at all, even next to a registered word.
  for (const source of [
    'L5: @@: 24 V',
    'L5: @@ Voltage: 24 V',
    'L5: Foo@Voltage = 24 V',
    'L5: 24x: 24 V',
  ])
    await rejected(source, V24, 'QUANTITY_ROLE_MISMATCH');
  // Survivor 3, "terse noun": a terse clause needs a registered last word.
  for (const source of ['L5: Rack 24 V', 'L5: Foo 24 V', 'L5: Slot 24 V'])
    await rejected(source, V24, 'QUANTITY_ROLE_MISMATCH');
  // Paired positive controls: the same value with a registered label and a compatible unit.
  for (const source of [
    'L5: Voltage: 24 V',
    'L5: Voltage = 24 V',
    'L5: CPU0 Vcore = 1.08 V',
    'L5: PSU0 Voltage | 12.1 V',
    'L5: Voltage 24 V',
  ])
    await valid(
      source,
      source.includes('1.08')
        ? 'Measured voltage 1.08 V.'
        : source.includes('12.1')
          ? 'Measured voltage 12.1 V.'
          : V24,
    );
});

test('F17 WP1: a label whose quantity the unit contradicts is withheld (paired with the compatible unit)', async () => {
  await rejected('L5: Temperature: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Temperature | 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Temperature 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Voltage: 24 C', 'The value was 24 C.', 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Voltage | 24 C', 'The value was 24 C.', 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Power: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  // An explicit cue-bound reading whose unit contradicts the quantity it names is a contradiction, not a reading.
  await rejected(
    'L5: Measured voltage 24 C',
    'Measured temperature 24 C.',
    'FABRICATED_MEASUREMENT',
  );
  await valid('L5: Temperature: 24 C', 'Measured temperature 24 C.');
  await valid('L5: Voltage: 24 V', V24);
  await valid('L5: Measured temperature 24 C', 'Measured temperature 24 C.');
});

test('F17 WP1: the F-5 abbreviated key/value line keeps every field a usable reading', async () => {
  const line =
    'L1: fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s';
  await valid(line, 'The temperature was 71 C.');
  await valid(line, 'The voltage was 12.1 V.');
  await valid(line, 'The time was 812.3 s.');
  // Unit contradiction inside one abbreviated field: `temp` with a voltage unit is withheld, its neighbour is not.
  await rejected('L1: temp 71 V volt 12.1 V', 'The value was 71 V.', 'QUANTITY_ROLE_MISMATCH');
  await valid('L1: temp 71 V volt 12.1 V', 'The voltage was 12.1 V.');
});

test('F17 WP1: hardware aliases and compound sensor names are registered; ambiguous words need a compatible unit', async () => {
  await valid('L5: P0_DTS_Margin: -2 °C', 'The sensor reported -2 °C.');
  await valid('L5: CPU-Temp: 71 C', 'Measured temperature 71 C.');
  await valid('L5: Vcc = 3.3 V', 'Measured voltage 3.3 V.');
  await valid('L5: Fan speed: 3000 RPM', 'The value was 3000 RPM.');
  await valid('L5: Throughput: 500 MB/s', 'The value was 500 MB/s.');
  await valid('L5: Latency | 12 ms', 'The value was 12 ms.');
  await valid('L5: Current: 3A', 'The value was 3A.');
  await rejected('L5: Current: 3V', 'The value was 3V.', 'QUANTITY_ROLE_MISMATCH');
  // Two different quantities in one name name none; an ambiguous word with an incompatible unit is withheld.
  await rejected('L5: Temp_Volt: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Load: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Speed: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Capacity: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await valid('L5: Load: 85 %', 'The value was 85 %.');
});

test('F17 WP1: RPM and IOPS are rates (units stay exact, nothing is converted)', async () => {
  assert.equal(scanMeasurements('Fan speed 3000 RPM').measurements[0]?.dimension, 'RATE');
  assert.equal(scanMeasurements('Measured 9000 IOPS').measurements[0]?.dimension, 'RATE');
  // A value with another unit is still not the same value.
  await rejected(
    'L5: Fan speed: 3000 RPM',
    'The value was 3000 Hz.',
    'UNIT_NOT_SUPPORTED_BY_EVIDENCE',
  );
});

test('F17 WP1: generated label x unit matrix agrees with the registry oracle for assignment, equals, pipe and terse shapes', () => {
  // The oracle is written here, independently of the production registry: label -> the one unit it may carry.
  const labels: readonly (readonly [string, string | null])[] = [
    ['Voltage', 'V'],
    ['Vcore', 'V'],
    ['Temperature', 'C'],
    ['Temp', 'C'],
    ['DTS', 'C'],
    ['Power', 'W'],
    ['Current', 'A'],
    ['Latency', 'ms'],
    ['Throughput', 'MB/s'],
    ['Frequency', 'GHz'],
    ['Size', 'GB'],
    ['Foo', null],
    ['Rack', null],
    ['x', null],
  ];
  const units = ['V', 'C', 'W', 'A', 'ms', 'MB/s', 'GHz', 'GB'];
  let cases = 0;
  for (const [label, own] of labels)
    for (const unit of units) {
      const expected = own === unit;
      const shapes: readonly string[] = [
        `${label}: 24 ${unit}`,
        `${label} = 24 ${unit}`,
        `${label} | 24 ${unit}`,
        `24 ${unit} | ${label}`,
        `${label} 24 ${unit}`,
      ];
      for (const text of shapes) {
        const m = scanMeasurements(text).measurements.find((q) => q.value === '24');
        assert.ok(m !== undefined, text);
        const normalizedUnit = m.unit;
        const admitted =
          m.role === 'UNKNOWN' && admitsReading({ text, span: m.span, unit: normalizedUnit });
        // Terse and pipe shapes need a registered label; both directions of the pipe are covered.
        assert.equal(
          admitted,
          expected && normalizedUnit !== '',
          `${text} (unit ${normalizedUnit})`,
        );
        cases += 1;
      }
    }
  assert.equal(cases, labels.length * units.length * 5);
});

test('F17 WP1: the registry names quantities by their last word only', () => {
  assert.deepEqual(labelDimensions('PSU0 Voltage'), ['VOLTAGE']);
  assert.equal(labelDimensions('Voltage Foo'), null);
  assert.equal(labelDimensions('@@'), null);
  assert.equal(labelDimensions(''), null);
});

// =====================================================================================================================
// WP2: affirmative polarity
// =====================================================================================================================

const NEGATED_SOURCES = [
  'Voltage 24 V was not measured.',
  'No measured voltage 24 V was recorded.',
  'Voltage: 24 V (not measured)',
  'Voltage 24 V could not be measured.',
  'Voltage 24 V was not observed.',
  'Voltage 24 V was never measured.',
  'Voltage 24 V without a measured value.',
  'Measured voltage 24 V: not available.',
  "Voltage 24 V wasn't measured.",
  "Voltage 24 V couldn't be measured.",
  'Measured voltage 24 V: n/a',
];

test('F17 WP2: a negated measurement cue withholds the candidate at the scanner (sticky UNDETERMINED)', () => {
  for (const text of NEGATED_SOURCES) {
    const m = scanMeasurements(text).measurements.find((q) => q.value === '24');
    assert.ok(m !== undefined, text);
    assert.equal(m.eligibility.state, 'UNDETERMINED', text);
    assert.equal(
      m.eligibility.state === 'UNDETERMINED' ? m.eligibility.reason : '',
      'NEGATED_READING',
      text,
    );
    assert.equal(m.sourceEligible, false, text);
  }
  for (const text of [
    'Measured voltage 24 V.',
    'Voltage not measured. Measured voltage 24 V.',
    'Measured voltage 24 V, no errors.',
    'Voltage 24 V was measured.',
    'Measured voltage 24 V and no errors',
  ]) {
    const m = scanMeasurements(text).measurements.find((q) => q.value === '24');
    assert.equal(m?.eligibility.state, 'ELIGIBLE', text);
    assert.equal(m?.role, 'READING', text);
  }
});

test('F17 WP2: a negated measurement grounds no reading claim, through the runner (every cue path)', async () => {
  for (const source of NEGATED_SOURCES)
    for (const text of [V24, 'The device recorded a 24 V reading.'])
      await rejected(`L5: ${source}`, text, 'FABRICATED_MEASUREMENT');
  // The admission path (a complete `Label: Value` field with a trailing cue) cannot re-promote a negated candidate either.
  // F19 migration (Owner authorised): the retraction tail `, not measured` now makes the candidate ineligible at the source, so the claim's
  // value is absent. Before F19: REJECTED with QUANTITY_ROLE_MISMATCH. After F19: REJECTED with FABRICATED_MEASUREMENT (still REJECTED).
  await rejected('L5: Voltage: 24 V, not measured', V24, 'FABRICATED_MEASUREMENT');
  // Pipe and terse shapes with a negator inside their own clause.
  await rejected('L5: Voltage | 24 V | not measured', V24, 'QUANTITY_ROLE_MISMATCH');
});

test('F17 WP2: affirmative controls and independent readings stay usable', async () => {
  await valid('L5: Measured voltage 24 V.', V24);
  await valid('L5: Voltage not measured. Measured voltage 24 V.', V24);
  await valid('L5: Measured voltage 24 V, no errors.', V24);
  await valid('L5: Voltage 24 V was measured.', V24);
  // A separate independent reading in another citation supports the claim that cites it, and only that one.
  const sources = ['Voltage 24 V was not measured.', 'Measured voltage 24 V.'] as const;
  assert.equal((await claimAcross(sources, V24, ['E3'])).status, 'VALID');
  const withNegated = await claimAcross(sources, V24, ['E2']);
  assert.equal(withNegated.status, 'REJECTED');
  assert.ok(
    withNegated.codes.includes('MEASUREMENT_NOT_IN_CITED_EVIDENCE'),
    withNegated.issues.join(),
  );
});

test('F17 WP2: a negated claim is not adjudicated semantically (documented limitation, not a certification)', async () => {
  // The claim-side scanner still reads a cue before the number as READING: the CLAIM'S own negation is not interpreted. The number is
  // checked against the evidence as before, so a negated claim whose number does not occur is still rejected.
  const r = await claim('L5: Measured voltage 24 V.', 'Voltage 25 V was not measured.');
  assert.equal(r.status, 'REJECTED');
  assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), r.issues.join());
});

// =====================================================================================================================
// WP3: atomic slash expressions and dependent operands
// =====================================================================================================================

test('F17 WP3: every unsupported numeric expression is one lexeme with no quantity inside it', () => {
  const forms: readonly (readonly [string, string])[] = [
    ['1/4', '1/4'],
    ['1 / 4', '1 / 4'],
    [`1${DIV}4`, `1${DIV}4`],
    [`1${FRAC}4`, `1${FRAC}4`],
    ['12/24', '12/24'],
    ['10/100/1000', '10/100/1000'],
  ];
  for (const [form, lexeme] of forms) {
    const text = `Measured voltage ${form} V`;
    const scan = scanMeasurements(text);
    assert.deepEqual(scan.measurements, [], text);
    assert.equal(scan.unsupported.length, 1, text);
    const [a, b] = scan.unsupported[0] as readonly [number, number];
    assert.equal(text.slice(a, b), lexeme, text);
  }
  for (const text of [`Measured voltage ${VULGAR_QUARTER} V`, 'Measured 3 out of 4']) {
    const scan = scanMeasurements(text);
    assert.deepEqual(scan.measurements, [], text);
    assert.equal(scan.unsupported.length, 1, text);
  }
  // A slash date with a unit is a number used as a measurement; a bare date stays date metadata.
  const dated = scanMeasurements('Measured voltage 12/13/2026 V');
  assert.deepEqual(dated.measurements, []);
  assert.equal(dated.unsupported.length, 1);
  assert.equal(dated.candidates[0]?.kind, 'DATE_WITH_UNIT');
  const bare = scanMeasurements('Seen on 12/13/2026 at start');
  assert.deepEqual(bare.unsupported, []);
  assert.equal(bare.candidates[0]?.kind, 'DATE');
});

test('F17 WP3: the operand a fraction depends on belongs to the expression', () => {
  for (const [text, lexeme] of [
    ['Measured size 3/4 of 8 GB', '3/4 of 8'],
    ['Measured size 3 / 4 of 8 GB', '3 / 4 of 8'],
    ['Measured size 3/4 out of 8 GB', '3/4 out of 8'],
    ['Measured 3 out of 4 of 8 GB', '3 out of 4 of 8'],
    [`Measured size ${VULGAR_QUARTER} of 8 GB`, `${VULGAR_QUARTER} of 8`],
  ] as const) {
    const scan = scanMeasurements(text);
    assert.deepEqual(quantities(text), [], text);
    assert.equal(scan.unsupported.length, 1, text);
    const [a, b] = scan.unsupported[0] as readonly [number, number];
    assert.equal(text.slice(a, b), lexeme, text);
  }
  // Independent neighbours are preserved: a clause boundary, a conjunction or their own label ends the expression.
  assert.deepEqual(quantities('Measured size 3/4 GB, measured size 8 GB'), ['8GB']);
  assert.deepEqual(quantities('Measured voltage 5 V and 1/4 V'), ['5V']);
  assert.deepEqual(
    quantities('Measured voltage 5 V. Measured size 3/4 of 8 GB. Measured current 2A'),
    ['5V', '2A'],
  );
});

test('F17 WP3: units, hardware names and paths that contain a slash are untouched', () => {
  assert.deepEqual(quantities('Throughput 500 MB/s'), ['500MB/s']);
  assert.deepEqual(quantities('Link 8 GT/s'), ['8GT/s']);
  assert.deepEqual(quantities('Measured temperature 71 C on Fan1/Fan2'), ['71°C']);
  assert.deepEqual(quantities('DIMM_A1/DIMM_B1 reported ECC'), []);
  assert.deepEqual(scanMeasurements('/dev/nvme0n1 read 4890 MB').unsupported, []);
  assert.deepEqual(scanMeasurements('Fan1/2').unsupported, []);
});

test('F17 WP3: slash expressions and dependent operands ground nothing, and are rejected as claims (source and claim symmetric)', async () => {
  for (const form of ['1/4', '1 / 4', `1${DIV}4`, `1${FRAC}4`, '12/24', VULGAR_QUARTER]) {
    const source = `L5: Measured voltage ${form} V.`;
    for (const part of [
      'Measured voltage 1 V.',
      'Measured voltage 4 V.',
      'Measured voltage 24 V.',
      'Measured voltage 12 V.',
    ])
      await rejected(source, part, 'FABRICATED_MEASUREMENT');
    await rejected(source, 'Measured voltage 1.', 'FABRICATED_MEASUREMENT');
    // The claim carrying the expression is rejected with the existing syntax code, whatever the evidence holds.
    await rejected(
      'L5: Observed voltage 1 V. Observed voltage 4 V.',
      `Measured voltage ${form} V.`,
      'UNSUPPORTED_NUMERIC_SYNTAX',
    );
  }
  // The dependent operand (`8 GB` in `3/4 of 8 GB`) cannot ground a claim by itself.
  await rejected('L5: Measured size 3/4 of 8 GB.', 'Measured size 8 GB.', 'FABRICATED_MEASUREMENT');
  await rejected(
    'L5: Measured voltage 3/4 of 8 V.',
    'Measured voltage 8 V.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    'L5: Observed size 8 GB.',
    'Measured size 3/4 of 8 GB.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  // A date written as a measurement in a claim is not exempted, even when the evidence holds the same token.
  await rejected(
    'L5: Seen on 12/13/2026 V.',
    'Measured voltage 12/13/2026 V.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  await rejected(
    'L5: Observed voltage 12 V. Seen on 12/13/2026.',
    'Measured voltage 12/13/2026 V.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  // Paired controls: the plain value and an independent neighbour of an unsupported expression are ordinary evidence.
  await valid('L5: Measured size 8 GB.', 'Measured size 8 GB.');
  await valid('L5: Measured voltage 1/4 V, measured voltage 5 V.', 'Measured voltage 5 V.');
});

test('F17 WP3: a slash expression whose parts are separated by a sanitizer marker is still one expression', async () => {
  for (const source of [
    `1${ZWSP}/4`,
    `1${ZWSP} / 4`,
    `1 /${ZWSP}4`,
    `1 ${ZWSP}/ 4`,
    `1${ZWSP}${DIV}4`,
  ]) {
    const text = `Measured voltage ${source} V.`;
    const scan = scanMeasurements(sanitizeText(text, 600).text);
    assert.deepEqual(scan.measurements, [], JSON.stringify(text));
    assert.equal(scan.unsupported.length, 1, JSON.stringify(text));
    for (const part of ['Measured voltage 4 V.', 'Measured voltage 1 V.'])
      await rejected(`L5: ${text}`, part, 'FABRICATED_MEASUREMENT');
  }
});

// =====================================================================================================================
// WP4: numeral integrity through the sanitizer
// =====================================================================================================================

test('F17 WP4: the sanitizer marks an invisible run that touches a digit and keeps every other behaviour', () => {
  const clean = (s: string) => sanitizeText(s, 600).text;
  // Before F17 each of these became `2 V`, `1 24 V` and `1 / 4 V`, a number the original never contained.
  assert.equal(clean(`Measured voltage 2${ZWJ} V`), `Measured voltage 2${MARK} V`);
  assert.equal(clean(`1${ZWSP}24 V was measured`), `1${MARK}24 V was measured`);
  assert.equal(clean(`1${BEL}24 V`), `1${MARK}24 V`);
  assert.equal(clean(`1${LRM}${BOM}24 V`), `1${MARK}24 V`);
  assert.equal(clean(`1${ZWSP}/4 V`), `1${MARK}/4 V`);
  assert.equal(clean(`Voltage${ZWJ}: 24 V`), 'Voltage : 24 V');
  // No invisible character survives, and the marker is the only addition.
  for (const ch of clean(`a${ZWJ}2${ZWSP}b${BEL}3`))
    assert.ok(
      ch === MARK || (ch.codePointAt(0) as number) >= 0x20,
      `invisible character survived: ${ch.codePointAt(0)}`,
    );
  // Not adjacent to a digit: an ordinary space, as before.
  assert.equal(clean(`Foo${ZWJ}Voltage`), 'Foo Voltage');
  assert.equal(clean(`24 V${ZWJ}.`), '24 V .');
  // Ordinary whitespace between digits is a real separation, never a marker.
  assert.equal(clean('1\n24 V'), '1 24 V');
  assert.equal(clean('1\t24 V'), '1 24 V');
  // Fences, whitespace collapsing and the cut flag are unchanged.
  assert.equal(clean('a   b ```x``` c'), "a b '''x''' c");
  assert.deepEqual(sanitizeText('short', 600), { text: 'short', cut: false });
});

test('F17 WP4: a numeral the cut splits is marked, an intact one is not, and the length stays bounded', () => {
  // `245` starts at index P + 18 of `x...x Measured voltage 245 V.`; the cut keeps indexes 0..98 of a 100 character budget.
  for (let pad = 77; pad < 90; pad += 1) {
    const text = `${'x'.repeat(pad)} Measured voltage 245 V.`;
    const out = sanitizeText(text, 100);
    assert.ok(out.cut, String(pad));
    assert.ok(out.text.length <= 100, `${pad}: ${out.text.length}`);
    assert.ok(out.text.endsWith('…'), String(pad));
    const body = out.text.slice(0, -1);
    // Digits directly before the ellipsis are allowed only when they are the WHOLE numeral (followed in the original by a space).
    const trailing = /\d+$/.exec(body)?.[0];
    assert.ok(
      trailing === undefined || trailing === '245',
      `${pad}: a partial numeral ends the text: ${out.text.slice(-12)}`,
    );
  }
  // The three positions around the cut, exactly: whole numeral, split numeral (`24`), split numeral (`2`).
  assert.ok(sanitizeText(`${'x'.repeat(78)} Measured voltage 245 V.`, 100).text.endsWith('245…'));
  assert.ok(
    sanitizeText(`${'x'.repeat(79)} Measured voltage 245 V.`, 100).text.endsWith(`2${MARK}…`),
  );
  assert.ok(
    sanitizeText(`${'x'.repeat(80)} Measured voltage 245 V.`, 100).text.endsWith(`${MARK}…`),
  );
  // A cut directly after a whole numeral that is followed by a space (the unit is cut) adds no marker.
  assert.equal(sanitizeText('abc 245 V', 8).text, 'abc 245…');
  // A surrogate pair is never split.
  const emoji = sanitizeText(
    `${'x'.repeat(10)}${String.fromCodePoint(0x1f600)}${'y'.repeat(10)}`,
    12,
  ).text;
  assert.ok(!/[\ud800-\udbff]…$/.test(emoji));
});

test('F17 WP4: a numeral that touches the integrity marker is one unsupported lexeme (scanner level)', () => {
  for (const text of [
    `Measured voltage 2${MARK} V`,
    `Measured voltage 1${MARK}24 V`,
    `Measured voltage 1${MARK}/4 V`,
    `Measured voltage 1${MARK} / 4 V`,
    `Measured voltage 1 /${MARK}4 V`,
    `Measured voltage ${MARK}24 V`,
    `Measured voltage 24${MARK}.5 V`,
  ]) {
    const scan = scanMeasurements(text);
    assert.deepEqual(scan.measurements, [], JSON.stringify(text));
    assert.equal(scan.unsupported.length, 1, JSON.stringify(text));
    assert.equal(
      scan.candidates.find((c) => c.disposition === 'UNSUPPORTED')?.kind === undefined,
      false,
    );
  }
  // Genuine independent neighbours are preserved.
  assert.deepEqual(quantities(`Measured voltage 2${MARK} V, measured current 3A`), ['3A']);
  assert.deepEqual(quantities(`Measured voltage 5 V and 1${MARK}24 V`), ['5V']);
  // A marker that touches no digit (an invisible character inside a label or after a unit) changes nothing.
  assert.deepEqual(quantities(`Measured voltage 24 V${MARK} .`), ['24V']);
});

test('F17 WP4: original numerals are not manufactured by the sanitizer, through the whole runner', async () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    [`L5: Measured voltage 2${ZWJ} V.`, ['Measured voltage 2 V.']],
    [
      `L5: Measured voltage 1${ZWSP}24 V.`,
      ['Measured voltage 24 V.', 'Measured voltage 1 V.', 'Measured voltage 124 V.'],
    ],
    [`L5: 1${ZWSP}24 V was measured`, ['Measured voltage 24 V.']],
    [`L5: Measured voltage 1${BEL}24 V.`, ['Measured voltage 24 V.']],
    [`L5: Measured voltage 1${LRM}24 V.`, ['Measured voltage 24 V.']],
    [
      `L5: Measured voltage 1${ZWSP}/4 V.`,
      ['Measured voltage 4 V.', 'Measured voltage 1 V.', 'Measured voltage 1.'],
    ],
    [`L5: 1${MARK}24 V was measured`, ['Measured voltage 24 V.']],
    [`L5: Voltage: 2${ZWJ} V`, [V24.replace('24', '2')]],
  ];
  for (const [source, claims] of cases)
    for (const text of claims) await rejected(source, text, 'FABRICATED_MEASUREMENT');
  // Paired controls: a hidden character that touches no digit leaves the number exactly as written.
  await valid(`L5: Measured voltage 24 V${ZWJ}.`, V24);
  await valid(`L5: Foo${ZWJ}Voltage: 24 V`, V24);
  // A genuine independent reading beside a tainted numeral is preserved.
  await valid(`L5: Measured voltage 2${ZWJ} V, measured current 3A.`, 'Measured current 3A.');
});

test('F17 WP4: a numeral split by the item cut grounds nothing; an intact reading in the same item still does', async () => {
  const intact = 'Measured voltage 5 V. ';
  const tail = 'Measured voltage 245 V.';
  // `L5: ` is four characters; the cut is at 600. Put `24` of `245` right at the cut.
  const padding = (kept: number) => `${'x'.repeat(kept)} `;
  const target = 600 - 1 - 4 - intact.length - 17 - 2; // characters of padding so that `24` ends the kept text
  const split = `L5: ${intact}${padding(target - 1)}${tail}`;
  const out = sanitizeText(split, 600).text;
  assert.ok(/24�…$/.test(out) || /\d�…$/.test(out), out.slice(-20));
  await rejected(split, 'Measured voltage 24.', 'FABRICATED_MEASUREMENT');
  await rejected(split, 'Measured voltage 245 V.', 'FABRICATED_MEASUREMENT');
  const control = await claim(split, 'Measured voltage 5 V.');
  assert.equal(control.status, 'VALID_WITH_WARNINGS');
  assert.deepEqual(control.codes, ['TRUNCATION_NOT_ACKNOWLEDGED']);
});

// =====================================================================================================================
// WP5: damaged SEL rows
// =====================================================================================================================

const SENSOR = 'PS1 voltage 48 V';
const EVENT = 'Discrete state changed';
const damaged: readonly (readonly [string, string])[] = [
  ['date unavailable', `7A | unavailable | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted`],
  [
    'date unavailable, sensor number',
    `7A | unavailable | 07:16:00 | ${SENSOR} #0x2C | ${EVENT} | Asserted`,
  ],
  ['date Unknown', `7A | Unknown | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted`],
  ['date n/a', `7A | n/a | 07:16:00 | ${SENSOR} | ${EVENT}`],
  ['date empty', `7A | | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted`],
  ['date unavailable, split sensor', `7A | unavailable | 07:16:00 | PS1 | voltage 48 V | Asserted`],
  ['over-width id', `7AAAAAAAA | 2026-12-13 | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted`],
  ['malformed clock', `7A | 2026-12-13 | 07:1x:00 | ${SENSOR} | ${EVENT} | Asserted`],
  ['empty clock', `7A | 2026-12-13 | | ${SENSOR} | ${EVENT} | Asserted`],
  ['direction carries numbers', `7A | 2026-12-13 | 07:16:00 | ${SENSOR} | ${EVENT} | 12 V`],
  ['shifted fields', `7A | 07:16:00 | 2026-12-13 | ${SENSOR} | ${EVENT} | Asserted`],
  ['extra delimiter', `7A | 2026-12-13 | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted | extra`],
  ['missing date column', `7A | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted`],
  ['missing date column, no direction', `7A | 07:16:00 | ${SENSOR} | ${EVENT}`],
  ['missing date column, sensor number', `7A | 07:16:00 | ${SENSOR} #0x2C | ${EVENT}`],
  ['mixed corruption', `7AAAAAAAA | unavailable | 07:1x:00 | ${SENSOR} | ${EVENT} | 12`],
];

test('F17 WP5: no damaged SEL row is read as plain text where its sensor field can supply a reading', async () => {
  for (const [name, row] of damaged) {
    const classified = classifyRow(row, 0);
    // The row is either withheld whole (SEL_SUSPECT, SEL_STRICT sensor metadata) or restricted to a value alone in its cell.
    const restricted =
      classified.kind === 'SEL_SUSPECT' ||
      classified.kind === 'SEL_STRICT' ||
      classified.alignedOnly === true;
    assert.ok(restricted, `${name}: ${classified.kind}`);
    await rejected(`L5: ${row}`, V24.replace('24', '48'), 'FABRICATED_MEASUREMENT');
  }
});

test('F17 WP5: the strict SEL row keeps exactly its event (positive controls)', async () => {
  const row = (event: string) => `L5: 7A | 2026-12-13 | 07:16:00 | PS1 | ${event} | Asserted`;
  assert.equal(
    classifyRow('7A | 2026-12-13 | 07:16:00 | PS1 | x | Asserted', 0).kind,
    'SEL_STRICT',
  );
  await valid(row('Voltage measured 48 V'), 'Measured voltage 48 V.');
  await valid(row('Voltage reading 48 V > threshold 50 V'), 'The threshold was 50 V.');
  // The sensor field is metadata of a strict row too.
  await rejected(
    `L5: 7A | 2026-12-13 | 07:16:00 | ${SENSOR} | ${EVENT} | Asserted`,
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F17 WP5 (F21-C1-R1 migration): a numeric id and a clock without a date leave the field identity unresolved', async () => {
  // Before: `L5: 1 | 07:16:00 | Voltage | 12 V` was VALID as an ordinary table. After: REJECTED, FABRICATED_MEASUREMENT (the front of a SEL row
  // that lost its date: a compatible unit proves the numeric shape, not the field). The named-table control `Rail | ...` stays VALID below.
  await rejected(
    'L5: 1 | 07:16:00 | Voltage | 12 V',
    'Measured voltage 12 V.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F17 WP5: ordinary tables and plain logs with a clock keep their readings (positive controls)', async () => {
  for (const [source, text] of [
    ['L5: Rail | 07:16:00 | Voltage | 12 V', 'Measured voltage 12 V.'],
    ['L5: kernel | 07:16:00 | Measured voltage 12 V | note', 'Measured voltage 12 V.'],
    [
      'L5: 12 | Memory temperature | 45 C | note | extra | more',
      'The memory temperature was 45 C.',
    ],
    ['L5: Run | 2026-12-13 | Measured voltage 12 V | note', 'Measured voltage 12 V.'],
    ['L5: 90 C | Memory temperature | upper limit', 'The memory temperature was 90 C.'],
  ] as const)
    await valid(source, text);
});

test('F17 WP5: the F6 N5-B and F15 threshold rows keep their documented classification, with the exact reason', async () => {
  // F15: `7A | Fan-1-A | 07:16:00 | PS1 | note` has a hexadecimal id and a clock but a free-text second field. It stays PLAIN (a lost
  // Date column cannot be told from an ordinary table), and only a value alone in its own cell can supply a reading from it.
  const f15 = classifyRow('7A | Fan-1-A | 07:16:00 | PS1 | note', 0);
  assert.equal(f15.kind, 'PLAIN');
  assert.equal(f15.alignedOnly, true);
  // F6 N5-B: the row is still classified PLAIN, but it only has the front of a SEL row.
  const f6 = classifyRow('12 | Memory error count 45 | 10:00:00 | Sensor | ok | Asserted', 0);
  assert.equal(f6.kind, 'PLAIN');
  assert.equal(f6.alignedOnly, true);
  // F18 migration (Owner approved): before F18 the embedded count was not FABRICATED (it grounded the count claim); after F18 it is.
  const counted = await claim(
    'L5: 12 | Memory error count 45 | 10:00:00 | Sensor | ok | Asserted',
    'The memory count was 45.',
  );
  assert.ok(counted.codes.includes('FABRICATED_MEASUREMENT'), counted.issues.join());
  // The same front with an embedded READING is withheld (the concrete false acceptance the classifier prevents); a value alone in its
  // own cell with a compatible label is kept (the legitimate behaviour that is NOT lost).
  await rejected(
    'L5: 7A | Fan-1-A | 07:16:00 | PS1 voltage 48 V | note',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  // F21-C1-R2 migration (Owner decision QUARANTINE_BOTH_REQUIRES_OWNER_MIGRATION). The original F15 positive
  // `7A | Fan-1-A | 07:16:00 | Voltage | 48 V` was VALID: a free-text second field was read as "a name column, so an ordinary table". That is
  // not positive structural provenance: the row has the id and the clock of a SEL row, the Event field cannot be established, and a
  // component-looking second field is indistinguishable from a shifted SEL column (`7A | PS1 | 07:16:00 | ...`). It now grounds nothing:
  // VALID -> REJECTED / FABRICATED_MEASUREMENT. The structurally established counterparts below keep their capability.
  await rejected(
    'L5: 7A | Fan-1-A | 07:16:00 | Voltage | 48 V',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  await valid('L5: Rail | 07:16:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage reading 48 V | Asserted',
    'Measured voltage 48 V.',
  );
});

test('F17 WP5: classifier table (kind, aligned-only) for the damaged and the ordinary shapes', () => {
  const table: readonly (readonly [string, string, boolean])[] = [
    ['7A | unavailable | 07:16:00 | PS1 | note', 'SEL_SUSPECT', false],
    ['7A | n/a | 07:16:00 | PS1 | note', 'SEL_SUSPECT', false],
    ['7A | Unknown | 07:16:00 | PS1 | note', 'SEL_SUSPECT', false],
    ['7A | 07:16:00 | PS1 | note', 'PLAIN', true],
    ['7A | Fan-1-A | 07:16:00 | PS1 | note', 'PLAIN', true],
    ['Rail | 07:16:00 | Voltage | 12 V', 'PLAIN', false],
    ['Name | 2026-12-13 | Voltage: 24 V', 'PLAIN', false],
    ['12 | Memory temperature | 45 C | note | extra | more', 'PLAIN', false],
    ['7A | 2026-12-13 | 07:16:00 | PS1 | Event | Asserted', 'SEL_STRICT', false],
  ];
  for (const [row, kind, aligned] of table) {
    const c = classifyRow(row, 0);
    assert.equal(c.kind, kind, row);
    assert.equal(c.alignedOnly === true, aligned, row);
  }
});

// =====================================================================================================================
// Generated corpora (deterministic, no dependency)
// =====================================================================================================================

test('F17 generated: no damaged SEL layout exposes a value that only the sensor field carries', async () => {
  const ids = ['7A', '7AAAAAAAA', '7A7A7A7A7', 'ZZ', '?A'];
  const dates = ['2026-12-13', 'unavailable', 'Unknown', 'n/a', '', '2026-XX-13', 'Pre-Init'];
  const clocks = ['07:16:00', '07:1x:00', '', 'Pre-Init', '07:16'];
  const tails = [
    [EVENT, 'Asserted'],
    [EVENT],
    [EVENT, 'Asserted', 'extra'],
    [EVENT, '12 V'],
  ] as const;
  const sensors = [SENSOR, `${SENSOR} #0x2C`];
  const leaks: string[] = [];
  let rows = 0;
  for (const id of ids)
    for (const date of dates)
      for (const clock of clocks)
        for (const sensor of sensors)
          for (const tail of tails) {
            const row = [id, date, clock, sensor, ...tail].join(' | ');
            const text = `L5: ${row}`;
            rows += 1;
            const r = await claim(text, 'Measured voltage 48 V.');
            // The only legitimate source of `48 V` would be the event field of a STRICT row; none of these has it there.
            if (r.status !== 'REJECTED') leaks.push(`${r.status} ${row}`);
          }
  assert.ok(rows > 500);
  assert.deepEqual(leaks, []);
});

test('F17 generated: every negator in every cue position withholds the reading, and no affirmative sentence does', () => {
  const negators = ['not', 'never', 'cannot', "couldn't", 'without', 'unable to', 'failed to'];
  const negatedForms = (n: string): string[] => [
    `Voltage 24 V was ${n} measured.`,
    `Voltage 24 V ${n} measured.`,
    `${n} measured voltage 24 V.`,
    `Measured ${n} voltage 24 V.`,
    `Voltage: 24 V (${n} measured)`,
    `Measured voltage 24 V: ${n} available.`,
  ];
  let total = 0;
  for (const n of negators)
    for (const text of negatedForms(n)) {
      const m = scanMeasurements(text).measurements.find((q) => q.value === '24');
      assert.ok(m !== undefined, text);
      // The candidate must not be an eligible READING, whether a cue assigned it or the admission of a complete field would.
      const grounds =
        m.eligibility.state === 'ELIGIBLE' &&
        (m.role === 'READING' ||
          (m.role === 'UNKNOWN' && admitsReading({ text, span: m.span, unit: m.unit })));
      assert.equal(grounds, false, text);
      total += 1;
    }
  assert.equal(total, negators.length * 6);
  // Affirmative twins and separate-clause negation stay eligible readings.
  for (const text of [
    'Measured voltage 24 V.',
    'Voltage 24 V was measured.',
    'Observed voltage 24 V.',
    'Voltage not measured. Measured voltage 24 V.',
    'Never mind the fan; measured voltage 24 V.',
    'Measured voltage 24 V, no errors.',
    'Measured voltage 24 V; fan not measured.',
  ]) {
    const m = scanMeasurements(text).measurements.find((q) => q.value === '24');
    assert.equal(m?.eligibility.state, 'ELIGIBLE', text);
  }
});

test('F17 WP2: a label that carries a negator is not a measurement field (terse, assignment and pipe)', async () => {
  for (const source of [
    'L5: No voltage 24 V',
    'L5: Not voltage: 24 V',
    'L5: Never voltage = 24 V',
    "L5: Couldn't voltage 24 V",
  ])
    // F18: a negator linked to the value is now withheld by the candidate status (before F18: `QUANTITY_ROLE_MISMATCH` from the label).
    await rejected(source, V24, 'FABRICATED_MEASUREMENT');
  await rejected('L5: No voltage | 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  // Paired control: the same label without the negator.
  await valid('L5: Voltage 24 V', V24);
});
