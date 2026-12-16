/**
 * AI-01R-F21-C1-R1 regressions: numbered metadata and the cross-row retraction window (WP-R1-A), numeric expression ownership (WP-R1-B),
 * SEL structural field provenance (WP-R1-C) and metadata-origin typed facts (WP-R1-D). Synthetic data and the FakeProvider only.
 *
 * Every blocker is asserted at four boundaries: the lexer candidate, the typed fact and its admission, the source index, and the final runner
 * outcome. A claim that is VALID here proves only that the source supports the NUMBER under its role; it is not verified factual semantics.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { admittedQuantities, factsOfItem, type SourceFact } from '../../domain/facts';
import { scanMeasurements } from '../../domain/measurements';
import { findingOutcome, itemOf, outcome, section } from '../../testing/grounding-harness';

const V24 = 'Measured voltage 24 V.';
const facts = (text: string) => factsOfItem(itemOf(text)).facts;
const factOf = (text: string, value: string): SourceFact => {
  const found = facts(text).filter((f) => f.value === value);
  assert.equal(found.length, 1, `${value} in ${JSON.stringify(text)}`);
  return found[0] as SourceFact;
};
const indexed = (text: string) => admittedQuantities(itemOf(text)).map((q) => q.value + q.unit);
const verdict = async (text: string, claim: string) => outcome([section(text)], claim);

/** One source through all four boundaries for one claim. */
async function expectWithheld(text: string, value: string, claim: string, reason?: string) {
  const f = factOf(text, value);
  assert.notEqual(f.admission, 'ADMITTED', `${value}: fact ${f.admission}/${f.reason} in ${text}`);
  if (reason !== undefined) assert.equal(f.reason, reason, text);
  assert.ok(
    !indexed(text).some((v) => v.startsWith(value)),
    `${value} must not be indexed: ${text}`,
  );
  const r = await verdict(text, claim);
  assert.equal(r.status, 'REJECTED', `${claim} | ${text} -> ${r.status} ${r.codes}`);
}
async function expectGrounded(text: string, value: string, claim: string) {
  const f = factOf(text, value);
  assert.equal(f.admission, 'ADMITTED', `${value}: ${f.reason} in ${text}`);
  assert.ok(
    indexed(text).some((v) => v.startsWith(value)),
    text,
  );
  const r = await verdict(text, claim);
  assert.equal(r.status, 'VALID', `${claim} | ${text} -> ${r.status} ${r.codes}`);
}

// ---- WP-R1-A ---------------------------------------------------------------------------------------------------------------------
test('R1-A: a number behind an ordinal label is numbered metadata at every boundary and never grounds a claim', async () => {
  for (const label of ['Note', 'Error', 'Row', 'Step', 'Item', 'Case']) {
    const text = `L5: ${V24}\nL6: ${label} 2: the display was reviewed.`;
    const scan = scanMeasurements(`${label} 2: the display was reviewed.`, {
      numberedMetadata: true,
    });
    assert.equal(scan.measurements.length, 0, `${label}: the lexer reads no measurement`);
    assert.ok(
      scan.candidates.some(
        (c) => c.kind === 'NUMBERED_METADATA' && c.disposition === 'NON_MEASUREMENT',
      ),
      label,
    );
    const f = factOf(text, '2');
    assert.equal(f.admission, 'INELIGIBLE');
    assert.equal(f.reason, 'NUMBERED_METADATA');
    assert.equal(f.role, 'METADATA');
    assert.deepEqual(indexed(text), ['24V']);
    const r = await verdict(text, 'The reading was 2.');
    assert.equal(r.status, 'REJECTED', label);
    assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), `${label} ${r.codes}`);
    // the metadata row itself retracts nothing and ends nothing
    await expectGrounded(text, '24', V24);
  }
  // a number with a unit or a decimal point after an ordinal label stays a measurement
  assert.equal(
    scanMeasurements('Note 2 V reading.', { numberedMetadata: true }).measurements.length,
    1,
  );
  assert.equal(
    scanMeasurements('Row 2.5 reading.', { numberedMetadata: true }).measurements.length,
    1,
  );
});

