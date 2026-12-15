/**
 * AI-01R-F16 contract tests, part 1: positive Reading admission (R1) and the candidate-scoped identifier-context veto.
 * Behavioural (through the runner and the validator) with direct scanner assertions beside them. Local fake providers and
 * synthetic fixtures only; no live inference.
 *
 * Every negative test is paired with a positive control that differs only in the property under test, so a rejection cannot be
 * an unrelated one.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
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
/** Two separately cited source items; the claim cites the item(s) named. */
const claimAcross = (sources: readonly string[], text: string, keys: readonly string[]) =>
  run(
    unparsedSnapshot(sources.map((s) => `${FILLER}\n${s}`)),
    validOutput({ observations: [{ text, evidenceKeys: [...keys] }] }),
  );
const rejected = async (source: string, text: string, code: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'REJECTED', `${text} | ${source} -> ${r.status} ${r.issues}`);
  assert.ok(r.codes.includes(code), `${text} | ${source} -> expected ${code}, got ${r.issues}`);
  return r;
};
const valid = async (source: string, text: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'VALID', `${text} | ${source} -> ${r.status} ${r.issues}`);
};

const V24 = 'Measured voltage 24 V.';

// ===================================================================================================================
// P1-A: free-text Reading promotion and C7 identifier false acceptance
// ===================================================================================================================

test('F16 P1-A: an inventory statement is never a reading, whichever way the identifier is declared next', async () => {
  for (const source of [
    // the three F15 residual forms
    'L5: Voltage 24 V appears in the inventory database. The inventory database lists it as the model number.',
    'L5: Voltage 24 V appears in the inventory database.\nL6: It is the model number.',
    'L5: Voltage 24 V appears in the inventory database. The value serves as the model number.',
    // a colon does not make prose a field
    'L5: Voltage: 24 V appears in the inventory database. The database lists it as the model number.',
    // a cue-admitted reading followed by an open declaration is still a conflict: the veto is not bypassed by a cue
    'L5: Observed voltage 24 V. The inventory database lists it as the model number.',
    'L5: Observed voltage 24 V. It is the model number.',
    'L5: Observed voltage 24 V. The value serves as the model number.',
    'L5: Observed voltage 24 V.\nL6: The model number is the same value.',
    'L5: Observed voltage 24 V.\nL6: It is the model number.',
    // declarations across a row or a sentence boundary, with other phrasings of the open declaration
    'L5: Voltage 24 V.\nL6: This number is the part number.',
  ])
    await rejected(source, V24, 'FABRICATED_MEASUREMENT');
});

test('F16 P1-A: an inventory predicate after a terse or labelled value withholds the reading, with and without a declaration', async () => {
  for (const source of [
    'L5: Voltage 24 V appears in the inventory database.',
    'L5: Voltage: 24 V appears in the inventory database.',
    'L5: Voltage = 24 V appears in the inventory database.',
    'L5: Voltage 24 V was printed on a sticker.',
    'L5: Voltage 24 V appears on the label in the box.',
  ]) {
    const r = await claim(source, V24);
    assert.equal(r.status, 'REJECTED', source);
    assert.ok(
      r.codes.includes('QUANTITY_ROLE_MISMATCH') || r.codes.includes('FABRICATED_MEASUREMENT'),
      `${source} -> ${r.issues}`,
    );
  }
  // The same sentence with a complete clause is a reading (paired control).
  await valid('L5: Voltage 24 V', V24);
});

