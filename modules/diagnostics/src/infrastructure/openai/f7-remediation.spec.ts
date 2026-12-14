/**
 * AI-01R-F7 regression tests: N1 (fragmented supported tokens of any chunk size), N5-A (a threshold is not an observed reading),
 * N5-B (malformed SEL metadata and sensor labels), sparse snapshot arrays, and the bounded P3 projection (undeclared members are never
 * read). Local fake providers and synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalysisRunner } from '../../application/run-analysis';
import { fingerprintSnapshot } from '../../domain/input-manifest';
import { screenSensitiveContent } from '../../domain/screening';
import {
  SnapshotValidationError,
  validateEvidenceSnapshot,
} from '../../domain/snapshot-validation';
import * as publicApi from '../../public/index';
import { FakeProvider, completed } from '../../testing/fake-provider';
import {
  dimmEccSnapshot,
  hypothesisOf,
  nvmeSatSnapshot,
  validOutput,
} from '../../testing/fixtures';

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

// =====================================================================================================================
// N1
// =====================================================================================================================

/** Chunks of `size` characters (the last may be shorter), joined by a separator. */
const chunked = (token: string, size: number, sep = ' ') =>
  (token.match(new RegExp(`.{1,${size}}`, 'g')) ?? []).join(sep);

const SK_LOWER = 'abcdefghijklmnopqrstuvwx';
const SK_MIXED = 'AbCdEfGhIjKlMnOpQrStUvWx';
const GOOGLE = 'SyAbCdEfGhIjKlMnOpQrStUv';

const FRAGMENTED_F7: string[] = [];
for (const size of [1, 2, 3, 4, 5, 6, 8]) {
  for (const sep of [' ', '\n', '  ', '\t']) {
    FRAGMENTED_F7.push(`sk-${chunked(SK_LOWER, size, sep)}`);
    FRAGMENTED_F7.push(`sk-${chunked(SK_MIXED, size, sep)}`);
    FRAGMENTED_F7.push(`AIza${chunked(GOOGLE, size, sep)}`);
  }
}
FRAGMENTED_F7.push(
  'sk-abcd efgh ijkl mnop qrst',
  'sk-Abc Def Ghi Jkl Mno Pqr',
  'sk- abcd efgh ijkl mnop',
  'sk-\nAbc\nDef\nGhi\nJkl\nMno\nPqr',
  'eyJhbGci OiJIUzI1 NiIs',
  'eyJ hbG ciO iJI',
  'ghp_abc def ghi jkl mno pqr',
  'github_pat_abc def ghi jkl mno',
  'xoxb-abc def ghi jkl',
  'AKIA ABCD EFGH IJKL MNOP',
);

test('N1: every supported token family is blocked contiguously and fragmented at any chunk size', async () => {
  const contiguous = [
    `sk-${SK_LOWER}`,
    `sk-${SK_MIXED}`,
    `AIza${GOOGLE}`,
    'eyJhbGciOiJIUzI1NiIs',
    'ghp_abcdefghijklmnopqrstuv',
    'AKIAABCDEFGHIJKLMNOP',
  ];
  for (const form of [...contiguous, ...FRAGMENTED_F7]) {
    const text = `dmesg: key ${form} done`;
    assert.equal(screenSensitiveContent([text]).blocked, true, JSON.stringify(form));
  }
});

test('N1: a fragmented token never reaches the provider, the manifest or any public projection', async () => {
  for (const form of [
    `sk-${chunked(SK_LOWER, 4)}`,
    `sk-${chunked(SK_MIXED, 3)}`,
    `AIza${chunked(GOOGLE, 3)}`,
    `sk-${chunked(SK_LOWER, 2)}`,
  ]) {
    const snapshot = withExcerpt(`kernel: note ${form}`);
    const { record, provider } = await run(snapshot);
    assert.equal(record.status, 'BLOCKED', JSON.stringify(form));
    assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED');
    assert.equal(provider.calls.length, 0);
    assert.equal(record.input.manifest, null);
    assert.equal(record.input.manifestFingerprint, null);
    assert.ok(!/abcd|AbCd|SyAb|efgh/.test(JSON.stringify(record)), 'content in the record');
    const screened = publicApi.createScreenedManifest(snapshot);
    assert.equal(screened.ok, false);
    assert.ok(!/abcd|AbCd|SyAb|efgh/.test(JSON.stringify(screened)), 'content in a projection');
  }
});

