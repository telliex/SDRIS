/**
 * AI-01R-F21-C1: thin typed-fact admission. Every invariant is asserted at up to four layers: the unsupported span or the fact record,
 * the candidate-level admission, the admitted-quantity index, and the final FakeProvider runner outcome. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FACT_WINDOW_ROWS,
  admittedQuantities,
  factsOfItem,
  type SourceFact,
} from '../../domain/facts';
import { classifyRow } from '../../domain/source-structure';
import {
  itemOf,
  mirrorExcerpt,
  outcome,
  rows,
  section,
  type Section,
} from '../../testing/grounding-harness';

const E = '…';
const V24 = 'Measured voltage 24 V.';
const corpus: string[] = [];
const item = (text: string, over: Parameters<typeof itemOf>[1] = {}) => {
  corpus.push(text);
  return itemOf(text, over);
};
const factFor = (text: string, value: string, over: Parameters<typeof itemOf>[1] = {}) => {
  const found = factsOfItem(item(text, over)).facts.filter((f) => f.value === value);
  assert.equal(found.length, 1, `${value} in ${JSON.stringify(text)}`);
  return found[0] as SourceFact;
};
const admitted = (text: string, value: string) =>
  admittedQuantities(item(text)).some((q) => q.value === value);
/** The text span of an excerpt fact (a typed-metadata fact has none). */
const at = (fact: { readonly span: readonly [number, number] | null }) =>
  fact.span as readonly [number, number];
const rejected = async (sections: readonly Section[], claim: string, code?: string, key = 'E2') => {
  const r = await outcome(sections, claim, key);
  assert.equal(
    r.status,
    'REJECTED',
    `${claim} | ${JSON.stringify(sections[0]?.excerpt.slice(-90))} -> ${r.status}`,
  );
  if (code !== undefined)
    assert.ok(r.codes.includes(code), `${claim}: expected ${code}, got ${r.codes}`);
};
const valid = async (sections: readonly Section[], claim: string, key = 'E2') => {
  const r = await outcome(sections, claim, key);
  assert.equal(
    r.status,
    'VALID',
    `${claim} | ${JSON.stringify(sections[0]?.excerpt.slice(-90))} -> ${r.status} ${r.codes}`,
  );
};

// ---- WP-A: the fact record -----------------------------------------------------------------------------------------------------
test('F21 WP-A: a fact records identity, location, quantity, provenance, status, integrity and the admission decision', () => {
  const text = 'L5: Measured voltage 24 V.\nL6: Host | 10:00:00 | Slot | 48 | note';
  const [volt, slot] = [factFor(text, '24'), factFor(text, '48')];
  assert.equal(volt.itemKey, 'E2');
  assert.equal(volt.line, 5);
  assert.equal(volt.row, 0);
  assert.equal(text.slice(at(volt)[0], at(volt)[1]), '24 V');
  assert.deepEqual(
    [
      volt.value,
      volt.unit,
      volt.dimension,
      volt.role,
      volt.fieldKind,
      volt.lexerStatus,
      volt.admission,
    ],
    ['24', 'V', 'VOLTAGE', 'READING', 'PROSE', 'ELIGIBLE', 'ADMITTED'],
  );
  assert.equal(slot.line, 6);
  assert.equal(slot.row, 1);
  assert.equal(slot.fieldKind, 'CELL');
  assert.deepEqual(slot.fieldFamilies, ['ID_INT']);
  assert.equal(slot.admission, 'ADMITTED');
  assert.equal(text.slice(at(slot)[0], at(slot)[1]), '48');
  assert.deepEqual(volt.integrity, {
    rowCut: false,
    textCut: false,
    tailOmitted: false,
    windowRows: 0,
  });
});

test('F21 WP-A: a candidate that is not admitted keeps its record and reason and is never in the quantity index', () => {
  const cases: readonly (readonly [string, string, string, string])[] = [
    ['L5: Measured voltage 24 V was not recorded.', '24', 'UNDETERMINED', 'NEGATED_READING'],
    ['L5: Simulated measured voltage 24 V.', '24', 'UNDETERMINED', 'HYPOTHETICAL_READING'],
    ['L5: The model number is 24 V.', '24', 'INELIGIBLE', ''],
    ['L5: Measured voltage 24 V' + E, '24', 'WITHHELD', 'ROW_CUT'],
    ['L5: Address | 48 | Count', '48', 'QUARANTINED', 'ROLE_FAMILY_AMBIGUOUS'],
    [
      'L5: 7A | 07:16:00 | PS1 | Address | 0x2C | Discrete state changed',
      '0x2c',
      'QUARANTINED',
      'EVENT_FIELD_UNRESOLVED',
    ],
  ];
  for (const [text, value, admission, reason] of cases) {
    const f = factFor(text, value);
    assert.equal(f.admission, admission, `${text}: ${f.admission}/${f.reason}`);
    if (reason !== '') assert.equal(f.reason, reason, text);
    assert.equal(admitted(text, value), false, text);
  }
});

