/**
 * AI-01R-F13 contract tests (WP1): the grounding architecture invariants, exercised end to end through the runner and the validator.
 * Behavioural only: nothing here imports the new internal modules, so the same file runs against the pre-refactor baseline (RED) and
 * the refactored tree (GREEN). Structural tests of the typed candidates are in f13-structure.spec.ts.
 * Local fake providers and synthetic fixtures only; generated cases use a fixed seed and bounded counts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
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
const claimOn = async (snapshot: unknown, text: string, keys = ['E2']) => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([
      completed(validOutput({ observations: [{ text, evidenceKeys: keys }] })),
    ]),
    model: 'm',
    pricing: PRICING,
  }).run(snapshot as never, declared);
  return {
    status: record.validationStatus,
    codes: (record.validation?.issues ?? []).map((i) => i.code),
  };
};
// A short excerpt alone is "insufficient evidence"; one neutral filler row keeps the claim under test in front of the validator.
const FILLER = 'L4: Bench retest of the power supply, log excerpt follows.';
const result = (source: string, text: string, keys = ['E2']) =>
  claimOn(snapshotOf([`${FILLER}\n${source}`]), text, keys);
const rejectedWith = async (source: string, text: string, code: string) => {
  const r = await result(source, text);
  return r.status === 'REJECTED' && r.codes.includes(code);
};

// Deterministic generator (a linear congruential sequence): no dependency, same cases on every run.
const sequence = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const sample = <T>(items: readonly T[], count: number, seed: number): T[] => {
  const next = sequence(seed);
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [pool[i], pool[j]] = [pool[j] as T, pool[i] as T];
  }
  return pool.slice(0, count);
};

// ---------------------------------------------------------------------------------------------------------------------------------
// I-01 / I-05: a sign and its number are one candidate, in claim text and in evidence, in both directions
// ---------------------------------------------------------------------------------------------------------------------------------

const SIGNS = ['-', '−', '+'] as const;
const GAPS = ['', ' ', '\t', '\n', '\r\n', '\n\n', '\r', ' \n ', '\n\t'] as const;
const BRACKETS: readonly (readonly [string, string])[] = [
  ['', ''],
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['( ', ' )'],
];
const SOURCES = [
  ['Measured voltage -24 V.', -1],
  ['Measured voltage −24 V.', -1],
  ['Measured voltage +24 V.', 1],
  ['Measured voltage 24 V.', 1],
] as const;

test('F13 sign (generated): claim sign, gap, line break and bracket never change the signed value, in either direction', async () => {
  const cases = SIGNS.flatMap((sign) =>
    GAPS.flatMap((gap) =>
      BRACKETS.flatMap(([open, close]) => SOURCES.map((s) => ({ sign, gap, open, close, s }))),
    ),
  );
  assert.equal(cases.length, 3 * 9 * 5 * 4);
  const chosen = sample(cases, 220, 1301);
  // The extremes are always included, whatever the seed picks: every line-break form against every source.
  for (const gap of GAPS)
    for (const s of SOURCES) chosen.push({ sign: '-', gap, open: '(', close: ')', s });
  for (const { sign, gap, open, close, s } of chosen) {
    const claimSign = sign === '+' ? 1 : -1;
    const text = `Measured voltage ${sign}${gap}${open}24 V${close}.`;
    const r = await result(`L5: ${s[0]}`, text);
    const label = `${JSON.stringify(s[0])} <- ${JSON.stringify(text)}`;
    if (claimSign === s[1]) assert.equal(r.status, 'VALID', label);
    else {
      assert.equal(r.status, 'REJECTED', label);
      assert.ok(r.codes.includes('FABRICATED_MEASUREMENT'), label);
    }
  }
});

test('F13 sign: the F12 reproductions (CRLF, repeated LF, a line break inside brackets) cannot flip a negative claim to positive evidence', async () => {
  for (const text of [
    'Measured voltage -\r\n24 V.',
    'Measured voltage -\n\n24 V.',
    'Measured voltage -\r\n\r\n24 V.',
    'Measured voltage (-\r\n24 V).',
    'Measured voltage -(\n24 V).',
    'Measured voltage [-\n\n 24 V].',
  ]) {
    assert.ok(
      await rejectedWith('L5: Measured voltage +24 V.', text, 'FABRICATED_MEASUREMENT'),
      text,
    );
    assert.ok(
      await rejectedWith('L5: Measured voltage 24 V.', text, 'FABRICATED_MEASUREMENT'),
      text,
    );
    assert.equal((await result('L5: Measured voltage -24 V.', text)).status, 'VALID', text);
  }
});

test('F13 sign: evidence whose sign ends one line and whose number starts the next is withheld, never read as unsigned', async () => {
  const snapshot = snapshotOf([`${FILLER}\nL5: Measured voltage -\nL6: 24 V`]);
  for (const text of [
    'Measured voltage +24 V.',
    'Measured voltage 24 V.',
    'Measured voltage -24 V.',
  ])
    assert.equal((await claimOn(snapshot, text)).status, 'REJECTED', text);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// I-02: a numeric claim that fails ordinary extraction is explicit, never silently skipped
// ---------------------------------------------------------------------------------------------------------------------------------

test('F13 disposition: a sign glued to an unlabeled word is rejected as ambiguous, whatever the evidence says', async () => {
  for (const text of [
    'Note+24 V was seen.',
    'Item+24 V was seen.',
    'Rail+5 V was seen.',
    'Note-24 V was seen.',
  ]) {
    for (const source of [
      'L5: Measured voltage 24 V.',
      'L5: Measured voltage +24 V.',
      'L5: Note+24 V',
    ]) {
      const r = await result(source, text);
      assert.equal(r.status, 'REJECTED', `${source} <- ${text}`);
      assert.ok(r.codes.includes('AMBIGUOUS_SIGNED_QUANTITY'), `${source} <- ${text}`);
    }
  }
});

test('F13 disposition: evidence "Note+24 V" supplies neither a signed nor an unsigned reading', async () => {
  for (const text of [
    'The device reported 24 V.',
    'The device reported +24 V.',
    'Measured voltage 24 V.',
  ])
    assert.equal((await result('L5: Note+24 V', text)).status, 'REJECTED', text);
});

test('F13 disposition: a range end is its own quantity and needs its own grounding', async () => {
  assert.ok(
    await rejectedWith(
      'L5: Measured voltage 24 V.',
      'Measured voltage 24-48 V.',
      'FABRICATED_MEASUREMENT',
    ),
  );
  assert.ok(
    await rejectedWith(
      'L5: Measured voltage 24 V.',
      'Measured voltage 5 V - 48 V.',
      'FABRICATED_MEASUREMENT',
    ),
  );
});

test('F13 disposition: documented non-measurement syntax (hardware ids, BDF, generations, lane widths, hyphenated ids) is not asked for', async () => {
  const source =
    'L5: DIMM_A1 on 0000:3b:00.0 negotiated Gen5 x16 behind NVMe0, PSU-24 reported, measured temperature 45 C.';
  const text =
    'DIMM_A1 and NVMe0 on 0000:3b:00.0 (Gen5 x16) and PSU-24 had a measured temperature 45 C.';
  assert.equal((await result(source, text)).status, 'VALID');
  // ...and an identifier cannot stand in for a measured quantity.
  for (const claim of [
    'The device reported 00.0.',
    'The device reported 0000:3.',
    'Measured temperature 5 C.',
  ])
    assert.equal((await result(source, claim)).status, 'REJECTED', claim);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// I-03: sticky source eligibility
// ---------------------------------------------------------------------------------------------------------------------------------

test('F13 eligibility: an identifier declaration after the quantity stays attached across punctuation', async () => {
  for (const source of [
    'Voltage 24 V, the model number.',
    'Voltage 24 V, model number.',
    'Voltage 24 V, our part number in inventory.',
    'Voltage 24 V (part number).',
    'Voltage 24 V, product id.',
    'Voltage 24 V is the model number.',
    'Voltage 24 V, a serial number.',
    'Voltage 24 V, FRU.',
  ])
    assert.ok(
      await rejectedWith(`L5: ${source}`, 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT'),
      source,
    );
});

test('F13 eligibility: an identifier declaration before the quantity stays attached across punctuation', async () => {
  for (const source of [
    'Part number, 24 V.',
    'Model number: 24 V.',
    'Inventory part number - 24 V.',
    'The serial number, 24 V.',
  ])
    assert.ok(
      await rejectedWith(`L5: ${source}`, 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT'),
      source,
    );
});

test('F13 eligibility: a genuine reading beside an identifier, or cited separately, stays eligible', async () => {
  for (const source of [
    'Measured voltage 12 V, model X1.',
    'Measured voltage 12 V, model number X-24.',
    'Voltage 12 V, measured; model number 24 V.',
    'Part PSU-1 present. Measured voltage 12 V.',
  ])
    assert.equal((await result(`L5: ${source}`, 'Measured voltage 12 V.')).status, 'VALID', source);
  // The identifier's number does not become the reading's.
  assert.ok(
    await rejectedWith(
      'L5: Voltage 24 V, the model number. Measured voltage 12 V.',
      'Measured voltage 24 V.',
      'FABRICATED_MEASUREMENT',
    ),
  );
  const snapshot = snapshotOf([
    `${FILLER}\nL5: Voltage 24 V, the model number.`,
    'L9: Measured voltage 12 V.',
  ]);
  assert.equal((await claimOn(snapshot, 'Measured voltage 12 V.', ['E3'])).status, 'VALID');
  assert.equal((await claimOn(snapshot, 'Measured voltage 24 V.', ['E2'])).status, 'REJECTED');
});

test('F13 eligibility: hardware and component readings are genuine readings', async () => {
  for (const source of ['Measured hardware voltage - 24 V', 'Measured component voltage - 24 V']) {
    assert.equal(
      (await result(`L5: ${source}`, 'Measured voltage -24 V.')).status,
      'VALID',
      source,
    );
    assert.ok(
      await rejectedWith(`L5: ${source}`, 'Measured voltage +24 V.', 'FABRICATED_MEASUREMENT'),
      source,
    );
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// I-04: structural SEL boundaries
// ---------------------------------------------------------------------------------------------------------------------------------

const SENSOR = 'PS1 voltage 48 V #0x2C';
const EVENT = 'Discrete state changed';
const METADATA_CLAIMS = [
  'Measured voltage 48 V.',
  'The device reported 0x2C.',
  'The device reported 2026.',
  'The device reported 7A.',
];

test('F13 SEL: a masked or damaged clock in any position quarantines the row (XX::00 and its family)', async () => {
  for (const clock of [
    'XX::00',
    'X::0',
    '::00',
    'XX::',
    'XX:16:00',
    '07:XXX',
    'HH:MM',
    '07:??:00',
    '07:XX',
  ]) {
    for (const row of [
      `7A | 2026-12-13 | ${clock} | ${SENSOR} | ${EVENT}`,
      `7A | 2026-12-13 | ${clock} | ${SENSOR} | ${EVENT} | Asserted`,
      `7A | 2026-12-13 | | ${clock} | ${SENSOR} | ${EVENT}`,
      `7A | 2026-12-13 | | ${clock} | ${SENSOR} | ${EVENT} | Asserted`,
      `7A | 2026-12-13 | ${clock} | | ${SENSOR} | ${EVENT}`,
    ])
      for (const text of METADATA_CLAIMS)
        assert.equal((await result(`L5: ${row}`, text)).status, 'REJECTED', `${row} :: ${text}`);
  }
});

test('F13 SEL: S-1 drops tolerance for leading-empty and shifted rows (quarantined, not scanned generically)', async () => {
  for (const row of [
    `| 7A | 2026-12-13 | 07:16:00 | ${SENSOR} | Voltage measured -24 V | Asserted`,
    `| | 7A | | 2026-12-13 | | 07:16:00 | | ${SENSOR} | Voltage measured -24 V`,
    `7A | | 2026-12-13 | 07:16:00 | ${SENSOR} | Voltage measured -24 V | Asserted`,
    `7A | 2026-12-13 | 07:16:00 | | ${SENSOR} | Voltage measured -24 V | Asserted`,
    `7A | 2026-12-13 | 07:16:00 | ${SENSOR} | Voltage measured -24 V | Asserted | extra`,
  ])
    for (const text of ['Measured voltage -24 V.', ...METADATA_CLAIMS])
      assert.equal((await result(`L5: ${row}`, text)).status, 'REJECTED', `${row} :: ${text}`);
});

test('F13 SEL: strict rows supply their event data and never their metadata; plain pipe readings stay usable', async () => {
  const strict = `L5: 7A | 2026-12-13 | 07:16:00 | ${SENSOR} | Voltage measured -24 V | Asserted`;
  assert.equal((await result(strict, 'Measured voltage -24 V.')).status, 'VALID');
  assert.ok(await rejectedWith(strict, 'Measured voltage +24 V.', 'FABRICATED_MEASUREMENT'));
  for (const text of METADATA_CLAIMS)
    assert.equal((await result(strict, text)).status, 'REJECTED', text);
  // AI-01R-F14 (S-1A): the empty-clock extension is dropped; the row is quarantined (this was VALID).
  const noClock = `L5: 7A | 2026-12-13 | | ${SENSOR} | Voltage measured -24 V | Asserted`;
  assert.equal((await result(noClock, 'Measured voltage -24 V.')).status, 'REJECTED');
  assert.equal(
    (await result('L5: | -24 V | Voltage | Device trace', 'Measured voltage -24 V.')).status,
    'VALID',
  );
  assert.equal(
    (await result('L5: Voltage: 12 V | nominal rail', 'Measured voltage 12 V.')).status,
    'VALID',
  );
});

test('F13 SEL: a hex sensor number is metadata and cannot become a factual claim', async () => {
  const source = `L5: 7A | 2026-12-13 | 07:16:00 | ${SENSOR} | Voltage measured 12 V | Asserted`;
  assert.equal((await result(source, 'Measured voltage 12 V.')).status, 'VALID');
  for (const text of [
    'The device reported 0x2C.',
    'Measured voltage 0x2C.',
    'The device reported 0x2c.',
  ])
    assert.equal((await result(source, text)).status, 'REJECTED', text);
});

test('F13 eligibility: labeled-cell inference cannot promote an ineligible candidate', async () => {
  for (const source of [
    'L5: | Voltage 24 V, model number | trace',
    'L5: | Voltage: 24 V is the part number | trace',
  ])
    assert.ok(
      await rejectedWith(source, 'Measured voltage 24 V.', 'FABRICATED_MEASUREMENT'),
      source,
    );
});

test('F13 eligibility: an UNDETERMINED source number (unclassified syntax) never enters the index', async () => {
  for (const source of ['L5: Measured temp24C was seen.', 'L5: Measured offset .5 V seen.']) {
    const claim = source.includes('temp') ? 'Measured temperature 24 C.' : 'Measured voltage 5 V.';
    assert.equal((await result(source, claim)).status, 'REJECTED', source);
  }
});

test('F13 sign: a number that opens the row after a row ending in a sign is withheld even when its role is a reading', async () => {
  const snapshot = snapshotOf([`${FILLER}\nL5: Measured voltage -\nL6: 24 V measured`]);
  for (const text of [
    'Measured voltage 24 V.',
    'Measured voltage -24 V.',
    'Measured voltage +24 V.',
  ])
    assert.equal((await claimOn(snapshot, text)).status, 'REJECTED', text);
  // Without the dangling sign the same second row is an ordinary reading.
  const plain = snapshotOf([`${FILLER}\nL5: Measured voltage ok\nL6: 24 V measured`]);
  assert.equal((await claimOn(plain, 'Measured voltage 24 V.')).status, 'VALID');
});