test('R1-A: the independent review reproduction: a numbered retraction row withholds the earlier reading (P1)', async () => {
  const text = `L5: ${V24}\nL6: Note 2: the previous reading was retracted.`;
  await expectWithheld(text, '24', V24, 'UNAVAILABLE_READING');
  assert.equal((await verdict(text, 'The reading was 2.')).status, 'REJECTED');
});

test('R1-A: numbered metadata, timestamps and identifiers do not end the retraction search', async () => {
  const sources = [
    `L5: ${V24}\nL6: Error 2: the previous reading was rejected.`,
    `L5: ${V24}\nL6: Note 2: display reviewed.\nL7: The reading was invalid.`,
    `L5: ${V24}\nL6: Reviewed at 10:00:00.\nL7: The reading was invalid.`,
    `L5: ${V24}\nL6: Reviewed on 2026-01-13 10:00:00.\nL7: The reading was invalid.`,
    `L5: ${V24}\nL6: Row 7 reviewed.\nL7: The reading was invalid.`,
    `L5: ${V24}\nL6: Step 3 done.\nL7: The earlier reading was withdrawn.`,
  ];
  for (const text of sources) await expectWithheld(text, '24', V24, 'UNAVAILABLE_READING');
});

test('R1-A: the I2 case: a retraction that PRECEDES a new measurement in the same row still withholds the earlier reading', async () => {
  const text = `L5: ${V24}\nL6: The display was reviewed. The reading was invalid. Measured current 3 A.`;
  // The row holds a measurement, so a generic "row has a digit: stop" rule ignored it (the independent I2 mutant). It is READ first.
  await expectWithheld(text, '24', V24, 'UNAVAILABLE_READING');
  // the new measurement itself is a separate, eligible fact
  await expectGrounded(text, '3', 'Measured current 3 A.');
  // differential: with the retraction AFTER the new measurement the voltage is untouched and the current is the one withheld
  const after = `L5: ${V24}\nL6: Measured current 3 A. The reading was invalid.`;
  await expectGrounded(after, '24', V24);
  await expectWithheld(after, '3', 'Measured current 3 A.');
});

test('R1-A: a genuine new measurement ends the backward search; unrelated invalidations and other items are isolated', async () => {
  // a row with a possible measurement ends the window AFTER being read
  const ended = `L5: ${V24}\nL6: Measured current 3 A.\nL7: The reading was invalid.`;
  await expectGrounded(ended, '24', V24);
  await expectWithheld(ended, '3', 'Measured current 3 A.');
  // an unrelated component invalidation retracts nothing
  await expectGrounded(`L5: ${V24}\nL6: The fan reading was invalid.`, '24', V24);
  // numbered metadata that retracts nothing
  await expectGrounded(`L5: ${V24}\nL6: Note 2: display reviewed.`, '24', V24);
  // a later affirmative measurement stays eligible
  await expectGrounded(
    `L5: ${V24}\nL6: Note 2: display reviewed.\nL7: Measured current 3 A.`,
    '3',
    'Measured current 3 A.',
  );
  // ordinary values with a unit are still measurements after a label
  await expectGrounded(
    'L5: Measured voltage 12 V.\nL6: Test 3 passed.',
    '12',
    'Measured voltage 12 V.',
  );
  // another cited item is neither retracted by nor retracting this one
  const two = [section(`L5: ${V24}`), section('L5: Note 2: the previous reading was retracted.')];
  assert.equal((await outcome(two, V24, 'E2')).status, 'VALID');
});

test('R1-A: the retraction window stays bounded (rows and sentences) and the claim side keeps its own reading of `Note 2`', async () => {
  const far = `L5: ${V24}\nL6: Note 2: reviewed.\nL7: Note 3: reviewed.\nL8: Note 4: reviewed.\nL9: The reading was invalid.`;
  await expectGrounded(far, '24', V24); // the fourth neutral row is outside the three-row window
  // The lexer's own three-sentence bound makes the row bound unobservable at the runner, so the row bound is asserted on the fact record.
  assert.equal(factOf(far, '24').integrity.windowRows, 3);
  assert.equal(factOf(`L5: ${V24}\nL6: Measured current 3 A.`, '24').integrity.windowRows, 1);
  // `Note 2` in a CLAIM is not blanked by the source rule
  const claim = scanMeasurements('Note 2 shows the voltage.', {});
  assert.equal(claim.measurements.length, 1);
});