test('N1: encoded fragments and unresolved encodings stay fail-closed', async () => {
  const f = `sk-${chunked(SK_LOWER, 4)}`;
  assert.equal(screenSensitiveContent([encodeURIComponent(f)]).blocked, true);
  assert.equal(screenSensitiveContent([encodeURIComponent(encodeURIComponent(f))]).blocked, true);
  assert.equal(screenSensitiveContent([JSON.stringify({ v: f })]).blocked, true);
  let deep = f;
  for (let i = 0; i < 12; i += 1) deep = encodeURIComponent(deep);
  const r = screenSensitiveContent([deep]);
  assert.equal(r.blocked, true);
  assert.ok(r.hits.some((h) => h.category === 'UNRESOLVED_ENCODING'));
});

test('N1: realistic hardware inventory text and ordinary prose are not blocked', async () => {
  for (const line of [
    'DIMM_A1 SK hynix HMA82GR7 DDR4 3200 MT/s registered',
    'disk-tray bay slot 4 empty after the move',
    'task-set scheduler ran on the host',
    'risk-free retest passed on the bench',
    'sk-hynix HFS512GD9TNI 512GB NVMe in bay 3',
    'label sk-ABCD is short and stable',
    'label sk-ABCD7 is short and stable too',
    'part sk-hynix model number replaced',
    'sk-hynix Samsung Micron Kioxia mixed inventory',
    'AIza is not followed by any token text here',
    'sk- is the usual prefix of a vendor tag',
    'eyJ is a base64 prefix and nothing follows it',
    'EDAC MC0: 1 CE memory read error on DIMM_A1 (channel:0 slot:0)',
  ]) {
    const { record, provider } = await run(withExcerpt(line));
    assert.notEqual(record.status, 'BLOCKED', JSON.stringify(line));
    assert.equal(provider.calls.length, 1, JSON.stringify(line));
  }
});

// =====================================================================================================================
// N5-A: reading versus threshold
// =====================================================================================================================

const TEMP = `L9: ${SEL(88, '05/01/2024', '10:00:00', 'Temperature #0x30', 'Upper Critical going high - Reading 90 > Threshold 85 degrees C')}`;
const tempViews = [
  (e: string) => unparsedOnly(e),
  (e: string) => withExcerpt(e, { origin: 'SEL', occurrenceCount: 40 }),
];

test('N5-A: a threshold value is never an observed or measured value, whatever the word order', async () => {
  for (const wrap of tempViews) {
    for (const text of [
      '85 degrees C was measured.',
      'The temperature was 85 degrees C.',
      'The sensor observed 85 degrees C.',
      'A temperature of 85 degrees C was recorded.',
      'The measured temperature was 85 degrees C.',
      'The reading was 85 degrees C.',
      '85 degrees C was the reading.',
    ]) {
      const r = await claim(wrap(TEMP), text);
      assert.equal(r.status, 'REJECTED', text);
      assert.ok(r.codes.includes('QUANTITY_ROLE_MISMATCH'), `${text}: ${r.codes}`);
    }
  }
});

test('N5-A: the reading is supported as a reading, the threshold as a threshold, in either word order', async () => {
  for (const wrap of tempViews) {
    for (const text of [
      'The temperature reading was 90 degrees C.',
      'The measured temperature was 90 degrees C.',
      '90 degrees C was the reading.',
      'The temperature threshold was 85 degrees C.',
      'A threshold of 85 degrees C applies.',
      '85 degrees C is the threshold.',
    ]) {
      const r = await claim(wrap(TEMP), text);
      assert.equal(r.status, 'VALID', `${text}: ${r.status} ${r.codes}`);
    }
    // The reading is not the threshold.
    const asThreshold = await claim(wrap(TEMP), 'The threshold was 90 degrees C.');
    assert.equal(asThreshold.status, 'REJECTED');
    assert.ok(asThreshold.codes.includes('QUANTITY_ROLE_MISMATCH'));
  }
});

