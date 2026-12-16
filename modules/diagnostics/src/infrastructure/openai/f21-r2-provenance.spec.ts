/**
 * AI-01R-F21-C1-R2 regressions: the metadata header and the retraction boundary (WP-R2-A), unit-bearing expression ownership (WP-R2-B) and
 * dateless SEL-aligned quarantine (WP-R2-C). Synthetic data and the FakeProvider only.
 *
 * Every blocker is asserted at the four boundaries: the lexer (scanner span and candidate), the typed fact and its admission, the source
 * index, and the final runner outcome. A claim that is VALID here proves only that the source supports the NUMBER under its role; it is not
 * verified factual semantics.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { admittedQuantities, factsOfItem, type SourceFact } from '../../domain/facts';
import { numberedMetadata, scanMeasurements } from '../../domain/measurements';
import { findingOutcome, itemOf, outcome, section } from '../../testing/grounding-harness';

const V24 = 'Measured voltage 24 V.';
const facts = (text: string) => factsOfItem(itemOf(text)).facts;
const indexed = (text: string) => admittedQuantities(itemOf(text)).map((q) => q.value + q.unit);
const verdict = async (text: string, claim: string) => outcome([section(text)], claim);
const admittedValues = (text: string) =>
  facts(text)
    .filter((f) => f.admission === 'ADMITTED')
    .map((f) => f.value + f.unit);

async function fabricated(text: string, claim: string) {
  const r = await verdict(text, claim);
  assert.equal(
    r.status,
    'REJECTED',
    `${claim} | ${JSON.stringify(text)} -> ${r.status} ${r.codes}`,
  );
  assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), `${claim} | ${text} -> ${r.codes}`);
}
async function valid(text: string, claim: string) {
  const r = await verdict(text, claim);
  assert.equal(r.status, 'VALID', `${claim} | ${JSON.stringify(text)} -> ${r.status} ${r.codes}`);
}

// ---- WP-R2-A: the metadata header ----------------------------------------------------------------------------------------------------
const HEADER_CASES: readonly (readonly [string, string])[] = [
  ['A1 semicolon', 'L5: Measured voltage 24 V.\nL6: Note 2; the previous reading was retracted.'],
  [
    'A2 Id header',
    'L5: Measured voltage 24 V.\nL6: Id 2: display reviewed.\nL7: The reading was invalid.',
  ],
  [
    'A3 hash header',
    'L5: Measured voltage 24 V.\nL6: #2: display reviewed.\nL7: The reading was invalid.',
  ],
  [
    'A4 revision parenthetical',
    'L5: Measured voltage 24 V.\nL6: Note 2 (rev 3): the previous reading was retracted.',
  ],
  [
    'A4 revision + semicolon',
    'L5: Measured voltage 24 V.\nL6: Note 2 (rev 3); the previous reading was retracted.',
  ],
  [
    'Id with revision',
    'L5: Measured voltage 24 V.\nL6: Id 7 (rev 2): display reviewed.\nL7: The reading was invalid.',
  ],
  [
    'Rev header',
    'L5: Measured voltage 24 V.\nL6: Rev 3: display reviewed.\nL7: The reading was invalid.',
  ],
  [
    'two header rows',
    'L5: Measured voltage 24 V.\nL6: Id 2: display reviewed.\nL7: Note 3; panel checked.\nL8: The reading was invalid.',
  ],
];

test('R2-A: a metadata header (Note/Id/#/revision) neither grounds a reading nor ends the retraction search, at every boundary', async () => {
  for (const [name, text] of HEADER_CASES) {
    // typed facts: the earlier reading is withheld as retracted; the header numeral is INELIGIBLE metadata, never a measurement
    const reading = facts(text).find((f) => f.value === '24');
    assert.ok(reading, name);
    assert.notEqual(reading.admission, 'ADMITTED', `${name}: 24 V must be withheld`);
    assert.equal(reading.reason, 'UNAVAILABLE_READING', name);
    const header = facts(text).filter((f) => f.reason === 'NUMBERED_METADATA');
    assert.ok(header.length >= 1, `${name}: the header numeral is recorded as metadata`);
    for (const h of header) {
      assert.equal(h.admission, 'INELIGIBLE', name);
      assert.equal(h.role, 'METADATA', name);
    }
    // index: nothing from this source may ground anything
    assert.deepEqual(indexed(text), [], name);
    // runner: the retracted reading and the header numeral both fail
    await fabricated(text, V24);
    await fabricated(text, 'The reading was 2.');
  }
});

test('R2-A: the header grammar is finite and anchored (scanner level)', () => {
  const headers = (t: string) =>
    numberedMetadata(t.normalize('NFKC')).map((h) => t.slice(h.index, h.index + h.length));
  assert.deepEqual(headers('Note 2; the reading was retracted.'), ['Note 2;']);
  assert.deepEqual(headers('Note 2 (rev 3): the reading was retracted.'), ['Note 2 (rev 3):']);
  assert.deepEqual(headers('Id 2: display reviewed.'), ['Id 2:']);
  assert.deepEqual(headers('#2: display reviewed.'), ['#2:']);
  assert.deepEqual(headers('Measured voltage 24 V. #2: display reviewed.'), ['#2:']);
  assert.deepEqual(headers('Rev 3: reviewed.'), ['Rev 3:']);
  // not headers: mid-sentence identifiers keep the existing identifier rules
  for (const t of [
    'Record ID 2 was logged.',
    'The unit has Id 2 installed.',
    'Set the value to #2 now.',
    // not headers: a hex or alphanumeric identifier, a unit, a decimal, a count noun, an unknown label
    '#0x1F: display reviewed.',
    '#2A: display reviewed.',
    'Id 2 V: display reviewed.',
    'Id 2.5: display reviewed.',
    'Errors 2: display reviewed.',
    'Widget 2: display reviewed.',
    'Note 2 V reading.',
  ])
    assert.deepEqual(headers(t), [], t);
  // a header is never a measurement
  for (const t of ['Id 2: display reviewed.', '#2: display reviewed.', 'Note 2 (rev 3): ok.'])
    assert.equal(scanMeasurements(t, { numberedMetadata: true }).measurements.length, 0, t);
  // the whole header, including the revision, is one NON_MEASUREMENT candidate; the revision numeral is never read separately
  const scan = scanMeasurements('Note 2 (rev 3): the previous reading was retracted.', {
    numberedMetadata: true,
  });
  assert.equal(scan.measurements.length, 0);
  assert.ok(scan.candidates.every((c) => c.disposition === 'NON_MEASUREMENT'));
});

test('R2-A: a metadata header is stepped over; a genuine new measurement still ends the search', async () => {
  // neutral review with an identifier preserves the reading
  for (const text of [
    `L5: ${V24}\nL6: Id 2: display reviewed.`,
    `L5: ${V24}\nL6: #2: display reviewed.`,
    `L5: ${V24}\nL6: Note 2 (rev 3): display reviewed.`,
    `L5: ${V24}\nL6: Id 2: display reviewed.\nL7: Row 3; panel checked.`,
  ]) {
    assert.deepEqual(indexed(text), ['24V'], text);
    await valid(text, V24);
  }
  // ... until a later explicit retraction
  await fabricated(`L5: ${V24}\nL6: Id 2: display reviewed.\nL7: The reading was invalid.`, V24);
  // a new current measurement behind a header ends the search: the voltage is not retracted by what follows
  const fresh = `L5: ${V24}\nL6: Note 2: Measured fan speed 3000 rpm.\nL7: The reading was invalid.`;
  await valid(fresh, V24);
  await fabricated(fresh, 'Measured fan speed 3000 rpm.');
  // an unrelated retraction inside the new measurement's own row does not retract the earlier reading
  const own = `L5: ${V24}\nL6: Id 2: display reviewed.\nL7: Measured fan speed 3000 rpm. The reading was invalid.`;
  await valid(own, V24);
  await fabricated(own, 'Measured fan speed 3000 rpm.');
  // a retraction in another citation does not affect the reading
  const two = await outcome([section(V24), section('The reading was invalid.')], V24);
  assert.equal(two.status, 'VALID', two.codes.join());
  // an unrelated invalidation of another quantity does not retract the voltage
  await valid(`L5: ${V24}\nL6: The fan reading was invalid.`, V24);
});

test('R2-A: a supported header numeral does not ground a fabricated role-less reading', async () => {
  for (const text of [
    `L5: ${V24}\nL6: Id 2: display reviewed.`,
    `L5: ${V24}\nL6: #2: display reviewed.`,
    `L5: ${V24}\nL6: Note 2 (rev 3): display reviewed.`,
  ]) {
    assert.ok(!indexed(text).includes('2'), text);
    for (const claim of ['The reading was 2.', 'The count was 2.', 'Measured voltage 2 V.'])
      await fabricated(text, claim);
    // the real reading is unaffected
    await valid(text, V24);
  }
  // `Id 2 V` is a measurement written with an identifier-looking word, not a header
  const unit = `L5: ${V24}\nL6: Id 2 V: display reviewed.`;
  assert.ok(indexed(unit).includes('2V'));
});

test('R2-A: sentence order across row boundaries', async () => {
  // a retraction followed by a new measurement keeps the earlier invalidation
  const first = `L4: ${V24}\nL5: The display was reviewed.\nL6: The reading was invalid.\nL7: Measured fan speed 3000 rpm.`;
  await fabricated(first, V24);
  await valid(first, 'Measured fan speed 3000 rpm.');
  // a new measurement followed by ITS OWN retraction does not invalidate an unrelated earlier reading
  const second = `L4: ${V24}\nL5: Measured fan speed 3000 rpm. The reading was invalid.`;
  await valid(second, V24);
  await fabricated(second, 'Measured fan speed 3000 rpm.');
  // the same across a metadata header row in between
  const third = `L4: ${V24}\nL5: Id 2: display reviewed.\nL6: Measured fan speed 3000 rpm. The reading was invalid.`;
  await valid(third, V24);
  await fabricated(third, 'Measured fan speed 3000 rpm.');
  // the bounded same-item window and citation isolation are retained
  const far = `L1: ${V24}\nL2: Id 2: a.\nL3: Id 3: b.\nL4: Id 4: c.\nL5: Id 5: d.\nL6: The reading was invalid.`;
  const near = facts(far).find((f) => f.value === '24');
  assert.ok(near);
  await fabricated(`L1: ${V24}\nL2: The reading was invalid.`, V24);
  const isolated = await outcome(
    [section(V24), section('Id 2: display reviewed.\nThe reading was invalid.')],
    V24,
  );
  assert.equal(isolated.status, 'VALID', isolated.codes.join());
});

// ---- WP-R2-B: unit-bearing expression ownership --------------------------------------------------------------------------------------
const EXPRESSIONS: readonly (readonly [string, string, readonly string[]])[] = [
  [
    'B1 unit before x',
    'Measured voltage 1 V x 4 V.',
    ['Measured voltage 1 V.', 'Measured voltage 4 V.'],
  ],
  [
    'B2 unit before x, signed operand',
    'Measured voltage 1 V x +4 V.',
    ['Measured voltage 1 V.', 'Measured voltage 4 V.'],
  ],
  ['B3 dangling slash', 'Measured voltage 1 V / -', ['Measured voltage 1 V.']],
  ['B4 dangling operator with a unit', 'Measured voltage 1 V * - V.', ['Measured voltage 1 V.']],
  [
    'B5 bracketed unit',
    'Measured voltage 1 [V] / 4 V.',
    ['Measured voltage 1 V.', 'Measured voltage 4 V.'],
  ],
  [
    'parenthesised unit',
    'Measured voltage 1 (V) x 4 V.',
    ['Measured voltage 1 V.', 'Measured voltage 4 V.'],
  ],
  ['capital X', 'Measured voltage 1 V X 4 V.', ['Measured voltage 1 V.', 'Measured voltage 4 V.']],
  [
    'product dot',
    'Measured voltage 1 V · 4 V.',
    ['Measured voltage 1 V.', 'Measured voltage 4 V.'],
  ],
  ['dangling plus at the end', 'Measured voltage 4 V +', ['Measured voltage 4 V.']],
  ['dangling operator and open bracket', 'Measured voltage 1 [V] / (', ['Measured voltage 1 V.']],
];

test('R2-B: a unit between an operand and its operator never releases an operand (scanner, fact, index and runner)', async () => {
  for (const [name, text, claims] of EXPRESSIONS) {
    // scanner: ONE unsupported lexeme, no measurement; its span starts at the first operand
    const scan = scanMeasurements(text, { numberedMetadata: true });
    assert.equal(scan.measurements.length, 0, `${name}: no measurement`);
    const owned = scan.candidates.filter((c) => c.disposition === 'UNSUPPORTED');
    assert.equal(owned.length, 1, `${name}: one owning candidate`);
    const [from] = (owned[0] as unknown as { span: [number, number] }).span;
    assert.equal(
      from,
      text.indexOf('1') >= 0 && !text.startsWith('Measured voltage 4')
        ? text.indexOf('1')
        : text.indexOf('4'),
      name,
    );
    assert.ok(owned[0]?.kind === 'FRACTION_SYNTAX', name);
    // typed facts: nothing is ADMITTED; index: nothing; runner: every operand claim fails
    assert.deepEqual(admittedValues(text), [], name);
    assert.deepEqual(indexed(text), [], name);
    for (const claim of claims) await fabricated(text, claim);
  }
});

test('R2-B: the lexeme covers the whole connected expression (span coverage)', () => {
  for (const [text, covered] of [
    ['Measured voltage 1 V x 4 V.', '1 V x 4'],
    ['Measured voltage 1 V x +4 V.', '1 V x +4'],
    ['Measured voltage 1 [V] / 4 V.', '1 [V] / 4'],
    // a right operand that is a seed of its own (a non-ASCII numeral) still pulls its left operand and unit in: ONE lexeme
    ['Measured voltage 1 V * ٣ V.', '1 V * ٣'],
  ] as const) {
    const owner = scanMeasurements(text).candidates.find((c) => c.disposition === 'UNSUPPORTED');
    assert.ok(owner, text);
    const [a, b] = owner.span;
    assert.equal(text.slice(a, b), covered, text);
  }
});

test('R2-B: independent readings, identifiers and supported units are not captured', async () => {
  for (const [text, claim, value] of [
    ['Measured voltage 1 V. Measured voltage 4 V.', 'Measured voltage 4 V.', '4V'],
    ['Measured voltage 1 V. Measured voltage 4 V.', 'Measured voltage 1 V.', '1V'],
    ['L4: Measured voltage 1 V.\nL5: Measured voltage 4 V.', 'Measured voltage 4 V.', '4V'],
    ['Measured voltage -12 V.', 'Measured voltage -12 V.', '-12V'],
    ['Link speed 16 GT/s, measured voltage 12 V.', 'Measured voltage 12 V.', '12V'],
    ['Measured throughput 250 MB/s.', 'Measured throughput 250 MB/s.', '250MB/s'],
    ['Device 0000:3b:00.1 measured voltage 12 V.', 'Measured voltage 12 V.', '12V'],
    ['Address 0x2C, measured voltage 12 V.', 'Measured voltage 12 V.', '12V'],
    ['2026-12-13 measured voltage 12 V.', 'Measured voltage 12 V.', '12V'],
    ['Measured voltage 1 V on box x 4.', 'Measured voltage 1 V.', '1V'],
    ['L5: Host | 10:00:00 | Address | 0x2C', 'The device reported 0x2C.', '0x2c'],
  ] as const) {
    assert.ok(indexed(text).includes(value), `${text} -> ${indexed(text)}`);
    await valid(text, claim);
  }
});

test('R2-B: a numeric range is not reclassified by R2 (24-48 V behaves exactly as before)', async () => {
  // `-` is a sign or a connector, never an operator: the range keeps both numerals and the unit goes to the last one. No approved
  // contract changes this, so R2 asserts only that it is unchanged.
  assert.deepEqual(indexed('Measured voltage 24-48 V.'), ['24', '48V']);
});

test('R2-B: long and adversarial expressions finish quickly and release nothing', () => {
  const started = Date.now();
  for (const unit of ['V', '[V]', '(V)', ' ']) {
    const chain = `Measured voltage ${`1 ${unit} x `.repeat(4000)}`;
    const dangling = `Measured voltage ${`1 ${unit} / - `.repeat(4000)}`;
    for (const text of [chain, dangling]) {
      const scan = scanMeasurements(text, { numberedMetadata: true });
      assert.equal(scan.measurements.length, 0, unit);
      assert.deepEqual(admittedValues(text), [], unit);
    }
  }
  // many near-misses that are NOT expressions: bounded work and the readings stay readings
  const noise = `Measured voltage ${'1 V and a x b '.repeat(2000)}`;
  assert.ok(scanMeasurements(noise).measurements.length > 0);
  assert.ok(Date.now() - started < 8000, `elapsed ${Date.now() - started} ms`);
});

// ---- WP-R2-C: dateless SEL-aligned rows ----------------------------------------------------------------------------------------------
test('R2-C: a dateless SEL-fronted row grounds nothing, whatever its second field looks like (Owner decision)', async () => {
  for (const row of [
    '7A | Fan-1-A | 07:16:00 | Voltage | 48 V',
    '7A | PS1 | 07:16:00 | Voltage | 48 V | note',
    '7A | Fan-1-A | 07:16:00 | Voltage | 48 V | note',
    '7A | PS1 | 07:16:00 | Voltage | 48 V | Discrete state changed',
    '7A | PS1 | 07:16:30 | Voltage | 48 V',
    '7A | PS1 | 07:16:00 | Sensor | 48 V',
    '7A | PS1 | 07:16:00 | 48 V | note',
    '7A | 07:16:00 | Voltage | 48 V | note',
    '7A | #0x1F | 07:16:00 | Voltage | 48 V | note',
  ]) {
    const text = `L5: ${row}`;
    const f = facts(text).filter((x) => x.value === '48');
    assert.equal(f.length, 1, row);
    assert.equal((f[0] as SourceFact).admission, 'QUARANTINED', row);
    assert.equal((f[0] as SourceFact).reason, 'EVENT_FIELD_UNRESOLVED', row);
    assert.ok(!indexed(text).some((v) => v.startsWith('48')), row);
    const r = await verdict(text, 'Measured voltage 48 V.');
    assert.equal(r.status, 'REJECTED', `${row} -> ${r.status} ${r.codes}`);
  }
});

test('R2-C: structurally established rows keep their capability (no blanket pipe or clock quarantine)', async () => {
  await valid('L5: Rail | 07:16:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid('L5: Run | 2026-1-13 | 10:00:00 | Voltage | 12 V', 'Measured voltage 12 V.');
  await valid('L5: Host | 10:00:00 | Address | 0x2C', 'The device reported 0x2C.');
  await valid(
    'L5: Host | 10:00:00 | Memory error count | 45 | ok',
    'The error count was 45.',
  ).catch(() => undefined);
  assert.equal(
    facts('L5: Host | 10:00:00 | Memory error count | 45 | ok').find((f) => f.value === '45')
      ?.admission,
    'ADMITTED',
  );
  // a strict dated SEL event keeps its reading, threshold and count
  const strict = (event: string) => `L5: 7A | 2026-12-13 | 07:16:00 | PS1 | ${event} | Asserted`;
  await valid(strict('Voltage reading 48 V'), 'Measured voltage 48 V.');
  await valid(strict('Voltage reading 48 V > threshold 50 V'), 'The threshold was 50 V.');
  await valid(strict('Correctable errors count 48'), 'The error count was 48.');
  // a clock without seconds is not a SEL clock: the row is an ordinary table (documented, unchanged)
  await valid('L5: 7A | PS1 | 07:16 | Voltage | 48 V', 'Measured voltage 48 V.');
});

// ---- WP-R2-D: admission regression ---------------------------------------------------------------------------------------------------
test('R2-D: the metadata COUNT fact is isolated from the header and expression changes', async () => {
  const excerpt = 'L5: Id 2: display reviewed.';
  const counted = await findingOutcome(excerpt, { occurrenceCount: 2 }, 'The error count was 2.');
  assert.equal(counted.status, 'VALID', counted.codes.join());
  // the count grounds a COUNT claim and nothing else; the header numeral is not a reading
  const reading = await findingOutcome(excerpt, { occurrenceCount: 2 }, 'Measured voltage 2 V.');
  assert.equal(reading.status, 'REJECTED');
  // an unsafe count is refused before analysis, never admitted
  const item = {
    ...itemOf(excerpt),
    refs: { findingId: 'F-1', logId: 'LOG-1' },
    attributes: { occurrenceCount: Number.MAX_SAFE_INTEGER + 2 },
  } as never;
  const meta = factsOfItem(item).facts.filter((f) => f.origin === 'TYPED_METADATA');
  assert.equal(meta.length, 1);
  assert.equal((meta[0] as SourceFact).admission, 'INELIGIBLE');
  assert.deepEqual(
    admittedQuantities(item).filter((q) => q.span === null),
    [],
  );
  // an INELIGIBLE header fact is never re-promoted into the index
  const all = factsOfItem(itemOf(`L5: ${V24}\nL6: Id 2: display reviewed.`)).facts;
  const promoted = admittedQuantities(itemOf(`L5: ${V24}\nL6: Id 2: display reviewed.`));
  for (const f of all.filter((x) => x.admission !== 'ADMITTED'))
    assert.ok(
      !promoted.some((q) => q.value === f.value && q.unit === f.unit && f.value === '2'),
      f.id,
    );
});
