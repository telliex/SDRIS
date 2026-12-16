/**
 * AI-01R-F6 regression tests: N1 (all-letter fragmented tokens), N5 (SEL structure and legitimate numeric evidence), N11 (public pricing
 * constructor reads once) and P3 (cyclic undeclared snapshot extension). Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { CostLedger } from '../../domain/cost';
import { fingerprintSnapshot } from '../../domain/input-manifest';
import { screenSensitiveContent } from '../../domain/screening';
import {
  SnapshotValidationError,
  validateEvidenceSnapshot,
} from '../../domain/snapshot-validation';
import * as publicApi from '../../public/index';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, nvmeSatSnapshot, validOutput } from '../../testing/fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;

const withExcerpt = (excerpt: string, over: Record<string, unknown> = {}) => {
  const s = dimmEccSnapshot();
  const first = s.logs[0]!;
  return {
    ...s,
    logs: [
      {
        ...first,
        findings: [{ ...first.findings[0]!, excerpt, ...over }, ...first.findings.slice(1)],
      },
      ...s.logs.slice(1),
    ],
  };
};
/** One log whose only item is an UNPARSED_SECTION (no `origin` attribute exists on such an item). */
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
const encodeTimes = (text: string, n: number) => {
  let out = text;
  for (let i = 0; i < n; i += 1) out = encodeURIComponent(out);
  return out;
};

// =====================================================================================================================
// N1: whitespace-fragmented tokens of a supported family, letters only or mixed
// =====================================================================================================================

const CONTIGUOUS = [
  'sk-ABCDEFGHIJKLMNOPQRSTUV',
  'sk-abcdefghijklmnopqrstuv',
  'AIzaSyABCDEFGHIJKLMNOPQRSTUV',
];
const FRAGMENTED = [
  'sk-ABCDEFGH IJKLMNOPQRST',
  'sk-\nABCDEFGHIJKL MNOPQRSTUV',
  'sk-ABCDEFGH\nIJKLMNOP\nQRSTUVWX',
  'sk-AbCdEfG hIjKlMnOpQrS',
  'sk-abcdefghijkl mnopqrstuvwx',
  'sk- ABCDEFGHIJKLMNOPQRST',
  'sk-\tABCDEFGH\tIJKLMNOPQRST',
  'sk-\nabcdefghijklmnopqrstuv',
  'AIzaSyABCDEFG HIJKLMNOP QRSTUV',
  'AIza\nSyABCDEFGHIJKLMNOPQRSTUV',
];

test('N1: contiguous and whitespace-fragmented supported tokens are both blocked, letters only or mixed case', async () => {
  for (const form of [...CONTIGUOUS, ...FRAGMENTED]) {
    const { record, provider } = await run(withExcerpt(`dmesg: key ${form}`));
    assert.equal(record.status, 'BLOCKED', JSON.stringify(form));
    assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED', JSON.stringify(form));
    assert.equal(provider.calls.length, 0, `${JSON.stringify(form)}: nothing dispatched`);
    assert.equal(record.input.manifest, null);
    assert.equal(record.input.manifestFingerprint, null);
    assert.equal(record.evidenceSnapshotFingerprint, null);
    assert.ok(
      !/ABCDEFGH|abcdefgh|AbCdEf|IJKLMNOP|SyABCD/.test(JSON.stringify(record)),
      `${JSON.stringify(form)}: content in record`,
    );
    const screened = publicApi.createScreenedManifest(withExcerpt(`dmesg: key ${form}`));
    assert.equal(screened.ok, false, JSON.stringify(form));
    assert.ok(
      !/ABCDEFGH|abcdefgh|AbCdEf|IJKLMNOP|SyABCD/.test(JSON.stringify(screened)),
      'content in a public projection',
    );
  }
});

test('N1: the same boundary holds for the serialised request and for encoded fragments, and unresolved encodings fail closed', async () => {
  const fragment = 'key sk-ABCDEFGH IJKLMNOPQRST';
  assert.equal(screenSensitiveContent([fragment]).blocked, true);
  assert.equal(screenSensitiveContent([JSON.stringify({ input: fragment })]).blocked, true);
  for (const layers of [1, 2, 3, 5]) {
    const { record, provider } = await run(withExcerpt(`x ${encodeTimes(fragment, layers)}`));
    assert.equal(record.status, 'BLOCKED', `${layers} layers`);
    assert.equal(provider.calls.length, 0, `${layers} layers`);
  }
  const deep = screenSensitiveContent([encodeTimes('benign text', 14)]);
  assert.equal(deep.blocked, true);
  assert.ok(deep.hits.some((h) => h.category === 'UNRESOLVED_ENCODING'));
});