test('F16 R1: every complete admission shape yields a usable reading (paired positive controls)', async () => {
  for (const [source, text] of [
    // R1-a explicit cue
    ['L5: Measured voltage 24 V', V24],
    ['L5: Observed voltage 24 V', V24],
    ['L5: Voltage reading: 24 V', V24],
    // R1-b complete Label: Value
    ['L5: Voltage: 24 V', V24],
    ['L5: PSU0 Voltage: 12.1 V', 'Measured voltage 12.1 V.'],
    ['L5: Voltage: 24 V.', V24],
    ['L5: Voltage: 24 V, fan 3000 RPM', V24],
    ['L5: Sensor reading: 12.1 V', 'Measured voltage 12.1 V.'],
    // R1-c complete Label = Value
    ['L5: Voltage = 24 V', V24],
    ['L5: CPU0 Vcore = 1.08 V', 'Measured voltage 1.08 V.'],
    ['L5: P0_DTS_Margin: -2 °C', 'The sensor reported -2 °C.'],
    // R1-d aligned pipe, both directions
    ['L5: Voltage | 24 V', V24],
    ['L5: PSU0 Voltage | 12.1 V', 'Measured voltage 12.1 V.'],
    ['L5: -24 V | Voltage | Device trace', 'Measured voltage -24 V.'],
    // R1-e complete terse clause
    ['L5: Voltage 24 V', V24],
    ['L5: kernel: voltage 12 V on rail', 'Measured voltage 12 V.'],
    ['L5: kernel: CPU0 core temperature 85 C', 'Measured temperature 85 C.'],
  ] as const)
    await valid(source, text);
});

test('F16 R1: a label alone, an arbitrary colon in prose or an unbounded label never admits a reading', async () => {
  for (const source of [
    // an arbitrary prose colon and a long label are not a bounded field
    'L5: The inventory database shows the nominal sheet voltage for the whole rack is 24 V',
    'L5: The inventory database, which shows the voltage: 24 V appears here',
    // reference words keep their role
    'L5: Nominal voltage: 24 V',
    'L5: Rated voltage = 24 V',
    'L5: Voltage threshold: 24 V',
  ]) {
    const r = await claim(source, V24);
    assert.equal(r.status, 'REJECTED', source);
  }
});

test('F16 R1: an identifier label stays an identifier whatever the delimiter', async () => {
  for (const source of [
    'L5: Model number: 24 V',
    'L5: Part number = 24 V',
    'L5: Model number | 24 V',
    'L5: Serial number 24 V',
  ]) {
    const r = await claim(source, V24);
    assert.equal(r.status, 'REJECTED', source);
    assert.ok(
      r.codes.includes('FABRICATED_MEASUREMENT') || r.codes.includes('QUANTITY_ROLE_MISMATCH'),
      `${source} -> ${r.issues}`,
    );
  }
});

// ---- WP2: veto scope, citation isolation and the positive controls ----------------------------------------------------

test('F16 WP2: the veto is candidate-scoped and never leaves its own source item', async () => {
  // A reading in a separate cited item stays usable although another item declares the same figure an identifier.
  const r = await claimAcross(
    [
      'L5: Observed voltage 24 V',
      'L5: Voltage 24 V appears in the inventory.\nL6: It is the model number.',
    ],
    V24,
    ['E2'],
  );
  assert.equal(r.status, 'VALID', r.issues.join(','));
  // The vetoed item alone does not support it (paired control).
  const withheld = await claimAcross(
    [
      'L5: Observed voltage 24 V',
      'L5: Voltage 24 V appears in the inventory.\nL6: It is the model number.',
    ],
    V24,
    ['E3'],
  );
  assert.equal(withheld.status, 'REJECTED', withheld.issues.join(','));
});

