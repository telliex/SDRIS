/**
 * AI-01R-F15 contract tests: original-coordinate numeric ownership, strict COUNT provenance, sentence-bound identifier
 * declarations and the C7 cross-sentence assessment. Behavioural (through the runner and the validator) with direct scanner
 * assertions beside them. Local fake providers and synthetic fixtures only; no live inference.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { prepareInput } from '../../domain/input-manifest';
import { scanMeasurements, valueForms } from '../../domain/measurements';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, finding, validOutput } from '../../testing/fixtures';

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

/** A snapshot whose findings carry typed occurrence counts; returns the keys of the findings in order. */
const typedCase = (items: readonly { count: number; excerpt: string }[]) => {
  const snapshot = withLog({
    findings: items.map((item, i) =>
      finding(5 + i, {
        occurrenceCount: item.count,
        excerpt: item.excerpt,
        lineStart: 5 + i,
        lineEnd: 5 + i,
      }),
    ),
    unparsed: [{ reason: 'NO_RULE', lineStart: 30, lineEnd: 30, excerpt: FILLER }],
  });
  const keys = prepareInput(snapshot as never)
    .manifest.items.filter((item) => item.kind === 'FINDING')
    .map((item) => item.key);
  return {
    keys,
    claim: (text: string, cite: readonly string[]) =>
      run(snapshot, validOutput({ observations: [{ text, evidenceKeys: cite }] })),
  };
};

// ---------------------------------------------------------------------------------------------------------------------------------
// WP1: original-coordinate numeric ownership
// ---------------------------------------------------------------------------------------------------------------------------------

/** Each unsupported numeral and the shorter values a lazy reader would extract from it. */
const UNSUPPORTED_NUMERALS: readonly (readonly [numeral: string, shorter: readonly string[]])[] = [
  ['¼', ['4', '1']],
  ['½', ['2', '1']],
  ['¾', ['4', '3']],
  ['2²', ['22', '2']],
  ['①', ['1']],
  ['24e+', ['24']],
  ['24E', ['24']],
  ['1e', ['1']],
  ['12,5', ['125', '12', '5']],
  ['1,2345', ['12345', '1']],
  ['1,23,456', ['123456', '1', '23']],
  ['1.234,5', ['1234', '1.234', '5']],
];

test('F15 scanner: each unsupported numeral is ONE unsupported candidate in original coordinates and yields no shorter value', () => {
  for (const [numeral] of UNSUPPORTED_NUMERALS) {
    for (const text of [`Measured voltage ${numeral} V`, `Measured voltage ${numeral}`]) {
      const scan = scanMeasurements(text);
      assert.deepEqual(
        scan.measurements.map((m) => m.value),
        [],
        text,
      );
      assert.equal(scan.unsupported.length, 1, text);
      assert.equal(
        text.slice(...(scan.unsupported[0] as readonly [number, number])),
        numeral,
        text,
      );
      assert.equal(scan.candidates.length, 1, text);
    }
  }
});

test('F15 claim: an unsupported numeral in a claim is UNSUPPORTED_NUMERIC_SYNTAX whatever the evidence holds', async () => {
  for (const [numeral, shorter] of UNSUPPORTED_NUMERALS)
    for (const value of ['24', ...shorter])
      await rejected(
        `L5: Measured voltage ${value} V`,
        `Measured voltage ${numeral} V.`,
        'UNSUPPORTED_NUMERIC_SYNTAX',
      );
});

test('F15 source: an unsupported numeral in the evidence supplies nothing, and no shorter value, to a supported claim', async () => {
  for (const [numeral, shorter] of UNSUPPORTED_NUMERALS)
    for (const value of ['24', ...shorter])
      await rejected(
        `L5: Measured voltage ${numeral} V`,
        `Measured voltage ${value} V.`,
        'FABRICATED_MEASUREMENT',
      );
});