test('N1: ordinary synthetic prose and short labels that resemble a prefix are not treated as credentials (positive controls)', async () => {
  for (const line of [
    'The sk-\nstyle prefix is documented in the manual',
    'part sk-hynix model number replaced during the swap',
    'serial sk-12 was replaced during the swap',
    'disk-\nbased storage array reported a retry',
    'risk-\nassessment complete for the rack',
    'task-\nrunner finished all queued jobs',
    'sk- replaced during swapping hardware today',
    'AIza is not followed by any token text here',
    'label sk-ABCD is short and stable',
    'label sk-ABCD7 is short and stable too',
    'EDAC MC0: 1 CE memory read error on DIMM_A1 (channel:0 slot:0)',
  ]) {
    const { record, provider } = await run(withExcerpt(line));
    assert.notEqual(record.status, 'BLOCKED', JSON.stringify(line));
    assert.equal(provider.calls.length, 1, JSON.stringify(line));
  }
});

// =====================================================================================================================
// N5: SEL structure is recognised from the row, and legitimate numeric evidence is kept
// =====================================================================================================================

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
const SEL = (
  id: number | string,
  date: string,
  sensor: string,
  event: string,
  direction = 'Asserted',
) => `${id} | ${date} | 10:00:00 | ${sensor} | ${event} | ${direction}`;

test('N5-A: SEL dates, record ids, row ordinals and sensor numbers cannot ground a measurement, even in an UNPARSED_SECTION', async () => {
  for (const [excerpt, text] of [
    [
      `L5: ${SEL(12, '2026-01-02', 'Memory #0x01', 'Correctable ECC logging limit', 'Deasserted')}`,
      'Measured memory value 2026.',
    ],
    [
      `L5: ${SEL(12, '01/02/2026', 'Memory #0x01', 'Correctable ECC logging limit')}`,
      'Measured memory value 2026.',
    ],
    [
      `L5: ${SEL(12, '2026/01/02', 'Memory #0x01', 'Correctable ECC logging limit')}`,
      'Measured memory value 2026.',
    ],
    [
      `L5: ${SEL(5001, '2026-01-02', 'Memory #0x01', 'Correctable ECC logging limit')}`,
      'Measured memory value 5001.',
    ],
    [
      `L5: ${SEL(12, '2026-01-02', 'Memory #0x7B', 'Correctable ECC logging limit')}`,
      'Measured memory value 7.',
    ],
  ] as const) {
    assert.equal(
      (await claim(unparsedOnly(excerpt), text)).status === 'VALID',
      false,
      `unparsed: ${text}`,
    );
    assert.equal(
      (await claim(withExcerpt(excerpt, { origin: 'SEL', occurrenceCount: 40 }), text)).status ===
        'VALID',
      false,
      `finding: ${text}`,
    );
    assert.equal(
      (await claim(withExcerpt(excerpt, { origin: 'DMESG', occurrenceCount: 40 }), text)).status ===
        'VALID',
      false,
      `SEL row in a finding of another origin: ${text}`,
    );
  }
  // The values of 10 or more are errors, not just warnings.
  const row = `L5: ${SEL(5001, '2026-01-02', 'Memory #0x01', 'Correctable ECC logging limit')}`;
  assert.equal((await claim(unparsedOnly(row), 'Measured memory value 2026.')).status, 'REJECTED');
  assert.equal((await claim(unparsedOnly(row), 'Measured memory value 5001.')).status, 'REJECTED');
});

test('N5-A: row ordinals on every row of a multi-row excerpt still cannot ground a measurement', async () => {
  const excerpt = [
    'L777: ' + SEL(5001, '2026-01-02', 'Memory #0x01', 'ECC limit'),
    'L778: ' + SEL(5002, '2026-01-02', 'Memory #0x01', 'ECC limit'),
  ].join('\n');
  for (const n of [5001, 5002, 2026])
    assert.equal(
      (await claim(unparsedOnly(excerpt), `Measured memory value ${n}.`)).status,
      'REJECTED',
      String(n),
    );
});

