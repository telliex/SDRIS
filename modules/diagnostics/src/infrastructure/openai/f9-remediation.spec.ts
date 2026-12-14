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

test('N5-A: signed values keep their sign with or without a space after the label', async () => {
  for (const source of [
    'Measured voltage-24 V.',
    'Measured voltage−24 V.',
    'Measured voltage -24 V.',
  ]) {
    const snapshot = unparsedOnly(`L5: ${source}`);
    assert.equal((await claim(snapshot, 'Measured voltage -24 V.')).status, 'VALID', source);
    assert.equal((await claim(snapshot, 'Measured voltage +24 V.')).status, 'REJECTED', source);
  }
  for (const source of ['Measured voltage +24 V.', 'Measured voltage 24 V.']) {
    const snapshot = unparsedOnly(`L5: ${source}`);
    assert.equal((await claim(snapshot, 'Measured voltage +24 V.')).status, 'VALID', source);
    assert.equal((await claim(snapshot, 'Measured voltage -24 V.')).status, 'REJECTED', source);
  }
});

test('N5-A: hyphenated identifiers do not supply signed or unsigned readings', async () => {
  const snapshot = unparsedOnly('L5: Inventory lists component PSU-24 and model X-24V.');
  for (const text of [
    'The device reported 24.',
    'Measured voltage -24 V.',
    'Measured voltage +24 V.',
  ])
    assert.equal((await claim(snapshot, text)).status, 'REJECTED', text);
  assert.equal((await claim(snapshot, 'The inventory lists component PSU-24.')).status, 'VALID');
});

test('N5-B: shifted SEL identity fields cannot promote sensor labels or other metadata', async () => {
  const sensor = 'PS1 voltage 48 V #0x2C';
  const event = 'Discrete state changed';
  for (const row of [
    `7A | 2026-12-13 | 07:16:00 | ${sensor} | ${event} | Asserted`,
    `| 7A | 2026-12-13 | 07:16:00 | ${sensor} | ${event} | Asserted`,
    `7A | | 2026-12-13 | 07:16:00 | ${sensor} | ${event} | Asserted`,
    `7A | 2026-12-13 | | 07:16:00 | ${sensor} | ${event} | Asserted`,
    `7A | 2026-12-13 | 07:16:00 | | ${sensor} | ${event} | Asserted`,
    `| | 7A | | 2026-12-13 | | 07:16:00 | | ${sensor} | ${event}`,
  ]) {
    for (const text of [
      'Measured voltage 48 V.',
      'The device reported 2026.',
      'The device reported 07:16:00.',
      'The device reported 0x2C.',
    ])
      assert.equal(
        (await claim(unparsedOnly(`L5: ${row}`), text)).status,
        'REJECTED',
        `${row} :: ${text}`,
      );
  }
});

test('N5-B: aligned event data and non-SEL pipe measurements remain usable', async () => {
  const event = unparsedOnly(
    `L5: ${SEL('2C', '2026-12-13', '', 'PS1 voltage 48 V #0x2C', 'Voltage measured -24 V')}`,
  );
  // AI-01R-F14 (S-1A): the empty-clock row is quarantined (this was VALID).
  assert.equal((await claim(event, 'Measured voltage -24 V.')).status, 'REJECTED');
  assert.equal((await claim(event, 'The device reported 0x2C.')).status, 'REJECTED');
  const shifted = unparsedOnly(
    'L5: | 2C | | 2026-12-13 | 07:16:00 | PS1 voltage 48 V #0x2C | Voltage measured -24 V | Asserted',
  );
  // AI-01R-F13 (S-1): a leading-empty row is SEL_SUSPECT, so even its event reading is withheld (it used to ground -24 V).
  assert.equal((await claim(shifted, 'Measured voltage -24 V.')).status, 'REJECTED');
  assert.equal((await claim(shifted, 'Measured voltage 48 V.')).status, 'REJECTED');
  const nonSel = unparsedOnly('L5: | -24 V | Voltage | Device trace');
  assert.equal((await claim(nonSel, 'Measured voltage -24 V.')).status, 'VALID');
});

test('N5-A: assignment preserves threshold, reference and signed reading roles', async () => {
  const snapshot = unparsedOnly(
    'L5: Threshold=82 degrees C | Reading=90 degrees C | Reference=82 degrees C',
  );
  for (const text of [
    '82 degrees C was the threshold.',
    '82 degrees C was the reference.',
    '90 degrees C was measured.',
    '90 degrees C was measured and 82 degrees C was the threshold.',
    '82 degrees C was the threshold and 90 degrees C was measured.',
  ])
    assert.equal((await claim(snapshot, text)).status, 'VALID', text);
  assert.equal((await claim(snapshot, '82 degrees C was measured.')).status, 'REJECTED');
  const signed = unparsedOnly('L5: Voltage Reading=-24 V | Voltage Threshold=-30 V');
  assert.equal((await claim(signed, 'Measured voltage -24 V.')).status, 'VALID');
  assert.equal((await claim(signed, 'Measured voltage +24 V.')).status, 'REJECTED');
  const comparison = unparsedOnly(
    `L5: ${SEL('7A', '2026-12-13', '07:16:00', 'Temperature #0x2C', 'Reading 90 > Threshold 85 degrees C')}`,
  );
  assert.equal(
    (await claim(comparison, '90 degrees C was measured and 85 degrees C was the threshold.'))
      .status,
    'VALID',
  );
  assert.equal((await claim(comparison, '85 degrees C was measured.')).status, 'REJECTED');
});
