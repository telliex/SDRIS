import assert from 'node:assert/strict';
import test from 'node:test';
import { scanMeasurements } from '../../domain/measurements';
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

test('F11 signs: bracketed and ordinary negatives never ground the opposite sign', async () => {
  for (const text of [
    'Measured voltage [- 24 V]',
    'Measured voltage [− 24 V]',
    'Measured voltage (- 24 V)',
    'Measured voltage - 24 V',
    'Measured voltage-24 V',
  ]) {
    const negative = unparsedOnly(`L5: ${text}`);
    assert.equal((await claim(negative, text)).status, 'VALID', text);
    assert.equal((await claim(negative, 'Measured voltage -24 V.')).status, 'VALID', text);
    const wrong = await claim(negative, 'Measured voltage +24 V.');
    assert.equal(wrong.status, 'REJECTED', text);
    assert.ok(wrong.codes.includes('FABRICATED_MEASUREMENT'), text);
    const opposite = await claim(unparsedOnly('L5: Measured voltage + 24 V'), text);
    assert.equal(opposite.status, 'REJECTED', text);
    assert.ok(opposite.codes.includes('FABRICATED_MEASUREMENT'), text);
  }
  for (const phrase of ['Voltage range 10 - 24 V', 'Voltage range 10 V - 24 V'])
    assert.ok(!scanMeasurements(phrase).measurements.some((quantity) => quantity.value === '-24'));
  assert.ok(
    !scanMeasurements('Inventory part PSU-24').measurements.some(
      (quantity) => quantity.value === '24',
    ),
  );
});

test('F11 provenance: the source span covers the original sign through the written unit', () => {
  for (const [input, original] of [
    ['Measured voltage - 24 V', '- 24 V'],
    ['Measured voltage [− 24 V]', '− 24 V'],
    ['Reading = - 24 V', '- 24 V'],
    ['ﬂow reading=− ２４ V', '− ２４ V'],
  ]) {
    const quantity = scanMeasurements(input).measurements[0]!;
    assert.equal(quantity.value, '-24', input);
    assert.equal(quantity.sign, '-', input);
    assert.equal(quantity.originalValue, original.slice(0, -2), input);
    assert.equal(input.slice(...quantity.span), original, input);
  }
});

test('F11 source eligibility: inventory labels cannot establish observed readings', async () => {
  for (const source of [
    'Inventory found part VOLTAGE 24V',
    'Inventory found part VOLTAGE-24V',
    'Inventory found part VOLTAGE_24V',
    'Inventory FRU voltage 24 V from catalog',
    'Catalog lists SKU VOLTAGE 24V',
    'Catalog identifies P/N voltage 24 V',
  ]) {
    const snapshot = unparsedOnly(`L5: ${source}`);
    for (const sign of ['+', '-']) {
      const result = await claim(snapshot, `Measured voltage ${sign}24 V.`);
      assert.equal(result.status, 'REJECTED', source);
      assert.ok(result.codes.includes('FABRICATED_MEASUREMENT'), source);
    }
  }
  const candidate = scanMeasurements('Inventory found part VOLTAGE 24V').measurements[0]!;
  assert.equal(candidate.value, '24');
  assert.equal(candidate.sourceEligible, false);
});

test('F11 positive controls: independent measurement wording survives nearby inventory', async () => {
  for (const source of [
    'Hardware monitor measured voltage - 24 V',
    'Inventory found part VOLTAGE 24V; measured voltage - 24 V',
    'Voltage Reading=-24 V | Voltage Threshold=-30 V',
    'Measured voltage + 24 V; Voltage Reading -24 V',
  ]) {
    assert.equal(
      (await claim(unparsedOnly(`L5: ${source}`), 'Measured voltage -24 V.')).status,
      'VALID',
      source,
    );
  }
  const together = unparsedOnly('L5: Inventory found part VOLTAGE 24V; measured voltage - 24 V');
  assert.equal((await claim(together, 'Measured voltage +24 V.')).status, 'REJECTED');
  const separate = unparsedOnly('L5: Inventory found part VOLTAGE 24V');
  separate.logs[0]!.unparsed.push({
    reason: 'NO_RULE',
    lineStart: 6,
    lineEnd: 6,
    excerpt: 'L6: Voltage Reading=-24 V',
  });
  assert.equal((await claim(separate, 'Measured voltage -24 V.', ['E2', 'E3'])).status, 'VALID');
  assert.equal((await claim(separate, 'Measured voltage +24 V.', ['E2', 'E3'])).status, 'REJECTED');
  assert.equal(
    (await claim(unparsedOnly('L5: Threshold=82 degrees C'), '82 degrees C was the threshold.'))
      .status,
    'VALID',
  );
  assert.equal(
    (await claim(unparsedOnly('L5: Threshold=82 degrees C'), '82 degrees C was measured.')).status,
    'REJECTED',
  );
});

test('F11 SEL: wider damaged clocks cannot expose sensor metadata', async () => {
  for (const fields of ['| 07:XXX', '| 07:XX:00Z', '| 07:XX', '07:XXX', '| | 07:XXX']) {
    const row = `L5: | 7A | | 2026-12-13 | ${fields} | PS1 voltage 48 V #0x2C | Discrete state changed`;
    for (const text of ['Measured voltage 48 V.', 'The device reported 0x2C.']) {
      const result = await claim(unparsedOnly(row), text);
      assert.equal(result.status, 'REJECTED', row);
      assert.ok(result.codes.includes('FABRICATED_MEASUREMENT'), row);
    }
  }
  const fullwidth = unparsedOnly(
    'L5: ７Ａ ｜ 2026-12-13 ｜ ｜ ０７：ＸＸＸ ｜ PS1 voltage 48 V #0x2C ｜ Discrete state changed',
  );
  assert.equal((await claim(fullwidth, 'Measured voltage 48 V.')).status, 'REJECTED');
  // AI-01R-F14 (S-1A): an empty clock no longer keeps its event data (the '' case was VALID, now REJECTED).
  for (const clock of ['', '07:16:00']) {
    const row = `L5: 7A | 2026-12-13 | ${clock} | Temperature #0x2C | Reading 90 > Threshold 85 degrees C | Asserted`;
    assert.equal(
      (
        await claim(
          unparsedOnly(row),
          '90 degrees C was measured and 85 degrees C was the threshold.',
        )
      ).status,
      clock === '' ? 'REJECTED' : 'VALID',
    );
    assert.equal((await claim(unparsedOnly(row), '85 degrees C was measured.')).status, 'REJECTED');
  }
  assert.equal(
    (await claim(unparsedOnly('L5: 45 C | Temperature | Stable'), 'Measured temperature 45 C.'))
      .status,
    'VALID',
  );
});