test('N5-B: a legitimate SEL reading is available for grounding; its threshold is not an observed reading', async () => {
  const temp = `L9: ${SEL(88, '05/01/2024', 'Temperature #0x30', 'Upper Critical going high - Reading 90 > Threshold 85 degrees C')}`;
  for (const wrap of [
    (e: string) => unparsedOnly(e),
    (e: string) => withExcerpt(e, { origin: 'SEL', occurrenceCount: 40 }),
  ]) {
    assert.equal(
      (await claim(wrap(temp), 'The temperature reading was 90 degrees C.')).status,
      'VALID',
    );
    const asReading = await claim(wrap(temp), 'The temperature reading was 85 degrees C.');
    assert.equal(asReading.status, 'REJECTED');
    assert.ok(asReading.codes.includes('QUANTITY_ROLE_MISMATCH'));
    assert.equal(
      (await claim(wrap(temp), 'The temperature threshold was 85 degrees C.')).status,
      'VALID',
    );
  }
});

test('N5-B: numeric event data in a SEL row is preserved, including text that contains a #0x value', async () => {
  const event = `L9: ${SEL(88, '05/01/2024', 'Memory #0x01', 'Training failed on channel #0x3 after 17 retries')}`;
  assert.equal(
    (await claim(unparsedOnly(event), 'Memory training reported 17 retries.')).status,
    'VALID',
  );
  assert.equal(
    (await claim(unparsedOnly(event), 'Memory training reported 18 retries.')).status,
    'REJECTED',
  );
});

test('N5-B: a non-SEL pipe-delimited line keeps its legitimate leading numeric reading', async () => {
  const counts = withExcerpt('L8: 45 | Memory read errors | corrected', { origin: 'DMESG' });
  // AI-01R-F15 migration (Engineering Owner decision D3): this was `The memory count was 45.`, a COUNT claim that the UNKNOWN-role leading
  // cell used to support. The cell is still retained as evidence (the claim is now role-less); a COUNT claim is rejected by role.
  const r = await claim(counts, 'Memory item 45 was listed.');
  assert.ok(!r.codes.includes('FABRICATED_MEASUREMENT'), JSON.stringify(r));
  assert.notEqual(r.status, 'REJECTED');
  const asCount = await claim(counts, 'The memory count was 45.');
  assert.equal(asCount.status, 'REJECTED');
  assert.ok(asCount.codes.includes('QUANTITY_ROLE_MISMATCH'), JSON.stringify(asCount));
  const temp = withExcerpt('L3: 12 | Memory temperature | 45 C', { origin: 'DMESG' });
  assert.equal((await claim(temp, 'The memory temperature was 45 C.')).status, 'VALID');
  // A leading cell that IS the reading is grounded as written; a number that appears nowhere is still fabricated.
  const lead = withExcerpt('L4: 90 C | Memory temperature | upper limit', { origin: 'DMESG' });
  assert.equal((await claim(lead, 'The memory temperature was 90 C.')).status, 'VALID');
  assert.equal((await claim(lead, 'The memory temperature was 91 C.')).status, 'REJECTED');
});

