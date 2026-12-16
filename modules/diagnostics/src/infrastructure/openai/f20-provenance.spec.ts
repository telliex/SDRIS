/**
 * AI-01R-F20 contract tests: fail-closed source and claim acceptance boundary.
 *
 *  WP-1  field-wide label and dimension integrity (aliases always vote, component nouns qualify, `load` is no wildcard);
 *  WP-2  a closed-vocabulary retraction within a three-sentence window, on source and on claims;
 *  WP-3  numeric expressions are recognised by a LINEAR scan: an expression longer than any bound is withheld as a whole;
 *  WP-4  a cut tail that could still become a retraction withholds the reading before it (derived from the same vocabulary);
 *  WP-5  a value in a pipe cell grounds only when the neighbouring naming cells accept its kind;
 *  WP-6  relative and past dates in factual fields are unsupported; only a prospective scheduling date is masked.
 *
 * Invariant: recognisably unsupported syntax must not become independently grounded facts because a scanner, a field classifier or a
 * validator reached its recognition limit.
 *
 * Each defect is asserted at the scanner level AND through the whole runner with the exact code, with paired positive controls and
 * deterministic generated corpora. The Evidence excerpt cut is reproduced by `evidenceCut` below, a replica of the one rule of the Evidence
 * excerpt builder that matters here (a line longer than 300 characters is cut and ends in U+2026); the replica was checked against the real
 * builder separately. Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { chainFitsDimension, kindAccepts } from '../../domain/labels';
import { scanMeasurements } from '../../domain/measurements';
import { admitsReading } from '../../domain/reading-admission';
import { claimNumericText } from '../../domain/sanitize';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { checkOf, dimmEccSnapshot, hypothesisOf, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';
const ELLIPSIS = String.fromCodePoint(0x2026);
const ch = (code: number) => String.fromCodePoint(code);
const V24 = 'Measured voltage 24 V.';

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
    `${field}: ${text} | ${JSON.stringify(source.slice(-80))} -> ${r.status} ${r.issues}`,
  );
  assert.ok(
    r.codes.includes(code),
    `${field}: ${text} | ${JSON.stringify(source.slice(-80))} -> expected ${code}, got ${r.issues}`,
  );
};
const valid = async (source: string, text: string, field: Field = 'observation') => {
  const r = await inField(source, field, text);
  assert.equal(
    r.status,
    'VALID',
    `${field}: ${text} | ${JSON.stringify(source.slice(-80))} -> ${r.status} ${r.issues}`,
  );
};
const reasonOf = (text: string, value = '24', options = {}): string => {
  const m = scanMeasurements(claimNumericText(text), options).measurements.find(
    (q) => q.value === value,
  );
  assert.ok(m !== undefined, text);
  return m.eligibility.state === 'ELIGIBLE'
    ? 'ELIGIBLE'
    : (m.eligibility as { reason: string }).reason;
};
/** Whether the 24 of a text can ground a READING: eligible, and either a cue reading or admitted as a complete measurement field. */
const groundable = (text: string): boolean => {
  const input = claimNumericText(text);
  const m = scanMeasurements(input).measurements.find((q) => q.value === '24');
  assert.ok(m !== undefined, text);
  return (
    m.eligibility.state === 'ELIGIBLE' &&
    (m.role === 'READING' ||
      (m.role === 'UNKNOWN' && admitsReading({ text: input, span: m.span, unit: m.unit })))
  );
};
const quantities = (text: string, options = {}) =>
  scanMeasurements(claimNumericText(text), options).measurements.map((m) => `${m.value}${m.unit}`);

/** The Evidence excerpt rule: a line longer than 300 characters is cut after 300 and ends in U+2026. */
const evidenceCut = (line: string) =>
  line.length > 300 ? `${line.slice(0, 300)}${ELLIPSIS}` : line;
const HEAD = 'Measured voltage 24 V, ';
/** An original line that the builder cuts right after `word`: the line is padded so that `HEAD + word` ends at character 300. */
const cutAfter = (word: string, rest: string, lead = '') => {
  const pad = 'y'.repeat(300 - 1 - lead.length - HEAD.length - word.length);
  return `L5: ${evidenceCut(`${lead}${pad} ${HEAD}${word}${rest}`)}`;
};

// =====================================================================================================================
// WP-1: field-wide label and dimension integrity
// =====================================================================================================================

