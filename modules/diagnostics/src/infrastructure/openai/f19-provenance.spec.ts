/**
 * AI-01R-F19 contract tests: bounded grounding trust boundary.
 *
 *  WP-A  one label CHAIN: every associated registered label must fit the unit, an unknown explicit label never becomes a reading;
 *  WP-B  an explicit adjacent retraction sentence withholds the reading it refers to;
 *  WP-C  every numeric expression outside the supported grammar is ONE unsupported lexeme (never two eligible components);
 *  WP-D  a correction or retraction tail, complete or cut, belongs to the reading before it;
 *  WP-E  a value alone in a cell needs a neighbouring cell that names what it is;
 *  WP-F  the same retraction semantics on claims, scoped by output field;
 *  WP-G  a factual date is not validated; a scheduling date in a recommendation is masked, not accepted as a fact.
 *
 * Critical invariant: an input outside the supported recognition grammar must not become VALID merely because its unsupported syntax
 * was split into separately matching numeric components.
 *
 * Each defect is asserted at the scanner level AND through the whole runner with the exact code, with paired positive controls and
 * deterministic generated corpora. Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
import { claimNumericText } from '../../domain/sanitize';
import { classifyRow } from '../../domain/source-structure';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { checkOf, dimmEccSnapshot, hypothesisOf, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';
const ELLIPSIS = String.fromCodePoint(0x2026);
const ZWSP = String.fromCodePoint(0x200b);
const ch = (code: number) => String.fromCodePoint(code);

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
    issues: (record.validation?.issues ?? []).map((i) => `${i.code}:${i.level}@${i.path}`),
    codes: (record.validation?.issues ?? []).map((i) => i.code),
  };
};

type Field = 'observation' | 'summary' | 'limitation' | 'hypothesis' | 'recommendation';
const V24 = 'Measured voltage 24 V.';
const outputFor = (field: Field, text: string): Record<string, unknown> => {
  const base = { observations: [{ text: V24, evidenceKeys: ['E2'] }] };
  switch (field) {
    case 'observation':
      return validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] });
    case 'summary':
      return validOutput({ ...base, summary: text });
    case 'limitation':
      return validOutput({ ...base, limitations: [text] });
    case 'hypothesis':
      return validOutput({ ...base, hypotheses: [hypothesisOf({ reasoning: text })] });
    case 'recommendation':
      return validOutput({
        ...base,
        suggestedChecks: [checkOf({ purpose: text, hypothesisIndexes: [] })],
      });
  }
};
const inField = (source: string, field: Field, text: string) =>
  run(unparsedSnapshot([`${FILLER}\n${source}`]), outputFor(field, text));
const claim = (source: string, text: string) => inField(source, 'observation', text);
const claimAcross = (sources: readonly string[], text: string, keys: readonly string[]) =>
  run(
    unparsedSnapshot(sources.map((s) => `${FILLER}\n${s}`)),
    validOutput({ observations: [{ text, evidenceKeys: [...keys] }] }),
  );
const rejected = async (
  source: string,
  text: string,
  code: string,
  field: Field = 'observation',
) => {
  const r = await inField(source, field, text);
  assert.equal(
    r.status,
    'REJECTED',
    `${field}: ${text} | ${JSON.stringify(source)} -> ${r.status} ${r.issues}`,
  );
  assert.ok(
    r.codes.includes(code),
    `${field}: ${text} | ${JSON.stringify(source)} -> expected ${code}, got ${r.issues}`,
  );
};
const valid = async (source: string, text: string, field: Field = 'observation') => {
  const r = await inField(source, field, text);
  assert.equal(
    r.status,
    'VALID',
    `${field}: ${text} | ${JSON.stringify(source)} -> ${r.status} ${r.issues}`,
  );
};

const quantities = (text: string) =>
  scanMeasurements(claimNumericText(text)).measurements.map((m) => `${m.value}${m.unit}`);
const reasonOf = (text: string, value = '24'): string => {
  const m = scanMeasurements(claimNumericText(text)).measurements.find((q) => q.value === value);
  assert.ok(m !== undefined, text);
  return m.eligibility.state === 'ELIGIBLE'
    ? 'ELIGIBLE'
    : (m.eligibility as { reason: string }).reason;
};

// =====================================================================================================================
// WP-A: one label chain
// =====================================================================================================================

test('F19 WP-A: a conflicting or unknown explicit label never becomes a reading (every route)', async () => {
  const cue: readonly (readonly [string, string])[] = [
    ['L5: Measured DTS voltage 24 V', V24],
    ['L5: Measured voltage DTS 24 V', V24],
    ['L5: Measured temperature voltage 24 V', V24],
    ['L5: Measured voltage temperature 24 C', 'Measured temperature 24 C.'],
    ['L5: Foo: 24 V was measured.', V24],
    ['L5: Foo 24 V measured', V24],
    ['L5: DTS: 24 V measured', V24],
  ];
  for (const [source, text] of cue) await rejected(source, text, 'FABRICATED_MEASUREMENT');
  // The admission routes use the same chain.
  await rejected('L5: DTS voltage: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: DTS voltage | 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Temperature voltage 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Foo: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
});

test('F19 WP-A: unlabeled explicit readings, qualified components and compatible chains stay VALID (paired positives)', async () => {
  await valid('L5: Measured 24 V', V24);
  await valid('L5: Measured voltage 24 V', V24);
  await valid('L5: Measured DTS 24 °C', 'Measured DTS 24 °C.');
  await valid('L5: CPU0 Vcore = 1.08 V', 'Measured voltage 1.08 V.');
  await valid('L5: PSU0 Voltage | 12.1 V', 'Measured voltage 12.1 V.');
  await valid('L5: CPU0 Measured voltage 24 V', V24);
  await valid('L5: Power supply voltage: 24 V', V24);
  await valid('L5: PSU0 Voltage: 24 V was measured.', V24);
  await valid('L5: Inlet temperature: 24 C', 'Measured temperature 24 C.');
  await valid('L5: Voltage 24 V measured', V24);
  await valid(
    'L1: fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s',
    'The voltage was 12.1 V.',
  );
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
    'Measured voltage 48 V.',
  );
});

test('F19 WP-A: scanner reasons for the chain', () => {
  assert.equal(reasonOf('Measured DTS voltage 24 V'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('Measured voltage DTS 24 V'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('Foo: 24 V was measured'), 'LABEL_UNKNOWN');
  assert.equal(reasonOf('Foo 24 V measured'), 'LABEL_UNKNOWN');
  assert.equal(reasonOf('24 V measured'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured 24 V'), 'ELIGIBLE');
  assert.equal(reasonOf('CPU0 Measured voltage 24 V'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured Foo voltage 24 V'), 'ELIGIBLE');
  // An ambiguous word is judged against its OWN dimension, never as a wildcard.
  assert.equal(reasonOf('Measured load 24 V'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('Measured load 85 %', '85'), 'ELIGIBLE');
  assert.equal(reasonOf('Measured voltage load 24 V'), 'ELIGIBLE');
});

test('F19 WP-A: generated chain matrix (every pair of registered words x every unit) agrees with an oracle', () => {
  const words: readonly (readonly [string, string])[] = [
    ['voltage', 'V'],
    ['temperature', '°C'],
    ['power', 'W'],
    ['latency', 'ms'],
    ['throughput', 'MB/s'],
    ['frequency', 'GHz'],
    ['size', 'GB'],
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
  for (const [a, da] of words)
    for (const [b, db] of words)
      for (const [written, canonical] of units) {
        const text = `Measured ${a} ${b} 24 ${written}`;
        // The chain is eligible only when BOTH words measure the unit's dimension.
        assert.equal(reasonOf(text) === 'ELIGIBLE', da === canonical && db === canonical, text);
        // The same decision for a label that follows the cue (`temp voltage 24 V measured`).
        assert.equal(
          reasonOf(`${a} ${b} 24 ${written} measured`) === 'ELIGIBLE',
          da === canonical && db === canonical,
          text,
        );
        cases += 1;
      }
  assert.equal(cases, 7 * 7 * 7);
});

// =====================================================================================================================
// WP-B: adjacent explicit retraction (source)
// =====================================================================================================================

const RETRACTIONS = [
  'The reading was not valid.',
  'This measurement was invalid.',
  'The value was rejected.',
  'That result was unavailable.',
  'It was invalid.',
  'This reading is not available.',
  'The measurement was discarded.',
];

test('F19 WP-B: an adjacent retraction sentence withholds the reading it refers to (source, runner)', async () => {
  for (const sentence of RETRACTIONS) {
    assert.equal(reasonOf(`Measured voltage 24 V. ${sentence}`), 'UNAVAILABLE_READING', sentence);
    await rejected(`L5: Measured voltage 24 V. ${sentence}`, V24, 'FABRICATED_MEASUREMENT');
    // The next ROW of the same item.
    await rejected(`L5: Measured voltage 24 V.\nL6: ${sentence}`, V24, 'FABRICATED_MEASUREMENT');
  }
});

test('F19 WP-B: a sentence about another measurement, a neutral sentence or an earlier sentence retracts nothing', async () => {
  for (const sentence of [
    'The current reading was not valid.',
    'The fan reading was invalid.',
    'The temperature value was rejected.',
    'The reading was valid.',
    'The value was recorded.',
    'This measurement was measured twice.',
    'The result was available.',
  ])
    assert.equal(reasonOf(`Measured voltage 24 V. ${sentence}`), 'ELIGIBLE', sentence);
  await valid('L5: Measured voltage 24 V. The current reading was not valid.', V24);
  await valid('L5: Measured voltage 24 V. The fan reading was invalid.', V24);
  await valid('L5: The reading was invalid. Measured voltage 24 V.', V24);
  // A separate affirmative reading after an invalidation, and an independent reading in another cited item.
  await valid(
    'L5: Measured voltage 24 V. The reading was not valid. Measured voltage 25 V.',
    'Measured voltage 25 V.',
  );
  const items = [
    'Measured voltage 24 V. The reading was not valid.',
    'Measured voltage 24 V.',
  ] as const;
  assert.equal((await claimAcross(items, V24, ['E3'])).status, 'VALID');
  assert.equal((await claimAcross(items, V24, ['E2'])).status, 'REJECTED');
});

test('F19 WP-B: an ambiguous referent withholds the whole preceding sentence, and only that sentence', async () => {
  const text = 'Measured voltage 24 V and measured current 3A. The reading was not valid.';
  // `and` separates two readings of ONE sentence; the retraction cannot tell them apart.
  assert.equal(reasonOf(text, '24'), 'UNAVAILABLE_READING');
  assert.equal(reasonOf(text, '3'), 'UNAVAILABLE_READING');
  // The earlier sentence is not the immediately preceding one.
  assert.equal(
    reasonOf('Measured voltage 24 V. Measured current 3A. The reading was not valid.', '24'),
    'ELIGIBLE',
  );
  assert.equal(
    reasonOf('Measured voltage 24 V. Measured current 3A. The reading was not valid.', '3'),
    'UNAVAILABLE_READING',
  );
  await valid('L5: Measured voltage 24 V. Measured current 3A. The reading was not valid.', V24);
  await rejected(
    'L5: Measured voltage 24 V. Measured current 3A. The reading was not valid.',
    'Measured current 3A.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F19 WP-B: the retraction cannot be bypassed by an admission shape', async () => {
  for (const source of [
    'L5: Voltage: 24 V. The reading was not valid.',
    'L5: Voltage = 24 V. This measurement was invalid.',
    'L5: Voltage 24 V. It was invalid.',
    'L5: Voltage | 24 V\nL6: The value was rejected.',
  ])
    await rejected(source, V24, 'FABRICATED_MEASUREMENT');
});

test('F19 WP-B: generated retraction vocabulary x referent noun x extra word', () => {
  const nouns = ['reading', 'value', 'measurement', 'result'];
  const lead = ['The', 'This', 'That'];
  const status = [
    'was not valid',
    'was invalid',
    'was rejected',
    'was unavailable',
    'was discarded',
    'is not available',
  ];
  let cases = 0;
  for (const d of lead)
    for (const n of nouns)
      for (const s of status) {
        assert.equal(
          reasonOf(`Measured voltage 24 V. ${d} ${n} ${s}.`),
          'UNAVAILABLE_READING',
          `${d} ${n} ${s}`,
        );
        // One word outside the closed set makes the sentence about something else.
        assert.equal(
          reasonOf(`Measured voltage 24 V. ${d} fan ${n} ${s}.`),
          'ELIGIBLE',
          `${d} fan ${n} ${s}`,
        );
        assert.equal(
          reasonOf(`Measured voltage 24 V. ${d} current ${n} ${s}.`),
          'ELIGIBLE',
          `${d} current ${n} ${s}`,
        );
        cases += 1;
      }
  assert.equal(cases, 3 * 4 * 6);
});

// =====================================================================================================================
// WP-C: complete atomic numeric expressions
// =====================================================================================================================

const SLASH_CHARS = [
  '/',
  ch(0x2044),
  ch(0x2215),
  ch(0x29f8),
  ch(0x2571),
  ch(0xff0f),
  ch(0xf7),
  ch(0x2236),
];

const EXPRESSIONS: readonly string[] = [
  '1/4',
  '1 / 4',
  '1 / ((4))',
  '((1))/((4))',
  '1 / (((4)))',
  '1 / ((((4))))',
  '(((((1)))))/4',
  '1 / [[[[4]]]]',
  '1 / {{{{4}}}}',
  '1       /       4',
  `1${ZWSP} / ((4))`,
  '3/4 of +8',
  '3/4 of ((8))',
  '3/4 of ((((8))))',
  '3/4 of (((( + 8 ))))',
  '3 out of 4',
  ...SLASH_CHARS.slice(1).flatMap((s) => [`1${s}4`, `1 ${s} ((4))`, `1 ${s} ((((4))))`]),
];

test('F19 WP-C: every expression outside the supported grammar is one unsupported lexeme, source scan and claim scan', () => {
  for (const form of EXPRESSIONS) {
    const text = `Measured voltage ${form} V`;
    const scan = scanMeasurements(claimNumericText(text));
    assert.deepEqual(scan.measurements, [], JSON.stringify(text));
    assert.equal(scan.unsupported.length, 1, JSON.stringify(text));
  }
});

test('F19 WP-C: claims with such an expression are rejected, and no component of a source expression grounds anything', async () => {
  for (const form of EXPRESSIONS) {
    const parts = form.match(/\d+/g) ?? [];
    const evidence = `L5: ${parts.map((p) => `Observed voltage ${p} V.`).join(' ')}`;
    await rejected(evidence, `Measured voltage ${form} V.`, 'UNSUPPORTED_NUMERIC_SYNTAX');
  }
  for (const form of [
    '1 / ((4))',
    '1 / ((((4))))',
    `1${ch(0x29f8)}4`,
    `1${ch(0x2571)}4`,
    `1${ch(0x2236)}4`,
    `1${ch(0xf7)}4`,
    '3/4 of ((((8))))',
    '3/4 of (((( + 8 ))))',
  ])
    for (const part of form.match(/\d+/g) ?? [])
      await rejected(
        `L5: Measured voltage ${form} V.`,
        `Measured voltage ${part} V.`,
        'FABRICATED_MEASUREMENT',
      );
});

test('F19 WP-C: independent neighbours, units, identifiers, paths and bare dates are untouched', async () => {
  assert.deepEqual(quantities('Measured voltage 5 V and 1 / ((((4)))) V'), ['5V']);
  assert.deepEqual(quantities('Measured voltage 5 V, measured size 3/4 of ((((8)))) GB'), ['5V']);
  assert.deepEqual(quantities('Throughput 500 MB/s'), ['500MB/s']);
  assert.deepEqual(quantities('Link 8 GT/s'), ['8GT/s']);
  assert.deepEqual(scanMeasurements('DIMM_A1/DIMM_B1 and /dev/nvme0n1 and Fan1/2').unsupported, []);
  assert.equal(scanMeasurements('Seen on 12/13/2026 at start').candidates[0]?.kind, 'DATE');
  // Two readings separated by text are two readings, not an expression.
  assert.deepEqual(quantities('Measured voltage 5 V (and 4 V)'), ['5V', '4V']);
  await valid(
    'L5: Measured voltage 1 / ((((4)))) V, measured voltage 5 V.',
    'Measured voltage 5 V.',
  );
});

// =====================================================================================================================
// WP-D: correction and retraction tails
// =====================================================================================================================

const pad = (n: number, tail: string) => `${'y'.repeat(n)} ${tail}`;
const cutLine = (text: string) => `${text.slice(0, 300)}${ELLIPSIS}`;

const TAILS = [
  ', correction: it was not measured.',
  ', corrected: not measured.',
  ', retracted.',
  ', invalid.',
  ', not measured.',
  ', reading withdrawn.',
  '; correction: it was not measured.',
  ' and correction: it was invalid.',
  ' but retracted.',
  '. Correction: it was not measured.',
];

test('F19 WP-D: a correction or retraction tail belongs to the reading before it (source, runner)', async () => {
  for (const tail of TAILS) {
    assert.equal(reasonOf(`Measured voltage 24 V${tail}`), 'UNAVAILABLE_READING', tail);
    await rejected(`L5: Measured voltage 24 V${tail}`, V24, 'FABRICATED_MEASUREMENT');
  }
});

test('F19 WP-D: a cut correction tail is not an unrelated clause (Evidence excerpt cut at 300 characters)', async () => {
  for (const cut of ['corr', 'corre', 'correction', 'retr', 'retracted', 'withd', 'inva', '']) {
    const line = cutLine(pad(272 - cut.length + 4, `Measured voltage 24 V, ${cut}`));
    assert.ok(line.endsWith(ELLIPSIS));
    await rejected(`L5: ${line}`, V24, 'FABRICATED_MEASUREMENT');
  }
  // The short authored form is conservatively withheld too.
  await rejected(`L5: Measured voltage 24 V, corr${ELLIPSIS}`, V24, 'FABRICATED_MEASUREMENT');
  // A cut that cannot be a correction word leaves the reading alone (the F18 guard still withholds only the last clause).
  await valid(`L5: ${cutLine(pad(262, 'Measured voltage 24 V, current 3A and fan'))}`, V24);
});

test('F19 WP-D: independent assertions are preserved (paired positives)', async () => {
  await valid('L5: Measured voltage 24 V, no errors.', V24);
  await valid('L5: Measured voltage 24 V, current 3A.', V24);
  await valid('L5: Measured voltage 24 V, current 3A.', 'Measured current 3A.');
  await valid('L5: Measured voltage 24 V. Measured current 3A.', V24);
  // The earlier reading before a cut correction tail stays usable, and so does another cited item.
  await valid(
    `L5: Measured voltage 5 V. ${cutLine(pad(240, 'Measured voltage 24 V, corr'))}`,
    'Measured voltage 5 V.',
  );
  assert.equal(reasonOf('Measured voltage 5 V. Measured voltage 24 V, corr...', '5'), 'ELIGIBLE');
  const items = [
    `${cutLine(pad(272, 'Measured voltage 24 V, corr'))}`,
    'Measured voltage 24 V.',
  ] as const;
  assert.equal((await claimAcross(items, V24, ['E3'])).status, 'VALID');
  // NFKC turns U+2026 into three full stops: the boundary calculation must not read them as a sentence end.
  assert.equal(reasonOf(`Measured voltage 24 V, corr${ELLIPSIS}`), 'UNAVAILABLE_READING');
  assert.equal(reasonOf(`Measured voltage 24 V, current 3A${ELLIPSIS}`, '24'), 'ELIGIBLE');
});

test('F19 WP-D: generated tail vocabulary x separator, and every correction prefix', () => {
  const words = [
    'correction',
    'corrected',
    'retracted',
    'retraction',
    'withdrawn',
    'invalid',
    'rejected',
    'unavailable',
    'not measured',
    'discarded',
  ];
  for (const sep of [', ', '; ', ' and ', ' but '])
    for (const w of words)
      assert.equal(
        reasonOf(`Measured voltage 24 V${sep}${w}.`),
        'UNAVAILABLE_READING',
        `${sep}${w}`,
      );
  // Any word outside the closed set keeps the tail an independent clause.
  for (const sep of [', ', '; ', ' and '])
    for (const w of ['no errors', 'fan 3000 RPM', 'stable', 'within limits'])
      assert.equal(reasonOf(`Measured voltage 24 V${sep}${w}.`), 'ELIGIBLE', `${sep}${w}`);
  // F20 migration (Owner approved, WP-4). Before F20: only a cut tail of four letters or more that begins a correction word (never `with`)
  // withheld the reading, so `, cor…`, `, wi…` and `, with…` stayed ELIGIBLE. After F20 the rule is derived from the retraction vocabulary:
  // every prefix, from one letter, of a word that could open a retraction clause withholds it (including `with`, which begins `withdrawn`).
  for (const word of ['correction', 'retracted', 'withdrawn', 'invalid'])
    for (let n = 1; n <= word.length; n += 1)
      assert.equal(
        reasonOf(`Measured voltage 24 V, ${word.slice(0, n)}${ELLIPSIS}`),
        'UNAVAILABLE_READING',
        `${word.slice(0, n)}`,
      );
  assert.equal(reasonOf(`Measured voltage 24 V, with${ELLIPSIS}`), 'UNAVAILABLE_READING');
  // A tail that already shows a number, or a word no retraction clause can start with, stays independent.
  assert.equal(reasonOf(`Measured voltage 24 V, fan 30${ELLIPSIS}`), 'ELIGIBLE');
  assert.equal(reasonOf(`Measured voltage 24 V, which${ELLIPSIS}`), 'ELIGIBLE');
});

// =====================================================================================================================
// WP-E: SEL value-cell provenance
// =====================================================================================================================

test('F19 WP-E: a bare value in a cell grounds only next to a cell that names what it is', async () => {
  const negatives: readonly (readonly [string, string])[] = [
    ['L5: 7A | 07:16:00 | PS1 | 0x2C | Discrete state changed', 'The device reported 0x2C.'],
    ['L5: PS1 | 0x2C | Discrete state changed', 'The device reported 0x2C.'],
    ['L5: 7A | 07:16:00 | PS1 | 48 | Discrete state changed', 'The slot was 48.'],
    ['L5: 7A | 07:16:00 | PS1 | 48 V | Discrete state changed', V24.replace('24', '48')],
    ['L5: 7A | 07:16:00 | 48 | PS1 | Discrete state changed', 'The slot was 48.'],
    ['L5: 0x2C | 07:16:00 | PS1 | x | y', 'The device reported 0x2C.'],
    ['L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Discrete state changed | 48', 'The slot was 48.'],
    [
      'L5: 7A | 2026-12-13 | 07:16:00 | 0x2C | Discrete state changed | Asserted',
      'The device reported 0x2C.',
    ],
    ['L5: Host | 0x2C | note', 'The device reported 0x2C.'],
  ];
  for (const [source, text] of negatives) await rejected(source, text, 'FABRICATED_MEASUREMENT');
});

test('F19 WP-E: value-naming neighbours and plain tables keep their capability (paired positives)', async () => {
  await valid('L5: Rail | 07:16:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid('L5: Run | 2026-1-13 | 10:00:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid('L5: Host | 10:00:00 | Address | 0x2C', 'The device reported 0x2C.');
  // F21-C1-R1 migration (Engineering Owner decision: a compatible unit proves numeric shape, not field provenance): the SEL-fronted row has a
  // hexadecimal id and a clock but no date, so its field identity is unresolved. Before: VALID. After: REJECTED, FABRICATED_MEASUREMENT.
  // The plain-table controls (`Rail | ...`, `Run | 2026-1-13 | ...`, `7A | Fan-1-A | ...`) keep VALID.
  for (const row of [
    '7A | 07:16:00 | Voltage | 48 V | note',
    '7A | 07:16:00 | 48 V | Voltage | note',
  ])
    await rejected(`L5: ${row}`, 'Measured voltage 48 V.', 'FABRICATED_MEASUREMENT');
  // F21-C1 migration (Engineering Owner conditionally approved: strict quarantine of SEL-fronted rows whose field roles are unresolved).
  // Fixture `7A | 07:16:00 | Slot | 48 | note`: no date, so `Slot` may be a sensor field and `48` an event field. Before: VALID. After:
  // REJECTED, FABRICATED_MEASUREMENT. The plain-table control below keeps the capability.
  await rejected(
    'L5: 7A | 07:16:00 | Slot | 48 | note',
    'The slot was 48.',
    'FABRICATED_MEASUREMENT',
  );
  await valid('L5: Host | 10:00:00 | Slot | 48 | note', 'The slot was 48.');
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
  await valid('L5: Host | 10:00:00 | Memory error count 45 | ok', 'The memory count was 45.');
  assert.equal(classifyRow('7A | Fan-1-A | 07:16:00 | PS1 | note', 0).kind, 'PLAIN');
  // A neighbouring cell does not name a value merely by being a sensor name.
  await rejected(
    'L5: 7A | 07:16:00 | Sensor | 48 | note',
    'The slot was 48.',
    'FABRICATED_MEASUREMENT',
  );
  // The label is read only from the ADJACENT cell, never borrowed across another cell.
  await rejected(
    'L5: 7A | 07:16:00 | Voltage | PS1 | 48 | note',
    'The slot was 48.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F19 WP-E: generated value-cell grid, every role, with and without a naming neighbour', async () => {
  const values: readonly (readonly [string, string])[] = [
    ['0x2C', 'The device reported 0x2C.'],
    ['48', 'The slot was 48.'],
  ];
  const named = ['Slot', 'Address', 'Voltage', 'Error count'];
  const unnamed = ['PS1', 'Sensor', 'Event', 'Note', 'CPU0'];
  // F21-C1: the SEL-fronted rows are unresolved (strict quarantine, Owner approved), so a naming neighbour no longer grounds a hexadecimal or
  // integer value there; the plain front keeps the F20 expectations. Original fronts preserved.
  const fronts = ['7A | 07:16:00 | ', '0A | 10:00:00 | ', 'Host | 10:00:00 | '];
  for (const [value, text] of values)
    for (const front of fronts) {
      const plain = front.startsWith('Host');
      for (const label of plain ? [] : unnamed) {
        await rejected(`L5: ${front}${label} | ${value} | note`, text, 'FABRICATED_MEASUREMENT');
        await rejected(`L5: ${front}${value} | ${label} | note`, text, 'FABRICATED_MEASUREMENT');
      }
      // F20 migration (Owner approved, DE1). Before F20 any value-naming cell grounded a role-less claim and the hexadecimal literal needed
      // an identifier noun (`Slot` and `Address`). After F20 the naming cell must also ACCEPT the value kind: `Slot` takes an integer only,
      // `Address` a hexadecimal literal or an integer, a count noun an integer, a registered quantity only a decimal with its unit.
      const accepts: Record<string, readonly string[]> = {
        Slot: ['INT'],
        Address: ['HEX', 'INT'],
        Voltage: [],
        'Error count': ['INT'],
      };
      for (const label of named) {
        const shape = value === '0x2C' ? 'HEX' : 'INT';
        // A plain table grounds a role-less integer beside any label (only hexadecimal literals and SEL-fronted rows need a kind); F20 never
        // pinned that case, so the plain control checks the hexadecimal and the integer-under-naming-noun expectations only.
        if (plain && shape === 'INT' && label === 'Voltage') continue;
        const r = await claim(`L5: ${front}${label} | ${value} | note`, text);
        assert.equal(
          !r.codes.includes('FABRICATED_MEASUREMENT'),
          plain && (accepts[label] ?? []).includes(shape),
          `${front}${label} ${value}: ${r.issues}`,
        );
      }
    }
});

// =====================================================================================================================
// WP-F: claim-side adjacent invalidation
// =====================================================================================================================

test('F19 WP-F: a numeric claim followed by an explicit retraction is rejected (observation and summary)', async () => {
  for (const field of ['observation', 'summary'] as const) {
    for (const sentence of RETRACTIONS)
      await rejected(
        'L5: Measured voltage 24 V.',
        `Measured voltage 24 V. ${sentence}`,
        'QUANTITY_ROLE_MISMATCH',
        field,
      );
    await rejected(
      'L5: Measured voltage 24 V.',
      'Measured voltage 24 V. Correction: it was not measured.',
      'QUANTITY_ROLE_MISMATCH',
      field,
    );
    await rejected(
      'L5: Measured voltage 24 V.',
      'Measured voltage 24 V, retracted.',
      'QUANTITY_ROLE_MISMATCH',
      field,
    );
  }
  // Grounding comes first.
  await rejected(
    'L5: Measured voltage 24 V.',
    'Measured voltage 25 V. The reading was not valid.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F19 WP-F: positives: unrelated text, independent measurements, hypotheses, recommendations and honest limitations', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  await valid(evidence, 'Measured voltage 24 V. The bench was tidy.');
  await valid(evidence, 'Measured voltage 24 V. The current reading was not valid.');
  await valid(evidence, 'Measured voltage 24 V, no errors.');
  await valid(evidence, 'Measured voltage 24 V. The reading was valid.');
  await valid(evidence, V24, 'summary');
  // A limitation that states an unresolved diagnostic condition about ANOTHER measurement.
  const other = await inField(evidence, 'limitation', 'The current reading was not valid.');
  assert.equal(other.status, 'VALID', other.issues.join());
  const numberless = await inField(evidence, 'limitation', 'The reading was not valid.');
  assert.equal(numberless.status, 'VALID', numberless.issues.join());
  // A recommendation to perform a future check, and a hypothesis that keeps its uncertain language.
  const rec = await inField(
    evidence,
    'recommendation',
    'Re-measure because the reading was not valid.',
  );
  assert.ok(!rec.codes.includes('QUANTITY_ROLE_MISMATCH'), rec.issues.join());
  const hyp = await inField(
    evidence,
    'hypothesis',
    'The voltage may be near 24 V, which is uncertain.',
  );
  assert.ok(!hyp.codes.includes('QUANTITY_ROLE_MISMATCH'), hyp.issues.join());
});

test('F19 WP-F: a limitation that restates a retracted number is NOT blanket-exempt (F18 behaviour preserved)', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  await rejected(
    evidence,
    'Measured voltage 24 V. The reading was not valid.',
    'QUANTITY_ROLE_MISMATCH',
    'limitation',
  );
  await rejected(
    evidence,
    'Voltage 24 V was not measured.',
    'QUANTITY_ROLE_MISMATCH',
    'limitation',
  );
  // A hypothesis keeps estimated and modal language but not a clear factual contradiction.
  const est = await inField(evidence, 'hypothesis', 'The voltage may be an estimated 24 V.');
  assert.ok(!est.codes.includes('QUANTITY_ROLE_MISMATCH'), est.issues.join());
  const contradiction = await inField(
    evidence,
    'hypothesis',
    'Measured voltage 24 V. The reading was not valid.',
  );
  assert.ok(contradiction.codes.includes('QUANTITY_ROLE_MISMATCH'), contradiction.issues.join());
});

// =====================================================================================================================
// WP-G: factual dates
// =====================================================================================================================

const DATES = [
  '12/13/2026',
  '2026/12/13',
  '2026-12-13',
  '13-12-2026',
  '13.12.2026',
  'December 13, 2026',
  'Dec 13, 2026',
  'Dec. 13',
  'December 13',
  '13 December 2026',
  '13th of December',
  'December 2026',
  'Dec 2026',
  'Sept 3rd, 2026',
];

test('F19 WP-G: a factual date is not validated in observation, summary, hypothesis or limitation', async () => {
  for (const date of DATES) {
    const scan = scanMeasurements(`Measured voltage 24 V on ${date}.`, { claimDates: true });
    assert.equal(scan.unsupported.length, 1, date);
    assert.deepEqual(
      scan.measurements.map((m) => `${m.value}${m.unit}`),
      ['24V'],
      date,
    );
    for (const field of ['observation', 'summary', 'limitation', 'hypothesis'] as const)
      await rejected(
        'L5: Measured voltage 24 V.',
        `Measured voltage 24 V on ${date}.`,
        'UNSUPPORTED_NUMERIC_SYNTAX',
        field,
      );
  }
  // Even when the cited evidence holds the same date and the same numbers.
  await rejected(
    'L5: Measured voltage 24 V on December 13, 2026. Run 13 of 2026.',
    'Measured voltage 24 V on December 13, 2026.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
});

test('F19 WP-G: scheduling dates in a recommendation are masked, and nothing else in that field is', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  for (const text of [
    'Recommend rerunning the test before December 20, 2026.',
    'Recommend rerunning the test before 12/20/2026.',
    'Recommend rerunning the test before 2026-12-20.',
    'Recommend rerunning the test before Dec 20.',
  ]) {
    const r = await inField(evidence, 'recommendation', text);
    assert.ok(
      !r.codes.includes('FABRICATED_MEASUREMENT') &&
        !r.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'),
      `${text}: ${r.issues}`,
    );
  }
  // A masked date does not exempt an unrelated factual number in the same field.
  await rejected(
    evidence,
    'Recommend rerunning at 99 V before December 20, 2026.',
    'FABRICATED_MEASUREMENT',
    'recommendation',
  );
  // Masking does not apply to claim fields: the same scheduling sentence as an observation is rejected.
  await rejected(
    evidence,
    'Recommend rerunning the test before December 20, 2026.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
});

test('F19 WP-G: claims without a date, source date metadata and unsupported relative dates (documented)', async () => {
  await valid('L5: Measured voltage 24 V on 12/13/2026.', V24);
  await valid(
    'L5: 7A | 12/13/2026 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
    'Measured voltage 48 V.',
  );
  assert.equal(scanMeasurements('Seen on 12/13/2026 at start').candidates[0]?.kind, 'DATE');
  // `may` is a date only next to a day or a year; relative dates are not recognised.
  assert.equal(
    scanMeasurements('Voltage may drop to 24 V', { claimDates: true }).unsupported.length,
    0,
  );
  // F20 migration (Owner approved, WP-6). Before F20 a relative time was not recognised (0 unsupported). After F20 it is one unsupported
  // lexeme in a sentence that carries a quantity; a numberless sentence is still not certified either way.
  assert.equal(
    scanMeasurements('Measured voltage 24 V yesterday', { claimDates: true }).unsupported.length,
    1,
  );
  assert.equal(
    scanMeasurements('The unit was tested yesterday', { claimDates: true }).unsupported.length,
    0,
  );
  assert.equal(
    scanMeasurements('Measured voltage 24 V on May 13', { claimDates: true }).unsupported.length,
    1,
  );
  // A month name next to a measurement is not a date.
  assert.deepEqual(quantities('Measured voltage 24 V in March'), ['24V']);
});

// =====================================================================================================================
// Critical invariant and the qualifier question
// =====================================================================================================================

test('F19 critical invariant: syntax outside the supported grammar is never split into eligible components (generated)', () => {
  let cases = 0;
  for (const slash of SLASH_CHARS)
    for (let depth = 0; depth <= 6; depth += 1)
      for (const gap of ['', ' ', '   ', ' \n ']) {
        const open = '('.repeat(depth);
        const close = ')'.repeat(depth);
        for (const sign of ['', '+', '-']) {
          const text = `Measured voltage ${open}1${close}${gap}${slash}${gap}${open}${sign}4${close} V`;
          const scan = scanMeasurements(claimNumericText(text));
          assert.deepEqual(scan.measurements, [], JSON.stringify(text));
          assert.equal(scan.unsupported.length, 1, JSON.stringify(text));
          // The lexeme owns the WHOLE expression, every opening bracket included, whatever the depth.
          const input = claimNumericText(text);
          const [start, end] = scan.unsupported[0] as readonly [number, number];
          assert.equal(
            input.slice(start, end),
            claimNumericText(`${open}1${close}${gap}${slash}${gap}${open}${sign}4${close}`),
            JSON.stringify(text),
          );
          cases += 1;
        }
      }
  assert.equal(cases, SLASH_CHARS.length * 7 * 4 * 3);
  // Hidden characters inside the brackets and around the slash are marked, then owned by the same expression.
  for (const hidden of [ZWSP, ch(0x200d), ch(0x200e)])
    for (const text of [`1${hidden}/ ((4)) V`, `((1${hidden})) / 4 V`, `1 /${hidden}(((4))) V`]) {
      const scan = scanMeasurements(claimNumericText(`Measured voltage ${text}`));
      assert.deepEqual(scan.measurements, [], JSON.stringify(text));
    }
});

test('F19 WP-A: an unknown word that qualifies a registered chain is a component name; an assignment label is not', async () => {
  await valid('L5: Foo Voltage: 24 V', V24);
  await valid('L5: Measured Foo voltage 24 V', V24);
  await rejected('L5: Foo: 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
  await rejected('L5: Foo: 24 V was measured.', V24, 'FABRICATED_MEASUREMENT');
  // Unknown words alone, before or after the cue, are never a quantity name.
  await rejected('L5: Measured Foo 24 V', V24, 'FABRICATED_MEASUREMENT');
  await rejected('L5: Rack 24 V measured', V24, 'FABRICATED_MEASUREMENT');
});

test('F19 boundaries: a cut shorter than four letters, and a month name before a quantity, are not recognised', () => {
  // F20 migration (Owner approved, WP-4). Before F20 a cut tail of one to three letters was ELIGIBLE (only four letters or more named a
  // correction word). After F20 any prefix of a word that could open a retraction clause withholds the reading; `c`, `co`, `cor`, `wi`,
  // `in`, `inv` and `ret` are all such prefixes. A letter no retraction word begins with stays independent.
  for (const prefix of ['c', 'co', 'cor', 'wi', 'in', 'inv', 'ret'])
    assert.equal(
      reasonOf(`Measured voltage 24 V, ${prefix}${ELLIPSIS}`),
      'UNAVAILABLE_READING',
      prefix,
    );
  for (const prefix of ['k', 'y', 'z'])
    assert.equal(reasonOf(`Measured voltage 24 V, ${prefix}${ELLIPSIS}`), 'ELIGIBLE', prefix);
  // A month name directly before a number that carries a unit is a quantity, not a date.
  for (const text of [
    'Measured voltage Mar 24 V',
    'Measured voltage may 24 V',
    'Measured voltage Dec 5 mA',
  ])
    assert.equal(scanMeasurements(text, { claimDates: true }).unsupported.length, 0, text);
});

test('F19 WP-B/WP-D: a bare record number is not a status-bearing assertion, so a retraction near it retracts nothing', () => {
  assert.equal(reasonOf('Slot 2 was seen. The reading was not valid.', '2'), 'ELIGIBLE');
  assert.equal(reasonOf('Slot 2, correction: it was invalid.', '2'), 'ELIGIBLE');
  assert.equal(reasonOf('Slot 2 and retracted.', '2'), 'ELIGIBLE');
  // The same sentences do retract a measurement that carries a unit.
  assert.equal(
    reasonOf('Voltage 24 V was seen. The reading was not valid.'),
    'UNAVAILABLE_READING',
  );
});