test('N5-B: a six-field pipe row that is NOT a SEL row keeps every cell, and a SEL id or date must really have the SEL shape', async () => {
  // Same field count as a SEL row, but the first cells are not an id and a date: nothing may be dropped.
  const notSel = withExcerpt('L3: 12 | Memory temperature | 45 C | note | extra | more', {
    origin: 'DMESG',
  });
  assert.equal((await claim(notSel, 'The memory temperature was 45 C.')).status, 'VALID');
  // A valid-looking id and time but no date: not a SEL row, so the reading in the second cell is evidence.
  const noDate = unparsedOnly('L3: 12 | Memory error count 45 | 10:00:00 | Sensor | ok | Asserted');
  const nd = await claim(noDate, 'The memory count was 45.');
  // AI-01R-F18 migration (Engineering Owner approved, WP-E): this row has a hexadecimal id, a clock and an `Asserted` direction but its
  // Date column holds free text, so its fields cannot be aligned with a SEL row. An embedded count may not be told apart from SEL
  // metadata and no longer grounds. Before F18: not FABRICATED (the count grounded). After F18: REJECTED, FABRICATED_MEASUREMENT.
  assert.equal(nd.status, 'REJECTED', JSON.stringify(nd));
  assert.ok(nd.codes.includes('FABRICATED_MEASUREMENT'), JSON.stringify(nd));
  // Preserved: a clearly non-SEL source keeps the embedded count, and a value alone in its own cell still grounds (role-less only).
  const hostRow = withExcerpt('L3: Host | 10:00:00 | Memory error count 45 | ok', {
    origin: 'DMESG',
  });
  assert.equal((await claim(hostRow, 'The memory count was 45.')).status, 'VALID');
  // F21-C1 migration (Engineering Owner conditionally approved: strict quarantine of SEL-fronted rows whose field roles are unresolved).
  // Fixture `12 | 10:00:00 | Memory error count | 45 | ok`: a SEL-shaped front without a date. Before: the value alone in its cell grounded
  // (not FABRICATED). After: FABRICATED_MEASUREMENT. A plain table with the same cells keeps the capability.
  const alone = unparsedOnly('L3: 12 | 10:00:00 | Memory error count | 45 | ok');
  assert.ok(
    (await claim(alone, 'Memory item 45 was listed.')).codes.includes('FABRICATED_MEASUREMENT'),
  );
  const plainAlone = unparsedOnly('L3: Host | 10:00:00 | Memory error count | 45 | ok');
  assert.ok(
    !(await claim(plainAlone, 'Memory item 45 was listed.')).codes.includes(
      'FABRICATED_MEASUREMENT',
    ),
  );
  const notAnId = unparsedOnly('L3: Memory 45 | 05/01/2024 | 10:00:00 | Sensor | ok | Asserted');
  const r = await claim(notAnId, 'Measured memory value 45.');
  assert.ok(!r.codes.includes('FABRICATED_MEASUREMENT'), JSON.stringify(r));
});

test('N5-B: the event field of a SEL row is kept whole: a number next to a #0x value in the event stays grounded', async () => {
  const event = `L9: ${SEL(88, '05/01/2024', 'Memory #0x01', 'Retry marker #0x3 seen after 17 retries')}`;
  assert.equal((await claim(unparsedOnly(event), 'Memory reported 17 retries.')).status, 'VALID');
  assert.equal(
    (await claim(unparsedOnly(event), 'Memory reported 18 retries.')).status,
    'REJECTED',
  );
});

test('N5: the golden evidence cases still ground their real measurements, and sign, unit and identity stay exact', async () => {
  const s = withExcerpt('kernel: EDAC read 4890 MB on DIMM_A1; voltage 12 V');
  assert.equal((await claim(s, 'The device read 4890 MB on DIMM_A1.')).status, 'VALID');
  assert.equal((await claim(s, 'Voltage was -12 V on DIMM_A1.')).status, 'REJECTED');
  assert.equal((await claim(s, 'Latency was 4890 on DIMM_A1.')).status, 'REJECTED');
  const { record } = await run(nvmeSatSnapshot());
  assert.notEqual(record.status, 'BLOCKED');
});

// =====================================================================================================================
// N11: the public pricing constructor reads each property exactly once
// =====================================================================================================================

test('N11: a pricing getter is read once, and the stored price is exactly the validated price', () => {
  const reads = { input: 0, output: 0, label: 0 };
  const pricing: Record<string, unknown> = {};
  Object.defineProperty(pricing, 'inputUsdPerMTok', {
    enumerable: true,
    get: () => (reads.input++ === 0 ? 2 : 1000),
  });
  Object.defineProperty(pricing, 'outputUsdPerMTok', {
    enumerable: true,
    get: () => (reads.output++ === 0 ? 10 : 1000),
  });
  Object.defineProperty(pricing, 'label', {
    enumerable: true,
    get: () => (reads.label++ === 0 ? 'label-a' : 'label-b'),
  });
  const ledger = new publicApi.CostLedger(pricing as never, 1_000, 100, 100);
  assert.deepEqual(reads, { input: 1, output: 1, label: 1 });
  ledger.recordResponse({
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    reasoningTokens: null,
    totalTokens: null,
  });
  const cost = ledger.cost();
  assert.equal(cost.knownUsd, 12, 'the validated prices 2 and 10 were used, not the later 1000');
  assert.equal(cost.pricingLabel, 'label-a');
  // A Proxy is read the same way: once per property.
  let proxyReads = 0;
  const proxy = new Proxy(
    { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'p' },
    { get: (t, k) => (proxyReads++, Reflect.get(t, k)) },
  );
  new CostLedger(proxy, 1, 100, 100);
  assert.equal(proxyReads, 3);
});