test('N5-A: sign and dimension checks are unchanged', async () => {
  for (const wrap of tempViews) {
    assert.equal((await claim(wrap(TEMP), 'The reading was -90 degrees C.')).status, 'REJECTED');
    assert.equal((await claim(wrap(TEMP), 'The reading was 90 V.')).status, 'REJECTED');
    assert.equal((await claim(wrap(TEMP), 'The reading was 90 degrees F.')).status, 'REJECTED');
  }
});

test('N5-A: the same number is supported as an observation when the evidence also reads it as an observation', async () => {
  const both = unparsedOnly(
    `${TEMP}\nL10: ${SEL(89, '05/01/2024', '10:05:00', 'Temperature #0x30', 'Upper Critical going high - Reading 85 > Threshold 80 degrees C')}`,
  );
  assert.equal((await claim(both, 'The temperature reading was 85 degrees C.')).status, 'VALID');
});

// =====================================================================================================================
// N5-B: malformed SEL metadata and sensor labels
// =====================================================================================================================

test('N5-B: a SEL row without a clock value does not turn its year, ids or sensor number into measurements', async () => {
  for (const row of [
    `L5: 12 | 2026-01-02 |  | Memory #0x7B | Correctable ECC logging limit | Asserted`,
    `L5: 12 | 2026-01-02 | 10:0 | Memory #0x7B | Correctable ECC logging limit | Asserted`,
    `L5: 12 | 2026-01-02 | Memory #0x7B | Correctable ECC logging limit | Asserted`,
    `L5: 5001 | 01/02/2026 | | Memory #0x7B | Correctable ECC logging limit | Asserted`,
    `L5: 12 | 2026-01-02 | | Memory #0x7B | Correctable ECC logging limit`,
  ]) {
    for (const wrap of [
      (e: string) => unparsedOnly(e),
      (e: string) => withExcerpt(e, { origin: 'SEL', occurrenceCount: 40 }),
    ]) {
      for (const text of [
        'Measured memory value 2026.',
        'Measured memory value 5001.',
        'Memory sensor value was 0x7b.',
      ]) {
        const r = await claim(wrap(row), text);
        assert.equal(r.status, 'REJECTED', `${row} :: ${text}`);
      }
    }
  }
});

test('N5-B: digits in a sensor label are not measurements, in a well-formed row', async () => {
  for (const sensor of ['Fan 25 #0x40', 'PS1 +12V Status #0x41', 'CPU 18 Temp #0x42', 'DIMM 24']) {
    const row = `L5: ${SEL(12, '2026-01-02', '10:00:00', sensor, 'Upper Critical going high')}`;
    for (const text of [
      'Measured fan value 25.',
      'Measured value 12.',
      'Measured value 18.',
      'Measured value 24.',
    ]) {
      const r = await claim(unparsedOnly(row), text);
      assert.equal(r.status, 'REJECTED', `${sensor} :: ${text}`);
    }
  }
});

test('N5-B: legitimate SEL readings, numeric event data and non-SEL pipe rows are preserved', async () => {
  assert.equal(
    (await claim(unparsedOnly(TEMP), 'The temperature reading was 90 degrees C.')).status,
    'VALID',
  );
  const event = `L9: ${SEL(88, '05/01/2024', '10:00:00', 'Memory #0x01', 'Training failed on channel #0x3 after 17 retries')}`;
  assert.equal(
    (await claim(unparsedOnly(event), 'Memory training reported 17 retries.')).status,
    'VALID',
  );
  assert.equal(
    (await claim(unparsedOnly(event), 'Memory training reported 18 retries.')).status,
    'REJECTED',
  );
  // AI-01R-F14 (S-1A): a SEL row without a clock is quarantined and grounds nothing (this was VALID).
  const noClock = `L9: 88 | 05/01/2024 |  | Memory #0x01 | Training failed after 17 retries | Asserted`;
  assert.equal(
    (await claim(unparsedOnly(noClock), 'Memory training reported 17 retries.')).status,
    'REJECTED',
  );
  const lead = withExcerpt('L4: 90 C | Memory temperature | upper limit', { origin: 'DMESG' });
  assert.equal((await claim(lead, 'The memory temperature was 90 C.')).status, 'VALID');
  const counts = withExcerpt('L8: 45 | Memory read errors | corrected', { origin: 'DMESG' });
  const r = await claim(counts, 'The memory count was 45.');
  assert.ok(!r.codes.includes('FABRICATED_MEASUREMENT'), JSON.stringify(r));
});