test('F21 WP-A: ONE gate: a quantity is in the index exactly when its fact is ADMITTED (and the lexer status was ELIGIBLE)', () => {
  for (const text of corpus.slice()) {
    const { facts, unsupported } = factsOfItem(itemOf(text));
    const index = admittedQuantities(itemOf(text));
    const admittedFacts = facts.filter((f) => f.admission === 'ADMITTED');
    assert.equal(index.length, admittedFacts.length, text);
    for (const f of admittedFacts) {
      assert.equal(f.lexerStatus, 'ELIGIBLE', text);
      assert.equal(f.integrity.rowCut, false, text);
      for (const u of unsupported)
        assert.ok(
          at(f)[1] <= u.span[0] || u.span[1] <= at(f)[0],
          `${text}: ${f.value} overlaps ${u.kind}`,
        );
    }
    for (const f of facts.filter((x) => x.admission !== 'ADMITTED'))
      assert.ok(
        !index.some((q) => at(q)[0] === at(f)[0] && at(q)[1] === at(f)[1]),
        `${text}: ${f.value}`,
      );
  }
});

// ---- WP-B: ownership before masking --------------------------------------------------------------------------------------------
const OWNED: readonly (readonly [source: string, owned: string, operands: readonly string[]])[] = [
  ['Measured voltage 1e3 / 4 V.', '1e3 / 4', ['4']],
  ['Measured voltage 2e3 x 4 V.', '2e3 x 4', ['4']],
  ['Measured voltage 4 / 1e3 V.', '4 / 1e3', ['4']],
  ['Measured voltage 1 + 4 V.', '1 + 4', ['1', '4']],
  ['Measured voltage 1 ^ 4 V.', '1 ^ 4', ['1', '4']],
  ['Measured voltage 1 / 4 V.', '1 / 4', ['1', '4']],
  ['Measured voltage 1 / V.', '1 /', ['1']],
];
test('F21 WP-B: the expression span, candidate ineligibility, the index and the runner all agree (operands never ground)', async () => {
  for (const [source, owned, operands] of OWNED) {
    const text = `L5: ${source}`;
    const { facts, unsupported } = factsOfItem(item(text));
    // 1. the original expression span
    const spans = unsupported.map((u) => text.slice(u.span[0], u.span[1]).trim());
    assert.ok(spans.includes(owned), `${source}: ${JSON.stringify(spans)}`);
    for (const operand of operands) {
      // 2. candidate level: no fact carries the operand as an independent quantity, 3. nothing in the index
      assert.equal(
        facts.some((f) => f.value === operand && f.admission === 'ADMITTED'),
        false,
        `${source}: ${operand}`,
      );
      assert.equal(admitted(text, operand), false, `${source}: ${operand}`);
      // 4. the runner rejects every claim that asks an operand to ground
      for (const claim of [
        `Measured voltage ${operand} V.`,
        `Measured voltage ${operand}.`,
        `The reading was ${operand}.`,
      ])
        await rejected(rows(text), claim);
    }
  }
});

test('F21 WP-B: a standalone scientific literal stays one unsupported lexeme; its digits never ground', async () => {
  const text = 'L5: Measured voltage 1e3 V.';
  const { facts, unsupported } = factsOfItem(item(text));
  assert.deepEqual(
    unsupported.map((u) => text.slice(u.span[0], u.span[1])),
    ['1e3'],
  );
  assert.equal(facts.filter((f) => f.admission === 'ADMITTED').length, 0);
  for (const claim of ['Measured voltage 1 V.', 'Measured voltage 3 V.', 'Measured voltage 1e3 V.'])
    await rejected(rows(text), claim);
});