test('F20 WP-1: an unknown qualifier does not erase a recognised dimension conflict (every route)', async () => {
  for (const [source, text, code] of [
    ['L5: Measured DTS controller voltage 24 V', V24, 'QUANTITY_ROLE_MISMATCH'],
    ['L5: DTS controller voltage: 24 V', V24, 'QUANTITY_ROLE_MISMATCH'],
    ['L5: DTS controller voltage | 24 V', V24, 'QUANTITY_ROLE_MISMATCH'],
    ['L5: DTS controller voltage 24 V measured', V24, 'FABRICATED_MEASUREMENT'],
    ['L5: DTS controller voltage measured 24 V', V24, 'FABRICATED_MEASUREMENT'],
    ['L5: Measured DTS main aux voltage 24 V', V24, 'QUANTITY_ROLE_MISMATCH'],
    [
      'L5: Measured Vcore controller temperature 24 C',
      'Measured temperature 24 C.',
      'QUANTITY_ROLE_MISMATCH',
    ],
    ['L5: Foo: 24 V', V24, 'QUANTITY_ROLE_MISMATCH'],
    ['L5: Measured Foo 24 V', V24, 'FABRICATED_MEASUREMENT'],
  ] as const)
    await rejected(source, text, code);
});

test('F20 WP-1: qualified components and consistent fields stay VALID (paired positives)', async () => {
  await valid('L5: Measured DTS controller temperature 24 C', 'Measured temperature 24 C.');
  await valid('L5: Measured CPU0 controller voltage 24 V', V24);
  await valid('L5: Foo Voltage: 24 V', V24);
  await valid('L5: Power supply voltage: 24 V', V24);
  await valid('L5: Measured temperature controller voltage 24 V', V24);
  await valid('L5: Measured 24 V', V24);
  await valid('L5: CPU0 Vcore = 1.08 V', 'Measured voltage 1.08 V.');
  await valid('L5: Load: 85 %', 'The value was 85 %.');
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage measured 48 V | Asserted',
    'Measured voltage 48 V.',
  );
  await valid(
    'L1: fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s',
    'The voltage was 12.1 V.',
  );
});

test('F20 WP-1: `load` is no wildcard: direct assertions and every reading route', async () => {
  // The independent mutation survivor: the ambiguity handling of the chain function.
  assert.equal(chainFitsDimension('load', 'VOLTAGE'), false);
  assert.equal(chainFitsDimension('load', 'TEMPERATURE'), false);
  assert.equal(chainFitsDimension('load', 'PERCENT'), true);
  assert.equal(chainFitsDimension('usage', 'VOLTAGE'), false);
  assert.equal(chainFitsDimension('utilization', 'PERCENT'), true);
  assert.equal(chainFitsDimension('rail', 'VOLTAGE'), true);
  assert.equal(chainFitsDimension('rail', 'TEMPERATURE'), false);
  assert.equal(chainFitsDimension('Foo', 'VOLTAGE'), false);
  assert.equal(chainFitsDimension('', 'VOLTAGE'), false);
  assert.equal(chainFitsDimension('voltage load', 'VOLTAGE'), true);
  assert.equal(chainFitsDimension('DTS controller voltage', 'VOLTAGE'), false);
  assert.equal(chainFitsDimension('Power supply voltage', 'VOLTAGE'), true);
  for (const word of ['Load', 'Usage', 'Utilization'])
    for (const source of [
      `L5: ${word}: 24 V`,
      `L5: ${word} | 24 V`,
      `L5: ${word} 24 V`,
      `L5: Measured ${word.toLowerCase()} 24 V`,
      `L5: ${word} 24 V measured`,
    ]) {
      const r = await inField(source, 'observation', V24);
      assert.equal(r.status, 'REJECTED', source);
    }
  assert.equal(reasonOf('Measured load 24 V'), 'LABEL_UNIT_CONFLICT');
  assert.equal(reasonOf('Load 24 V measured'), 'LABEL_UNIT_CONFLICT');
});

test('F20 WP-1: generated field matrix (alias x qualifier x noun x unit) agrees with an oracle', () => {
  const aliases: readonly (readonly [string, string])[] = [
    ['DTS', '°C'],
    ['Vcore', 'V'],
    ['Tj', '°C'],
    ['Vcc', 'V'],
  ];
  const nouns: readonly (readonly [string, string])[] = [
    ['voltage', 'V'],
    ['temperature', '°C'],
    ['power', 'W'],
  ];
  const qualifiers = ['', 'controller ', 'Foo '];
  const units: readonly (readonly [string, string])[] = [
    ['V', 'V'],
    ['C', '°C'],
    ['W', 'W'],
  ];
  let cases = 0;
  for (const [alias, aliasUnit] of aliases)
    for (const q of qualifiers)
      for (const [noun, nounUnit] of nouns)
        for (const [written, canonical] of units) {
          const text = `Measured ${alias} ${q}${noun} 24 ${written}`;
          // Both the alias and the noun vote (neither is followed by a component noun), so both must measure the unit.
          assert.equal(groundable(text), aliasUnit === canonical && nounUnit === canonical, text);
          cases += 1;
        }
  assert.equal(cases, 4 * 3 * 3 * 3);
});