test('N5-B: the golden DIMM ECC and NVMe scenarios still run', async () => {
  const dimm = await run(dimmEccSnapshot());
  assert.notEqual(dimm.record.status, 'BLOCKED');
  const nvme = await run(nvmeSatSnapshot());
  assert.notEqual(nvme.record.status, 'BLOCKED');
  const s = withExcerpt('kernel: EDAC read 4890 MB on DIMM_A1; voltage 12 V');
  assert.equal((await claim(s, 'The device read 4890 MB on DIMM_A1.')).status, 'VALID');
});

// =====================================================================================================================
// Sparse arrays
// =====================================================================================================================

const sparse = <T>(items: readonly T[], holeAt: number): T[] => {
  const copy = [...items];
  delete copy[holeAt];
  return copy;
};
const codesOf = (fn: () => unknown): { path: string; code: string }[] => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof SnapshotValidationError, `controlled error expected, got ${String(e)}`);
    return [...e.issues];
  }
  return [];
};

test('sparse arrays: a hole in any declared array is a controlled validation error with a path and a stable code', async () => {
  const base = dimmEccSnapshot();
  const log = base.logs[0]!;
  const cases: [string, (s: ReturnType<typeof dimmEccSnapshot>) => unknown][] = [
    ['$.logs[0]', (s) => ({ ...s, logs: sparse(s.logs, 0) })],
    [
      '$.logs[0].findings[0]',
      (s) => ({ ...s, logs: [{ ...log, findings: sparse(log.findings, 0) }] }),
    ],
    [
      '$.logs[0].findings[0].limitations[0]',
      (s) => ({
        ...s,
        logs: [
          {
            ...log,
            findings: [
              { ...log.findings[0]!, limitations: sparse(['a limitation', 'b limitation'], 0) },
            ],
          },
        ],
      }),
    ],
    [
      '$.logs[0].testResults[0]',
      (s) => ({
        ...s,
        logs: [
          {
            ...log,
            testResults: sparse(
              [
                {
                  id: 't1',
                  stage: 'IST',
                  testName: 'x',
                  result: 'PASS',
                  scope: 'TEST',
                  lineStart: 1,
                  lineEnd: 1,
                  excerpt: 'x',
                },
              ],
              0,
            ),
          },
        ],
      }),
    ],
    [
      '$.logs[0].unparsed[0]',
      (s) => ({
        ...s,
        logs: [
          {
            ...log,
            unparsed: sparse([{ reason: 'NO_RULE', lineStart: 1, lineEnd: 1, excerpt: 'x' }], 0),
          },
        ],
      }),
    ],
  ];
  for (const [path, make] of cases) {
    const issues = codesOf(() => validateEvidenceSnapshot(make(base)));
    assert.ok(
      issues.some((i) => i.path === path && i.code === 'SPARSE_ARRAY_HOLE'),
      `${path}: ${JSON.stringify(issues)}`,
    );
    assert.ok(!JSON.stringify(issues).includes('b limitation'), 'no source value in an issue');
    const provider = new FakeProvider([completed(validOutput())]);
    await assert.rejects(run(make(base), provider), SnapshotValidationError, path);
    assert.equal(provider.calls.length, 0, path);
  }
  // A hole at a later index and a trailing hole are also caught.
  assert.ok(
    codesOf(() => validateEvidenceSnapshot({ ...base, logs: Object.assign([log], { 2: log }) }))
      .length > 0,
  );
  const trailing = [log];
  trailing.length = 2;
  assert.ok(codesOf(() => validateEvidenceSnapshot({ ...base, logs: trailing })).length > 0);
});

