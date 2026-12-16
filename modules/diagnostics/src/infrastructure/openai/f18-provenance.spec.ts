/**
 * AI-01R-F18 contract tests: source and claim provenance.
 *
 *  WP-A  one label and dimension authority for every source route (cue-bound, cue-after, assignment, pipe, terse, strict SEL event);
 *  WP-B  candidate-bound polarity and factual status (negated, unavailable, hypothetical, estimated);
 *  WP-C  one numeric ownership grammar and one preprocessing step for source AND claim text;
 *  WP-D  an excerpt that ends in a cut marker never manufactures a complete fact;
 *  WP-E  one SEL field-provenance gate for every numeric role;
 *  WP-F  claim-side polarity;
 *  WP-G  claim-side factual dates.
 *
 * Each defect is asserted at the scanner or classifier level AND through the whole runner with the exact issue code, and each negative
 * has a paired positive control that differs only in the property under test. Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
import { claimNumericText, sanitizeText } from '../../domain/sanitize';
import { classifyRow } from '../../domain/source-structure';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { checkOf, dimmEccSnapshot, hypothesisOf, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';

const ZWSP = String.fromCodePoint(0x200b);
const ZWJ = String.fromCodePoint(0x200d);
const DIV = String.fromCodePoint(0x2215);
const FRAC = String.fromCodePoint(0x2044);
const FULLWIDTH_SLASH = String.fromCodePoint(0xff0f);
const QUARTER = String.fromCodePoint(0xbc);
const ELLIPSIS = String.fromCodePoint(0x2026);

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
const claim = (
  source: string,
  text: string,
  field: 'observation' | 'recommendation' = 'observation',
) =>
  run(
    unparsedSnapshot([`${FILLER}\n${source}`]),
    field === 'observation'
      ? validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] })
      : validOutput({
          observations: [{ text: 'The unit was bench tested.', evidenceKeys: ['E2'] }],
          suggestedChecks: [checkOf({ purpose: text, hypothesisIndexes: [] })],
        }),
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
const reasonOf = (text: string, value = '24'): string => {
  const m = scanMeasurements(text).measurements.find((q) => q.value === value);
  assert.ok(m !== undefined, text);
  return m.eligibility.state === 'ELIGIBLE'
    ? 'ELIGIBLE'
    : (m.eligibility as { reason: string }).reason;
};

// =====================================================================================================================
// WP-A: one label and dimension authority
// =====================================================================================================================

test('F18 WP-A: an explicit cue never bypasses the registered label and its unit (source, runner)', async () => {
  // Blocker 1: the cue-bound route did not consult the registry that the admission route uses.
  const cueBound: readonly (readonly [string, string])[] = [
    ['L5: Measured DTS 24 V', 'Measured voltage 24 V.'],
    ['L5: Measured Vcore 24 C', 'Measured temperature 24 C.'],
    ['L5: Measured temp 24 V', 'Measured voltage 24 V.'],
    ['L5: Measured Foo 24 V', 'Measured voltage 24 V.'],
    ['L5: Measured Foo 24 V', 'The device recorded a 24 V reading.'],
  ];
  for (const [source, text] of cueBound) await rejected(source, text, 'FABRICATED_MEASUREMENT');
  // Assignment, pipe and terse routes keep failing closed.
  await rejected('L5: Temperature: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Foo: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Voltage: 24 C', 'The value was 24 C.', 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Temperature | 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Rack 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
});

test('F18 WP-A: the same registry decides every route (paired positives)', async () => {
  await valid('L5: Measured DTS 24 °C', 'Measured DTS 24 °C.');
  await valid('L5: Measured voltage 24 V', V24);
  await valid('L5: Measured 24 V', V24);
  await valid('L5: Measured the value 24 V', V24);
  await valid('L5: CPU0 Vcore = 1.08 V', 'Measured voltage 1.08 V.');
  await valid('L5: PSU0 Voltage | 12.1 V', 'Measured voltage 12.1 V.');
  await valid('L5: Fan speed: 3000 RPM', 'The value was 3000 RPM.');
  await valid('L5: Measured fan speed 3000 RPM', 'The value was 3000 RPM.');
  await valid(
    'L1: fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s',
    'The voltage was 12.1 V.',
  );
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
    'Measured voltage 48 V.',
  );
  // A strict SEL event whose lexical label contradicts its unit is withheld too.
  await rejected(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Temperature measured 48 V | Asserted',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F18 WP-A: scanner reasons for the cue-bound route', () => {
  assert.equal(reasonOf('Measured DTS 24 V'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('Measured Foo 24 V'), 'LABEL_UNKNOWN');
  assert.equal(reasonOf('Measured temp 24 V'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('Measured DTS 24 °C'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured 24 V'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured value 24 V'), 'ELIGIBLE');
  // A cue AFTER the number withholds only a registered contradiction.
  assert.equal(reasonOf('DTS 24 V measured'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('DTS 24 °C measured'), 'ELIGIBLE');
});

test('F18 WP-A: the claim side uses the same vocabulary for numeric hints', async () => {
  await rejected('L5: Measured voltage 24 V.', 'Measured DTS 24 V.', 'DIMENSION_MISMATCH');
  assert.equal(scanMeasurements('Measured Vcore 1.08 V').measurements[0]?.hint, 'VOLTAGE');
  assert.equal(scanMeasurements('Measured DTS 24 °C').measurements[0]?.hint, 'TEMPERATURE');
  // Ambiguous words (load, usage, rail) are not hints, so they cannot manufacture a dimension mismatch.
  assert.equal(scanMeasurements('Measured load 5 A').measurements[0]?.hint, null);
});

test('F18 WP-A: generated cue x label x unit matrix agrees with an independent oracle', () => {
  const labels: readonly (readonly [string, string | null])[] = [
    ['voltage', 'V'],
    ['Vcore', 'V'],
    ['DTS', '°C'],
    ['temp', '°C'],
    ['power', 'W'],
    ['latency', 'ms'],
    ['throughput', 'MB/s'],
    ['frequency', 'GHz'],
    ['size', 'GB'],
    ['Foo', null],
    ['Rack', null],
  ];
  const units: readonly (readonly [string, string])[] = [
    ['V', 'V'],
    ['C', '°C'],
    ['W', 'W'],
    ['ms', 'ms'],
    ['MB/s', 'MB/s'],
    ['GHz', 'GHz'],
    ['GB', 'GB'],
  ];
  let cases = 0;
  for (const [label, own] of labels)
    for (const [written, canonical] of units) {
      const text = `Measured ${label} 24 ${written}`;
      const eligible = reasonOf(text) === 'ELIGIBLE';
      assert.equal(eligible, own === canonical, text);
      cases += 1;
    }
  assert.equal(cases, labels.length * units.length);
  // No label at all: the unit decides, whatever it is.
  for (const [written] of units)
    assert.equal(reasonOf(`Measured 24 ${written}`), 'ELIGIBLE', written);
});

// =====================================================================================================================
// WP-B: candidate-bound polarity and factual status
// =====================================================================================================================

const STATUS_SOURCES: readonly (readonly [string, string])[] = [
  ['No device in the test setup measured voltage 24 V.', 'NEGATED_READING'],
  ['Measured voltage 24 V was explicitly marked unavailable.', 'UNAVAILABLE_READING'],
  ['Measured voltage 24 V was rejected as invalid.', 'UNAVAILABLE_READING'],
  ['Voltage: 24 V (hypothetical)', 'HYPOTHETICAL_READING'],
  ['Estimated voltage: 24 V', 'ESTIMATED_READING'],
  ['Predicted voltage: 24 V', 'ESTIMATED_READING'],
  ['Projected voltage 24 V', 'ESTIMATED_READING'],
  ['Simulated voltage: 24 V', 'HYPOTHETICAL_READING'],
  ['Voltage would read 24 V when enabled.', 'HYPOTHETICAL_READING'],
  ['Voltage: 24 V (test value', 'HYPOTHETICAL_READING'],
  ['Voltage 24 V was not measured.', 'NEGATED_READING'],
  ['Voltage: 24 V (not measured)', 'NEGATED_READING'],
  ['Measured voltage 24 V: not available.', 'NEGATED_READING'],
  ['Voltage 24 V without a measured value.', 'NEGATED_READING'],
];

test('F18 WP-B: a status word linked to the measurement withholds it, whatever route would admit it (scanner)', () => {
  for (const [text, reason] of STATUS_SOURCES) assert.equal(reasonOf(text), reason, text);
});

test('F18 WP-B: the same sources ground nothing through the runner (exact code)', async () => {
  for (const [text] of STATUS_SOURCES)
    for (const claimText of [V24, 'The device recorded a 24 V reading.'])
      await rejected(
        `L5: ${text}${text.includes('(test value') ? ', not real)' : ''}`,
        claimText,
        'FABRICATED_MEASUREMENT',
      );
  // Never re-promoted by an admission shape: a complete field or pipe cell with a status word stays withheld.
  await rejected('L5: Voltage | 24 V | estimated', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Voltage = 24 V (simulated)', V24, 'FABRICATED_MEASUREMENT');
});

test('F18 WP-B: a status word that does not belong to the measurement leaves it eligible (paired positives)', async () => {
  for (const text of [
    'Measured voltage 24 V.',
    'Voltage not measured. Measured voltage 24 V.',
    'Measured voltage 24 V with no errors.',
    'Measured voltage 24 V at no load.',
    'Measured voltage 24 V, no errors.',
    'Measured voltage 24 V for no particular reason.',
    'Measured voltage 24 V and estimated current 3A.',
    'The estimate was discarded; measured voltage 24 V.',
    'Voltage 24 V was measured.',
  ])
    assert.equal(reasonOf(text), 'ELIGIBLE', text);
  await valid('L5: Voltage not measured. Measured voltage 24 V.', V24);
  await valid('L5: Measured voltage 24 V with no errors.', V24);
  await valid('L5: Measured voltage 24 V at no load.', V24);
  await valid('L5: Measured voltage 24 V, no errors.', V24);
  // A genuine independent reading in another citation supports the claim that cites it, and only that one.
  const sources = ['Voltage 24 V was not measured.', 'Measured voltage 24 V.'] as const;
  assert.equal((await claimAcross(sources, V24, ['E3'])).status, 'VALID');
  const negated = await claimAcross(sources, V24, ['E2']);
  assert.equal(negated.status, 'REJECTED');
  assert.ok(negated.codes.includes('MEASUREMENT_NOT_IN_CITED_EVIDENCE'), negated.issues.join());
});

test('F18 WP-B: a status word belongs to the NEAREST candidate, so an independent neighbour stays eligible', () => {
  assert.equal(reasonOf('Measured voltage 24 V (estimated current 3A)', '24'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured voltage 24 V (estimated current 3A)', '3'), 'ESTIMATED_READING');
  assert.equal(reasonOf('Estimated voltage 24 V measured current 3A', '24'), 'ESTIMATED_READING');
  // Without a parenthesis: `estimated` pre-modifies the NEXT field (`current 3A`), so it is not about the value before it.
  assert.equal(reasonOf('Measured voltage 24 V estimated current 3A', '24'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured voltage 24 V estimated current 3A', '3'), 'ESTIMATED_READING');
});

test('F18 WP-B: calculated and computed values are readings; modal verbs other than would are not status words', () => {
  for (const text of [
    'Calculated power 24 W',
    'Computed voltage 24 V',
    'Voltage may drop to 24 V',
    'Measured voltage 24 V should be stable',
  ])
    assert.notEqual(reasonOf(text.replace(/ W$/, ' W')), 'HYPOTHETICAL_READING', text);
  assert.equal(reasonOf('Computed voltage: 24 V'), 'ELIGIBLE');
});

test('F18 WP-B: a role-less number without a unit is not a status-bearing assertion', async () => {
  // `Slot 2 failed` and a failure event must keep their record numbers and counts.
  assert.equal(reasonOf('Slot 2 failed.', '2'), 'ELIGIBLE');
  await valid('L5: Training failed on channel 3 after 17 retries', 'The device logged 17 retries.');
});

test('F18 WP-B: generated status words x positions', () => {
  const words = [
    'estimated',
    'predicted',
    'projected',
    'simulated',
    'hypothetical',
    'mock',
    'dummy',
    'placeholder',
  ];
  for (const w of words) {
    assert.notEqual(reasonOf(`${w} voltage 24 V`), 'ELIGIBLE', `before: ${w}`);
    assert.notEqual(reasonOf(`Voltage: 24 V (${w})`), 'ELIGIBLE', `parenthesis: ${w}`);
    assert.notEqual(reasonOf(`Measured voltage 24 V was ${w}.`), 'ELIGIBLE', `after: ${w}`);
    // After a preposition, or in another clause, the word describes something else.
    assert.equal(
      reasonOf(`Measured voltage 24 V at ${w} load.`),
      'ELIGIBLE',
      `prepositional: ${w}`,
    );
    assert.equal(reasonOf(`Measured voltage 24 V, ${w} current.`), 'ELIGIBLE', `next clause: ${w}`);
  }
  for (const n of ['not', 'never', 'cannot']) {
    assert.notEqual(reasonOf(`Voltage 24 V was ${n} measured.`), 'ELIGIBLE', n);
    assert.notEqual(reasonOf(`${n} measured voltage 24 V.`), 'ELIGIBLE', n);
    assert.notEqual(reasonOf(`Voltage: 24 V (${n} measured)`), 'ELIGIBLE', n);
  }
  assert.notEqual(reasonOf('Voltage 24 V without a measured value.'), 'ELIGIBLE');
  // A negator inside a prepositional phrase does not negate the measurement, before or after it.
  for (const text of [
    'Measured voltage at no load 24 V',
    'Voltage at no load: 24 V',
    'Voltage with no fan: 24 V',
  ])
    assert.equal(reasonOf(text), 'ELIGIBLE', text);
});

test('F18 WP-B: a status cell next to a value withholds it; a label that merely mentions a phrase does not', async () => {
  for (const source of [
    'L5: Voltage | 24 V | not measured',
    'L5: Voltage | 24 V | n/a',
    'L5: Voltage | 24 V | simulated',
    'L5: No voltage | 24 V',
  ])
    await rejected(source, V24, 'QUANTITY_ROLE_MISMATCH');
  await valid('L5: Voltage | 24 V | stable', V24);
  await valid('L5: Measured voltage 24 V at no load', V24);
});

// =====================================================================================================================
// WP-C: one numeric ownership grammar for source and claim
// =====================================================================================================================

const EXPRESSIONS: readonly string[] = [
  '1/4',
  '1 / 4',
  '1  /  4',
  '1   /   4',
  '1 / (4)',
  '(1)/4',
  '(1)/(4)',
  '1 / [4]',
  `1${DIV}4`,
  `1${FRAC}4`,
  `1${FULLWIDTH_SLASH}4`,
  '12/24',
  '3 out of 4',
  `1${ZWSP}/4`,
  `1 /${ZWSP}4`,
  `1${ZWSP} / 4`,
  '3/4 of 8',
  '3/4 of +8',
  '3/4 of -8',
  '3/4 of + 8',
  '3/4 of (8)',
  '3/4 of the 8',
  '3/4 out of about 8',
];

test('F18 WP-C: every unsupported expression is one lexeme on the claim path and on the source path', () => {
  for (const form of EXPRESSIONS) {
    const text = `Measured voltage ${form} V`;
    const scan = scanMeasurements(claimNumericText(text));
    assert.deepEqual(scan.measurements, [], JSON.stringify(text));
    assert.equal(scan.unsupported.length, 1, JSON.stringify(text));
  }
  for (const text of [`Measured voltage ${QUARTER} V`, `Measured voltage ${QUARTER} of +8 V`])
    assert.deepEqual(scanMeasurements(text).measurements, [], text);
});

test('F18 WP-C: claims carrying an unsupported expression are rejected, whatever the evidence holds', async () => {
  for (const form of EXPRESSIONS) {
    const parts = form.match(/\d+/g) ?? [];
    const evidence = `L5: ${parts.map((p) => `Observed voltage ${p} V.`).join(' ')}`;
    await rejected(evidence, `Measured voltage ${form} V.`, 'UNSUPPORTED_NUMERIC_SYNTAX');
  }
});

test('F18 WP-C: no component of an unsupported source expression grounds a claim (source side)', async () => {
  for (const form of [
    '1  /  4',
    '1 / (4)',
    '(1)/4',
    `1${ZWSP}/4`,
    '3/4 of +8',
    '3/4 of -8',
    '3/4 of + 8',
    '3/4 of (8)',
  ])
    for (const part of form.match(/\d+/g) ?? [])
      await rejected(
        `L5: Measured voltage ${form} V.`,
        `Measured voltage ${part} V.`,
        'FABRICATED_MEASUREMENT',
      );
  await rejected(
    'L5: Measured voltage 3/4 of +8 V.',
    'Measured voltage +8 V.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    'L5: Measured voltage 3/4 of -8 V.',
    'Measured voltage -8 V.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F18 WP-C: independent neighbours, units, identifiers, paths and bare dates are untouched', async () => {
  assert.deepEqual(quantities('Measured voltage 5 V and 1/4 V'), ['5V']);
  assert.deepEqual(quantities('Measured voltage 5 V, measured size 3/4 of +8 GB'), ['5V']);
  assert.deepEqual(quantities('Measured voltage 3/4 V. Measured current 2A'), ['2A']);
  assert.deepEqual(quantities('Throughput 500 MB/s'), ['500MB/s']);
  assert.deepEqual(quantities('Link 8 GT/s'), ['8GT/s']);
  assert.deepEqual(scanMeasurements('DIMM_A1/DIMM_B1 and /dev/nvme0n1 and Fan1/2').unsupported, []);
  assert.equal(scanMeasurements('Seen on 12/13/2026 at start').candidates[0]?.kind, 'DATE');
  await valid('L5: Measured voltage 1/4 V, measured voltage 5 V.', 'Measured voltage 5 V.');
  await valid('L5: Measured voltage 8 V.', 'Measured voltage 8 V.');
});

test('F18 WP-C: claim preprocessing marks hidden characters and preserves line structure', async () => {
  // A hidden character inside a claim numeral is as unsupported as in the source (F17 parity).
  await rejected(
    'L5: Observed voltage 1 V. Observed voltage 4 V.',
    `Measured voltage 1${ZWSP}/4 V.`,
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  await rejected(
    'L5: Observed voltage 2 V.',
    `Measured voltage 2${ZWJ} V.`,
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  await rejected(
    'L5: Observed voltage 124 V. Observed voltage 24 V.',
    `Measured voltage 1${ZWSP}24 V.`,
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  // Line breaks are never collapsed: a sign on its own line stays an ambiguous sign.
  const r = await claim('L5: Measured voltage 24 V.', 'Measured voltage:\n-\n24 V.');
  assert.equal(r.status, 'REJECTED');
  assert.ok(r.codes.includes('AMBIGUOUS_SIGNED_QUANTITY'), r.issues.join());
  // A hidden character that touches no digit changes nothing.
  await valid('L5: Measured voltage 24 V.', `Measured${ZWJ} voltage 24 V.`);
});

// =====================================================================================================================
// WP-D: an excerpt that ends in a cut marker
// =====================================================================================================================

/** The line exactly as the Evidence excerpt builder writes a long line: 300 characters, then the ellipsis. */
const cutLine = (text: string) => `${text.slice(0, 300)}${ELLIPSIS}`;
const padTo = (pad: number, tail: string) => `${'y'.repeat(pad)} ${tail}`;

