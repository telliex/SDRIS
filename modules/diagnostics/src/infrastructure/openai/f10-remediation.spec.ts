/**
 * AI-01R-F10 regression tests: whitespace-separated unary signs, inventory identifiers versus readings, and a damaged SEL clock.
 * Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;

const unparsedOnly = (excerpt: string) => {
  const s = dimmEccSnapshot();
  return {
    ...s,
    logs: [
      {
        ...s.logs[0]!,
        findings: [],
        testResults: [],
        unparsed: [{ reason: 'NO_RULE', lineStart: 5, lineEnd: 5, excerpt }],
      },
    ],
  };
};
const run = (snapshot: unknown, provider = new FakeProvider([completed(validOutput())])) =>
  createAnalysisRunner({ provider, model: 'm', pricing: PRICING })
    .run(snapshot as never, declared)
    .then((record) => ({ record, provider }));
const claim = async (snapshot: unknown, text: string, keys = ['E2']) => {
  const { record } = await run(
    snapshot,
    new FakeProvider([completed(validOutput({ observations: [{ text, evidenceKeys: keys }] }))]),
  );
  return {
    status: record.validationStatus,
    codes: (record.validation?.issues ?? []).map((i) => i.code),
  };
};
const SEL = (id: string | number, date: string, time: string, sensor: string, event: string) =>
  `${id} | ${date} | ${time} | ${sensor} | ${event} | Asserted`;

// A short excerpt alone is "insufficient evidence"; one neutral filler row keeps the claim under test in front of the validator.
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';
const status = async (source: string, text: string) =>
  (await claim(unparsedOnly(`${FILLER}\nL5: ${source}`), text)).status;

// ---------------------------------------------------------------------------------------------------------------------------------
// N5-A (1): a sign separated from its number by whitespace
// ---------------------------------------------------------------------------------------------------------------------------------

test('F10 N5-A: a whitespace-separated minus keeps the source sign (ASCII and Unicode)', async () => {
  for (const source of [
    'Measured voltage - 24 V.',
    'Measured voltage − 24 V.',
    'Measured voltage -  24 V.',
    'Measured voltage -24 V.',
    'Measured voltage-24 V.',
    'Measured voltage−24 V.',
    'Measured voltage - 24V.',
  ]) {
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'VALID', source);
    assert.equal(await status(source, 'Measured voltage +24 V.'), 'REJECTED', source);
    assert.equal(await status(source, 'Measured voltage 24 V.'), 'REJECTED', source);
  }
});

test('F10 N5-A: a whitespace-separated plus and an unsigned value are positive; claims keep their signs too', async () => {
  for (const source of [
    'Measured voltage + 24 V.',
    'Measured voltage +24 V.',
    'Measured voltage 24 V.',
  ]) {
    assert.equal(await status(source, 'Measured voltage +24 V.'), 'VALID', source);
    assert.equal(await status(source, 'Measured voltage - 24 V.'), 'REJECTED', source);
    assert.equal(await status(source, 'Measured voltage − 24 V.'), 'REJECTED', source);
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'REJECTED', source);
  }
  // A spaced minus in the claim is a negative claim, not a positive one.
  assert.equal(await status('Measured voltage -24 V.', 'Measured voltage - 24 V.'), 'VALID');
});

test('F10 N5-A: a spaced sign with no quantity label is withheld, not read as unsigned; ranges and subtraction are not unary', async () => {
  // No label naming a quantity: the sign is ambiguous, so the number grounds nothing.
  assert.equal(await status('Note - 24 V.', 'Measured voltage 24 V.'), 'REJECTED');
  assert.equal(await status('Note - 24 V.', 'Measured voltage -24 V.'), 'REJECTED');
  // A range or a difference: both numbers keep their own (unsigned) value.
  const range = unparsedOnly(`${FILLER}\nL5: Voltage range 10 - 24 V.`);
  const unsigned = await claim(range, 'The voltage range included 24 V.');
  assert.ok(!unsigned.codes.includes('FABRICATED_MEASUREMENT'), JSON.stringify(unsigned));
  const negative = await claim(range, 'The voltage range included -24 V.');
  assert.ok(negative.codes.includes('FABRICATED_MEASUREMENT'), JSON.stringify(negative));
});

test('F10 N5-A: signed assignments and comparisons keep their signs with spacing', async () => {
  const s = 'Voltage Reading = - 24 V | Voltage Threshold=-30 V';
  assert.equal(await status(s, 'Measured voltage -24 V.'), 'VALID');
  assert.equal(await status(s, 'Measured voltage +24 V.'), 'REJECTED');
  const cmp = `${SEL('7A', '2026-12-13', '07:16:00', 'Temperature #0x2C', 'Reading 90 > Threshold 85 degrees C')}`;
  assert.equal(
    await status(cmp, '90 degrees C was measured and 85 degrees C was the threshold.'),
    'VALID',
  );
  assert.equal(await status(cmp, '85 degrees C was measured.'), 'REJECTED');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// N5-A (2): an inventory identifier is not a reading
// ---------------------------------------------------------------------------------------------------------------------------------

test('F10 N5-A: a quantity-looking token inside an inventory or part identifier is not a reading', async () => {
  for (const source of [
    'Inventory found part VOLTAGE-24V',
    'Inventory found part VOLTAGE-24V.',
    'Part number VOLTAGE-24V installed',
    'FRU VOLTAGE-24V present',
    'Model: VOLTAGE-24V',
    'P/N VOLTAGE-24V',
    'Product label VOLTAGE-24V',
    'Inventory found part VOLTAGE-24 V',
    'Inventory found part VOLTAGE−24V',
  ]) {
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'REJECTED', source);
    assert.equal(await status(source, 'Measured voltage 24 V.'), 'REJECTED', source);
  }
});

test('F10 N5-A: genuine readings in the same shapes are still supported; numeric component names ground nothing', async () => {
  for (const source of [
    'Measured voltage-24 V',
    'Reading -24 V',
    'Reading=-24 V',
    'Voltage Reading=-24 V',
  ]) {
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'VALID', source);
  }
  assert.equal(await status('Reading=-24 V', 'Measured voltage +24 V.'), 'REJECTED');
  assert.equal(await status('Threshold=-24 V', 'Measured voltage -24 V.'), 'REJECTED');
  assert.equal(await status('Threshold=-24 V', 'The voltage threshold was -24 V.'), 'VALID');
  assert.equal(
    await status('Inventory lists component PSU-24 and model X-24V.', 'The device reported 24.'),
    'REJECTED',
  );
  assert.equal(
    await status(
      'Inventory found part VOLTAGE-24V. Measured voltage -24 V.',
      'Measured voltage -24 V.',
    ),
    'VALID',
  );
});

// ---------------------------------------------------------------------------------------------------------------------------------
// N5-B: a damaged clock shifts the SEL fields
// ---------------------------------------------------------------------------------------------------------------------------------

test('F10 N5-B: a damaged or shifted clock cannot turn the sensor label into event data', async () => {
  const sensor = 'PS1 voltage 48 V #0x2C';
  const event = 'Discrete state changed';
  for (const row of [
    `7A | 2026-12-13 | | 07:XX | ${sensor} | ${event}`,
    `7A | 2026-12-13 | 07:XX | ${sensor} | ${event}`,
    `7A | 2026-12-13 | 07:XX:00 | | ${sensor} | ${event}`,
    `7A | 2026-12-13 | | 07:16 | ${sensor} | ${event}`,
    `7A | 2026-12-13 | | 7:16:00 | ${sensor} | ${event}`,
    `| 7A | 2026-12-13 | | 07:XX | ${sensor} | ${event}`,
    `7A | | 2026-12-13 | | 07:?? | ${sensor} | ${event}`,
    `7A | 2026-12-13 | | | 07:XX | ${sensor} | ${event} | Asserted`,
  ]) {
    for (const text of [
      'Measured voltage 48 V.',
      'The device reported 48 V.',
      'The device reported 2026.',
      'The device reported 0x2C.',
    ])
      assert.equal(await status(row, text), 'REJECTED', `${row} :: ${text}`);
  }
});

test('F10 N5-B: aligned rows (valid clock, empty clock, leading empty fields) keep working', async () => {
  const good = (clock: string) =>
    `7A | 2026-12-13 | ${clock} | PS1 voltage 48 V #0x2C | Voltage measured -24 V | Asserted`;
  for (const row of [good('07:16:00'), good(''), `| ${good('')}`, `| | ${good('07:16:00')}`]) {
    // AI-01R-F13 (S-1): a leading-empty row is SEL_SUSPECT, so its event data no longer grounds a reading.
    // AI-01R-F14 (S-1A): so is every row with an EMPTY CLOCK (previously VALID, now REJECTED).
    const quarantined = row.startsWith('|') || row.includes('2026-12-13 |  |');
    assert.equal(
      await status(row, 'Measured voltage -24 V.'),
      quarantined ? 'REJECTED' : 'VALID',
      row,
    );
    assert.equal(await status(row, 'Measured voltage 48 V.'), 'REJECTED', row);
    assert.equal(await status(row, 'The device reported 2026.'), 'REJECTED', row);
    assert.equal(await status(row, 'The device reported 0x2C.'), 'REJECTED', row);
  }
  const cmp =
    '7A | 2026-12-13 | | Temperature #0x2C | Reading 90 > Threshold 85 degrees C | Asserted';
  // AI-01R-F14 (S-1A): an empty-clock row grounds nothing (previously VALID).
  assert.equal(
    await status(cmp, '90 degrees C was measured and 85 degrees C was the threshold.'),
    'REJECTED',
  );
  assert.equal(await status('| 24 V | Voltage | Device trace', 'Measured voltage 24 V.'), 'VALID');
});

test('F10 survivors: unlabelled or unitless spaced signs ground nothing, ranges stay unsigned, hyphen variants and affirmative wording', async () => {
  // The sign is ambiguous, so the value is not in the evidence at all (the specific reason, not any rejection).
  const codes = async (source: string, text: string) =>
    (await claim(unparsedOnly(`${FILLER}\nL5: ${source}`), text)).codes;
  assert.ok(
    (await codes('Note - 24 V.', 'The device reported -24 V.')).includes('FABRICATED_MEASUREMENT'),
  );
  assert.ok(
    (await codes('Note - 24 V.', 'The device reported 24 V.')).includes('FABRICATED_MEASUREMENT'),
  );
  assert.ok(
    (await codes('Reading - 24 items.', 'The device reported -24.')).includes(
      'FABRICATED_MEASUREMENT',
    ),
  );
  // An upper-case label glued to a number with its unit attached is a part name even with no inventory word around it.
  assert.ok(
    (await codes('Rail VOLTAGE-24V seen.', 'The device reported -24 V.')).includes(
      'FABRICATED_MEASUREMENT',
    ),
  );
  // A word that is not a unit between a number and the sign does not make the sign a range operator.
  assert.ok(
    !(await codes('Fan 3 speed - 24 V.', 'The device reported -24 V.')).includes(
      'FABRICATED_MEASUREMENT',
    ),
  );
  assert.ok(
    (await codes('Fan 3 speed - 24 V.', 'The device reported 24 V.')).includes(
      'FABRICATED_MEASUREMENT',
    ),
  );
  // A range of two values with units: the second is an unsigned 24 V, never -24 V.
  const range = unparsedOnly(`${FILLER}\nL5: Rail 10 V - 24 V.`);
  assert.ok(
    !(await claim(range, 'The device reported 24 V.')).codes.includes('FABRICATED_MEASUREMENT'),
  );
  assert.ok(
    (await claim(range, 'The device reported -24 V.')).codes.includes('FABRICATED_MEASUREMENT'),
  );
  // Hyphen and non-breaking hyphen variants are minus signs.
  for (const source of [
    'Measured voltage‐24 V.',
    'Measured voltage‑24 V.',
    'Measured voltage ‐ 24 V.',
  ])
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'VALID', source);
  // An affirmative word in front of a glued part-like token keeps it a reading.
  assert.equal(await status('Measured VOLTAGE-24V.', 'Measured voltage -24 V.'), 'VALID');
  assert.equal(await status('Part VOLTAGE-24V.', 'Measured voltage -24 V.'), 'REJECTED');
});