test('sparse arrays: the dense equivalents are accepted', async () => {
  const base = dimmEccSnapshot();
  const dense = validateEvidenceSnapshot(base);
  assert.equal(dense.logs.length, base.logs.length);
  const { record } = await run(base);
  assert.equal(record.status, 'COMPLETED');
});

// =====================================================================================================================
// P3: undeclared members are never read
// =====================================================================================================================

test('P3: an undeclared getter is never invoked, at any level, and deep or cyclic extensions are ignored', async () => {
  let reads = 0;
  const trap = () => {
    reads += 1;
    return 'x';
  };
  const base = dimmEccSnapshot();
  const log = base.logs[0]!;
  const snapshot: Record<string, unknown> = {
    ...base,
    logs: [
      {
        ...log,
        findings: [
          Object.defineProperty({ ...log.findings[0]! }, 'extra', { get: trap, enumerable: true }),
        ],
      },
    ],
  };
  Object.defineProperty(snapshot, 'undeclaredTop', { get: trap, enumerable: true });
  (snapshot.logs as Record<string, unknown>[])[0]!.undeclaredLog = Object.defineProperty({}, 'g', {
    get: trap,
    enumerable: true,
  });
  let deep: Record<string, unknown> = {};
  const root = deep;
  for (let i = 0; i < 100_000; i += 1) deep = deep.n = {};
  snapshot.deep = root;
  const cyc: Record<string, unknown> = {};
  cyc.self = cyc;
  snapshot.cyc = cyc;
  const out = validateEvidenceSnapshot(snapshot);
  assert.equal(reads, 0, 'no undeclared accessor was read');
  assert.ok(!('deep' in out) && !('cyc' in out) && !('undeclaredTop' in out));
  const a = await run(snapshot, new FakeProvider([completed(validOutput())]));
  assert.equal(a.record.status, 'COMPLETED');
  assert.equal(reads, 0);
});

test('P3: the same declared data has the same identity with or without extensions', async () => {
  const base = dimmEccSnapshot();
  const withExt = { ...base, extra: { a: 1 } };
  assert.equal(publicApi.createScreenedManifest(withExt).ok, true);
  assert.equal(
    fingerprintSnapshot(validateEvidenceSnapshot(withExt)),
    fingerprintSnapshot(validateEvidenceSnapshot(base)),
  );
});

test('P3: a declared field that is a getter is read exactly once; a throwing getter is a controlled error', () => {
  let reads = 0;
  const base = dimmEccSnapshot();
  const s = { ...base } as Record<string, unknown>;
  Object.defineProperty(s, 'batchId', {
    enumerable: true,
    get: () => {
      reads += 1;
      return 'batch-ok';
    },
  });
  validateEvidenceSnapshot(s);
  assert.equal(reads, 1);
  const bad = { ...base } as Record<string, unknown>;
  Object.defineProperty(bad, 'batchId', {
    enumerable: true,
    get: () => {
      throw new Error('secret-internal');
    },
  });
  const issues = codesOf(() => validateEvidenceSnapshot(bad));
  assert.ok(issues.length > 0);
  assert.ok(!JSON.stringify(issues).includes('secret-internal'));
});

// =====================================================================================================================
// Boundaries and further controls
// =====================================================================================================================

test('N1: sixteen token characters in even chunks of 2 to 5 are blocked; shorter runs and uneven words are not', () => {
  for (const size of [2, 3, 4, 5]) {
    const sixteen = chunked('abcdefghijklmnop', size);
    assert.equal(screenSensitiveContent([`x sk-${sixteen} y`]).blocked, true, `size ${size}`);
    assert.equal(
      screenSensitiveContent([`x AIza${chunked('ABCDEFGHIJKLMNOP', size)} y`]).blocked,
      true,
    );
  }
  // One chunk of uneven size inside the run (spread of one) is still read as a fragmented token.
  assert.equal(screenSensitiveContent(['sk-abc defg hijk lmno pqrs tuv']).blocked, true);
  // Inventory labels: uneven words, or too short for a token.
  for (const line of [
    'sk-hynix DDR4 DDR5 ECC',
    'sk-hynix DDR4 DDR5 ECC RDIMM',
    'sk-hynix model number',
    'sk-ABCD was short and sweet',
    'DIMM_A1 sk-tray 4 bays',
  ])
    assert.equal(screenSensitiveContent([line]).blocked, false, line);
});