test('F16 WP2: only the candidate that the open declaration follows is withheld', async () => {
  // Two readings in separate rows: the declaration follows the second one only.
  await valid(
    'L5: Observed voltage 12 V\nL6: Observed temperature 71 C. It is the model number.',
    'Measured voltage 12 V.',
  );
  await rejected(
    'L5: Observed voltage 12 V\nL6: Observed temperature 71 C. It is the model number.',
    'Measured temperature 71 C.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F16 WP2: a declaration that carries its own identifier value does not veto an unrelated reading', async () => {
  for (const source of [
    'L5: Observed voltage 24 V. The model number is PSU-X7.',
    'L5: Observed voltage 24 V. The model number is 7701.',
    'L5: Observed voltage 24 V.\nL6: Model number: ABC-12',
    'L5: Voltage 12 V, measured; model number 24 V.',
    'L5: Observed voltage 24 V on rail P12V_STBY. Part of the rail model PSU-1.',
    // a declaration that refers to nothing is a statement about the identifier, not about the quantity before it
    'L5: Observed voltage 24 V; the serial number is not recorded.',
    'L5: Observed voltage 24 V. The vendor assigned the model number.',
  ])
    await valid(source, source.includes('12 V,') ? 'Measured voltage 12 V.' : V24);
});

test('F16 WP2: the same value presented as both a reading and an identifier in one item is withheld, a different value is not', async () => {
  // Layer 2: same figure, explicit identifier declaration in the same item.
  await rejected('L5: Observed voltage 24 V\nL6: Model number 24 V', V24, 'FABRICATED_MEASUREMENT');
  // Paired control: a different figure in the identifier declaration leaves the reading usable.
  await valid('L5: Observed voltage 24 V\nL6: Model number 25 V', V24);
  // Paired control: the same figure in another item does not conflict.
  const r = await claimAcross(['L5: Observed voltage 24 V', 'L5: Model number 24 V'], V24, ['E2']);
  assert.equal(r.status, 'VALID', r.issues.join(','));
});

test('F16 WP2: the veto cannot be bypassed by admission shape or by value matching', async () => {
  const declaration = '. The inventory database lists it as the model number.';
  for (const head of [
    'L5: Measured voltage 24 V',
    'L5: Voltage: 24 V',
    'L5: Voltage = 24 V',
    'L5: Voltage 24 V',
    'L5: Voltage reading: 24 V',
  ])
    await rejected(`${head}${declaration}`, V24, 'FABRICATED_MEASUREMENT');
  // Pipe cells: the declaration is the next row.
  await rejected('L5: Voltage | 24 V\nL6: It is the model number.', V24, 'FABRICATED_MEASUREMENT');
});

test('F16 WP2: existing genuine-reading, model PSU and part-of-the-rail controls stay accepted', async () => {
  await valid('L5: Measured voltage 24 V on the rail, part of the PSU.', V24);
  await valid('L5: Measured voltage 24 V, model PSU.', V24);
  await valid('L5: Measured voltage 24 V (model PSU-9 rail).', V24);
});

test('F16 R1: a statement or a command with an equals sign or a colon is not a measurement field', async () => {
  for (const source of [
    'L5: Let x = 24 V',
    'L5: if x = 24 V then restart',
    'L5: set voltage = 24 V',
    'L5: Set voltage 24 V',
    'L5: the rail is 24 V',
    'L5: Please set the voltage: 24 V',
  ]) {
    const r = await claim(source, V24);
    assert.equal(r.status, 'REJECTED', source);
  }
  // Paired control: the same value as a complete measurement field.
  await valid('L5: voltage = 24 V', V24);
  // F17 migration (authorised by the Owner): an unregistered label such as `x` is no longer a measurement field, whatever the delimiter.
  // Before F17: `L5: x = 24 V` was VALID (assignment shape alone). After F17: REJECTED with QUANTITY_ROLE_MISMATCH.
  await rejected('L5: x = 24 V', V24, 'QUANTITY_ROLE_MISMATCH');
});

// ---- F-5 (historical positive control, abbreviated key/value logs) ----------------------------------------------------
// The F-5 fixture line `fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s` is a bounded sequence of
// abbreviated `<quantity noun> <value> <unit>` fields. R1 admits each field because its label ends with a quantity noun and its tail
// is either empty or the NEXT labelled measurement of the same line. The paired negatives differ only in structure.

const FIO = 'fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s';

test('F16 F-5: each abbreviated field of the key/value line is a usable reading', async () => {
  await valid(`L1: ${FIO}`, 'The temperature was 71 C.');
  await valid(`L1: ${FIO}`, 'The voltage was 12.1 V.');
  await valid(`L1: ${FIO}`, 'The time was 812.3 s.');
  await valid(`L1: ${FIO}`, 'The temperature was 71 C, the voltage 12.1 V and the time 812.3 s.');
  // The threshold and the reading keep their roles.
  await valid(`L1: ${FIO}`, 'The threshold was 5000 MB and the actual value 4890 MB.');
});

test('F16 F-5: the same fields are not readings when the structure says otherwise (paired negatives)', async () => {
  // A predicate after the value, or a label that is not a quantity noun, is not an abbreviated field.
  for (const [line, text] of [
    ['temp 71 C appears in the inventory volt 12.1 V', 'The temperature was 71 C.'],
    ['rack 71 C bay 12.1 V slot 812.3 s', 'The voltage was 12.1 V.'],
    ['temp 71 C was printed on a sticker', 'The temperature was 71 C.'],
    ['volt 12.1 V is listed in the catalog time 812.3 s', 'The voltage was 12.1 V.'],
  ] as const) {
    const r = await claim(`L1: ${line}`, text);
    assert.equal(r.status, 'REJECTED', `${line} / ${text} -> ${r.status} ${r.issues}`);
  }
  // Paired positive for the first: without the predicate it is a reading.
  await valid('L1: temp 71 C volt 12.1 V', 'The temperature was 71 C.');
  // The veto still applies to an abbreviated field.
  const r = await claim(
    'L1: temp 71 C volt 12.1 V. It is the model number.',
    'The voltage was 12.1 V.',
  );
  assert.equal(r.status, 'REJECTED', r.issues.join(','));
});

// ---- Targeted tests added after the first mutation round (each kills a surviving mutant) ------------------------------------

test('F16 R1: a reference or rating label keeps its role in a pipe cell too, and a slash-ended label is not a field', async () => {
  for (const source of [
    'L5: Nominal voltage | 24 V',
    'L5: Rated voltage | 24 V',
    'L5: 24 V | Rated voltage | Device trace',
    'L5: Voltage limit | 24 V',
  ]) {
    const r = await claim(source, V24);
    assert.equal(r.status, 'REJECTED', source);
  }
  await valid('L5: Voltage | 24 V', V24);
  // A label that ends in a slash (the numerator of a fraction written with its label) or in a digit is not a bounded field name.
  for (const source of ['L5: Vcore/ = 24 V', 'L5: PSU0: 24 V'])
    assert.equal((await claim(source, V24)).status, 'REJECTED', source);
  await valid('L5: Vcore = 24 V', V24);
});

test('F16 R1: a list continuation must start a new field, never a predicate; a place tail never names an inventory or a label', async () => {
  for (const source of [
    'L5: Voltage: 24 V, appears in 12 racks',
    'L5: Voltage: 24 V, listed in inventory 12',
    'L5: Voltage 24 V on the inventory label',
    'L5: Voltage 24 V on the model sticker',
    'L5: Voltage 24 V at the catalog entry',
  ])
    assert.equal((await claim(source, V24)).status, 'REJECTED', source);
  // Paired controls: a new labelled field and a plain place are complete.
  await valid('L5: Voltage: 24 V, fan 3000 RPM', V24);
  await valid('L5: Voltage 24 V on the rail', V24);
  await valid('L5: Voltage 24 V at the PSU', V24);
});

test('F16 WP2: the veto never crosses a source item, in either order', async () => {
  // The identifier declaration is in the FIRST item and the reading in the second: the reading stays usable when it is cited alone.
  const a = await claimAcross(['L5: Model number 24 V', 'L5: Observed voltage 24 V'], V24, ['E3']);
  assert.equal(a.status, 'VALID', a.issues.join(','));
  // An open declaration that opens the NEXT ITEM does not reach the previous item's quantity.
  const b = await claimAcross(['L5: Observed voltage 24 V', 'L5: It is the model number.'], V24, [
    'E2',
  ]);
  assert.equal(b.status, 'VALID', b.issues.join(','));
  // Paired control: inside ONE item the same two statements are a conflict.
  await rejected(
    'L5: Observed voltage 24 V\nL6: It is the model number.',
    V24,
    'FABRICATED_MEASUREMENT',
  );
});