// ---- WP-R1-B ---------------------------------------------------------------------------------------------------------------------
const EXPRESSIONS = [
  '0x1 / 4 V',
  '1 V * 4 V',
  '1 / - V',
  '1e3 / 4 V',
  '4 V / 1e3',
  '1 V * 4e2 V',
  '0x1 * 0x2 V',
  '1 + 4 V',
  '1 ^ 4 V',
];
const OPERAND_CLAIMS = [
  'Measured voltage 1 V.',
  'Measured voltage 4 V.',
  'Measured voltage 1.',
  'Measured voltage 4.',
  'Measured voltage 0x1 V.',
];

test('R1-B: an expression owns its operands before hexadecimal, scientific and unit handling: 9 sources x 5 claims', async () => {
  for (const expression of EXPRESSIONS) {
    const text = `L5: Measured voltage ${expression}.`;
    const item = itemOf(text);
    const { facts: all, unsupported } = factsOfItem(item);
    // 1. one unsupported lexeme with its original span; 2. no operand is a fact; 3. nothing is indexed
    assert.equal(unsupported.length, 1, `${expression}: ${JSON.stringify(unsupported)}`);
    const owned = item.text.slice(unsupported[0]!.span[0], unsupported[0]!.span[1]);
    assert.ok(expression.startsWith(owned.trimEnd()), `${expression}: owned "${owned}"`);
    assert.equal(all.length, 0, `${expression}: ${all.map((f) => f.value)}`);
    assert.deepEqual(indexed(text), [], expression);
    // 4. the runner rejects every factual operand claim
    for (const claim of OPERAND_CLAIMS) {
      const r = await verdict(text, claim);
      assert.equal(r.status, 'REJECTED', `${expression} / ${claim} -> ${r.status} ${r.codes}`);
    }
  }
});

test('R1-B: the three independent-review reproductions keep their whole span and yield no operand', () => {
  for (const [expression, mustCover] of [
    ['0x1 / 4 V', ['0x1', '4']],
    ['1 V * 4 V', ['1 V', '4']],
    ['1 / - V', ['1', '/', '-']],
  ] as const) {
    const item = itemOf(`L5: Measured voltage ${expression}.`);
    const span = factsOfItem(item).unsupported[0]!.span;
    const owned = item.text.slice(span[0], span[1]);
    for (const part of mustCover)
      assert.ok(owned.includes(part), `${expression}: "${owned}" lacks ${part}`);
  }
});

test('R1-B: independent quantities, signed readings, hex identifiers, paths, rates and dates stay usable', async () => {
  await expectGrounded(
    'L5: Measured voltage 1 V.\nL6: Measured voltage 4 V.',
    '1',
    'Measured voltage 1 V.',
  );
  await expectGrounded(
    'L5: Measured voltage 1 V.\nL6: Measured voltage 4 V.',
    '4',
    'Measured voltage 4 V.',
  );
  await expectGrounded('L5: Measured voltage -12 V.', '-12', 'Measured voltage -12 V.');
  await expectGrounded('L5: Host | 10:00:00 | Address | 0x2C', '0x2c', 'The device reported 0x2C.');
  await expectGrounded('L5: Measured link speed 8 GT/s.', '8', 'The link speed was 8 GT/s.');
  await expectGrounded('L5: Measured throughput 120 MB/s.', '120', 'The throughput was 120 MB/s.');
  await expectGrounded(
    'L5: 2026-01-13 10:00:00 Measured voltage 12 V.',
    '12',
    'Measured voltage 12 V.',
  );
  await expectGrounded(
    'L5: /dev/nvme0n1 Measured temperature 45 C.',
    '45',
    'The temperature was 45 C.',
  );
  await expectGrounded(
    'L5: Measured voltage 1 V and measured current 4 A.',
    '1',
    'Measured voltage 1 V.',
  );
  assert.deepEqual(factsOfItem(itemOf('L5: Device 0000:3b:00.0 reported.')).facts.length, 0);
});