// =====================================================================================================================
// WP-2: bounded retraction window
// =====================================================================================================================

const INVALID = [
  'The reading is inaccurate.',
  'The reading was incorrect.',
  'The reading was invalid.',
  'The value was rejected.',
  'The measurement was withdrawn.',
  'The result is unreliable.',
  'This reading was not valid.',
  'It was not accurate.',
];

test('F20 WP-2: a retraction within the three-sentence window withholds the reading (source and claim)', async () => {
  for (const sentence of INVALID) {
    assert.equal(reasonOf(`Measured voltage 24 V. ${sentence}`), 'UNAVAILABLE_READING', sentence);
    assert.equal(
      reasonOf(`Measured voltage 24 V. The display was reviewed. ${sentence}`),
      'UNAVAILABLE_READING',
      sentence,
    );
    assert.equal(
      reasonOf(
        `Measured voltage 24 V. The display was reviewed. The cable was checked. ${sentence}`,
      ),
      'UNAVAILABLE_READING',
      sentence,
    );
  }
  for (const source of [
    'L5: Measured voltage 24 V. The reading is inaccurate.',
    'L5: Measured voltage 24 V. The reading was incorrect.',
    'L5: Measured voltage 24 V. The display was reviewed. The reading was invalid.',
    'L5: Measured voltage 24 V. The display was reviewed. The cable was checked. The reading was invalid.',
  ])
    await rejected(source, V24, 'FABRICATED_MEASUREMENT');
  // The same text as a factual claim.
  for (const text of [
    'Measured voltage 24 V. The reading is inaccurate.',
    'Measured voltage 24 V. The display was reviewed. The reading was invalid.',
    'Measured voltage 24 V. The display was reviewed. The cable was checked. The reading was invalid.',
  ])
    await rejected('L5: Measured voltage 24 V.', text, 'QUANTITY_ROLE_MISMATCH');
});

test('F20 WP-2: an unrelated referent, a new measurement or a longer gap ends the search (paired positives)', async () => {
  for (const text of [
    'Measured voltage 24 V. The current reading was not valid.',
    'Measured voltage 24 V. The fan reading was invalid.',
    'Measured voltage 24 V. The display was reviewed.',
    'Measured voltage 24 V. Measured current 3A. The reading was invalid.',
    'Measured voltage 24 V. The display was reviewed. The cable was checked. The panel was cleaned. The reading was invalid.',
    'Measured voltage 24 V. The current reading was fine. The reading was invalid.',
    'Measured voltage 24 V. The reading was valid.',
    'The reading was invalid. Measured voltage 24 V.',
    'Measured voltage 24 V. The sensor was faulty.',
  ])
    assert.equal(reasonOf(text), 'ELIGIBLE', text);
  // The nearer new measurement is the referent.
  assert.equal(
    reasonOf('Measured voltage 24 V. Measured current 3A. The reading was invalid.', '3'),
    'UNAVAILABLE_READING',
  );
  await valid('L5: Measured voltage 24 V. Measured current 3A. The reading was invalid.', V24);
  await valid('L5: Measured voltage 24 V. The display was reviewed.', V24);
  await valid(
    'L5: Measured voltage 24 V. The reading was invalid. Measured voltage 25 V.',
    'Measured voltage 25 V.',
  );
  // No cross-citation inference.
  const items = [
    'Measured voltage 24 V. The reading is inaccurate.',
    'Measured voltage 24 V.',
  ] as const;
  assert.equal((await claimAcross(items, V24, ['E3'])).status, 'VALID');
  assert.equal((await claimAcross(items, V24, ['E2'])).status, 'REJECTED');
  // A retraction cannot be re-promoted through an admission shape.
  await rejected(
    'L5: Voltage: 24 V. The display was reviewed. The reading was invalid.',
    V24,
    'FABRICATED_MEASUREMENT',
  );
});

test('F20 WP-2: generated vocabulary x neutral sentences (0 to 3) x field', () => {
  const words = [
    'inaccurate',
    'incorrect',
    'invalid',
    'unreliable',
    'rejected',
    'withdrawn',
    'unavailable',
    'discarded',
  ];
  const neutral = ['The display was reviewed.', 'The cable was checked.', 'The panel was cleaned.'];
  for (const w of words)
    for (let gap = 0; gap <= 3; gap += 1) {
      const text =
        `Measured voltage 24 V. ${neutral.slice(0, gap).join(' ')} The reading was ${w}.`.replace(
          '  ',
          ' ',
        );
      assert.equal(
        reasonOf(text),
        gap <= 2 ? 'UNAVAILABLE_READING' : 'ELIGIBLE',
        `${w} gap ${gap}`,
      );
    }
});

// =====================================================================================================================
// WP-3: linear atomic numeric expression scanner
// =====================================================================================================================