test('N11: invalid, non-finite and unsupported pricing fails before any cost admission', () => {
  const ok = { ...PRICING };
  const bad: [string, unknown][] = [
    ['NaN input', { ...ok, inputUsdPerMTok: Number.NaN }],
    ['Infinity output', { ...ok, outputUsdPerMTok: Number.POSITIVE_INFINITY }],
    ['negative', { ...ok, inputUsdPerMTok: -1 }],
    ['above the range', { ...ok, inputUsdPerMTok: 1_001 }],
    ['string price', { ...ok, inputUsdPerMTok: '2' }],
    ['missing price', { outputUsdPerMTok: 10, label: 'p' }],
    ['null pricing', null],
    ['undefined pricing', undefined],
    ['empty label', { ...ok, label: '  ' }],
    ['long label', { ...ok, label: 'x'.repeat(65) }],
    ['non-string label', { ...ok, label: 7 }],
    ['credential label', { ...ok, label: 'AKIAABCDEFGHIJKLMNOP' }],
  ];
  for (const [name, pricing] of bad)
    assert.throws(() => new CostLedger(pricing as never, 1, 100, 100), RangeError, name);
});

test('N11: a valid configuration costs what it should, and a cost above the budget is refused', () => {
  const ledger = new CostLedger(PRICING, 0.01, 1_000, 500);
  ledger.recordResponse({
    inputTokens: 1_000,
    outputTokens: 400,
    reasoningTokens: null,
    totalTokens: null,
  });
  assert.equal(ledger.cost().knownUsd, 0.006);
  assert.equal(
    ledger.canAffordAnotherAttempt(),
    false,
    'known 0.006 plus one more worst-case attempt exceeds a 0.01 budget',
  );
  assert.equal(new CostLedger(PRICING, 1, 1_000, 500).canAffordAnotherAttempt(), true);
  assert.equal(new CostLedger(PRICING, 0, 1_000, 500).canAffordAnotherAttempt(), false);
});

test('N11: cumulative usage, partial usage and unknown cost keep their semantics', () => {
  const ledger = new CostLedger(PRICING, 10, 1_000, 500);
  ledger.recordResponse({
    inputTokens: 1_000,
    outputTokens: 400,
    reasoningTokens: null,
    totalTokens: null,
  });
  ledger.recordResponse({
    inputTokens: 1_000,
    outputTokens: 400,
    reasoningTokens: null,
    totalTokens: null,
  });
  assert.equal(ledger.cost().knownUsd, 0.012);
  assert.equal(ledger.cost().complete, true);
  const partial = new CostLedger(PRICING, 10, 1_000, 500);
  partial.recordResponse({
    inputTokens: 1_000,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
  });
  assert.equal(partial.cost().complete, false);
  assert.ok(partial.cost().unknownExposureUsd > 0);
  const unknown = new CostLedger(PRICING, 10, 1_000, 500);
  unknown.recordUnknownAttempt();
  assert.equal(unknown.cost().knownUsd, null);
  assert.ok(unknown.cost().estimatedExposureUsd > 0);
  assert.ok(!/Infinity|NaN/.test(JSON.stringify(unknown.cost())));
});

// =====================================================================================================================
// P3: an undeclared extension is projected away, never hashed, shown or allowed to crash canonicalisation
// =====================================================================================================================

const cyclic = () => {
  const c: Record<string, unknown> = { note: 'x' };
  c.self = c;
  return c;
};