test('F21 WP-B: independent quantities, signed and decimal values, compatible units and hardware paths stay usable', async () => {
  // `1 V` and `4 V` in separate rows are separate facts, grounded in separate assertions.
  const two = rows('L5: Measured voltage 1 V.', 'L6: Measured voltage 4 V.');
  await valid(two, 'Measured voltage 1 V.');
  await valid(two, 'Measured voltage 4 V.');
  await rejected(two, 'Measured voltage 5 V.');
  const mixed = rows('L5: Measured voltage 12 V and measured current 3 A.');
  await valid(mixed, 'Measured voltage 12 V.');
  await valid(mixed, 'Measured current 3 A.');
  await valid(rows('L5: Measured voltage -12.5 V.'), 'Measured voltage -12.5 V.');
  await valid(rows('L5: Measured temperature 41 C on /dev/nvme0n1.'), 'Measured temperature 41 C.');
  await valid(rows('L5: Measured voltage 24 V on host node1/2.'), V24);
  await valid(rows('L5: Measured voltage 24 V at PCI 0000:3b:00.0.'), V24);
  assert.equal(
    factsOfItem(item('L5: Measured voltage 12 V and measured current 3 A.')).unsupported.length,
    0,
  );
});

test('F21 WP-B: an expression is rejected in claim text with the same ownership (source and claim agree)', async () => {
  await rejected(
    rows('L5: Measured voltage 24 V.'),
    'Measured voltage 1e3 / 4 V.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  await rejected(
    rows('L5: Measured voltage 24 V.'),
    'Measured voltage 1 / V.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  await rejected(
    rows('L5: Measured voltage 24 V.'),
    'Measured voltage 1 ^ 4 V.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
});

// ---- WP-C: same-item cross-row retraction -----------------------------------------------------------------------------------
test('F21 WP-C: a retraction two or three rows later withholds the reading, at every layer', async () => {
  const retracted = [
    'L5: Measured voltage 24 V.\nL6: The display was reviewed.\nL7: The reading was invalid.',
    'L5: Measured voltage 24 V.\nL6: The display was reviewed.\nL7: The cable was checked.\nL8: The reading was invalid.',
  ];
  for (const text of retracted) {
    const f = factFor(text, '24');
    assert.equal(f.admission, 'UNDETERMINED', text);
    assert.equal(f.reason, 'UNAVAILABLE_READING', text);
    assert.ok(f.integrity.windowRows >= 2, text);
    assert.equal(admitted(text, '24'), false);
    await rejected(rows(text), V24, 'FABRICATED_MEASUREMENT');
  }
  // the single-row equivalent, and the immediately following row, behave identically
  for (const text of [
    'L5: Measured voltage 24 V. The display was reviewed. The reading was invalid.',
    'L5: Measured voltage 24 V.\nL6: The reading was invalid.',
  ]) {
    assert.equal(admitted(text, '24'), false, text);
    await rejected(rows(text), V24, 'FABRICATED_MEASUREMENT');
  }
});

test('F21 WP-C: a new measurement interrupts the search; an unrelated component invalidation does not remove the reading', async () => {
  const interrupted =
    'L5: Measured voltage 24 V.\nL6: Measured current 3 A.\nL7: The reading was invalid.';
  assert.equal(factFor(interrupted, '24').admission, 'ADMITTED');
  assert.equal(factFor(interrupted, '3').admission, 'UNDETERMINED');
  await valid(rows(interrupted), V24);
  await rejected(rows(interrupted), 'Measured current 3 A.');
  const unrelated =
    'L5: Measured voltage 24 V.\nL6: The display was reviewed.\nL7: The current reading was invalid.';
  assert.equal(factFor(unrelated, '24').admission, 'ADMITTED');
  await valid(rows(unrelated), V24);
  // an independent later measurement stays eligible
  const later =
    'L5: Measured voltage 24 V.\nL6: The display was reviewed.\nL7: Measured current 3 A.';
  assert.equal(factFor(later, '3').admission, 'ADMITTED');
  await valid(rows(later), 'Measured current 3 A.');
  await valid(rows(later), V24);
  // neutral rows alone retract nothing
  await valid(
    rows('L5: Measured voltage 24 V.\nL6: The display was reviewed.\nL7: The cable was checked.'),
    V24,
  );
});

test('F21 WP-C: a declaration that opens the NEXT row (a row with its own digit, so outside the tail window) still makes the reading an identifier', () => {
  // The next row holds a digit, so it is not appended as tail; the lexer receives it as the following context instead.
  const declared = factFor('L5: Reading 4412\nL6: It is the model number (see note 2)', '4412');
  assert.equal(declared.admission, 'INELIGIBLE');
  assert.equal(declared.reason, 'IDENTIFIER_DECLARED_NEXT_SENTENCE');
  // a next row that declares nothing leaves the reading admitted
  assert.equal(
    factFor('L5: Reading 4412\nL6: It is the mean of 7 samples', '4412').admission,
    'ADMITTED',
  );
});

test('F21 WP-C: of several readings before the retraction only the nearest-bound candidate is withheld, by the lexer rules', async () => {
  const text =
    'L5: Measured current 3 A. Measured voltage 24 V.\nL6: The display was reviewed.\nL7: The reading was invalid.';
  assert.equal(factFor(text, '24').admission, 'UNDETERMINED');
  await rejected(rows(text), V24);
});

test('F21 WP-C: the context boundary is the evidence ITEM: another item neither retracts nor is retracted', async () => {
  const reading = section('L4: Bench.\nL5: Measured voltage 24 V.', 5, 5);
  const retraction = section('L9: Bench two.\nL10: The reading was invalid.', 9, 10);
  await valid([reading, retraction], V24, 'E2');
  // the retraction item alone is not a source of the voltage
  await rejected([reading, retraction], V24, 'MEASUREMENT_NOT_IN_CITED_EVIDENCE', 'E3');
  // facts are a function of the item only
  const a = 'L5: Measured voltage 24 V.';
  assert.deepEqual(factsOfItem(item(a)).facts, factsOfItem(item(a, { key: 'E2' })).facts);
  assert.equal(factFor(a, '24').admission, 'ADMITTED');
});

test('F21 WP-C: the window is bounded (rows and sentences), so an unrestricted multi-row search does not exist', () => {
  assert.equal(FACT_WINDOW_ROWS, 3);
  const far = [
    'L5: Measured voltage 24 V.',
    'L6: The display was reviewed.',
    'L7: The cable was checked.',
    'L8: The fan was idle.',
    'L9: The log was saved.',
    'L10: The reading was invalid.',
  ].join('\n');
  const f = factFor(far, '24');
  assert.equal(f.integrity.windowRows, FACT_WINDOW_ROWS);
  // documented residual: a retraction beyond the approved window is not read (see the report)
  assert.equal(f.admission, 'ADMITTED');
});

// ---- WP-D: truncation and integrity --------------------------------------------------------------------------------------------
test('F21 WP-D: a cut next row that could become a retraction withholds the reading before it', async () => {
  for (const cut of [`The${E}`, `with${E}`, `the reading was${E}`]) {
    const text = `L5: Measured voltage 24 V.\nL6: ${cut}`;
    assert.equal(factFor(text, '24').admission, 'UNDETERMINED', cut);
    await rejected(rows(text), V24, 'FABRICATED_MEASUREMENT');
  }
  // a cut fragment that no retraction can contain is independent
  for (const cut of [`xxxxxxxx${E}`, `fan 30${E}`])
    await valid(rows(`L5: Measured voltage 24 V.\nL6: ${cut}`), V24);
});

test('F21 WP-D: the excerpt builder output (three lines, 300-character cut) is read as the lexer reads any excerpt', async () => {
  // A row cut by the builder that could still become a retraction (every complete word is a retraction word).
  const cutRow = mirrorExcerpt(['Measured voltage 24 V.', 'the '.repeat(80)]);
  assert.ok(cutRow.truncated);
  assert.ok(cutRow.excerpt.endsWith(E));
  const sectionOf = [section(`L4: Bench.\n${cutRow.excerpt}`, cutRow.lineStart, cutRow.lineEnd)];
  await rejected(sectionOf, V24, 'FABRICATED_MEASUREMENT');
  // A complete next-row retraction through the builder.
  const full = mirrorExcerpt([
    'Measured voltage 24 V.',
    'The display was reviewed.',
    'The reading was invalid.',
  ]);
  await rejected([section(`L4: Bench.\n${full.excerpt}`, 5, 7)], V24, 'FABRICATED_MEASUREMENT');
  // An earlier complete independent reading stays usable while the cut tail withholds only the reading it may retract.
  const earlier = mirrorExcerpt(['Measured current 3 A.', 'Measured voltage 24 V.', `The${E}`]);
  const sections = [section(`L4: Bench.\n${earlier.excerpt}`, 5, 7)];
  await valid(sections, 'Measured current 3 A.');
  await rejected(sections, V24, 'FABRICATED_MEASUREMENT');
});

test('F21 WP-D: a cut tail in ANOTHER citation does not touch an intact reading', async () => {
  await valid(
    [
      section('L4: Bench.\nL5: Measured voltage 24 V.', 5, 5),
      section(`L9: Bench.\nL10: The${E}`, 9, 10),
    ],
    V24,
    'E2',
  );
});

test('F21 WP-D: tail rows that are not quoted are recorded as evidence only: no withholding, no issue, no status change', async () => {
  const quoted = mirrorExcerpt([
    'Measured voltage 24 V.',
    'The display was reviewed.',
    'The cable was checked.',
    'The reading was invalid.',
  ]);
  assert.equal(quoted.lineEnd, 8);
  assert.ok(!quoted.excerpt.includes('invalid'));
  const text = `L4: Bench.\n${quoted.excerpt}`;
  const f = factsOfItem(item(text, { lines: [5, 8] })).facts.find(
    (x) => x.value === '24',
  ) as SourceFact;
  assert.equal(f.integrity.tailOmitted, true);
  assert.equal(f.admission, 'ADMITTED');
  const r = await outcome([section(text, 5, 8)], V24);
  assert.equal(r.status, 'VALID', 'tailOmitted is internal evidence only in this phase');
  assert.deepEqual(r.codes, []);
  // the same rows with the whole range quoted are not flagged
  assert.equal(
    factsOfItem(item('L5: Measured voltage 24 V.', { lines: [5, 5] })).facts[0]?.integrity
      .tailOmitted,
    false,
  );
});

test('F21 WP-D: the local text cut is recorded and a reading before the cut clause stays admitted', () => {
  const text = `L5: Measured voltage 24 V. The note says that${E}`;
  const f = factFor(text, '24', { textCut: true });
  assert.equal(f.integrity.textCut, true);
  assert.equal(f.integrity.rowCut, false);
  assert.equal(f.admission, 'ADMITTED');
});

// ---- WP-E: SEL field-role integrity -------------------------------------------------------------------------------------------
const SEL = (event: string) => `7A | 2026-12-13 | 07:16:00 | PS1 | ${event} | Asserted`;
test('F21 WP-E: an unresolved SEL layout or a value naming two role families grounds nothing', async () => {
  const hex = 'The device reported 0x2C.';
  const slot = 'The slot was 48.';
  const negatives: readonly (readonly [string, string])[] = [
    ['L5: 7A | 07:16:00 | PS1 | Address | 0x2C | Discrete state changed', hex],
    ['L5: Address | 48 | Count', slot],
    ['L5: Count | 0x2C | Address', hex],
    ['L5: 7A | 07:16:00 | Sensor | 48 | note', slot],
    ['L5: 7A | 07:16:00 | PS1 | Event | 48 | note', slot],
    ['L5: 7A | 07:16:00 | Address | 0x2C | note', hex],
    ['L5: 7A | 07:16:00 | Slot | 48 | note', slot],
    [`L5: ${SEL('Address | 0x2C')}`, hex],
  ];
  for (const [text, claim] of negatives) {
    await rejected(rows(text), claim, 'FABRICATED_MEASUREMENT');
    assert.equal(
      admittedQuantities(item(text)).some((q) => q.value === '0x2c' || q.value === '48'),
      false,
      text,
    );
  }
  const d1 = factFor('L5: 7A | 07:16:00 | PS1 | Address | 0x2C | Discrete state changed', '0x2c');
  assert.deepEqual(
    [d1.fieldKind, d1.admission, d1.reason],
    ['ALIGNED', 'QUARANTINED', 'EVENT_FIELD_UNRESOLVED'],
  );
  const d2 = factFor('L5: Address | 48 | Count', '48');
  assert.deepEqual(
    [d2.fieldKind, d2.admission, d2.reason],
    ['CELL', 'QUARANTINED', 'ROLE_FAMILY_AMBIGUOUS'],
  );
  assert.deepEqual(d2.fieldFamilies, ['ID_HEX', 'COUNT']);
});

test('F21 WP-E: positively structured rows keep their capability (plain tables, strict SEL events, thresholds and counts)', async () => {
  await valid(rows('L5: Host | 10:00:00 | Address | 0x2C'), 'The device reported 0x2C.');
  await valid(rows('L5: Host | 10:00:00 | Slot | 48 | note'), 'The slot was 48.');
  await valid(rows('L5: Rail | 07:16:00 | Voltage | 12 V'), 'Measured voltage 12 V.');
  await valid(rows(`L5: ${SEL('Voltage measured 48 V')}`), 'Measured voltage 48 V.');
  await valid(
    rows(`L5: ${SEL('Voltage reading 48 V > threshold 50 V')}`),
    'The threshold was 50 V.',
  );
  await valid(rows(`L5: ${SEL('Correctable errors count 48')}`), 'The error count was 48.');
  // F21-C1-R1 (Owner decision): the unit-decimal exception is gone. A compatible unit proves numeric shape, not field provenance, so a
  // SEL-fronted row with no date grounds nothing. F21-C1-R2 (Owner decision): the named-table exception is withdrawn too; the F15 positive
  // `7A | Fan-1-A | 07:16:00 | Voltage | 48 V` was VALID and is now REJECTED / FABRICATED_MEASUREMENT (see f17-provenance.spec.ts).
  await rejected(
    rows('L5: 7A | 07:16:00 | Voltage | 48 V | note'),
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  await rejected(
    rows('L5: 7A | Fan-1-A | 07:16:00 | Voltage | 48 V'),
    'Measured voltage 48 V.',
    'FABRICATED_MEASUREMENT',
  );
  await valid(rows('L5: Rail | 07:16:00 | Voltage | 12 V'), 'Measured voltage 12 V.');
  assert.equal(classifyRow('7A | Fan-1-A | 07:16:00 | PS1 | note', 0).kind, 'PLAIN');
  assert.equal(factFor(`L5: ${SEL('Voltage measured 48 V')}`, '48').fieldKind, 'EVENT');
});

// ---- documented limitations ---------------------------------------------------------------------------------------------------
test('F21 KNOWN LIMITATIONS: these claims are NOT rejected today; VALID here is not verified factual semantics', async () => {
  const known: readonly (readonly [string, string])[] = [
    ['historical wording on a grounded number', 'Measured voltage 24 V recently.'],
    ['historical wording on a grounded number', 'Measured voltage 24 V in the past.'],
    ['numberless historical assertion', 'The voltage was measured in the previous shift.'],
  ];
  for (const [, claim] of known)
    assert.equal((await outcome(rows('L5: Measured voltage 24 V.'), claim)).status, 'VALID', claim);
  const purpose = 'The voltage reached 24 V in the past.';
  assert.equal(
    (await outcome(rows('L5: Measured voltage 24 V.'), purpose, 'E2', 'recommendation')).status,
    'VALID',
  );
  // out-of-vocabulary retractions are not read
  for (const retraction of [
    'The voltage reading was invalid.',
    'That figure is dubious.',
    'The sensor was faulty.',
  ])
    assert.equal(admitted(`L5: Measured voltage 24 V. ${retraction}`, '24'), true, retraction);
  // a cut that falls beyond the visible excerpt is not detectable (no upstream truncation provenance)
  const hidden = mirrorExcerpt([
    'Measured voltage 24 V.',
    `${'z'.repeat(310)} The reading was invalid.`,
  ]);
  assert.equal(
    (await outcome([section(`L4: Bench.\n${hidden.excerpt}`, 5, 6)], V24)).status,
    'VALID',
  );
});

// ---- capacity ------------------------------------------------------------------------------------------------------------------------
test('F21 capacity: a long item is read in bounded time and each row reads a bounded window', () => {
  const neutral = Array.from(
    { length: 200 },
    (_, i) => `L${i + 5}: The display was reviewed.`,
  ).join('\n');
  const started = performance.now();
  const { facts } = factsOfItem(item(`L4: Measured voltage 24 V.\n${neutral}`));
  assert.ok(performance.now() - started < 2000);
  assert.equal(facts[0]?.integrity.windowRows, FACT_WINDOW_ROWS);
  const dense = Array.from({ length: 200 }, (_, i) => `L${i + 5}: Measured voltage ${i} V.`).join(
    '\n',
  );
  assert.equal(factsOfItem(item(dense)).facts.length, 200);
});