test('N1: the case rules of each prefix are kept: a different case of a prefix is not that prefix', () => {
  assert.equal(screenSensitiveContent([`SK-${chunked(SK_LOWER, 4)}`]).blocked, false);
  assert.equal(screenSensitiveContent([`aiza${chunked(GOOGLE, 4)}`]).blocked, false);
  assert.equal(screenSensitiveContent([`EYJ${chunked(SK_LOWER, 4)}`]).blocked, false);
  assert.equal(screenSensitiveContent([`disk-${chunked(SK_LOWER, 4)}`]).blocked, false);
});

test('N5-A/N5-B: a threshold-only value is not rejected in a hypothesis or recommendation field', async () => {
  const { record } = await run(
    unparsedOnly(TEMP),
    new FakeProvider([
      completed(
        validOutput({
          hypotheses: [
            hypothesisOf({
              title: 'Temperature margin',
              reasoning: 'The temperature may be close to the 85 degrees C threshold.',
            }),
          ],
        }),
      ),
    ]),
  );
  assert.notEqual(record.validation, null, 'the output was validated');
  assert.ok(
    !(record.validation?.issues ?? []).some((i) => i.code === 'QUANTITY_ROLE_MISMATCH'),
    JSON.stringify(record.validation?.issues),
  );
});

test('sparse arrays: more than one hole is reported once per index, and an oversized array is rejected before any element is read', () => {
  const base = dimmEccSnapshot();
  const logs = new Array(3);
  logs[1] = base.logs[0];
  const issues = codesOf(() => validateEvidenceSnapshot({ ...base, logs }));
  assert.deepEqual(
    issues.filter((i) => i.code === 'SPARSE_ARRAY_HOLE').map((i) => i.path),
    ['$.logs[0]', '$.logs[2]'],
  );
  const huge = new Array(1_000_000);
  const tooMany = codesOf(() => validateEvidenceSnapshot({ ...base, logs: huge }));
  assert.deepEqual(tooMany, [{ path: '$.logs', code: 'TOO_MANY_ITEMS' }]);
});

test('F7 survivors: short even runs pass, hypotheses may name a threshold-only value, four-field SEL rows and directions', async () => {
  // Fewer than sixteen token characters in even chunks is not read as a token.
  assert.equal(screenSensitiveContent(['sk-ab cd ef gh']).blocked, false);
  // A hypothesis about an unobserved value is not an observation.
  const { record } = await run(
    unparsedOnly(TEMP),
    new FakeProvider([
      completed(
        validOutput({
          hypotheses: [
            hypothesisOf({
              title: 'Temperature margin',
              reasoning: 'The temperature may reach 85 degrees C.',
            }),
          ],
        }),
      ),
    ]),
  );
  assert.ok(!(record.validation?.issues ?? []).some((i) => i.code === 'QUANTITY_ROLE_MISMATCH'));
  // A truncated SEL row (id, date, clock, sensor only) still has no measurable metadata.
  const four = unparsedOnly('L5: 12 | 2026-01-02 | 10:00:00 | Memory #0x7B');
  assert.equal((await claim(four, 'Measured memory value 2026.')).status, 'REJECTED');
  // AI-01R-F14 (D2): Direction text is metadata and never grounds a quantity (this was VALID).
  const dir = unparsedOnly(
    'L5: 12 | 2026-01-02 | 10:00:00 | Memory #0x01 | ECC limit | Asserted after 17 retries',
  );
  const dr = await claim(dir, 'Memory reported 17 retries.');
  assert.equal(dr.status, 'REJECTED', JSON.stringify(dr));
  // One issue per location.
  const issues = codesOf(() =>
    validateEvidenceSnapshot({ ...dimmEccSnapshot(), logs: new Array(1) }),
  );
  assert.equal(issues.filter((i) => i.path === '$.logs[0]').length, 1);
});