test('R1-B: a long malformed expression fails closed in bounded time at the configured item size', () => {
  const started = Date.now();
  for (const unit of ['1 / ', '0x1 * ', '1 V * ', '1e3 / ', '(((1 / ']) {
    const text = `L5: Measured voltage ${unit.repeat(Math.floor(30000 / unit.length))}4 V.`;
    const r = factsOfItem(itemOf(text));
    assert.equal(r.facts.filter((f) => f.admission === 'ADMITTED').length, 0, unit);
  }
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

// ---- WP-R1-C ---------------------------------------------------------------------------------------------------------------------
test('R1-C: a unit proves numeric shape, not field provenance: a SEL-fronted row without a date grounds nothing', async () => {
  const unresolved = [
    '7A | 07:16:00 | PS1 | Voltage | 48 V | Discrete state changed',
    '7A | 07:16:00 | Voltage | 48 V | note',
    '7A | 07:16:00 | 48 V | Voltage | note',
    '7A | #0x1F | 07:16:00 | Voltage | 48 V | note',
    '1 | 07:16:00 | Voltage | 48 V',
  ];
  for (const row of unresolved) {
    const text = `L5: ${row}`;
    const f = factOf(text, '48');
    assert.equal(f.admission, 'QUARANTINED', row);
    assert.equal(f.reason, 'EVENT_FIELD_UNRESOLVED', row);
    assert.equal(f.fieldKind, 'ALIGNED', row);
    assert.deepEqual(
      indexed(text).filter((v) => v === '48V'),
      [],
      row,
    );
    const r = await verdict(text, 'Measured voltage 48 V.');
    assert.equal(r.status, 'REJECTED', row);
    assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), `${row}: ${r.codes}`);
  }
  // damaged sensor metadata and unresolved Event fields
  assert.equal(
    facts('L5: 7A | PS1 #0x1F | 07:16:00 | Voltage | 48 V | Asserted').filter(
      (f) => f.admission === 'ADMITTED',
    ).length,
    0,
  );
  for (const row of [
    '7A | 07:16:00 | PS1 | 0x2C | note',
    '7A | 07:16:00 | Count | 48 | Slot',
    '7A | 07:16:00 | Address | 0x2C | note',
  ])
    assert.equal(facts(`L5: ${row}`).filter((f) => f.admission === 'ADMITTED').length, 0, row);
});

test('R1-C: positively structured rows keep their capability (the exception rests on an explicit structural rule)', async () => {
  await expectGrounded('L5: Rail | 07:16:00 | Voltage | 12 V', '12', 'Measured voltage 12 V.');
  await expectGrounded(
    'L5: Run | 2026-1-13 | 10:00:00 | Voltage | 12 V',
    '12',
    'Measured voltage 12 V.',
  );
  await expectGrounded('L5: Host | 10:00:00 | Address | 0x2C', '0x2c', 'The device reported 0x2C.');
  assert.equal(
    factOf('L5: Host | 10:00:00 | Memory error count | 45 | ok', '45').admission,
    'ADMITTED',
  );
  // strict dated SEL event with a reading in its Event field
  await expectGrounded(
    'L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage reading 48 V | Asserted',
    '48',
    'Measured voltage 48 V.',
  );
  // F15: a free-text NAME in the second field puts the clock behind a name column; the row is an ordinary table
  await expectGrounded(
    'L5: 7A | Fan-1-A | 07:16:00 | Voltage | 48 V',
    '48',
    'Measured voltage 48 V.',
  );
});

