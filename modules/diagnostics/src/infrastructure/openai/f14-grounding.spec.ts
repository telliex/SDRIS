/**
 * AI-01R-F14 contract tests: numeric meaning, claim acceptance, source eligibility and SEL provenance.
 * Behavioural (end to end through the runner and the validator) plus scan-level ownership accounting. Local fake providers and
 * synthetic fixtures only; generated cases use fixed seeds and bounded counts and no dependency.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { scanMeasurements } from '../../domain/measurements';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;

const snapshotOf = (excerpts: readonly string[]) => {
  const s = dimmEccSnapshot();
  return {
    ...s,
    logs: [
      {
        ...s.logs[0]!,
        findings: [],
        testResults: [],
        unparsed: excerpts.map((excerpt, i) => ({
          reason: 'NO_RULE',
          lineStart: 5 + i,
          lineEnd: 5 + i,
          excerpt,
        })),
      },
    ],
  };
};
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
// A short excerpt alone is "insufficient evidence"; one neutral filler row keeps the claim under test in front of the validator.
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';
const claim = (source: string, text: string) =>
  run(
    snapshotOf([`${FILLER}\n${source}`]),
    validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }),
  );
const rejected = async (source: string, text: string, code: string, message?: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'REJECTED', message ?? `${text} | ${source} -> ${r.status} ${r.issues}`);
  assert.ok(r.codes.includes(code), message ?? `${text} | ${source} -> ${r.issues}`);
};
const valid = async (source: string, text: string, message?: string) => {
  const r = await claim(source, text);
  assert.equal(r.status, 'VALID', message ?? `${text} | ${source} -> ${r.status} ${r.issues}`);
};

const sequence = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// P1-A: unsupported numeric syntax is never read as a shorter, easier quantity
// ---------------------------------------------------------------------------------------------------------------------------------

const UNSUPPORTED_DASHES = ['–', '—', '‒', '―'] as const;

test('F14 sign: an en dash, em dash, figure dash or horizontal bar before a number is unsupported syntax, never an unsigned value', async () => {
  for (const dash of UNSUPPORTED_DASHES)
    for (const source of ['L5: Measured voltage 24 V', 'L5: Measured voltage -24 V']) {
      await rejected(
        source,
        `Measured voltage ${dash}24 V.`,
        'UNSUPPORTED_NUMERIC_SYNTAX',
        `${source} / U+${dash.charCodeAt(0).toString(16)}`,
      );
      await rejected(source, `Measured voltage ${dash}(24 V).`, 'UNSUPPORTED_NUMERIC_SYNTAX');
      await rejected(source, `Measured voltage ${dash} 24 V.`, 'UNSUPPORTED_NUMERIC_SYNTAX');
    }
});

test('F14 sign: an unsupported dash in SOURCE text never grounds the unsigned number', async () => {
  for (const dash of UNSUPPORTED_DASHES) {
    await rejected(
      `L5: Measured voltage ${dash}24 V`,
      'Measured voltage 24 V.',
      'FABRICATED_MEASUREMENT',
    );
    await rejected(
      `L5: Measured voltage ${dash}24 V`,
      'Measured voltage -24 V.',
      'FABRICATED_MEASUREMENT',
    );
  }
});

test('F14 sign: supported signs and ordinary prose punctuation keep working', async () => {
  for (const sign of ['-', '−', '‐', '‑'])
    await valid('L5: Measured voltage -24 V', `Measured voltage ${sign}24 V.`);
  await valid('L5: Measured voltage 24 V', 'Measured voltage +24 V.');
  // A dash used as prose punctuation (no quantity word and unit directly around it) is not a sign.
  await valid('L5: Measured voltage 12 V', 'Result — measured voltage 12 V.');
  await valid('L5: Measured voltage 12 V on the rail', 'Measured voltage 12 V – on the rail.');
});

test('F14 notation: scientific notation is one unsupported expression, never `24` plus a remainder', async () => {
  const cases: [string, string][] = [
    ['L5: Measured voltage 24 V', 'Measured voltage 24e3 V.'],
    ['L5: Measured voltage 2.4 V', 'Measured voltage 2.4E1 V.'],
    ['L5: Measured voltage 24 V', 'Measured voltage 24E+3 V.'],
    ['L5: Measured voltage 24 V', 'Measured voltage 24e-3 V.'],
    ['L5: Measured voltage -24 V', 'Measured voltage -24e3 V.'],
  ];
  for (const [source, text] of cases) await rejected(source, text, 'UNSUPPORTED_NUMERIC_SYNTAX');
  // The same token in SOURCE text grounds nothing.
  await rejected('L5: Measured voltage 24e3 V', 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT');
  await rejected(
    'L5: Measured voltage 24E+3 V',
    'Measured voltage 24 V.',
    'FABRICATED_MEASUREMENT',
  );
});

test('F14 continuation: a sign followed by brackets and a row marker keeps its sign across the row break', async () => {
  const source = 'L5: Measured voltage -(\nL6: 24 V) was measured.';
  await rejected(source, 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT');
  await rejected(source, 'Measured voltage +24 V.', 'FABRICATED_MEASUREMENT');
  // An unsupported dash that ends a row hands its (unknown) sign to the next row as well.
  for (const dash of UNSUPPORTED_DASHES)
    await rejected(
      `L5: Measured voltage ${dash}\nL6: 24 V`,
      'Measured voltage 24 V.',
      'FABRICATED_MEASUREMENT',
    );
  // Legitimate independent rows and citations are preserved.
  await valid('L5: Measured voltage 24 V\nL6: Measured current 3 A', 'Measured current 3 A.');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// P1-B: dispositions decide acceptance
// ---------------------------------------------------------------------------------------------------------------------------------

test('F14 claim: a quantity word glued to a number is unsupported syntax, not a quantity and not an identifier', async () => {
  await rejected(
    'L5: Measured temperature 24 °C',
    'Measured temp24C.',
    'UNSUPPORTED_NUMERIC_SYNTAX',
  );
  await rejected('L5: Measured temp24C seen', 'Measured temp24C.', 'UNSUPPORTED_NUMERIC_SYNTAX');
});

test('F14 claim: an identifier-shaped word glued to a number and a unit cannot hide a measurement', async () => {
  await rejected('L5: Measured voltage 24 V', 'Measured railX24 V.', 'UNSUPPORTED_NUMERIC_SYNTAX');
  await rejected('L5: Measured voltage 24 V', 'Measured railX99 V.', 'UNSUPPORTED_NUMERIC_SYNTAX');
  await rejected('L5: Measured voltage 24 V', 'Measured railX99 V.', 'UNSUPPORTED_NUMERIC_SYNTAX');
  // A real identifier without an adjacent unit is still an identifier.
  await valid('L5: DIMM_A1 reported errors', 'DIMM_A1 reported errors.');
});

test('F14 count: an asserted count needs a cited count whatever its magnitude', async () => {
  for (const n of [2, 7, 12, 150]) {
    await rejected(
      'L5: Measured voltage 24 V',
      `The device logged ${n} errors.`,
      'FABRICATED_MEASUREMENT',
    );
    const r = await claim('L5: Measured voltage 24 V', `The device logged ${n} errors.`);
    assert.notEqual(r.status, 'VALID_WITH_WARNINGS');
  }
  await valid('L5: The device logged 2 errors on DIMM_A1', 'The device logged 2 errors.');
});

test('F14 count: an asserted count is rejected in a summary too, and stays advisory only in a recommendation', async () => {
  const source = snapshotOf([`${FILLER}\nL5: Measured voltage 24 V`]);
  const base = { observations: [{ text: 'Measured voltage 24 V.', evidenceKeys: ['E2'] }] };
  const summary = await run(
    source,
    validOutput({ ...base, summary: 'The device logged 2 errors in total.' }),
  );
  assert.equal(summary.status, 'REJECTED', String(summary.issues));
  const advisory = await run(
    source,
    validOutput({
      ...base,
      missingEvidence: [{ description: 'Check whether 2 errors recur.', reason: 'Not supplied.' }],
    }),
  );
  assert.equal(advisory.status, 'VALID_WITH_WARNINGS', String(advisory.issues));
});

test('F14 ownership: overlapping word owners of one word stay unsupported when any part is', () => {
  const scan = scanMeasurements('Measured a1b2 V.');
  assert.ok(scan.unsupported.length >= 1);
  assert.deepEqual(scan.measurements, []);
});

test('F14 count: a number that is not an observed quantity stays advisory in a recommendation field', async () => {
  const r = await run(
    snapshotOf([`${FILLER}\nL5: Measured voltage 24 V`]),
    validOutput({
      observations: [{ text: 'Measured voltage 24 V.', evidenceKeys: ['E2'] }],
      suggestedChecks: [],
      missingEvidence: [{ description: 'Check whether 3 retries recur.', reason: 'Not supplied.' }],
    }),
  );
  assert.equal(r.status, 'VALID_WITH_WARNINGS', String(r.issues));
  assert.ok(r.issues.includes('UNVERIFIED_NUMBER:WARNING'), String(r.issues));
});

test('F14 observation: an ungrounded unitless number in an observation is an error, never a warning that hides it', async () => {
  const r = await claim('L5: Measured voltage 24 V', 'Slot 3 reported a retry.');
  assert.equal(r.status, 'REJECTED', String(r.issues));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// P1-C: identifier declarations
// ---------------------------------------------------------------------------------------------------------------------------------

test('F14 eligibility: an identifier declared after the quantity, with any of the structural frames, is not a reading', async () => {
  const frames = [
    'Voltage 24 V is listed as the model number.',
    'Voltage 24 V is identified as the part number.',
    'Voltage 24 V was recorded as the part number.',
    'Voltage 24 V is also known as the serial number.',
    'Voltage 24 V, the model number.',
    'Voltage 24 V (part number).',
    'Voltage 24 V [FRU id].',
    'Voltage 24 V is our SKU.',
    'Voltage 24 V is the P/N.',
    'Voltage 24 V is stored in the serial number field.',
  ];
  for (const frame of frames)
    await rejected(`L5: ${frame}`, 'Measured voltage +24 V.', 'FABRICATED_MEASUREMENT', frame);
});

test('F14 eligibility: genuine readings beside identifiers, or in another item, remain grounded', async () => {
  const keep = [
    'Measured voltage 12 V, model PSU.',
    'Measured voltage 12 V, part of the rail.',
    'Measured voltage 12 V on model PSU-A.',
    'Measured hardware voltage 12 V.',
    'Measured component voltage 12 V.',
    'Measured voltage 12 V, model number X-24.',
    // A measurement cue between the quantity and a later identifier noun starts a separate statement.
    'Measured voltage 12 V was read near the part number label.',
  ];
  for (const text of keep) await valid(`L5: ${text}`, 'Measured voltage 12 V.', text);
  const r = await run(
    snapshotOf([
      `${FILLER}\nL5: Voltage 24 V is listed as the model number.`,
      'L6: Measured voltage 24 V.',
    ]),
    validOutput({ observations: [{ text: 'Measured voltage 24 V.', evidenceKeys: ['E3'] }] }),
  );
  assert.equal(r.status, 'VALID', String(r.issues));
});

test('F14 eligibility: an excluded quantity is never promoted by a labelled cell', async () => {
  await rejected(
    'L5: | Voltage | 24 V is listed as the model number |',
    'Measured voltage 24 V.',
    'FABRICATED_MEASUREMENT',
  );
});

// ---------------------------------------------------------------------------------------------------------------------------------
// P1-D: SEL provenance
// ---------------------------------------------------------------------------------------------------------------------------------

const SEL_OK =
  'L5: 7A | 2026-12-13 | 07:16:00 | Temperature #0x2C | Reading 90 > Threshold 85 degrees C | Asserted';

test('F14 SEL: numeric event data in a strict row still grounds a reading and a threshold', async () => {
  await valid(SEL_OK, 'Measured temperature 90 degrees C.');
  await valid(SEL_OK.replace('Asserted', 'Deasserted'), 'Measured temperature 90 degrees C.');
  await valid(SEL_OK.replace(' | Asserted', ''), 'Measured temperature 90 degrees C.');
});

test('F14 SEL: the Direction field never supplies a measurement, however it is worded', async () => {
  for (const direction of [
    'Reading 48 V',
    'Asserted 48 V',
    'Threshold 85 degrees C',
    'Reading 48 V Asserted',
    '48 V',
  ])
    await rejected(
      `L5: 7A | 2026-12-13 | 07:16:00 | PS1 | Voltage event | ${direction}`,
      'Measured voltage 48 V.',
      'FABRICATED_MEASUREMENT',
      direction,
    );
});

test('F14 SEL: every row with an empty clock is quarantined (S-1A)', async () => {
  const rows = [
    '7A | 2026-12-13 | | Temperature #0x2C | Reading 90 > Threshold 85 degrees C | Asserted',
    '7A | 2026-12-13 | | XX-16-00 | PS1 voltage 48 V #0x2C | Discrete state changed',
    '7A | 2026-12-13 |  | PS1 voltage 48 V #0x2C | Discrete state changed',
    '7A | 2026-12-13 | | Temperature #0x2C | Reading 90 > Threshold 85 degrees C',
  ];
  for (const row of rows) {
    await rejected(
      `L5: ${row}`,
      'Measured temperature 90 degrees C.',
      'FABRICATED_MEASUREMENT',
      row,
    );
    await rejected(`L5: ${row}`, 'Measured voltage 48 V.', 'FABRICATED_MEASUREMENT', row);
  }
});

test('F14 SEL: a malformed record id, a damaged or non-colon clock and a shifted field quarantine the row', async () => {
  const rows = [
    '?A | 2026-12-13 | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed | Asserted',
    'ZZ | 2026-12-13 | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed | Asserted',
    '*  | 2026-12-13 | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed | Asserted',
    '7A | 2026-12-13 | XX-16-00 | PS1 voltage 48 V #0x2C | Discrete state changed | Asserted',
    '7A | 2026-12-13 | 07:16:00 | XX-16-00 | PS1 voltage 48 V #0x2C | Discrete state changed',
    '7A | 2026-12-13 | 07h16 | PS1 voltage 48 V #0x2C | Discrete state changed | Asserted',
    '7A | 2026-12-13 | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed | extra | Asserted',
    '7A | 2026-12-13 | 07:16:00 | PS1 voltage 48 V #0x2C | Discrete state changed | Reading 48 V',
    '7A ｜ 2026-12-13 ｜ 07:16:00 ｜ PS1 voltage 48 V #0x2C ｜ Discrete state changed',
  ];
  for (const row of rows)
    await rejected(`L5: ${row}`, 'Measured voltage 48 V.', 'FABRICATED_MEASUREMENT', row);
});

test('F14 SEL: ordinary pipe-delimited readings stay readable, including a date column', async () => {
  const rows = [
    'L5: | Voltage | -24 V | trace |',
    'L5: Voltage: 24 V | status ok',
    'L5: Name | 2026-12-13 | Voltage: 24 V',
  ];
  for (const row of rows)
    await valid(
      row,
      'Measured voltage 24 V.'.replace('24', row.includes('-24') ? '-24' : '24'),
      row,
    );
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Ownership accounting (generated): every digit has exactly one owner and spans never overlap
// ---------------------------------------------------------------------------------------------------------------------------------

const PIECES = [
  'Measured voltage 24 V',
  'voltage -24 V',
  'voltage −24 V',
  'voltage +5 V',
  'voltage –24 V',
  'voltage 24e3 V',
  'rate 2.4E1',
  'value 24E+3',
  'railX24 V',
  'railX99',
  'temp24C',
  'a1b2c3',
  '24abc3',
  '16x8y',
  'DIMM_A1',
  'DIMM_B12',
  'nvme0n1',
  'Gen5 x16',
  '0000:3b:00.0',
  'aa:bb:cc:dd:ee:ff',
  '2026-12-14',
  '24-48 V',
  '10 - 20 V',
  'item 3 of 4',
  'logged 2 errors',
  'PSU-24',
  '0x2C',
  'Reading 90 > Threshold 85 degrees C',
  'part number 24 V',
  'v1.2.3',
  '1,024 MB',
  'L12:',
] as const;
const JOINERS = [' ', ', ', '; ', ' | ', '\n', ' and ', ' (', ') '] as const;

test('F14 ownership: candidate spans never overlap and every ASCII digit is owned exactly once (generated)', () => {
  const next = sequence(14);
  let checked = 0;
  for (let n = 0; n < 600; n += 1) {
    const count = 1 + Math.floor(next() * 5);
    let text = '';
    for (let i = 0; i < count; i += 1)
      text +=
        PIECES[Math.floor(next() * PIECES.length)]! + JOINERS[Math.floor(next() * JOINERS.length)]!;
    const { candidates } = scanMeasurements(text);
    const ordered = [...candidates].sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1]);
    for (let i = 1; i < ordered.length; i += 1)
      assert.ok(
        ordered[i - 1]!.span[1] <= ordered[i]!.span[0],
        `overlap in ${JSON.stringify(text)}: ${JSON.stringify(ordered[i - 1])} / ${JSON.stringify(ordered[i])}`,
      );
    for (let at = 0; at < text.length; at += 1) {
      if (!/[0-9]/.test(text[at]!)) continue;
      const owners = candidates.filter((c) => c.span[0] <= at && at < c.span[1]);
      assert.equal(
        owners.length,
        1,
        `digit ${at} of ${JSON.stringify(text)} has ${owners.length} owners`,
      );
    }
    checked += 1;
  }
  assert.equal(checked, 600);
});

test('F14 ownership: an unsupported whole token yields no shorter supported quantity', () => {
  for (const text of [
    'Measured voltage 24e3 V',
    'Measured voltage 2.4E1 V',
    'Measured voltage –24 V',
    'Measured temp24C',
    'Measured railX24 V',
  ]) {
    const scan = scanMeasurements(text);
    assert.deepEqual(
      scan.measurements.filter((m) => m.eligibility.state === 'ELIGIBLE'),
      [],
      text,
    );
    assert.ok(
      scan.candidates.some((c) => c.disposition === 'UNSUPPORTED'),
      text,
    );
  }
});

test('F14 ownership: supported ranges keep two distinct endpoint quantities with disjoint spans', () => {
  for (const text of [
    'Measured voltage 24-48 V',
    'Measured voltage 24 - 48 V',
    'Voltage 24–48 V',
  ]) {
    const { measurements } = scanMeasurements(text);
    assert.deepEqual(
      measurements.map((m) => m.value.replace(/^[-+]/, '')),
      ['24', '48'],
      text,
    );
    assert.ok(measurements[0]!.span[1] <= measurements[1]!.span[0], text);
  }
});