test('P3: a cyclic undeclared extension at any level causes no uncontrolled exception, keyed or unkeyed', async () => {
  const s = dimmEccSnapshot() as unknown as Record<string, unknown> & {
    logs: Record<string, unknown>[];
  };
  s.extension = cyclic();
  const log = s.logs[0]!;
  log.extension = cyclic();
  (log.findings as Record<string, unknown>[])[0]!.extension = cyclic();
  const runner = createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput()), completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  });
  const keyed = await runner.run(s as never, { ...declared, idempotencyKey: 'k' });
  assert.equal(keyed.status, 'COMPLETED');
  const unkeyed = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  }).run(s as never, declared);
  assert.equal(unkeyed.status, 'COMPLETED');
  assert.doesNotThrow(() => validateEvidenceSnapshot(s));
  assert.doesNotThrow(() => fingerprintSnapshot(validateEvidenceSnapshot(s)));
});

test('P3: identical declared fields give the same identity whatever the extensions; different declared content gives a different one', async () => {
  const base = dimmEccSnapshot();
  const a = { ...base, extension: 'AAA' } as unknown;
  const b = { ...base, extension: cyclic() } as unknown;
  const c = { ...base, extension: { password: 'Review42' } } as unknown;
  const fa = fingerprintSnapshot(validateEvidenceSnapshot(a));
  assert.equal(fa, fingerprintSnapshot(validateEvidenceSnapshot(b)));
  assert.equal(fa, fingerprintSnapshot(validateEvidenceSnapshot(c)));
  assert.equal(fa, fingerprintSnapshot(validateEvidenceSnapshot(base)));
  const changed = withExcerpt('kernel: a different excerpt entirely');
  assert.notEqual(fa, fingerprintSnapshot(validateEvidenceSnapshot(changed)));
  assert.notEqual(
    fa,
    fingerprintSnapshot(
      validateEvidenceSnapshot({ ...base, rejectedEntryCount: base.rejectedEntryCount + 1 }),
    ),
  );
  // The same holds end to end: keyed idempotency treats the extension variants as the same input (no conflict).
  const runner = createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  });
  const first = await runner.run(a as never, { ...declared, idempotencyKey: 'same' });
  const second = await runner.run(b as never, { ...declared, idempotencyKey: 'same' });
  assert.equal(second.analysisId, first.analysisId);
  assert.notEqual(second.blocked?.reason, 'IDEMPOTENCY_KEY_CONFLICT');
  assert.equal(first.evidenceSnapshotFingerprint, second.evidenceSnapshotFingerprint);
});

test('P3: a sensitive undeclared extension never reaches a record, a manifest or an error', async () => {
  const snapshot = {
    ...dimmEccSnapshot(),
    extension: { password: 'Review42', token: 'sk-ABCDEFGHIJKLMNOPQRSTUV' },
  };
  snapshot.logs = snapshot.logs.map((l) => ({
    ...l,
    secretNote: 'password=Review42',
  })) as typeof snapshot.logs;
  const { record, provider } = await run(snapshot);
  assert.equal(record.status, 'COMPLETED');
  assert.equal(provider.calls.length, 1);
  assert.ok(!/Review42|ABCDEFGHIJ|secretNote/.test(JSON.stringify(record)));
  assert.ok(!/Review42|ABCDEFGHIJ|secretNote/.test(JSON.stringify(provider.calls)));
  const screened = publicApi.createScreenedManifest(snapshot);
  assert.equal(screened.ok, true);
  assert.ok(!/Review42|ABCDEFGHIJ|secretNote/.test(JSON.stringify(screened)));
  const invalid = { ...snapshot, batchId: 7 } as unknown;
  assert.throws(
    () => validateEvidenceSnapshot(invalid),
    (e: unknown) =>
      e instanceof SnapshotValidationError &&
      !/Review42|ABCDEFGHIJ/.test(JSON.stringify(e) + (e as Error).message),
  );
});

test('P3: legitimate declared nested data is preserved exactly, and the owned snapshot stays frozen', () => {
  const base = dimmEccSnapshot();
  const owned = validateEvidenceSnapshot({ ...base, extension: cyclic() });
  assert.deepEqual(owned, base);
  assert.ok(
    Object.isFrozen(owned) &&
      Object.isFrozen(owned.logs[0]) &&
      Object.isFrozen(owned.logs[0]!.findings[0]!.limitations),
  );
  assert.ok(!('extension' in owned));
  const nvme = validateEvidenceSnapshot(nvmeSatSnapshot());
  assert.deepEqual(nvme, nvmeSatSnapshot());
});