test('F18 WP-D: the incomplete terminal clause of a cut line grounds nothing', async () => {
  // `245 V` cut to `24`: the claim `24` is a fragment of a number the evidence does not hold.
  await rejected(
    `L5: ${cutLine(padTo(280, 'Measured voltage 245 V'))}`,
    'Measured voltage 24.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    `L5: ${cutLine(padTo(280, 'Measured voltage 24'))}`,
    'Measured voltage 24.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    `L5: ${cutLine(padTo(279, 'Measured voltage 2.5 V'))}`,
    'Measured voltage 2.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    `L5: ${cutLine(padTo(279, 'Measured voltage 3/4 V'))}`,
    'Measured voltage 3.',
    'FABRICATED_MEASUREMENT',
  );
  // The unit is cut: `24 V…` could be `24 VA`.
  await rejected(
    `L5: ${cutLine(padTo(279, 'Measured voltage 24 V'))}`,
    'Measured voltage 24 V.',
    'FABRICATED_MEASUREMENT',
  );
  // The qualification after the cut is lost: `24 V … was marked unavailable` cannot be told from a complete reading.
  await rejected(
    `L5: ${cutLine(padTo(272, 'Measured voltage 24 V was marked unavailable'))}`,
    V24,
    'FABRICATED_MEASUREMENT',
  );
  // A short, authored `24…` cannot be told from a cut.
  await rejected(
    `L5: Measured voltage 24${ELLIPSIS}`,
    'Measured voltage 24.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F18 WP-D: complete readings before the cut clause stay usable (paired positives)', async () => {
  const line = cutLine(`Measured voltage 5 V. ${padTo(262, 'Measured voltage 245 V')}`);
  await valid(`L5: ${line}`, 'Measured voltage 5 V.');
  await rejected(`L5: ${line}`, 'Measured voltage 24.', 'FABRICATED_MEASUREMENT');
  // A previous independent line, and an unrelated reading elsewhere in the same cited item.
  await valid(
    `L5: Measured voltage 5 V.\nL6: ${cutLine(padTo(280, 'Measured voltage 245 V'))}`,
    'Measured voltage 5 V.',
  );
  await valid(
    `L5: ${cutLine(padTo(280, 'Measured voltage 245 V'))}\nL6: Measured voltage 5 V.`,
    'Measured voltage 5 V.',
  );
  // A line that is not cut keeps its last clause.
  await valid(`L5: ${padTo(280, 'Measured voltage 245 V')}`, 'Measured voltage 245 V.');
});

test('F18 WP-D: the guard composes with the Diagnostics-local cut (textCut), across every cut position', async () => {
  // The manifest cuts an item at 600 characters and ends it with the same marker. Whatever the position of the cut, the last clause is
  // incomplete (nothing may be grounded from it), and the intact reading earlier in the item stays usable.
  let cutCases = 0;
  let preserved = 0;
  let withheld = 0;
  for (let pad = 440; pad < 520; pad += 3) {
    const row = `L5: ${'x'.repeat(pad)} Measured voltage 5 V. Measured voltage 245 V. Measured current 3A.`;
    const cut = sanitizeText(`${FILLER}\n${row}`, 600).cut;
    if (!cut) continue;
    cutCases += 1;
    const kept = sanitizeText(`${FILLER}\n${row}`, 600).text;
    // F20 migration (Owner approved, WP-4). Before F20 every complete reading of the item stayed usable whatever the final cut fragment was.
    // After F20 a complete reading that is followed by a cut fragment that could still become a retraction (`Mea…` of `Measurement`, or
    // `Measured c…` of `Measured correction`) is withheld, because the fragment may be its retraction. The runner and the scanner must agree
    // on every cut position, and the capability is preserved at the other positions (counted below).
    const body = kept.slice(kept.indexOf('L5: ') + 4);
    for (const [value, claimText] of [
      ['5', 'Measured voltage 5 V.'],
      ['245', 'Measured voltage 245 V.'],
    ] as const) {
      if (!body.includes(`Measured voltage ${value} V.`)) {
        if (value === '245') await rejected(row, claimText, 'FABRICATED_MEASUREMENT');
        continue;
      }
      const eligible =
        scanMeasurements(body).measurements.find((q) => q.value === value)?.eligibility.state ===
        'ELIGIBLE';
      const status = (await claim(row, claimText)).status;
      assert.equal(status !== 'REJECTED', eligible, `pad ${pad} reading ${value}`);
      if (eligible) preserved += 1;
      else withheld += 1;
    }
  }
  assert.ok(preserved >= 5, `preserved ${preserved}`);
  assert.ok(withheld >= 1, `withheld ${withheld}`);
  assert.ok(cutCases >= 10, String(cutCases));
});

// =====================================================================================================================
// WP-E: one SEL field-provenance gate for every numeric role
// =====================================================================================================================

const EVENT = 'Discrete state changed';
const SENSORS: readonly (readonly [string, string])[] = [
  ['PS1 voltage 48 V', 'Measured voltage 48 V.'],
  ['PS1 error count 48', 'The error count was 48.'],
  ['PS1 sensor 0x2C', 'The sensor was 0x2C.'],
  ['PS1 slot 48', 'The slot was 48.'],
];

test('F18 WP-E: the reproduced rows ground no role (reading, count, hex, role-less)', async () => {
  for (const [sensor, text] of SENSORS) {
    await rejected(
      `L5: ZZ | 2026-XX-13 | 07:16:00 | ${sensor} | ${EVENT}`,
      text,
      'FABRICATED_MEASUREMENT',
    );
    await rejected(`L5: 7A | 07:16:00 | ${sensor} | ${EVENT}`, text, 'FABRICATED_MEASUREMENT');
    await rejected(
      `L5: 7A | unavailable | 07:16:00 | ${sensor} | ${EVENT} | Asserted`,
      text,
      'FABRICATED_MEASUREMENT',
    );
    await rejected(
      `L5: 7A | 2026-12-13 | 07:16:00 | ${sensor} | ${EVENT} | Asserted`,
      text,
      'FABRICATED_MEASUREMENT',
    );
  }
});

test('F18 WP-E: the bounded damaged-date signature, whatever the record id', () => {
  for (const id of ['ZZ', '?A', '7A', 'Run'])
    assert.equal(
      classifyRow(`${id} | 2026-XX-13 | 07:16:00 | PS1 | ${EVENT}`, 0).kind,
      'SEL_SUSPECT',
      id,
    );
  // Ordinary dates written without padding are not damaged.
  assert.equal(classifyRow('Run | 2026-1-13 | 10:00:00 | Voltage | 12 V', 0).kind, 'PLAIN');
  assert.equal(classifyRow('Rail | 07:16:00 | Voltage | 12 V', 0).kind, 'PLAIN');
  assert.equal(classifyRow('7A | Fan-1-A | 07:16:00 | PS1 | note', 0).kind, 'PLAIN');
});

test('F18 WP-E: positive controls keep their capability, for every role where the source supports it', async () => {
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
    'Measured voltage 48 V.',
  );
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage reading 48 V > threshold 50 V | Asserted',
    'The threshold was 50 V.',
  );
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Correctable errors count 48 | Asserted',
    'The error count was 48.',
  );
  await valid('L5: Rail | 07:16:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid('L5: Run | 2026-1-13 | 10:00:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid(
    'L5: srv01 | 07:16:00 | kernel: EDAC read 4890 MB on DIMM_A1 | note',
    'The device read 4890 MB on DIMM_A1.',
  );
  await valid('L5: Host | 10:00:00 | Memory error count 45 | ok', 'The memory count was 45.');
  // F21-C1-R1 migration (Engineering Owner decision: a compatible unit proves numeric shape, not field provenance): the SEL-fronted row has a
  // hexadecimal id and a clock but no date, so its field identity is unresolved. Before: VALID. After: REJECTED, FABRICATED_MEASUREMENT.
  // The plain-table controls (`Rail | ...`, `Run | 2026-1-13 | ...`, `7A | Fan-1-A | ...`) keep VALID.
  await rejected(
    'L5: 7A | 07:16:00 | Voltage | 48 V | Discrete',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  // F21-C1 migration (Engineering Owner conditionally approved: strict quarantine of SEL-fronted rows whose field roles are unresolved).
  // Fixture: a hexadecimal id and a clock open the row but there is no date, so `Memory error count` may be a sensor field and `45` an
  // event field or a record number: no field role is proven. Before: VALID (role-less number). After: REJECTED, FABRICATED_MEASUREMENT.
  await rejected(
    'L5: 0A | 10:00:00 | Memory error count | 45 | ok',
    'Memory item 45 was listed.',
    'FABRICATED_MEASUREMENT',
  );
  // Positively structured control (the first cell is not a SEL id): the same cells keep the role-less number.
  await valid('L5: Host | 10:00:00 | Memory error count | 45 | ok', 'Memory item 45 was listed.');
});

test('F18 WP-E: F6 N5-B contract migration (Owner approved): the embedded count no longer grounds a COUNT claim', async () => {
  const row = 'L3: 12 | Memory error count 45 | 10:00:00 | Sensor | ok | Asserted';
  // Before F18: not FABRICATED (the embedded count grounded). After F18: REJECTED with FABRICATED_MEASUREMENT.
  await rejected(row, 'The memory count was 45.', 'FABRICATED_MEASUREMENT');
  await rejected(row, 'Memory item 45 was listed.', 'FABRICATED_MEASUREMENT');
  // Preserved: the same count in a clearly non-SEL source, and as a strict SEL event count.
  await valid('L3: Host | 10:00:00 | Memory error count 45 | ok', 'The memory count was 45.');
  await valid(
    'L3: 12 | 05/01/2024 | 10:00:00 | Sensor | Memory error count 45 | Asserted',
    'The memory count was 45.',
  );
  // F21-C1 migration (Engineering Owner conditionally approved: strict quarantine of SEL-fronted rows whose field roles are unresolved).
  // Fixture `12 | 10:00:00 | Memory error count | 45 | ok`: a SEL-shaped front (hexadecimal id, clock) without a date. Before: the value
  // grounded as a role-less number and a COUNT claim was QUANTITY_ROLE_MISMATCH. After: neither grounds, both are FABRICATED_MEASUREMENT.
  await rejected(
    'L3: 12 | 10:00:00 | Memory error count | 45 | ok',
    'Memory item 45 was listed.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    'L3: 12 | 10:00:00 | Memory error count | 45 | ok',
    'The memory count was 45.',
    'FABRICATED_MEASUREMENT',
  );
  // Positively structured control: a value alone in its own cell of a plain table still grounds, as a role-less number only.
  await valid('L3: Host | 10:00:00 | Memory error count | 45 | ok', 'Memory item 45 was listed.');
  await rejected(
    'L3: Host | 10:00:00 | Memory error count | 45 | ok',
    'The memory count was 45.',
    'QUANTITY_ROLE_MISMATCH',
  );
});

test('F18 WP-E: generated SEL damage grid, all roles', async () => {
  const ids = ['7A', '7AAAAAAAA', 'ZZ', '?A'];
  const dates = ['2026-12-13', 'unavailable', 'Unknown', 'n/a', '', '2026-XX-13', 'Pre-Init'];
  const clocks = ['07:16:00', '07:1x:00', '', 'Pre-Init'];
  const tails = [
    [EVENT, 'Asserted'],
    [EVENT],
    [EVENT, '12 V'],
    [EVENT, 'Asserted', 'extra'],
  ] as const;
  const leaks: string[] = [];
  let rows = 0;
  for (const [sensor, text] of SENSORS)
    for (const id of ids)
      for (const date of dates)
        for (const clock of clocks)
          for (const tail of tails) {
            const row = [id, date, clock, sensor, ...tail].join(' | ');
            // A SEL row with exactly ONE damaged field (a valid strict row is not damaged).
            if (id === '7A' && date === '2026-12-13' && clock === '07:16:00' && tail.length === 2)
              continue;
            rows += 1;
            const r = await claim(`L5: ${row}`, text);
            if (r.status !== 'REJECTED') leaks.push(`${text} ${r.status} ${row}`);
          }
  assert.ok(rows > 1500, String(rows));
  assert.deepEqual(leaks, []);
});

// =====================================================================================================================
// WP-F: claim-side polarity
// =====================================================================================================================

test('F18 WP-F: a negated, unavailable or estimated observation is not supported by the same number', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  for (const text of [
    'Voltage 24 V was not measured.',
    'No voltage of 24 V was recorded.',
    'The voltage was estimated at 24 V.',
    'Voltage 24 V was explicitly unavailable.',
    'The simulated voltage was 24 V.',
  ])
    await rejected(evidence, text, 'QUANTITY_ROLE_MISMATCH');
  // Grounding comes first: a missing value keeps its fabricated-measurement code.
  await rejected(evidence, 'Voltage 25 V was not measured.', 'FABRICATED_MEASUREMENT');
});