// ---- WP-R1-D ---------------------------------------------------------------------------------------------------------------------
const finding = (attributes: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  ({
    ...itemOf('L5: The log was inspected.'),
    refs: { findingId: 'F-1', logId: 'LOG-1' },
    attributes,
    ...over,
  }) as never;

test('R1-D: a typed occurrence count is a metadata-origin COUNT fact that passes the same admission gate', async () => {
  const item = finding({ occurrenceCount: 2 });
  const { facts: all } = factsOfItem(item);
  const meta = all.filter((f) => f.origin === 'TYPED_METADATA');
  assert.equal(meta.length, 1);
  const fact = meta[0] as SourceFact;
  assert.equal(fact.admission, 'ADMITTED');
  assert.equal(fact.reason, 'TYPED_METADATA_COUNT');
  assert.equal(fact.role, 'COUNT');
  assert.equal(fact.value, '2');
  assert.equal(fact.metadataField, 'occurrenceCount');
  assert.equal(fact.citation, 'findingId:F-1');
  assert.equal(fact.itemKey, 'E2');
  assert.equal(fact.span, null);
  assert.equal(fact.unit, '');
  const q = admittedQuantities(item);
  assert.deepEqual(
    q.map((x) => [x.value, x.role, x.span]),
    [['2', 'COUNT', null]],
  );
  // runner: the count grounds a COUNT claim, and only that
  const ok = await findingOutcome(
    'L5: The log was inspected.',
    { occurrenceCount: 2 },
    'The device logged 2 errors.',
  );
  assert.equal(ok.status, 'VALID');
  const physical = await findingOutcome(
    'L5: The log was inspected.',
    { occurrenceCount: 2 },
    'Measured voltage 2 V.',
  );
  assert.equal(physical.status, 'REJECTED');
  // another citation does not receive this count
  const other = await findingOutcome(
    'L5: The log was inspected.',
    { occurrenceCount: 2 },
    'The device logged 2 errors.',
    'E3',
  );
  assert.equal(other.status, 'REJECTED');
});

test('R1-D: absent, malformed and unrelated metadata create no grounding fact; one fact per item and field', () => {
  const value = (attributes: Record<string, unknown>) =>
    factsOfItem(finding(attributes)).facts.filter((f) => f.origin === 'TYPED_METADATA');
  assert.equal(value({}).length, 0);
  assert.equal(value({ occurrenceCount: null }).length, 0);
  assert.equal(value({ occurrenceCount: undefined }).length, 0);
  for (const bad of [
    -1,
    2.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 60,
    '2',
    true,
    [2],
    { n: 2 },
  ]) {
    const f = value({ occurrenceCount: bad });
    assert.equal(f.length, 1, String(bad));
    assert.equal(f[0]?.admission, 'INELIGIBLE', String(bad));
    assert.equal(f[0]?.reason, 'MALFORMED_METADATA_COUNT', String(bad));
    assert.deepEqual(
      admittedQuantities(finding({ occurrenceCount: bad })).filter((q) => q.role === 'COUNT'),
      [],
      String(bad),
    );
  }
  assert.equal(value({ occurrenceCount: 0 })[0]?.admission, 'ADMITTED');
  // other numeric attributes and a test result are no count; a second source of a count (an excerpt) is a separate fact, not a duplicate
  assert.equal(value({ severity: 5, confidence: 0.9, other: 7 }).length, 0);
  assert.equal(
    factsOfItem(finding({ occurrenceCount: 2 }, { kind: 'TEST_RESULT' })).facts.filter(
      (f) => f.origin === 'TYPED_METADATA',
    ).length,
    0,
  );
  const both = factsOfItem(finding({ occurrenceCount: 2 }, { text: 'L5: 3 errors counted.' }));
  assert.equal(both.facts.filter((f) => f.origin === 'TYPED_METADATA').length, 1);
});

test('R1-D: the grounding index has no ad hoc count path: counts reach it only as admitted facts', () => {
  const source = readFileSync(join(__dirname, '../../domain/validation.ts'), 'utf8');
  assert.equal(
    (source.match(/occurrenceCount/g) ?? []).length,
    0,
    'validation.ts reads no typed count itself',
  );
});

test('R1-D: a malformed or missing count cannot reach the runner: the snapshot is refused before analysis', async () => {
  for (const over of [
    { occurrenceCount: -1 },
    { occurrenceCount: 2.5 },
    { occurrenceCount: null },
  ]) {
    await assert.rejects(
      findingOutcome('L5: The log was inspected.', over, 'The device logged 2 errors.'),
      /snapshot is invalid/i,
    );
  }
});