test('F15 notation: valid thousands grouping and full-width digits stay supported on both sides', async () => {
  for (const [source, text] of [
    ['1,234', '1,234'],
    ['1,234', '1234'],
    ['1234', '1,234'],
    ['1,234,567', '1,234,567'],
    ['1,234.5', '1,234.5'],
    ['１２３４', '1234'],
    ['1234', '１２３４'],
    ['２４', '24'],
  ] as const)
    await valid(`L5: Measured voltage ${source} V`, `Measured voltage ${text} V.`);
  // Locale-specific decimal commas are outside the MVP: never read as a grouping.
  for (const bad of ['12,5', '1,2345', '1,23,456', '0,123']) {
    const scan = scanMeasurements(`Measured voltage ${bad} V`);
    assert.equal(scan.unsupported.length, 1, bad);
    assert.deepEqual(scan.measurements, [], bad);
  }
});

test('F15 valueForms: commas are stripped from a valid thousands grouping only', () => {
  assert.ok(valueForms('1,234').includes('1234'));
  assert.ok(valueForms('-1,234').includes('-1234'));
  assert.ok(valueForms('+1,234,567.5').includes('1234567.5'));
  for (const bad of ['12,5', '1,2345', '1,23,456', '0,123', '1.234,5'])
    assert.ok(!valueForms(bad).includes(bad.replace(/,/g, '')), bad);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// WP2: strict COUNT provenance
// ---------------------------------------------------------------------------------------------------------------------------------

test('F15 count: an id, sensor, slot or record number cannot support a count claim', async () => {
  for (const [source, text] of [
    ['L5: Record ID 2 was logged.', 'The device logged 2 errors.'],
    ['L5: Sensor 2 reported OK.', 'The device logged 2 errors.'],
    ['L5: Slot 2 failed.', 'The device logged 2 errors.'],
    ['L5: Record 12 was logged.', 'The device logged 12 errors.'],
    ['L5: Event ID 7 was logged.', 'The device recorded 7 events.'],
  ] as const)
    await rejected(source, text, 'QUANTITY_ROLE_MISMATCH');
});

test('F15 count: a number with a unit, a timestamp or a temperature is never a count', async () => {
  await rejected(
    'L5: Measured voltage 2 V',
    'The device logged 2 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected('L5: errors: 12 V', 'The device logged 12 errors.', 'QUANTITY_ROLE_MISMATCH');
  await rejected(
    'L5: Measured temperature 2 degrees C',
    'The device logged 2 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected(
    'L5: 2026-12-13 07:16:02 PS1 status OK',
    'The device logged 2 errors.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F15 count: explicit COUNT evidence supports the claim (text and typed), including zero', async () => {
  await valid('L5: The BMC logged 2 errors.', 'The device logged 2 errors.');
  await valid('L5: The BMC logged 0 errors.', 'The device logged 0 errors.');
  await valid('L5: errors: 12', 'The device logged 12 errors.');
  await valid('L5: errors = 12', 'The device logged 12 errors.');
  await valid('L5: Total 7', 'The device recorded a total of 7.');
  for (const count of [2, 3, 0]) {
    const typed = typedCase([{ count, excerpt: 'L5: A repeated device event was seen.' }]);
    const r = await typed.claim(`The device logged ${count} errors.`, typed.keys);
    assert.equal(r.status, 'VALID', `typed ${count} -> ${r.issues}`);
  }
});

test('F15 count: the noun-assignment form is bounded; an arbitrary nearby number is not a count', async () => {
  await rejected(
    'L5: Errors seen on slot 12 today.',
    'The device logged 12 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected(
    'L5: errors on rail: 12',
    'The device logged 12 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected(
    'L5: errors, then 12 retries',
    'The device logged 12 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
});

test('F15 count: a count is a non-negative integer, zero needs explicit support, a count is isolated to the cited item', async () => {
  await rejected(
    'L5: The BMC logged -2 errors.',
    'The device logged -2 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected(
    'L5: The BMC logged 1.5 errors.',
    'The device logged 1.5 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected(
    'L5: Record ID 0 was logged.',
    'The device logged 0 errors.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await rejected(
    'L5: The BMC logged 3 errors.',
    'The device logged 0 errors.',
    'FABRICATED_MEASUREMENT',
  );
  const typed = typedCase([
    { count: 2, excerpt: 'L5: A repeated device event was seen.' },
    { count: 7, excerpt: 'L6: Another repeated device event was seen.' },
  ]);
  const [first, second] = typed.keys as [string, string];
  const cross = await typed.claim('The device logged 7 errors.', [first]);
  assert.equal(cross.status, 'REJECTED');
  assert.ok(cross.codes.includes('MEASUREMENT_NOT_IN_CITED_EVIDENCE'), cross.issues.join());
  assert.equal((await typed.claim('The device logged 7 errors.', [second])).status, 'VALID');
  assert.equal((await typed.claim('The device logged 7 errors.', [first, second])).status, 'VALID');
});

test('F15 count: a typed COUNT supports only a COUNT claim; a role-less or reading claim cannot borrow it', async () => {
  const typed = typedCase([{ count: 3, excerpt: 'L5: A repeated device event was seen.' }]);
  for (const text of ['Slot 3 failed.', 'Measured value 3.', 'Unit 3 was inspected.']) {
    const r = await typed.claim(text, typed.keys);
    assert.equal(r.status, 'REJECTED', `${text} -> ${r.issues}`);
    assert.ok(r.codes.includes('QUANTITY_ROLE_MISMATCH'), `${text} -> ${r.issues}`);
  }
  assert.equal((await typed.claim('The device logged 3 errors.', typed.keys)).status, 'VALID');
});

test('F15 count: the count cue is syntax-bounded', () => {
  for (const [text, role] of [
    ['errors: 12', 'COUNT'],
    ['errors = 12', 'COUNT'],
    ['Errors:12', 'COUNT'],
    ['12 errors', 'COUNT'],
    ['Record ID 2 was logged.', 'UNKNOWN'],
    ['errors on rail: 12', 'UNKNOWN'],
    ['Errors seen on slot 12 today.', 'UNKNOWN'],
  ] as const) {
    const roles = scanMeasurements(text).measurements.map((m) => m.role);
    assert.ok(roles.length > 0, text);
    // The last number is the one under test.
    assert.equal(roles.at(-1), role, text);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// WP3: sentence-bound identifier declarations, and the C7 assessment
// ---------------------------------------------------------------------------------------------------------------------------------

const DECLARED_AS_IDENTIFIER = [
  'Voltage 24 V is recorded in the inventory database as the model number.',
  'Voltage 24 V is stored in the inventory database as the model number.',
  'Voltage 24 V was recorded by the vendor in the asset database under the model number.',
  'Voltage 24 V was assigned by the vendor as the part number.',
  'Voltage 24 V, which the vendor assigned long ago, is the model number.',
  'Voltage 24 V (the model number).',
  'Voltage 24 V, the model number.',
  'Voltage 24 V is the model number.',
  'Voltage 24 V is the part number.',
  'Voltage 24 V is the serial number.',
  'Voltage 24 V is listed as the FRU.',
  'Voltage 24 V is shown under SKU.',
  'Voltage 24 V is labelled P/N.',
  'Part number, 24 V.',
] as const;

test('F15 identifier: a quantity declared a model, part, serial, FRU, SKU or P/N identifier cannot ground a measurement', async () => {
  for (const source of DECLARED_AS_IDENTIFIER)
    await rejected(`L5: ${source}`, 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT');
});

test('F15 identifier: genuine readings next to identifiers stay usable', async () => {
  for (const source of [
    'Measured voltage 12 V, model PSU.',
    'Measured voltage 12 V, part of the rail.',
    'Measured voltage 12 V, model number X-24.',
    'Measured voltage 12 V, part number PN-7.',
    'Model number PSU-9 measured 12 V.',
    'Measured voltage 12 V on the rail. The model number is X-24.',
    'Measured voltage 12 V and the model number is 7.',
    'Measured voltage 12 V; the vendor assigned the model number.',
  ])
    await valid(`L5: ${source}`, 'Measured voltage 12 V.');
  // An independent reading in a separately cited item.
  const snapshot = unparsedSnapshot([
    'L5: Voltage 24 V is stored in the inventory database as the model number.',
    'L6: Measured voltage 24 V on the rail.',
  ]);
  const keys = prepareInput(snapshot as never)
    .manifest.items.filter((item) => item.evidenceClass === 'SOURCE_OBSERVATION')
    .map((item) => item.key) as [string, string];
  const cite = (key: string) =>
    run(
      snapshot,
      validOutput({ observations: [{ text: 'Measured voltage 24 V.', evidenceKeys: [key] }] }),
    );
  assert.equal((await cite(keys[1])).status, 'VALID');
  const declaredOnly = await cite(keys[0]);
  assert.equal(declaredOnly.status, 'REJECTED');
  // The value exists in the batch (the other item) but not as an eligible quantity of the cited item.
  assert.ok(
    declaredOnly.codes.includes('MEASUREMENT_NOT_IN_CITED_EVIDENCE'),
    declaredOnly.issues.join(),
  );
});

test('F15 identifier: the declaration cannot cross an independent quantity, a measurement cue or a clause conjunction', () => {
  for (const text of [
    'Voltage 24 V was seen. The vendor assigned the model number.',
    'Voltage 24 V and then the vendor stored the model number.',
    'Voltage 24 V was checked at 5 V and is stored as the model number.',
    'Voltage 24 V was checked against 5 V under the model number.',
  ]) {
    const first = scanMeasurements(text).measurements[0]!;
    assert.equal(first.eligibility.state, 'ELIGIBLE', text);
  }
  for (const text of DECLARED_AS_IDENTIFIER) {
    const quantity = scanMeasurements(text).measurements.find((m) => m.value === '24');
    assert.equal(quantity?.eligibility.state, 'INELIGIBLE', text);
  }
});

test('F15 C7: an anaphoric declaration in the immediately following sentence withholds the quantity (bounded rule)', async () => {
  for (const next of [
    'It is the model number.',
    'This is the part number.',
    'That is the serial number.',
    'It was stored as the model number.',
    'That value is the model number.',
    'The value is the model number.',
    'The number is the part number.',
  ])
    await rejected(
      `L5: Voltage 24 V appears in the inventory database. ${next}`,
      'Measured voltage 24 V.',
      'FABRICATED_MEASUREMENT',
    );
  // A semicolon ends a sentence for this rule; a pipe cell and a row do not (a different field is a different statement).
  await rejected(
    'L5: Voltage 24 V appears in the inventory database; it is the model number.',
    'Measured voltage 24 V.',
    'FABRICATED_MEASUREMENT',
  );
  for (const source of [
    'Measured voltage 24 V | It is the model number.',
    'Measured voltage 24 V on the rail | This is the part number.',
  ])
    await valid(`L5: ${source}`, 'Measured voltage 24 V.');
  // Not anaphoric, or declaring something else: the reading stays usable.
  for (const next of [
    'The model number is X-24.',
    'It is the model number X-24.',
    'It is within limits.',
    'It was measured again.',
    'The vendor assigned the model number.',
  ])
    await valid(`L5: Measured voltage 24 V on the rail. ${next}`, 'Measured voltage 24 V.');
});

test('F15 C7 residual (closed by F16): declarations the F15 whitelist did not recognise are now withheld', async () => {
  // F16 MIGRATION. Previous expectation (F15): `valid`, pinned as an UNRESOLVED ACCEPTANCE RISK (a factual false acceptance of an
  // identifier as a measured voltage). New expectation: REJECTED with FABRICATED_MEASUREMENT, because the open-declaration veto (F16
  // WP2 Layer 1) withholds the candidate. Authorised by the Engineering Owner in the F16 authorization (section 6, Historical
  // Migration). Paired controls: the F16 specs (`f16-grounding.spec.ts`) keep a genuine reading usable in each shape.
  for (const source of [
    'Voltage 24 V appears in the inventory database. The inventory database lists it as the model number.',
    'Voltage 24 V appears in the inventory database.\nL6: It is the model number.',
    'Voltage 24 V appears in the inventory database. The value serves as the model number.',
  ])
    await rejected(`L5: ${source}`, 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT');
  // Paired control: the same statement without the declaration is still not a reading (the predicate is not a complete field).
  await rejected(
    'L5: Voltage 24 V appears in the inventory database.',
    'Measured voltage 24 V.',
    'QUANTITY_ROLE_MISMATCH',
  );
  await valid('L5: Voltage 24 V', 'Measured voltage 24 V.');
});
