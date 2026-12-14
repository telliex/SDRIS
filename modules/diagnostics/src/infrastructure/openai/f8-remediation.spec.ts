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

const TEMP = `L5: ${SEL('7A', '2026-01-02', '09:41:00', 'Temperature #0x1B', 'Reading 90 > Threshold 85 degrees C')}`;

test('N5-A: a threshold and matching reference do not establish a reading', async () => {
  const reference = 'L6: Reference 85 degrees C';
  const together = unparsedOnly(`${TEMP}\n${reference}`);
  const separate = unparsedOnly(TEMP);
  separate.logs[0]!.unparsed.push({
    reason: 'NO_RULE',
    lineStart: 6,
    lineEnd: 6,
    excerpt: reference,
  });
  for (const [snapshot, keys] of [
    [together, ['E2']],
    [separate, ['E2', 'E3']],
  ] as const) {
    for (const text of ['The temperature was 85 degrees C.', '85 degrees C was measured.']) {
      const result = await claim(snapshot, text, [...keys]);
      assert.equal(result.status, 'REJECTED', text);
      assert.ok(result.codes.includes('QUANTITY_ROLE_MISMATCH'), JSON.stringify(result));
    }
  }
});

test('N5-A: bare quantities and unlabeled settings do not establish a reading', async () => {
  for (const excerpt of ['85 degrees C', 'Temperature setting 85 degrees C']) {
    const snapshot = unparsedOnly(`${TEMP}\nL6: ${excerpt}`);
    assert.equal((await claim(snapshot, 'The temperature was 85 degrees C.')).status, 'REJECTED');
  }
});

test('N5-A: each quantity keeps its role across clauses and cells', async () => {
  for (const text of [
    '90 degrees C was measured and 85 degrees C was the threshold.',
    '85 degrees C was the threshold and 90 degrees C was measured.',
    '90 degrees C was measured | 85 degrees C was the threshold.',
    '90 degrees C was measured.',
    '85 degrees C was the threshold.',
  ])
    assert.equal((await claim(unparsedOnly(TEMP), text)).status, 'VALID', text);
  assert.equal(
    (
      await claim(
        unparsedOnly(TEMP),
        '85 degrees C was measured and 90 degrees C was the threshold.',
      )
    ).status,
    'REJECTED',
  );
});

test('N5-A: signed values and units keep exact matching', async () => {
  const snapshot = unparsedOnly('L5: Voltage actual -12 V | Voltage threshold -10 V');
  assert.equal((await claim(snapshot, 'The measured voltage was -12 V.')).status, 'VALID');
  for (const text of [
    'The measured voltage was +12 V.',
    'The measured voltage was -12 mV.',
    'The measured voltage was -10 V.',
  ])
    assert.equal((await claim(snapshot, text)).status, 'REJECTED', text);
});

test('N5-B: shifted SEL fields cannot ground sensor or clock measurements', async () => {
  for (const excerpt of [
    'L5: 7A | 2026-01-02 | 09:41:00 | | Fan 25 #0x1B | Discrete state changed | Asserted',
    'L5: 7A | 2026-01-02 | | | 09:41:00 | Fan 25 #0x1B | Discrete state changed | Asserted',
    'L5: 7A | 2026-01-02 | 09:41:00 | | Fan 25 #0x1B | Discrete state changed',
    'L5: 7A | 2026-01-02 | | 09:41:00 | Fan 25 #0x1B | Discrete state changed',
  ]) {
    for (const text of [
      'Measured value 0x1B.',
      'Measured value 09:41:00.',
      'Measured fan value 25.',
    ])
      assert.equal(
        (await claim(unparsedOnly(excerpt), text)).status,
        'REJECTED',
        `${excerpt} :: ${text}`,
      );
  }
});

test('N5-B: aligned SEL event data and genuine non-SEL quantities remain available', async () => {
  for (const text of [
    'Measured value 0x1B.',
    'Measured value 09:41:00.',
    'Measured value 2026.',
    'Measured value 0x7A.',
  ])
    assert.equal((await claim(unparsedOnly(TEMP), text)).status, 'REJECTED', text);
  const event =
    'L5: 7A | 2026-01-02 |  | Fan 25 #0x1B | Training failed after 17 retries | Asserted';
  // AI-01R-F14 (S-1A): the empty-clock row is quarantined (this was VALID).
  assert.equal(
    (await claim(unparsedOnly(event), 'Training reported 17 retries.')).status,
    'REJECTED',
  );
  assert.equal(
    (
      await claim(
        unparsedOnly('L5: 90 C | Memory temperature | upper limit'),
        'The memory temperature was 90 C.',
      )
    ).status,
    'VALID',
  );
});