test('F18 WP-F: affirmative claims and independent clauses stay VALID', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  await valid(evidence, 'Voltage 24 V was measured.');
  await valid(evidence, 'Voltage 24 V was measured. Current was not measured.');
  await valid(evidence, 'Voltage 24 V was measured, and no fault was reported.');
  await valid(evidence, 'Voltage was measured at 24 V with no errors.');
  // A numberless negation is not a factual quantity claim.
  await valid(evidence, 'Current was not measured.');
});

test('F18 WP-F: the rule is scoped by output field', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  // A recommendation does not assert an observation: its purpose text may speak of an unmeasured value.
  const rec = await claim(
    evidence,
    'Re-measure: voltage 24 V was not measured under load.',
    'recommendation',
  );
  assert.ok(!rec.codes.includes('QUANTITY_ROLE_MISMATCH'), rec.issues.join());
  // The same text as an observation is rejected (paired).
  await rejected(
    evidence,
    'Re-measure: voltage 24 V was not measured under load.',
    'QUANTITY_ROLE_MISMATCH',
  );
  const hypothesis = async (reasoning: string) =>
    run(
      unparsedSnapshot([`${FILLER}\n${evidence.slice(4)}`]),
      validOutput({ hypotheses: [hypothesisOf({ reasoning })] }),
    );
  // A hypothesis keeps its uncertain language ...
  for (const text of [
    'The voltage may be close to 24 V and could be an estimated value.',
    'The voltage may be an estimated 24 V.',
    'If the rail were enabled the voltage would be a simulated 24 V.',
  ]) {
    const uncertain = await hypothesis(text);
    assert.ok(
      !uncertain.issues.some((i) => i.startsWith('QUANTITY_ROLE_MISMATCH')),
      `${text} ${uncertain.issues.join()}`,
    );
  }
  // ... but a clear factual misrepresentation (negated or unavailable) is rejected.
  for (const text of ['The voltage 24 V was not measured.', 'The voltage 24 V was unavailable.']) {
    const r = await hypothesis(text);
    assert.ok(r.codes.includes('QUANTITY_ROLE_MISMATCH'), `${text} ${r.issues.join()}`);
  }
});