const OPERATORS = [
  '/',
  ch(0x2044),
  ch(0x2215),
  ch(0x29f8),
  ch(0x2571),
  ch(0xff0f),
  ch(0xf7),
  ch(0x2236),
  ch(0x2797),
  ch(0xd7),
  ch(0x2715),
  ch(0x2716),
  '*',
  ch(0xb7),
  'x',
  'X',
];

test('F20 WP-3: every expression is one lexeme, whatever the connector length (39 to 5,000 characters)', async () => {
  for (const op of OPERATORS)
    for (const n of [0, 1, 39, 40, 41, 55, 200, 5000]) {
      for (const text of [
        `Measured voltage 1${')'.repeat(n)}${op}4 V`,
        `Measured voltage 1${op}${'('.repeat(n)}4 V`,
        `Measured voltage ${'('.repeat(n)}1${')'.repeat(n)}${op}4 V`,
        `Measured voltage 1${')'.repeat(n)} ${op} ${'('.repeat(n)}-4 V`,
      ]) {
        const scan = scanMeasurements(claimNumericText(text));
        assert.deepEqual(scan.measurements, [], `${op} ${n}`);
        assert.equal(scan.unsupported.length, 1, `${op} ${n}`);
      }
    }
});

test('F20 WP-3: claims and sources that carry such an expression ground no component (runner)', async () => {
  const evidence = 'L5: Observed voltage 1 V. Observed voltage 4 V.';
  for (const n of [39, 40, 41, 55, 150])
    for (const op of ['/', ch(0xd7), '*', 'x', ch(0xf7)]) {
      await rejected(
        evidence,
        `Measured voltage 1${')'.repeat(n)}${op}4 V.`,
        'UNSUPPORTED_NUMERIC_SYNTAX',
      );
      await rejected(
        evidence,
        `Measured voltage ${'('.repeat(n)}1${')'.repeat(n)}${op}4 V.`,
        'UNSUPPORTED_NUMERIC_SYNTAX',
      );
    }
  for (const text of ['1×4 V', '1*4 V', '1 x 4 V'])
    for (const part of ['1 V', '4 V'])
      await rejected(
        `L5: Measured voltage ${text}.`,
        `Measured voltage ${part}.`,
        'FABRICATED_MEASUREMENT',
      );
  await rejected(
    `L5: Measured voltage 1${')'.repeat(55)}/4 V.`,
    'Measured voltage 4 V.',
    'FABRICATED_MEASUREMENT',
  );
  // Hidden characters inside the run are normalised first.
  await rejected(
    evidence,
    `Measured voltage 1${ch(0x200b)}${')'.repeat(60)}/4 V.`,
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
});

test('F20 WP-3: independent neighbours, units, identifiers, paths and subtraction ranges are untouched', async () => {
  assert.deepEqual(quantities('Measured voltage 5 V and 1 / ((((4)))) V'), ['5V']);
  assert.deepEqual(quantities('Measured voltage 5 V, 4 V'), ['5V', '4V']);
  assert.deepEqual(quantities('Measured voltage 5 V (and 4 V)'), ['5V', '4V']);
  assert.deepEqual(quantities('Throughput 500 MB/s'), ['500MB/s']);
  assert.deepEqual(quantities('Link 8 GT/s'), ['8GT/s']);
  assert.deepEqual(quantities('Measured voltage 24-48 V'), ['24', '48V']);
  assert.deepEqual(
    scanMeasurements('DIMM_A1/DIMM_B1 and /dev/nvme0n1 and Fan1/2 and v1.2/3').unsupported,
    [],
  );
  assert.equal(scanMeasurements('Seen on 12/13/2026 at start').candidates[0]?.kind, 'DATE');
  // Known and accepted false negative: a lane width written `2x16` is an expression.
  assert.equal(scanMeasurements('PCIe 2x16 lanes').unsupported.length, 1);
  await valid(
    'L5: Measured voltage 1 / ((((4)))) V, measured voltage 5 V.',
    'Measured voltage 5 V.',
  );
});

test('F20 WP-3: scanner cost scales linearly (adversarial inputs, 600 to 20,000 characters)', () => {
  const forms: readonly ((n: number) => string)[] = [
    (n) => `Measured voltage 1${')'.repeat(n)}/4 V`,
    (n) => `Measured voltage ${'('.repeat(n)}1/4 V`,
    (n) => `${'1 x '.repeat(Math.floor(n / 4))}1 V`,
    (n) => `${'1/'.repeat(Math.floor(n / 2))}1 V`,
    (n) => `${'( '.repeat(Math.floor(n / 2))}1 / 4 V`,
  ];
  const timeOf = (text: string) => {
    const t = process.hrtime.bigint();
    scanMeasurements(text);
    return Number(process.hrtime.bigint() - t) / 1e6;
  };
  for (const form of forms) {
    timeOf(form(600));
    const small = Math.max(timeOf(form(2000)), 1);
    const large = timeOf(form(20000));
    // Ten times the input: linear is about 10x; a quadratic scan is about 100x. The bound leaves a large margin for a noisy machine.
    assert.ok(large < small * 60, `${small} ms -> ${large} ms`);
    assert.ok(large < 2000, `${large} ms`);
  }
});

// =====================================================================================================================
// WP-4: vocabulary-derived incomplete correction guard (real Evidence cut shapes)
// =====================================================================================================================

test('F20 WP-4: a cut tail that could still become a retraction withholds the reading (Evidence 300-character cut)', async () => {
  for (const [word, rest] of [
    ['cor', 'rection: it was not measured.'],
    ['with', ' no errors.'],
    ['co', 'rrection'],
    ['c', 'orrection'],
    ['inv', 'alid'],
    ['wi', 'thdrawn'],
    ['the', ' reading was fine'],
    ['no', ' errors'],
    ['not', ' measured'],
    ['no err', 'ors.'],
    ['and', ' fan was fine'],
    ['corr', 'ection'],
  ] as const) {
    const line = cutAfter(word, rest);
    assert.ok(line.endsWith(`${word}${ELLIPSIS}`), line.slice(-20));
    await rejected(line, V24, 'FABRICATED_MEASUREMENT');
  }
  await rejected(`L5: Measured voltage 24 V, cor${ELLIPSIS}`, V24, 'FABRICATED_MEASUREMENT');
  await rejected(cutAfter('', 'correction'), V24, 'FABRICATED_MEASUREMENT');
  // The sentence form: a cut sentence that could become a retraction.
  const sentence = `L5: ${evidenceCut(`${'y'.repeat(300 - 'Measured voltage 24 V. '.length - 3)} Measured voltage 24 V. The reading was not valid.`)}`;
  assert.ok(
    sentence.endsWith(`The${ELLIPSIS}`) || sentence.endsWith(ELLIPSIS),
    sentence.slice(-15),
  );
});

test('F20 WP-4: an independent tail, an unrelated fragment and other readings stay usable (paired positives)', async () => {
  await valid('L5: Measured voltage 24 V, no errors.', V24);
  await valid('L5: Measured voltage 24 V, current 3A.', V24);
  await valid(cutAfter('fan 30', '00 RPM.'), V24);
  await valid(cutAfter('current 3A', ' ok'), V24);
  await valid(cutAfter('which', ' is nominal'), V24);
  // An unrelated later fragment cannot become a retraction.
  await valid(
    `L5: Measured voltage 5 V. ${evidenceCut(`${'x'.repeat(320)}`)}`,
    'Measured voltage 5 V.',
  );
  // The earlier reading before a cut tail, and an independent cited item.
  const earlier = `L5: ${evidenceCut(`Measured voltage 5 V. ${'y'.repeat(300 - 23 - 1 - HEAD.length - 3)} ${HEAD}cor${'rection: it was not measured.'}`)}`;
  await valid(earlier, 'Measured voltage 5 V.');
  await rejected(earlier, V24, 'FABRICATED_MEASUREMENT');
  const items = [cutAfter('cor', 'rection'), 'Measured voltage 24 V.'] as const;
  assert.equal((await claimAcross(items, V24, ['E3'])).status, 'VALID');
});

test('F20 WP-4: the rule is derived from the vocabulary (generated), not from a list of prefixes', () => {
  // Every prefix of every vocabulary word, from one letter, is a cut tail that could become a retraction clause.
  for (const word of [
    'correction',
    'corrected',
    'retracted',
    'withdrawn',
    'invalid',
    'rejected',
    'unavailable',
    'inaccurate',
    'incorrect',
    'unreliable',
    'not',
    'never',
  ])
    for (let n = 1; n <= word.length; n += 1)
      assert.equal(
        reasonOf(`Measured voltage 24 V, ${word.slice(0, n)}${ELLIPSIS}`),
        'UNAVAILABLE_READING',
        word.slice(0, n),
      );
  // A tail with a number, a quantity word or a cue is independent; so is a word that no retraction clause can start with.
  for (const tail of ['fan 30', 'current 3A', 'measured cur', 'which', 'fan', 'stable', 'xxxxxxxx'])
    assert.equal(reasonOf(`Measured voltage 24 V, ${tail}${ELLIPSIS}`), 'ELIGIBLE', tail);
  // Complete statements.
  for (const tail of [
    'correction: it was not measured.',
    'retracted.',
    'withdrawn.',
    'invalid.',
    'not measured.',
  ])
    assert.equal(reasonOf(`Measured voltage 24 V, ${tail}`), 'UNAVAILABLE_READING', tail);
});

// =====================================================================================================================
// WP-5: SEL value-kind compatibility
// =====================================================================================================================

test('F20 WP-5: a naming cell must also accept the value kind', async () => {
  const hex = 'The device reported 0x2C.';
  for (const label of ['Count', 'Errors', 'Voltage', 'Slot', 'Total'])
    for (const front of ['7A | 07:16:00 | PS1 | ', 'PS1 | ', 'Host | 10:00:00 | '])
      await rejected(
        `L5: ${front}${label} | 0x2C | Discrete state changed`,
        hex,
        'FABRICATED_MEASUREMENT',
      );
  await rejected(
    'L5: 7A | 07:16:00 | PS1 | Count | 48 V | Discrete state changed',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  // Both naming neighbours are consulted: incompatible kinds withhold the value.
  await rejected(
    'L5: 7A | 07:16:00 | Count | 0x2C | Address | note',
    hex,
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    'L5: 7A | 07:16:00 | Voltage | 48 V | Slot | note',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  // Unnamed bare values and numeric direction metadata.
  await rejected('L5: 7A | 07:16:00 | PS1 | 0x2C | note', hex, 'FABRICATED_MEASUREMENT');
  await rejected(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Discrete state changed | 48',
    'The slot was 48.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F20 WP-5: compatible kinds keep their capability (paired positives)', async () => {
  const hex = 'The device reported 0x2C.';
  await valid('L5: Host | 10:00:00 | Address | 0x2C', hex);
  await valid('L5: Register | 0x2C', hex);
  await valid('L5: Code | 0x2C', hex);
  // F21-C1 migration (Engineering Owner conditionally approved: strict quarantine of SEL-fronted rows whose field roles are unresolved).
  // Fixture `7A | 07:16:00 | Address | 0x2C | note`: a hexadecimal id and a clock but no date, so `Address` may be the sensor field and
  // `0x2C` the event field or a sensor number. Before: VALID. After: REJECTED, FABRICATED_MEASUREMENT. The plain control below is VALID.
  await rejected('L5: 7A | 07:16:00 | Address | 0x2C | note', hex, 'FABRICATED_MEASUREMENT');
  await valid('L5: Rail | 07:16:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid('L5: Run | 2026-1-13 | 10:00:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  // F21-C1-R1 migration (Engineering Owner decision: a compatible unit proves numeric shape, not field provenance): the SEL-fronted row has a
  // hexadecimal id and a clock but no date, so its field identity is unresolved. Before: VALID. After: REJECTED, FABRICATED_MEASUREMENT.
  // The plain-table controls (`Rail | ...`, `Run | 2026-1-13 | ...`, `7A | Fan-1-A | ...`) keep VALID.
  for (const row of [
    '7A | 07:16:00 | Voltage | 48 V | note',
    '7A | 07:16:00 | 48 V | Voltage | note',
  ])
    await rejected(`L5: ${row}`, 'Measured voltage 48 V.', 'FABRICATED_MEASUREMENT');
  // Same migration: `7A | 07:16:00 | Slot | 48 | note`. Before: VALID. After: REJECTED, FABRICATED_MEASUREMENT.
  await rejected(
    'L5: 7A | 07:16:00 | Slot | 48 | note',
    'The slot was 48.',
    'FABRICATED_MEASUREMENT',
  );
  await valid('L5: Host | 10:00:00 | Slot | 48 | note', 'The slot was 48.');
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage reading 48 V > threshold 50 V | Asserted',
    'The threshold was 50 V.',
  );
  await valid(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Correctable errors count 48 | Asserted',
    'The error count was 48.',
  );
  await valid('L5: Host | 10:00:00 | Memory error count 45 | ok', 'The memory count was 45.');
  // DE2: a value next to a count noun is NOT promoted to a COUNT claim in F20. F21-C1 migration (Owner approved): for the SEL-fronted fixture
  // the value no longer grounds at all, so the code is FABRICATED_MEASUREMENT (was QUANTITY_ROLE_MISMATCH); the plain table keeps DE2.
  await rejected(
    'L3: 0A | 10:00:00 | Memory error count | 45 | ok',
    'The memory count was 45.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    'L3: Host | 10:00:00 | Memory error count | 45 | ok',
    'The memory count was 45.',
    'QUANTITY_ROLE_MISMATCH',
  );
  // Same migration: `0A | 10:00:00 | Memory error count | 45 | ok`. Before: VALID (role-less). After: REJECTED, FABRICATED_MEASUREMENT.
  await rejected(
    'L3: 0A | 10:00:00 | Memory error count | 45 | ok',
    'Memory item 45 was listed.',
    'FABRICATED_MEASUREMENT',
  );
  await valid('L3: Host | 10:00:00 | Memory error count | 45 | ok', 'Memory item 45 was listed.');
});

test('F20 WP-5: generated kind x shape matrix', async () => {
  const labels: readonly (readonly [string, readonly string[]])[] = [
    ['Count', ['INT']],
    ['Errors', ['INT']],
    ['Address', ['HEX', 'INT']],
    ['Register', ['HEX', 'INT']],
    ['Code', ['HEX', 'INT']],
    ['Slot', ['INT']],
    ['Port', ['INT']],
  ];
  const shapes: readonly (readonly [string, string, string])[] = [
    ['HEX', '0x2C', 'The device reported 0x2C.'],
    ['INT', '48', 'The slot was 48.'],
  ];
  // F21-C1 migration (Engineering Owner conditionally approved: strict quarantine of SEL-fronted rows whose field roles are unresolved). The SEL-fronted row grounds none of these kinds
  // (original fixtures preserved); the plain front keeps the F20 kind x shape expectations.
  for (const [label, accepts] of labels)
    for (const [shape, value, text] of shapes) {
      const sel = await inField(
        `L5: 7A | 07:16:00 | ${label} | ${value} | note`,
        'observation',
        text,
      );
      assert.ok(sel.codes.includes('FABRICATED_MEASUREMENT'), `SEL front ${label} ${value}`);
      const plain = await inField(
        `L5: Host | 10:00:00 | ${label} | ${value} | note`,
        'observation',
        text,
      );
      const grounded = !plain.codes.includes('FABRICATED_MEASUREMENT');
      assert.equal(grounded, accepts.includes(shape), `${label} ${value}`);
    }
});

// =====================================================================================================================
// WP-6: relative dates and recommendation purpose
// =====================================================================================================================

const RELATIVE = [
  'yesterday',
  'last week',
  'this morning',
  'two days ago',
  'earlier today',
  'on Monday',
  'at noon',
  'tonight',
  'next month',
  '3 hours ago',
  'last night',
  'previous year',
];

test('F20 WP-6: a relative or weekday time is an unsupported expression in every factual field', async () => {
  for (const when of RELATIVE) {
    const scan = scanMeasurements(`Measured voltage 24 V ${when}.`, { claimDates: true });
    assert.equal(scan.unsupported.length, 1, when);
    assert.deepEqual(
      scan.measurements.map((m) => `${m.value}${m.unit}`),
      ['24V'],
      when,
    );
    for (const field of ['observation', 'summary', 'limitation', 'hypothesis'] as const)
      await rejected(
        'L5: Measured voltage 24 V.',
        `Measured voltage 24 V ${when}.`,
        'UNSUPPORTED_NUMERIC_SYNTAX',
        field,
      );
  }
});

test('F20 WP-6: a recommendation may schedule, but not restate a past measurement', async () => {
  const evidence = 'L5: Measured voltage 24 V.';
  for (const text of [
    'The voltage was measured at 24 V on December 13, 2026.',
    'The voltage was measured on 12/13/2026.',
    'The voltage was measured at 24 V yesterday.',
    'Recommend rerunning after the voltage reading of 12/13/2026.',
  ])
    await rejected(evidence, text, 'UNSUPPORTED_NUMERIC_SYNTAX', 'recommendation');
  for (const text of [
    'Recommend rerunning before December 20, 2026.',
    'Recommend rerunning before 12/20/2026.',
    'Recommend rerunning before 2026-12-20.',
    'Recommend rerunning by Dec 20.',
    'Recommend rerunning no later than December 20, 2026.',
    'Recommend rerunning before next week.',
  ]) {
    const r = await inField(evidence, 'recommendation', text);
    assert.ok(
      !r.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX') &&
        !r.codes.includes('FABRICATED_MEASUREMENT'),
      `${text}: ${r.issues}`,
    );
  }
  // Only the date span is masked: an unrelated number in the same field is still grounded.
  await rejected(
    evidence,
    'Rerun at 99 V before December 20, 2026.',
    'FABRICATED_MEASUREMENT',
    'recommendation',
  );
  await rejected(
    evidence,
    'Rerun at 99 V before 12/20/2026.',
    'FABRICATED_MEASUREMENT',
    'recommendation',
  );
  // A numberless historical assertion asserts no quantity and is not certified either way (documented): no quantity, no check.
  const numberless = await inField(
    evidence,
    'recommendation',
    'Recommend rerunning because it was measured last week.',
  );
  assert.ok(!numberless.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), numberless.issues.join());
  // A generic recommendation with no date and no past fact is untouched.
  const plain = await inField(evidence, 'recommendation', 'Re-measure the voltage under load.');
  assert.ok(!plain.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), plain.issues.join());
  // A weekday with no cue and a quantity in its sentence is a factual time; with no quantity it is not certified either way.
  assert.equal(
    scanMeasurements('Rerun at 99 V on Monday.', { scheduleDates: true }).unsupported.length,
    1,
  );
  assert.equal(scanMeasurements('Rerun on Monday.', { scheduleDates: true }).unsupported.length, 0);
});

test('F20 WP-6: unrelated claims, numberless statements and the documented limits', async () => {
  await valid('L5: Measured voltage 24 V.', V24);
  assert.deepEqual(quantities('Voltage may drop to 24 V', { claimDates: true }), ['24V']);
  assert.equal(
    scanMeasurements('Measured voltage 24 V in March', { claimDates: true }).unsupported.length,
    0,
  );
  // A numberless statement asserts no quantity: it is not certified either way (documented), so it is not rejected for its time words.
  for (const text of [
    'The unit was tested yesterday.',
    'The unit failed last week.',
    'Testing resumed on Monday.',
  ]) {
    const r = await inField('L5: Measured voltage 24 V.', 'observation', text);
    assert.ok(!r.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), `${text}: ${r.issues}`);
  }
  // Unsupported free-form temporal expressions (documented): none of these is recognised, so a quantity stated with them is not rejected.
  for (const when of [
    'a while back',
    'recently',
    'at the time',
    'in the past',
    'during the test',
  ]) {
    const r = await inField(
      'L5: Measured voltage 24 V.',
      'observation',
      `Measured voltage 24 V ${when}.`,
    );
    assert.equal(r.status, 'VALID', `${when}: ${r.issues}`);
  }
});

test('F20 boundaries: left growth, cut-tail words, kind function, embedded cells, factual dates with a cue', async () => {
  // A tainted numeral that ends a slash expression takes its glued left operand into the same lexeme.
  const tainted = claimNumericText(`Measured voltage Fan1/4${ch(0x200b)} V`);
  const scan = scanMeasurements(tainted);
  assert.deepEqual(scan.measurements, []);
  const [from, to] = scan.unsupported[0] as readonly [number, number];
  assert.ok(tainted.slice(from, to).includes('/'), tainted.slice(from, to));
  // A cut tail with a complete word that no retraction clause contains, or only a number, is independent.
  for (const tail of ['fan inv', 'stable cor', 'fan with', '30', '3A', '30 inv'])
    assert.equal(reasonOf(`Measured voltage 24 V, ${tail}${ELLIPSIS}`), 'ELIGIBLE', tail);
  // The kind function directly: a registered quantity accepts a decimal with its unit only.
  assert.equal(kindAccepts('Voltage', 'UNIT_DECIMAL', 'VOLTAGE'), true);
  assert.equal(kindAccepts('Voltage', 'UNIT_DECIMAL', 'TEMPERATURE'), false);
  assert.equal(kindAccepts('Voltage', 'HEX', 'VOLTAGE'), false);
  assert.equal(kindAccepts('Voltage', 'INT', 'VOLTAGE'), false);
  assert.equal(kindAccepts('Count', 'INT', null), true);
  assert.equal(kindAccepts('Count', 'HEX', null), false);
  assert.equal(kindAccepts('Count', 'UNIT_DECIMAL', 'VOLTAGE'), false);
  assert.equal(kindAccepts('Address', 'HEX', null), true);
  assert.equal(kindAccepts('Address', 'INT', null), true);
  assert.equal(kindAccepts('Slot', 'HEX', null), false);
  assert.equal(kindAccepts('Slot', 'INT', null), true);
  assert.equal(kindAccepts('PS1', 'INT', null), null);
  assert.equal(kindAccepts('', 'INT', null), null);
  // A value embedded in a field of an aligned-only row grounds nothing, even next to a naming cell that would accept it.
  await rejected(
    'L5: 7A | 07:16:00 | Voltage | PS1 reading 48 V | note',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  // F21-C1-R1 migration (Engineering Owner decision: a compatible unit proves numeric shape, not field provenance): the SEL-fronted row has a
  // hexadecimal id and a clock but no date, so its field identity is unresolved. Before: VALID. After: REJECTED, FABRICATED_MEASUREMENT.
  // The plain-table controls (`Rail | ...`, `Run | 2026-1-13 | ...`, `7A | Fan-1-A | ...`) keep VALID.
  await rejected(
    'L5: 7A | 07:16:00 | Voltage | 48 V | note',
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  // A prospective cue does not turn a past fact into a schedule.
  await rejected(
    'L5: Measured voltage 24 V.',
    'The voltage was measured before 12/13/2026.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
    'recommendation',
  );
  const schedule = await inField(
    'L5: Measured voltage 24 V.',
    'recommendation',
    'Rerun before 12/13/2026.',
  );
  assert.ok(!schedule.codes.includes('UNSUPPORTED_NUMERIC_SYNTAX'), schedule.issues.join());
});
