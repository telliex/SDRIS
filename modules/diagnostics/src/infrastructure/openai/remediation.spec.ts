/**
 * AI-01R regression tests. Each test reproduces a defect reported in `docs/reviews/AI-01-independent-implementation-review.md`
 * and was written to FAIL against the AI-01 implementation (commit c147337) before the fix. Network-observation tests use a
 * disposable loopback HTTP server; the real OpenAI endpoint is never contacted.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { CostLedger } from '../../domain/cost';
import { buildInputManifest } from '../../domain/input-manifest';
import { validateModelText } from '../../domain/validation';
import { OpenAIResponsesProvider } from './responses-provider';
import { SnapshotValidationError } from '../../public';
import {
  dimmEccSnapshot,
  finding,
  hypothesisOf,
  log,
  nvmeSatSnapshot,
  testResult,
  validOutput,
} from '../../testing/fixtures';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { createAnalysisRunner, type AnalysisRunnerConfig } from '../../application/run-analysis';

const KEY = 'sk-test-CANARYKEY1234567890abcdef';
const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;

interface Server {
  url: string;
  seen: { body: string }[];
  close(): Promise<void>;
}
async function server(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void,
): Promise<Server> {
  const seen: { body: string }[] = [];
  const s = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ body: Buffer.concat(chunks).toString('utf8') });
      handler(req, res, seen.length);
    });
  });
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/responses`,
    seen,
    close: () => new Promise<void>((r) => s.close(() => r())),
  };
}
const ok = (
  res: http.ServerResponse,
  text = JSON.stringify(validOutput()),
  usage: unknown = { input_tokens: 800, output_tokens: 300 },
) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      id: 'resp_1',
      model: 'm-1',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
      usage,
    }),
  );
};
const reply = (res: http.ServerResponse, status: number, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end('{}');
};

function fakeClock() {
  const waits: number[] = [];
  let t = 0;
  return {
    waits,
    clock: {
      now: () => new Date('2026-12-10T00:00:00.000Z'),
      monotonicMs: () => (t += 5),
      sleep: async (ms: number) => void waits.push(ms),
      random: () => 1,
    },
  };
}
function realRunner(url: string, over: Partial<AnalysisRunnerConfig> = {}) {
  return createAnalysisRunner({
    provider: new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: url }),
    model: 'm',
    pricing: PRICING,
    backoff: { baseMs: 5, maxMs: 10 },
    ...over,
  });
}
const snapshotWith = (excerpt: string, extra: Partial<Parameters<typeof finding>[1]> = {}) => ({
  ...dimmEccSnapshot(),
  logs: [log(90, { name: 'x.log', findings: [finding(1, { excerpt, ...extra })] })],
});

// =====================================================================================================================
// H-1 sensitive-data screening
// =====================================================================================================================

const SECRET_FRAGMENTS = [
  'Sup3rSecretValue',
  'AKIAABCDEFGH',
  'ghp_abcdefghij',
  'hunter2secret',
  'AKIA​ABCD',
];

const UNSAFE: [string, ReturnType<typeof snapshotWith>][] = [
  ['quoted password', snapshotWith('L1: login failed password="Sup3rSecretValue" for admin')],
  [
    'escaped quotes in the text',
    snapshotWith('L1: cfg {\\"password\\":\\"Sup3rSecretValue\\"} loaded'),
  ],
  ['JSON-looking quoted key', snapshotWith('L1: body {"password":"Sup3rSecretValue"}')],
  ['single-quoted token assignment', snapshotWith("L1: set api_key='Sup3rSecretValue99' now")],
  [
    'credential cut by the length limit',
    snapshotWith(`L1: ${'x '.repeat(294)}AKIAABCDEFGHIJKLMNOP`),
  ],
  ['partial credential prefix', snapshotWith('L1: key AKIAABCDEFGHIJ then nothing')],
  ['partial token prefix', snapshotWith('L1: token ghp_abcdefghij12 end')],
  ['password value on the next line', snapshotWith('L1: login failed password:\nSup3rSecretValue')],
  ['key split by a line break', snapshotWith('L1: AKIAABCDEFGH\nIJKLMNOP is the key')],
  ['zero-width characters inside a key', snapshotWith('L1: AKIA​ABCDEFGHIJKLMNOP')],
  ['unquoted password', snapshotWith('L1: password=hunter2secret')],
  [
    'secret in the source file name',
    {
      ...dimmEccSnapshot(),
      logs: [
        log(91, {
          name: 'password=Sup3rSecretValue.log',
          findings: [finding(1, { excerpt: 'L1: an ordinary kernel line here' })],
        }),
      ],
    },
  ],
  [
    'secret in a test name',
    {
      ...dimmEccSnapshot(),
      logs: [
        log(92, {
          name: 'sat.log',
          testResults: [
            testResult(1, {
              testName: 'api_key=Sup3rSecretValue99',
              result: 'FAIL',
              excerpt: 'L1: some test: FAIL',
            }),
          ],
        }),
      ],
    },
  ],
  [
    'secret in a finding location label',
    snapshotWith('L1: an ordinary kernel line here', { location: 'secret=Sup3rSecretValue99' }),
  ],
  [
    'secret in a limitation',
    snapshotWith('L1: an ordinary kernel line here', {
      limitations: ['token: Sup3rSecretValue99'],
    }),
  ],
];

test('H-1: no unsafe content ever reaches the provider (network observation)', async () => {
  for (const [name, snapshot] of UNSAFE) {
    const s = await server((_req, res) => ok(res));
    try {
      const record = await realRunner(s.url).run(snapshot, declared);
      assert.equal(s.seen.length, 0, `${name}: a request reached the server`);
      assert.equal(record.status, 'BLOCKED', name);
      assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED', name);
      assert.ok((record.blocked?.hits.length ?? 0) > 0, name);
      const dump = JSON.stringify(record);
      assert.ok(
        !SECRET_FRAGMENTS.some((f) => dump.includes(f)),
        `${name}: the record exposes rejected content`,
      );
    } finally {
      await s.close();
    }
  }
});

test('H-1: a credential split across two evidence items is seen whole and blocked (network observation)', async () => {
  const s = await server((_req, res) => ok(res));
  try {
    const snapshot = {
      ...dimmEccSnapshot(),
      logs: [
        log(94, {
          name: 'a.log',
          findings: [
            finding(1, { severity: 'CRITICAL', excerpt: 'L1: connection setup used password:' }),
            finding(2, { severity: 'CRITICAL', excerpt: 'Sup3rSecretValue and then continued' }),
          ],
        }),
      ],
    };
    const record = await realRunner(s.url).run(snapshot, declared);
    assert.equal(s.seen.length, 0);
    assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED');
    assert.ok(!JSON.stringify(record).includes('Sup3rSecretValue'));
  } finally {
    await s.close();
  }
});

test('H-1: a blocked record carries no manifest text and no fingerprint of the sensitive content, only counts', async () => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  }).run(snapshotWith('L1: password="Sup3rSecretValue"'), declared);
  assert.equal(record.input.manifest, null);
  assert.ok(record.input.itemCount > 0);
  assert.equal(record.input.manifestFingerprint, null);
  assert.equal(record.evidenceSnapshotFingerprint, null);
});

test('H-1: ordinary content is still sent, and the declared serial and part numbers are never sent', async () => {
  const s = await server((_req, res) => ok(res));
  try {
    const snapshot = {
      ...dimmEccSnapshot(),
      serialNumberDeclared: 'SYN-UUT-0001',
      partNumberDeclared: 'PN-4455-X',
    };
    const record = await realRunner(s.url).run(snapshot, declared);
    assert.equal(s.seen.length, 1);
    assert.equal(record.validationStatus, 'VALID');
    assert.ok(!s.seen[0]?.body.includes('SYN-UUT-0001') && !s.seen[0]?.body.includes('PN-4455-X'));
    assert.ok(s.seen[0]?.body.includes('Declared serial number'));
    assert.ok(!JSON.stringify(record).includes('SYN-UUT-0001'));
  } finally {
    await s.close();
  }
});

test('H-1: a credential-shaped identifier that would only appear in the serialised request is refused before dispatch', async () => {
  const s = await server((_req, res) => ok(res));
  try {
    const snapshot = dimmEccSnapshot();
    const tampered = {
      ...snapshot,
      logs: snapshot.logs.map((l) => ({ ...l, parserRevision: 'AKIAABCDEFGHIJKLMNOP' })),
    };
    // AI-01R-F4: a credential-shaped identifier is refused before anything is built (the error never echoes it).
    await assert.rejects(
      realRunner(s.url).run(tampered, declared),
      (e: unknown) =>
        e instanceof Error &&
        e.name === 'SnapshotValidationError' &&
        !/AKIA/.test(JSON.stringify(e) + e.message),
    );
    assert.equal(s.seen.length, 0);
  } finally {
    await s.close();
  }
});

test('H-1: the final provider-bound request is screened as well (instructions plus payload)', async () => {
  const provider = new FakeProvider([completed(validOutput())]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  const record = await runner.run(
    snapshotWith('L1: contact ops@example.com about it now'),
    declared,
  );
  assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED');
  assert.equal(provider.calls.length, 0);
});

// =====================================================================================================================
// H-2 retry and cost semantics
// =====================================================================================================================

test('H-2: a request that was accepted and then disconnected produces exactly ONE provider request', async () => {
  const s = await server((req) => req.socket.destroy());
  try {
    const record = await realRunner(s.url, { limits: { maxCostUsd: 0.09 } }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(s.seen.length, 1, 'an unknown outcome must not be retried automatically');
    assert.equal(record.status, 'FAILED');
    assert.equal(record.failure?.certainty, 'UNKNOWN');
    assert.equal(record.usage.attempts, 1);
    assert.equal(record.cost.complete, false);
    assert.equal(record.cost.knownUsd, null, 'unknown cost must not be reported as zero');
    assert.ok(record.cost.unknownExposureUsd > 0);
    assert.ok(record.cost.estimatedExposureUsd <= 0.09);
  } finally {
    await s.close();
  }
});

test('H-2: 5xx, a late answer and a reset are all single-request unknown outcomes', async () => {
  const cases: [
    string,
    (req: http.IncomingMessage, res: http.ServerResponse) => void,
    Partial<AnalysisRunnerConfig>,
  ][] = [
    ['5xx', (_req, res) => reply(res, 503, { 'retry-after': '1' }), {}],
    ['late answer', (_req, res) => void setTimeout(() => ok(res), 400), { attemptTimeoutMs: 80 }],
    ['reset', (req) => req.socket.destroy(), {}],
  ];
  for (const [name, handler, over] of cases) {
    const s = await server(handler);
    try {
      const record = await realRunner(s.url, over).run(dimmEccSnapshot(), declared);
      assert.equal(s.seen.length, 1, name);
      assert.equal(record.failure?.certainty, 'UNKNOWN', name);
      assert.equal(record.cost.complete, false, name);
    } finally {
      await s.close();
    }
  }
});

test('H-2: an explicit rate-limit response IS retried (definitively not processed), a refused connection too', async () => {
  const s = await server((_req, res, n) =>
    n === 1 ? reply(res, 429, { 'retry-after': '0' }) : ok(res),
  );
  try {
    const f = fakeClock();
    const record = await realRunner(s.url, { clock: f.clock }).run(dimmEccSnapshot(), declared);
    assert.equal(s.seen.length, 2);
    assert.equal(record.status, 'COMPLETED');
    assert.equal(record.cost.complete, true);
    assert.ok((record.cost.knownUsd ?? 0) > 0);
  } finally {
    await s.close();
  }
  const dead = await server(() => undefined);
  const url = dead.url;
  await dead.close();
  const f = fakeClock();
  const refused = await realRunner(url, { clock: f.clock }).run(dimmEccSnapshot(), declared);
  assert.equal(refused.failure?.category, 'CONNECTION_FAILED');
  assert.equal(refused.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  assert.equal(refused.usage.attempts, 2);
  assert.equal(refused.cost.knownUsd, 0);
  assert.equal(refused.cost.complete, true);
});

test('H-2: a second execution after an UNKNOWN outcome needs an explicit execution intent', async () => {
  let n = 0;
  const s = await server((req, res) => {
    n += 1;
    if (n === 1) req.socket.destroy();
    else ok(res);
  });
  try {
    const runner = realRunner(s.url);
    const first = await runner.run(dimmEccSnapshot(), declared);
    assert.equal(first.failure?.certainty, 'UNKNOWN');
    const blocked = await runner.run(dimmEccSnapshot(), declared);
    assert.equal(blocked.blocked?.reason, 'UNKNOWN_OUTCOME_UNRESOLVED');
    assert.equal(s.seen.length, 1, 'no provider request without an explicit intent');
    const wrong = await runner.run(dimmEccSnapshot(), {
      ...declared,
      intent: { kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME', previousAnalysisId: 'not-it' },
    });
    assert.equal(wrong.blocked?.reason, 'RE_EXECUTION_NOT_APPLICABLE');
    const again = await runner.run(dimmEccSnapshot(), {
      ...declared,
      intent: { kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME', previousAnalysisId: first.analysisId },
    });
    assert.equal(again.status, 'COMPLETED');
    assert.equal(s.seen.length, 2);
    assert.notEqual(again.analysisId, first.analysisId);
    const stale = await runner.run(dimmEccSnapshot(), {
      ...declared,
      intent: { kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME', previousAnalysisId: first.analysisId },
    });
    assert.equal(stale.blocked?.reason, 'RE_EXECUTION_NOT_APPLICABLE');
  } finally {
    await s.close();
  }
});

test('H-2: the same idempotency key after an unknown outcome returns that outcome instead of executing again', async () => {
  const s = await server((req) => req.socket.destroy());
  try {
    const runner = realRunner(s.url);
    const first = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' });
    const replay = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' });
    assert.deepEqual(replay, first);
    assert.equal(s.seen.length, 1);
  } finally {
    await s.close();
  }
});

test('M-6: cumulative cost accounting distinguishes unknown from zero, handles partial usage, and never retries past the budget', async () => {
  const partial = createAnalysisRunner({
    provider: new FakeProvider([
      completed(validOutput(), {
        usage: { inputTokens: 1_000, outputTokens: null, reasoningTokens: null, totalTokens: null },
      }),
    ]),
    model: 'm',
    pricing: PRICING,
  });
  const p = await partial.run(dimmEccSnapshot(), declared);
  assert.equal(p.cost.complete, false);
  assert.equal(p.cost.knownUsd, 0.002);
  assert.ok(p.cost.unknownExposureUsd > 0);
  const none = createAnalysisRunner({
    provider: new FakeProvider([
      completed(validOutput(), {
        usage: { inputTokens: null, outputTokens: null, reasoningTokens: null, totalTokens: null },
      }),
    ]),
    model: 'm',
    pricing: PRICING,
  });
  const n = await none.run(dimmEccSnapshot(), declared);
  assert.equal(n.cost.knownUsd, null);
  assert.equal(n.cost.complete, false);
  const full = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  }).run(dimmEccSnapshot(), declared);
  assert.equal(full.cost.complete, true);
  assert.equal(full.cost.knownUsd, 0.006);
  assert.equal(full.cost.unknownExposureUsd, 0);
  // Retries stop when the remaining budget cannot cover another attempt (cumulative over the whole execution).
  const ledger = new CostLedger(PRICING, 0.2, 10_000, 8_000);
  assert.equal(ledger.canAffordAnotherAttempt(), true);
  ledger.recordUnknownAttempt();
  assert.equal(
    ledger.canAffordAnotherAttempt(),
    true,
    'one unknown attempt leaves room under 0.2 USD',
  );
  ledger.recordUnknownAttempt();
  assert.equal(
    ledger.canAffordAnotherAttempt(),
    false,
    'two possibly-billed attempts leave no room for a third',
  );
  assert.equal(ledger.cost().complete, false);
  assert.equal(ledger.cost().knownUsd, null);
  assert.ok(ledger.cost().estimatedExposureUsd > 0.1);
  const mixed = new CostLedger(PRICING, 1, 10_000, 8_000);
  mixed.recordResponse({
    inputTokens: 1_000,
    outputTokens: 500,
    reasoningTokens: null,
    totalTokens: 1_500,
  });
  mixed.recordUnknownAttempt();
  assert.equal(mixed.cost().knownUsd, 0.007);
  assert.ok(mixed.cost().unknownExposureUsd > 0 && mixed.cost().estimatedExposureUsd > 0.007);
  assert.equal(mixed.usage().inputTokens, 1_000);
});

// =====================================================================================================================
// M-1 cancellation origin
// =====================================================================================================================

test('M-1: attempt timeout, caller cancellation and the execution deadline are reported separately', async () => {
  const hang = await server(() => undefined);
  try {
    const timeout = await realRunner(hang.url, { attemptTimeoutMs: 80 }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(timeout.failure?.category, 'ATTEMPT_TIMEOUT');
    assert.equal(timeout.failure?.cancellationOrigin, 'ATTEMPT_TIMEOUT');
    assert.equal(timeout.failure?.certainty, 'UNKNOWN');

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    const cancelled = await realRunner(hang.url).run(dimmEccSnapshot(), {
      ...declared,
      signal: controller.signal,
    });
    assert.equal(cancelled.failure?.category, 'CALLER_CANCELLED');
    assert.equal(cancelled.failure?.cancellationOrigin, 'CALLER');
    assert.equal(cancelled.failure?.certainty, 'UNKNOWN');

    const deadline = await realRunner(hang.url, { deadlineMs: 80, attemptTimeoutMs: 10_000 }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(deadline.failure?.category, 'DEADLINE_EXCEEDED');
    assert.equal(deadline.failure?.cancellationOrigin, 'EXECUTION_DEADLINE');
    assert.equal(deadline.failure?.certainty, 'UNKNOWN');
  } finally {
    await hang.close();
  }
  const s = await server((_req, res) => ok(res));
  try {
    const pre = new AbortController();
    pre.abort();
    const before = await realRunner(s.url).run(dimmEccSnapshot(), {
      ...declared,
      signal: pre.signal,
    });
    assert.equal(before.failure?.category, 'CALLER_CANCELLED');
    assert.equal(before.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
    assert.equal(s.seen.length, 0);
  } finally {
    await s.close();
  }
});

// =====================================================================================================================
// M-2 Retry-After
// =====================================================================================================================

test('M-2: a Retry-After of 120 seconds is honoured in full (numeric and HTTP-date forms)', async () => {
  for (const header of ['120', new Date(Date.now() + 120_000).toUTCString()]) {
    const s = await server((_req, res, n) =>
      n === 1 ? reply(res, 429, { 'retry-after': header }) : ok(res),
    );
    try {
      const f = fakeClock();
      const record = await realRunner(s.url, { clock: f.clock }).run(dimmEccSnapshot(), declared);
      assert.equal(s.seen.length, 2);
      assert.equal(record.status, 'COMPLETED');
      assert.ok(
        (f.waits[0] ?? 0) >= 118_000,
        `waited only ${String(f.waits[0])} ms for "${header}"`,
      );
    } finally {
      await s.close();
    }
  }
});

test('M-2: a Retry-After beyond the remaining deadline stops the run with an explicit result and no early retry', async () => {
  const s = await server((_req, res) => reply(res, 429, { 'retry-after': '120' }));
  try {
    const f = fakeClock();
    const record = await realRunner(s.url, { clock: f.clock, deadlineMs: 60_000 }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(s.seen.length, 1);
    assert.deepEqual(f.waits, []);
    assert.equal(record.failure?.category, 'RETRY_AFTER_EXCEEDS_DEADLINE');
    assert.equal(record.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
    assert.equal(record.failure?.retryAfterMs, 120_000);
  } finally {
    await s.close();
  }
});

// =====================================================================================================================
// M-3 units, M-4 context-only citations
// =====================================================================================================================

const fioManifest = () =>
  buildInputManifest({
    ...dimmEccSnapshot(),
    logs: [
      log(93, {
        name: 'fio.log',
        findings: [finding(1, { excerpt: 'L1: fio_seq_read threshold 5000 MB actual 4890 MB' })],
      }),
    ],
  });
const claim = (text: string, manifest = fioManifest(), keys = ['E2']) =>
  validateModelText(
    JSON.stringify(validOutput({ observations: [{ text, evidenceKeys: keys }] })),
    manifest,
  ).validation;

test('M-3: restating "4890 MB" as "4890 MB/s" is rejected; the same unit and a missing unit are accepted', () => {
  const bad = claim('The fio read reached 4890 MB/s.');
  assert.equal(bad.status, 'REJECTED');
  assert.ok(bad.issues.some((i) => i.id === 'V04' && i.code === 'UNIT_NOT_SUPPORTED_BY_EVIDENCE'));
  assert.equal(
    claim('The fio read reached 4890 MB against a threshold of 5000 MB.').status,
    'VALID',
  );
  assert.equal(claim('The value 4890 was logged.').status, 'VALID');
  for (const text of [
    'It read 4890 GB.',
    'It read 4890 Mbps.',
    'It read 4890 ms.',
    'It read 4890C.',
  ]) {
    const verdict = claim(text);
    assert.equal(verdict.status, 'REJECTED', text);
  }
});

test('M-3: no unit is inferred for a bare number, a timestamp or a counter', () => {
  const dmesg = buildInputManifest(dimmEccSnapshot());
  const verdict = validateModelText(
    JSON.stringify(
      validOutput({
        observations: [
          { text: 'The kernel line is stamped 812.3 s after boot.', evidenceKeys: ['E4'] },
        ],
      }),
    ),
    dmesg,
  ).validation;
  assert.equal(verdict.status, 'REJECTED');
});

test('M-4: a diagnostic hypothesis that cites only the batch context is rejected', () => {
  const manifest = buildInputManifest(dimmEccSnapshot());
  const v = validateModelText(
    JSON.stringify(validOutput({ hypotheses: [hypothesisOf({ supportingKeys: ['E1'] })] })),
    manifest,
  ).validation;
  assert.equal(v.status, 'REJECTED');
  assert.ok(
    v.issues.some((i) => i.id === 'V03' && i.code === 'HYPOTHESIS_WITHOUT_SOURCE_EVIDENCE'),
  );
});

test('M-4: an observation citing only E1 is rejected, whatever it says; E1 may accompany a source citation', () => {
  const manifest = buildInputManifest(dimmEccSnapshot());
  for (const text of [
    'The kernel reported an error on the unit.',
    'The batch identity status is declared but unverified.',
  ]) {
    const bad = validateModelText(
      JSON.stringify(validOutput({ observations: [{ text, evidenceKeys: ['E1'] }] })),
      manifest,
    ).validation;
    assert.equal(bad.status, 'REJECTED', text);
    assert.ok(
      bad.issues.some((i) => i.code === 'CONTEXT_ONLY_CITATION'),
      text,
    );
  }
  const good = validateModelText(
    JSON.stringify(
      validOutput({
        observations: [
          { text: 'The SEL records an uncorrectable ECC event.', evidenceKeys: ['E1', 'E2'] },
        ],
      }),
    ),
    manifest,
  ).validation;
  assert.notEqual(good.status, 'REJECTED');
});

// =====================================================================================================================
// M-5 rejected output isolation, M-7 snapshot validation
// =====================================================================================================================

test('M-5: a rejected output is never exposed as the accepted output', async () => {
  const records = [
    await createAnalysisRunner({
      provider: new FakeProvider([
        completed(validOutput({ summary: 'The root cause is the module.' })),
      ]),
      model: 'm',
      pricing: PRICING,
    }).run(dimmEccSnapshot(), declared),
    await createAnalysisRunner({
      provider: new FakeProvider([completed('{"not":"the schema"}')]),
      model: 'm',
      pricing: PRICING,
    }).run(dimmEccSnapshot(), declared),
  ];
  for (const r of records) {
    assert.equal(r.validationStatus, 'REJECTED');
    assert.equal(r.output, null);
    assert.deepEqual(r.resolvedCitations, []);
    assert.equal(r.rejectedOutput?.untrusted, true);
    assert.match(r.rejectedOutput?.sha256 ?? '', /^[0-9a-f]{64}$/);
    assert.ok(r.validation !== null && r.validation.issues.length > 0);
    // Serialising the record and reading the conventional field yields nothing presentable.
    assert.equal((JSON.parse(JSON.stringify(r)) as { output: unknown }).output, null);
  }
});

test('M-5: rejected text that carries a secret is withheld entirely', async () => {
  const leaking = JSON.stringify(
    validOutput({
      summary: 'Use password="Sup3rSecretValue" to log in.',
      observations: [{ text: 'x', evidenceKeys: ['E99'] }],
    }),
  );
  const r = await createAnalysisRunner({
    provider: new FakeProvider([completed(leaking)]),
    model: 'm',
    pricing: PRICING,
  }).run(dimmEccSnapshot(), declared);
  assert.equal(r.validationStatus, 'REJECTED');
  assert.equal(r.rejectedOutput?.untrustedText, null);
  assert.equal(r.rejectedOutput?.withheld, 'SENSITIVE_CONTENT');
  assert.ok(!JSON.stringify(r).includes('Sup3rSecretValue'));
});

test('M-5: an accepted output is exposed and a rejected one is not (discriminated by validationStatus)', async () => {
  const good = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  }).run(dimmEccSnapshot(), declared);
  assert.equal(good.validationStatus, 'VALID');
  assert.ok(good.output !== null && good.rejectedOutput === null);
});

test('M-7: a malformed snapshot is refused with a typed validation error, never a TypeError', async () => {
  const runner = createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  });
  const base = dimmEccSnapshot();
  const bad: [string, unknown][] = [
    ['not an object', null],
    ['missing batch id', { ...base, batchId: undefined }],
    ['logs not an array', { ...base, logs: 'x' }],
    ['log without findings array', { ...base, logs: [{ ...base.logs[0], findings: undefined }] }],
    [
      'nested field of the wrong type',
      {
        ...base,
        logs: [{ ...base.logs[0], findings: [{ ...base.logs[0]?.findings[0], lineStart: 'one' }] }],
      },
    ],
    [
      'invalid severity',
      {
        ...base,
        logs: [{ ...base.logs[0], findings: [{ ...base.logs[0]?.findings[0], severity: 'HUGE' }] }],
      },
    ],
    [
      'missing evidence reference id',
      {
        ...base,
        logs: [
          {
            ...base.logs[0],
            findings: [{ ...base.logs[0]?.findings[0], evidenceReferenceId: '' }],
          },
        ],
      },
    ],
    [
      'duplicate evidence reference ids',
      {
        ...base,
        logs: [
          { ...base.logs[0], findings: [base.logs[0]?.findings[0], base.logs[0]?.findings[0]] },
        ],
      },
    ],
    [
      'inverted line range',
      {
        ...base,
        logs: [
          {
            ...base.logs[0],
            findings: [{ ...base.logs[0]?.findings[0], lineStart: 9, lineEnd: 2 }],
          },
        ],
      },
    ],
    [
      'oversized excerpt',
      {
        ...base,
        logs: [
          {
            ...base.logs[0],
            findings: [{ ...base.logs[0]?.findings[0], excerpt: 'x'.repeat(50_000) }],
          },
        ],
      },
    ],
    ['malformed metadata', { ...base, serialNumberDeclared: 42 }],
    ['unknown identity status', { ...base, identityStatus: 'VERIFIED' }],
  ];
  for (const [name, snapshot] of bad) {
    await assert.rejects(
      runner.run(snapshot as never, declared),
      (error: unknown) => {
        assert.ok(
          error instanceof SnapshotValidationError,
          `${name}: expected SnapshotValidationError, got ${String((error as Error)?.constructor?.name)}`,
        );
        assert.ok(
          error.issues.length > 0 &&
            error.issues.every((i) => i.path.startsWith('$') && i.code.length > 0),
          name,
        );
        assert.ok(!(error instanceof TypeError));
        return true;
      },
      name,
    );
  }
});

test('L-6: the analysis id can be created before execution and is used by the record', async () => {
  const provider = new FakeProvider([completed(validOutput())]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  const record = await runner.run(nvmeSatSnapshot(), {
    ...declared,
    analysisId: '01900000-0000-7000-8000-000000000001',
  });
  assert.equal(record.analysisId, '01900000-0000-7000-8000-000000000001');
});