test('F18 WP-B: the nearest-candidate and bare-number boundaries', async () => {
  // A parenthesis that holds another number describes that number: `simulated` belongs to 5 W, not to the voltage before it.
  assert.equal(reasonOf('Measured voltage 24 V (simulated 5 W)', '24'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured voltage 24 V (simulated 5 W)', '5'), 'HYPOTHETICAL_READING');
  // A bare record number carries no unit and no role: a status word near it is not a status-bearing assertion.
  assert.equal(reasonOf('Slot 2 was not found', '2'), 'ELIGIBLE');
  assert.equal(reasonOf('Slot 2 was estimated', '2'), 'ELIGIBLE');
  await valid('L5: Slot 2 was not found.', 'The slot was 2.');
  // An ambiguous label word (`load`) never overrules a registered quantity next to it.
  assert.equal(reasonOf('Measured voltage load 24 V'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured load 85 %', '85'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured load 24 V'), 'LABEL_UNIT_CONFLICT');
});

test('F18 WP-C: an expression split across lines and spaces of a claim is still one expression', async () => {
  // Space, line break and space around the slash: three whitespace characters on each side.
  for (const form of ['1 \n / \n 4', '1 \n/ \n4', '(1) \n / \n (4)'])
    await rejected(
      'L5: Observed voltage 1 V. Observed voltage 4 V.',
      `Measured voltage ${form} V.`,
      'UNSUPPORTED_NUMERIC_SYNTAX',
    );
});

// =====================================================================================================================
// WP-G: factual date claims
// =====================================================================================================================

test('F18 WP-G: a date-bearing factual observation is not supported, even when the evidence holds the same date', async () => {
  for (const [source, text] of [
    ['L5: Measured voltage 24 V.', 'The voltage was measured on 12/13/2026.'],
    ['L5: Measured voltage 24 V.', 'Measured voltage 24 V on 2026/12/13.'],
    ['L5: Measured voltage 24 V.', 'Measured voltage 24 V on 2026-12-13.'],
    ['L5: Measured voltage 24 V on 12/13/2026.', 'The voltage was measured on 12/13/2026.'],
    ['L5: Measured voltage 24 V on 2026-12-13.', 'Measured voltage 24 V on 2026-12-13.'],
    [
      'L5: 7A | 12/13/2026 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
      'Measured voltage 48 V on 12/13/2026.',
    ],
  ] as const)
    await rejected(source, text, 'UNSUPPORTED_NUMERIC_SYNTAX');
  // The ISO date's components are not a way to validate a date.
  const iso = await claim(
    'L5: Measured voltage 24 V. Run 2026 step 12 slot 13.',
    'Measured voltage 24 V on 2026-12-13.',
  );
  assert.equal(iso.status, 'REJECTED');
  assert.ok(iso.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), iso.issues.join());
});

test('F18 WP-G: claims without a date, source date metadata and non-observation fields are unaffected', async () => {
  await valid('L5: Measured voltage 24 V on 12/13/2026.', V24);
  await valid(
    'L5: 7A | 12/13/2026 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
    'Measured voltage 48 V.',
  );
  assert.equal(scanMeasurements('Seen on 12/13/2026 at start').candidates[0]?.kind, 'DATE');
  const rec = await claim(
    'L5: Measured voltage 24 V.',
    'Re-run the bench test before 12/13/2026.',
    'recommendation',
  );
  assert.ok(!rec.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), rec.issues.join());
  // Month-name dates are not recognised as dates: their numbers are checked as ordinary numbers (documented limitation).
  const month = await claim(
    'L5: Measured voltage 24 V.',
    'Measured voltage 24 V on December 13, 2026.',
  );
  assert.equal(month.status, 'REJECTED');
});

test('F18 WP-G: month-name dates (F19 migration: now recognised and rejected as factual dates)', async () => {
  // Before F19 (documented limitation): a month-name date was NOT recognised, so it was accepted whenever its day and year occurred as
  // numbers in the cited evidence (VALID). After F19 (Owner authorised): the finite month-name recognizer makes it one unsupported
  // lexeme, so the claim is REJECTED with UNSUPPORTED_NUMERIC_SYNTAX whatever the evidence holds.
  const accidental = await claim(
    'L5: Measured voltage 24 V. Run 13 of 2026.',
    'Measured voltage 24 V on December 13, 2026.',
  );
  assert.equal(accidental.status, 'REJECTED', accidental.issues.join());
  assert.ok(accidental.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), accidental.issues.join());
  const absent = await claim(
    'L5: Measured voltage 24 V.',
    'Measured voltage 24 V on December 13, 2026.',
  );
  assert.equal(absent.status, 'REJECTED');
  assert.ok(absent.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), absent.issues.join());
});
