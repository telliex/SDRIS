/**
 * AI-01R-F12 regression tests: atomic signed quantities (brackets, line breaks), identifier declarations after the quantity, masked SEL clocks,
 * and hardware/component measurements.
 * Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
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
// A short excerpt alone is "insufficient evidence"; one neutral filler row keeps the claim under test in front of the validator.
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';

const result = (source: string, text: string, keys = ['E2']) =>
  claim(unparsedOnly(`${FILLER}\nL5: ${source}`), text, keys);
const status = async (source: string, text: string) => (await result(source, text)).status;
const fabricated = async (source: string, text: string) => {
  const r = await result(source, text);
  return r.status === 'REJECTED' && r.codes.includes('FABRICATED_MEASUREMENT');
};

// ---------------------------------------------------------------------------------------------------------------------------------
// P1: a unary sign and its number are one candidate
// ---------------------------------------------------------------------------------------------------------------------------------

test('F12 sign: a minus before brackets or a line break keeps its sign in the evidence', async () => {
  for (const source of [
    'Measured voltage -(24 V)',
    'Measured voltage - (24 V)',
    'Measured voltage −(24 V)',
    'Measured voltage -( 24 V )',
    'Measured voltage [- 24 V]',
    'Measured voltage [-(24 V)]',
    'Measured voltage -\n24 V',
    'Measured voltage -\n(24 V)',
    'Measured voltage -  \n  24 V',
  ]) {
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'VALID', JSON.stringify(source));
    assert.ok(await fabricated(source, 'Measured voltage +24 V.'), JSON.stringify(source));
    assert.ok(await fabricated(source, 'Measured voltage 24 V.'), JSON.stringify(source));
  }
});

test('F12 sign: positive evidence cannot support a negative claim written with brackets or a line break', async () => {
  for (const claimText of [
    'Measured voltage -(24 V).',
    'Measured voltage - (24 V).',
    'Measured voltage -\n24 V.',
    'Measured voltage -\n(24 V).',
    'Measured voltage −\n24 V.',
    'Measured voltage [- 24 V].',
  ]) {
    for (const source of [
      'Measured voltage +24 V',
      'Measured voltage 24 V',
      'Measured voltage + 24 V',
    ]) {
      assert.ok(await fabricated(source, claimText), `${source} :: ${JSON.stringify(claimText)}`);
    }
    assert.equal(
      await status('Measured voltage -24 V', claimText),
      'VALID',
      JSON.stringify(claimText),
    );
  }
  assert.equal(await status('Measured voltage +24 V', 'Measured voltage +24 V.'), 'VALID');
});

test('F12 sign: the original source span and value include the actual sign', () => {
  for (const input of [
    'Measured voltage -(24 V)',
    'Measured voltage - (24 V)',
    'Measured voltage -\n24 V',
    'Measured voltage [- 24 V]',
    'Measured voltage −(24 V)',
  ]) {
    const q = scanMeasurements(input).measurements.find((m) => m.value.endsWith('24'));
    assert.ok(q, input);
    assert.equal(q.value, '-24', input);
    assert.equal(q.sign, '-', input);
    assert.equal(q.unit, 'V', input);
    assert.equal(q.role, 'READING', input);
    assert.ok(
      /^[-−]/.test(input.slice(q.span[0], q.span[1])),
      `${input} :: span starts at the sign`,
    );
    assert.ok(input.slice(q.span[0], q.span[1]).includes('24 V'), input);
    assert.equal(
      q.originalValue.replace(/\s/g, '').startsWith('-') || q.originalValue.startsWith('−'),
      true,
      input,
    );
  }
  const plus = scanMeasurements('Measured voltage +(24 V)').measurements.find((m) =>
    m.value.endsWith('24'),
  );
  assert.equal(plus?.sign, '+');
});

test('F12 sign: ranges, differences and part identifiers are not unary measurements', () => {
  for (const [input, values] of [
    ['Rail 5 V - 24 V', ['5', '24']],
    ['Rail 10 -(24 V)', ['10', '24']],
    ['Rail 10 - (24 V)', ['10', '24']],
    ['Rail 10 V -\n24 V', ['10', '24']],
  ] as const)
    assert.deepEqual(
      scanMeasurements(input).measurements.map((m) => m.value),
      values,
      input,
    );
  // A hyphenated part identifier and an unlabelled sign yield no signed measurement.
  for (const input of ['Part PSU-(24 V)', 'Note -(24 V)', 'Inventory found part VOLTAGE-24V'])
    assert.ok(
      !scanMeasurements(input).measurements.some(
        (m) =>
          m.value === '24' &&
          m.sign === null &&
          m.sourceEligible &&
          /^[-]/.test(input.slice(m.span[0], m.span[1])),
      ),
      input,
    );
});

test('F12 sign: assignments and thresholds keep their signs and roles', async () => {
  const s = 'Voltage Reading=-24 V | Voltage Reading = - 24 V | Voltage Threshold=-30 V';
  assert.equal(await status(s, 'Measured voltage -24 V.'), 'VALID');
  assert.ok(await fabricated(s, 'Measured voltage +24 V.'));
  assert.equal(await status('Threshold=-24 V', 'The voltage threshold was -24 V.'), 'VALID');
  assert.equal((await result('Threshold=-24 V', 'Measured voltage -24 V.')).status, 'REJECTED');
  assert.equal(await status('Reading = -(24 V)', 'Measured voltage -24 V.'), 'VALID');
  assert.ok(await fabricated('Reading = -(24 V)', 'Measured voltage +24 V.'));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// P1: an identifier declared AFTER the quantity
// ---------------------------------------------------------------------------------------------------------------------------------

test('F12 identifier: a quantity declared to be an identifier after the number is not a reading', async () => {
  for (const source of [
    'Voltage 24 V is the model number.',
    'Voltage 24 V is the part number in inventory.',
    'Voltage 24 V is the P/N.',
    'Voltage 24 V is the FRU.',
    'Voltage 24 V is the SKU.',
    'Voltage 24 V is the serial number.',
    'Voltage 24 V was the product label.',
    'Voltage 24 V is a component id.',
    'Measured voltage 24 V is the model number.',
    'Voltage +24 V is the model number.',
    'Voltage 24V is the part number in inventory.',
  ]) {
    for (const text of ['Measured voltage +24 V.', 'Measured voltage 24 V.']) {
      const r = await result(source, text);
      assert.equal(r.status, 'REJECTED', `${source} :: ${text}`);
      assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), `${source} :: ${text} :: ${r.codes}`);
    }
  }
});

test('F12 identifier: prefix declarations and every identifier spelling stay rejected', async () => {
  for (const source of [
    'Inventory found part VOLTAGE-24V',
    'Part number VOLTAGE_24V',
    'Model: VOLTAGE 24V',
    'FRU VOLTAGE-24V',
    'SKU VOLTAGE_24V',
    'P/N VOLTAGE-24V',
    'Product label VOLTAGE-24V',
    'VOLTAGE_24V is the part number',
    'VOLTAGE-24V is the model number',
    'VOLTAGE 24V is the SKU',
  ])
    assert.ok(
      (await fabricated(source, 'Measured voltage -24 V.')) ||
        (await fabricated(source, 'Measured voltage 24 V.')),
      source,
    );
});

test('F12 identifier: a genuine reading beside an identifier, or in a separate item, is still supported', async () => {
  const both = 'Voltage 24 V is the model number; measured voltage 12 V.';
  assert.equal(await status(both, 'Measured voltage 12 V.'), 'VALID');
  assert.ok(await fabricated(both, 'Measured voltage 24 V.'));
  const mixed = 'Inventory model 24 V. Measured voltage -24 V.';
  assert.equal(await status(mixed, 'Measured voltage -24 V.'), 'VALID');
  assert.ok(await fabricated(mixed, 'Measured voltage 24 V.'));
  // Two cited items: only the item with the genuine reading supports it.
  const s = dimmEccSnapshot();
  const snapshot = {
    ...s,
    logs: [
      {
        ...s.logs[0]!,
        findings: [],
        testResults: [],
        unparsed: [
          {
            reason: 'NO_RULE',
            lineStart: 5,
            lineEnd: 5,
            excerpt: 'L5: Voltage 24 V is the model number.',
          },
          { reason: 'NO_RULE', lineStart: 6, lineEnd: 6, excerpt: 'L6: Measured voltage 24 V.' },
        ],
      },
    ],
  };
  assert.equal((await claim(snapshot, 'Measured voltage 24 V.', ['E3'])).status, 'VALID');
  assert.equal((await claim(snapshot, 'Measured voltage 24 V.', ['E2'])).status, 'REJECTED');
  // A threshold or a reference alone never establishes an observed reading.
  assert.equal((await result('Threshold=24 V', 'Measured voltage 24 V.')).status, 'REJECTED');
  assert.equal((await result('Reference=24 V', 'Measured voltage 24 V.')).status, 'REJECTED');
});

test('F12 identifier: rejection is a source-eligibility decision, the number is still extracted', () => {
  const q = scanMeasurements('Voltage 24 V is the model number.').measurements.find(
    (m) => m.value === '24',
  );
  assert.ok(q, 'the scanner still sees the number');
  assert.equal(q.sourceEligible, false);
  const genuine = scanMeasurements('Measured voltage 24 V.').measurements.find(
    (m) => m.value === '24',
  );
  assert.equal(genuine?.sourceEligible, true);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// P2: hardware and component are ordinary nouns
// ---------------------------------------------------------------------------------------------------------------------------------

test('F12 hardware: measured hardware or component voltage is a reading', async () => {
  for (const source of [
    'Measured hardware voltage - 24 V.',
    'Measured component voltage - 24 V.',
    'Hardware monitor measured voltage - 24 V.',
    'Measured chassis voltage -24 V.',
    'Component voltage reading - 24 V.',
  ]) {
    assert.equal(await status(source, 'Measured voltage -24 V.'), 'VALID', source);
    assert.ok(await fabricated(source, 'Measured voltage +24 V.'), source);
  }
  // A real identifier declaration still wins, and the claim text may use the same nouns.
  assert.ok(await fabricated('Component number 24 V.', 'Measured voltage 24 V.'));
  assert.equal(
    await status('Measured voltage -24 V.', 'Measured hardware voltage - 24 V.'),
    'VALID',
  );
  assert.equal(
    await status('Measured voltage -24 V.', 'Measured component voltage - 24 V.'),
    'VALID',
  );
});

// ---------------------------------------------------------------------------------------------------------------------------------
// P1: a masked clock in a shifted SEL field
// ---------------------------------------------------------------------------------------------------------------------------------

test('F12 SEL: a masked or damaged clock in the sensor position quarantines the row', async () => {
  const sensor = 'PS1 voltage 48 V #0x2C';
  const event = 'Discrete state changed';
  for (const clock of [
    'XX:16:00',
    '07:XXX',
    '07:XX:00Z',
    'XX:XX:XX',
    '??:16:00',
    'HH:MM:SS',
    'hh:mm',
    'ZZ:16',
    'x:16:00',
    '07:XX',
    '7:16',
    '07:??:00',
    '**:**',
  ]) {
    for (const row of [
      `7A | 2026-12-13 | | ${clock} | ${sensor} | ${event}`,
      `7A | 2026-12-13 | ${clock} | ${sensor} | ${event}`,
      `| 7A | 2026-12-13 | | ${clock} | ${sensor} | ${event}`,
      `7A | | 2026-12-13 | | ${clock} | ${sensor} | ${event}`,
      `7A | 2026-12-13 | | | ${clock} | ${sensor} | ${event} | Asserted`,
    ])
      for (const text of [
        'Measured voltage 48 V.',
        'The device reported 0x2C.',
        'The device reported 2026.',
      ]) {
        const r = await result(row, text);
        assert.equal(r.status, 'REJECTED', `${row} :: ${text}`);
        assert.ok(
          r.codes.includes('FABRICATED_MEASUREMENT') ||
            r.codes.includes('UNSUPPORTED_COMPONENT_IDENTITY'),
          `${row} :: ${text} :: ${r.codes}`,
        );
      }
  }
});

test('F12 SEL: aligned rows, empty clocks and non-SEL pipe rows keep their genuine readings', async () => {
  const good = (clock: string) =>
    `7A | 2026-12-13 | ${clock} | PS1 voltage 48 V #0x2C | Voltage measured -24 V | Asserted`;
  for (const row of [good('07:16:00'), good(''), `| ${good('')}`, `| | ${good('07:16:00')}`]) {
    // AI-01R-F13 (S-1): a leading-empty row is SEL_SUSPECT, so its event data no longer grounds a reading.
    // AI-01R-F14 (S-1A): so is every row with an EMPTY CLOCK (previously VALID, now REJECTED).
    assert.equal(
      await status(row, 'Measured voltage -24 V.'),
      row.startsWith('|') || row.includes('2026-12-13 |  |') ? 'REJECTED' : 'VALID',
      row,
    );
    assert.ok(await fabricated(row, 'Measured voltage 48 V.'), row);
    assert.ok(await fabricated(row, 'The device reported 2026.'), row);
  }
  const cmp =
    '7A | 2026-12-13 | | Temperature #0x2C | Reading 90 > Threshold 85 degrees C | Asserted';
  // AI-01R-F14 (S-1A): empty-clock rows ground nothing (both assertions were VALID, now REJECTED).
  assert.equal(
    await status(cmp, '90 degrees C was measured and 85 degrees C was the threshold.'),
    'REJECTED',
  );
  assert.equal(await status('| 24 V | Voltage | Device trace', 'Measured voltage 24 V.'), 'VALID');
  // A sensor label that merely contains a colon later in the text is not a clock (here with a real clock).
  assert.equal(
    await status(
      '7A | 2026-12-13 | 07:16:00 | Temperature sensor: PS1 | Reading -24 V | Asserted',
      'Measured voltage -24 V.',
    ),
    'VALID',
  );
});

test('F12 sign: an ambiguous signed number in CLAIM text is rejected, never skipped; in evidence it is never read as unsigned', async () => {
  for (const text of [
    'Note - 24 V was seen.',
    'The reading was --24 V.',
    'Measured voltage:\n-\n24 V.',
    'Part -(24 V) was installed.',
    'Measured voltage -24 V and +(12 V).',
  ]) {
    const r = await result('Measured voltage -24 V.', text);
    assert.equal(r.status, 'REJECTED', JSON.stringify(text));
    assert.ok(
      r.codes.includes('AMBIGUOUS_SIGNED_QUANTITY'),
      `${JSON.stringify(text)} :: ${r.codes}`,
    );
  }
  // Hyphenated identifiers in a claim and well-formed signed claims are unaffected.
  assert.equal(
    await status('Inventory lists component PSU-24.', 'The inventory lists component PSU-24.'),
    'VALID',
  );
  assert.equal(await status('Measured voltage -24 V.', 'Measured voltage - 24 V.'), 'VALID');
  // Evidence side: an ambiguous signed number is not rescanned as an unsigned positive value.
  for (const source of ['Note -(24 V)', 'Note - 24 V', 'Measured voltage --24 V', 'Part -(24 V)']) {
    assert.ok(await fabricated(source, 'The device reported 24 V.'), source);
    assert.ok(await fabricated(source, 'The device reported -24 V.'), source);
  }
  const scan = scanMeasurements('Note -(24 V)');
  assert.equal(scan.measurements.length, 0);
  assert.equal(scan.ambiguous.length, 1);
});

test('F12 survivors: only a real declaration after the quantity counts, cue order inside a clause, wider clock placeholders', async () => {
  // A preposition before an identifier noun is not a declaration: these stay genuine readings.
  for (const source of [
    'Measured voltage 24 V on the part under test.',
    'Measured voltage 24 V in the model range.',
    'Measured voltage 24 V at the serial console.',
  ])
    assert.equal(await status(source, 'Measured voltage 24 V.'), 'VALID', source);
  // A bare inventory declaration after the quantity is an identifier context.
  assert.ok(await fabricated('Voltage 24 V is inventory.', 'Measured voltage 24 V.'));
  // Within one clause the last cue governs: a measurement cue after an inventory cue starts a measurement.
  assert.equal(
    await status('Inventory check measured voltage 24 V.', 'Measured voltage 24 V.'),
    'VALID',
  );
  assert.ok(await fabricated('Measured by inventory voltage 24 V.', 'Measured voltage 24 V.'));
  // Placeholders of three and four letters before the colon are clock-shaped too.
  for (const clock of ['XXX:16:00', 'HHHH:MM:SS', 'xxxx:16'])
    assert.ok(
      await fabricated(
        `7A | 2026-12-13 | | ${clock} | PS1 voltage 48 V #0x2C | Discrete state changed`,
        'Measured voltage 48 V.',
      ),
      clock,
    );
});
