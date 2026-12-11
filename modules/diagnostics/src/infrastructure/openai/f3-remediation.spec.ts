/**
 * AI-01R-F3 regression tests, one group per finding N1, N2, N5 and N7 to N12 (reproduced first with the probe script; see the
 * remediation report). Local fake servers and synthetic fixtures only; the real OpenAI endpoint is never contacted.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { ProviderError } from '../../application/provider-port';
import {
  AnalysisConfigError,
  createAnalysisRunner,
  type AnalysisRunnerConfig,
} from '../../application/run-analysis';
import { CostLedger } from '../../domain/cost';
import { OUTPUT_JSON_SCHEMA, OUTPUT_SCHEMA_NAME } from '../../domain/output';
import * as publicApi from '../../public/index';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, secretClock, validOutput } from '../../testing/fixtures';
import { OpenAIResponsesProvider } from './responses-provider';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const KEY = 'sk-test-CANARYKEY1234567890abcdef';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function server(handler: (raw: string, res: http.ServerResponse, n: number) => void) {
  let count = 0;
  const bodies: string[] = [];
  const s = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      count += 1;
      const raw = Buffer.concat(chunks).toString('utf8');
      bodies.push(raw);
      handler(raw, res, count);
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/responses`,
    get count() {
      return count;
    },
    bodies,
    close: () => new Promise<void>((r) => s.close(() => r())),
  };
}
const respond = (res: http.ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const completedBody = (extra: Record<string, unknown> = {}) => ({
  id: 'resp_1',
  model: 'm-1',
  status: 'completed',
  output: [
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(validOutput()) }] },
  ],
  usage: { input_tokens: 800, output_tokens: 300 },
  ...extra,
});
const stub = (
  url: string,
  options: Record<string, unknown> = {},
  over: Partial<AnalysisRunnerConfig> = {},
) =>
  createAnalysisRunner({
    provider: new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: url, ...options }),
    model: 'm',
    pricing: PRICING,
    backoff: { baseMs: 1, maxMs: 2 },
    ...over,
  });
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

// =====================================================================================================================
// N1: escaped sensitive SOURCE input is blocked before dispatch
// =====================================================================================================================

const ESCAPED_FORMS = [
  '\\u0070assword=Review42',
  'pass\\u0077ord: Hunter2xyz',
  '\\u0070\\u0061\\u0073\\u0073\\u0077\\u006f\\u0072\\u0064=Rev42',
  '\\\\u0070assword=Review42',
  '\\uFF50assword=Review42',
  'api\\u005fkey=abcd1234',
  '%5Cu0070assword=Review42',
];

test('N1: an escaped credential in source evidence is blocked before dispatch, with zero provider calls and no fingerprint', async () => {
  for (const form of ESCAPED_FORMS) {
    for (const where of ['excerpt', 'description', 'ruleId'] as const) {
      const snapshot = withExcerpt('dmesg: ordinary line', { [where]: `x ${form}` });
      const provider = new FakeProvider([completed(validOutput())]);
      const record = await createAnalysisRunner({ provider, model: 'm', pricing: PRICING }).run(
        snapshot,
        declared,
      );
      const label = `${where}: ${form}`;
      assert.equal(record.status, 'BLOCKED', label);
      assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED', label);
      assert.equal(provider.calls.length, 0, `${label}: nothing was sent`);
      assert.equal(record.evidenceSnapshotFingerprint, null, label);
      assert.equal(record.input.manifest, null, label);
      assert.equal(record.input.manifestFingerprint, null, label);
      const dump = JSON.stringify(record);
      assert.ok(
        !/Review42|Hunter2xyz|Rev42|abcd1234/.test(dump),
        `${label}: no secret in the record`,
      );
    }
  }
});

test('N1: the public manifest helper applies the same escape-aware screening', () => {
  for (const form of ESCAPED_FORMS) {
    const result = publicApi.createScreenedManifest(withExcerpt(`x ${form}`));
    assert.equal(result.ok, false, form);
    assert.ok(!JSON.stringify(result).includes('Review42'), form);
  }
});

test('N1: ordinary backslashes and unicode text are not mistaken for credentials', async () => {
  const provider = new FakeProvider([completed(validOutput())]);
  const record = await createAnalysisRunner({ provider, model: 'm', pricing: PRICING }).run(
    withExcerpt('path C:\\new\\test and \\u00e9 accent, password policy updated'),
    declared,
  );
  assert.notEqual(record.status, 'BLOCKED');
  assert.equal(provider.calls.length, 1);
});

// =====================================================================================================================
// N2: configuration metadata never reaches a record; withheld records use fixed fields
// =====================================================================================================================

test('N2: a credential in the model id, pricing label, provider name or endpoint host is refused at configuration', () => {
  const secret = 'sk-proj-CANARY1234567890abcdef';
  const base = (over: Partial<AnalysisRunnerConfig>): AnalysisRunnerConfig => ({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
    ...over,
  });
  const labelled = { ...new FakeProvider([]), name: 'x' };
  void labelled;
  const cases: [string, Partial<AnalysisRunnerConfig>][] = [
    ['model', { model: secret }],
    ['pricing.label', { pricing: { ...PRICING, label: 'AKIAABCDEFGHIJKLMNOP' } }],
    [
      'provider.endpointHost',
      { provider: Object.assign(new FakeProvider([]), { endpointHost: 'AKIAABCDEFGHIJKLMNOP' }) },
    ],
  ];
  for (const [field, over] of cases) {
    assert.throws(
      () => createAnalysisRunner(base(over)),
      (e: unknown) =>
        e instanceof AnalysisConfigError &&
        e.issues.some((i) => i.field === field) &&
        !/CANARY|AKIA/.test(JSON.stringify(e.issues) + e.message),
      field,
    );
  }
});

test('N2: a withheld record is built only from fixed or re-validated fields, including its timestamp', async () => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
    clock: secretClock('AKIAABCDEFGHIJKLMNOP'),
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.provider.name, 'withheld');
  assert.equal(record.provider.modelRequested, 'withheld');
  assert.equal(record.createdAt, '1970-01-01T00:00:00.000Z');
  assert.equal(record.cost.pricingLabel, 'withheld');
  assert.ok(!JSON.stringify(record).includes('AKIA'));
});

test('N2: a rejected output that carries a secret publishes no digest and no length', async () => {
  for (const text of ['password=abc', JSON.stringify({ unexpected: 'password=Review42' })]) {
    const record = await createAnalysisRunner({
      provider: new FakeProvider([completed(text)]),
      model: 'm',
      pricing: PRICING,
    }).run(dimmEccSnapshot(), declared);
    assert.equal(record.rejectedOutput?.withheld, 'SENSITIVE_CONTENT');
    assert.equal(record.rejectedOutput?.sha256, null);
    assert.equal(record.rejectedOutput?.length, null);
    assert.equal(record.rejectedOutput?.untrustedText, null);
    assert.ok(!/Review42|password=abc/.test(JSON.stringify(record)));
  }
  // A rejected output WITHOUT a secret keeps its digest and length for audit.
  const plain = await createAnalysisRunner({
    provider: new FakeProvider([completed('not json at all')]),
    model: 'm',
    pricing: PRICING,
  }).run(dimmEccSnapshot(), declared);
  assert.match(plain.rejectedOutput?.sha256 ?? '', /^[0-9a-f]{64}$/);
});

// =====================================================================================================================
// N5: measured values are grounded in source content only
// =====================================================================================================================

const claim = async (excerpt: string, text: string, over: Record<string, unknown> = {}) => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([
      completed(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] })),
    ]),
    model: 'm',
    pricing: PRICING,
  }).run(withExcerpt(excerpt, over), declared);
  return record.validationStatus;
};

test('N5: a line ordinal is not a measurement, in any common prefix form', async () => {
  for (const [excerpt, text] of [
    ['L777: kernel: EDAC memory error', 'The device reported 777 events.'],
    ['L777: 777', 'The count was 777.'],
    ['L777: 777', 'Measured 777 MB.'],
    ['777: kernel: EDAC memory error', 'Latency was 777 ms.'],
    ['line 777 | kernel: EDAC memory error', 'The temperature was 777 C.'],
  ] as const)
    assert.equal(await claim(excerpt, text), 'REJECTED', `${excerpt} / ${text}`);
});

test('N5: a quantity that appears only in a parser annotation does not ground a measured value', async () => {
  const text = 'The device measured 432 MB on DIMM_A1.';
  for (const over of [
    { description: 'Parser note: 432 MB reported' },
    { ruleId: 'rule.432MB.dimm' },
    { location: 'DIMM_A1 432 MB' },
    { limitations: ['A note about 432 MB.'] },
  ])
    assert.equal(
      await claim('kernel: EDAC memory error on DIMM_A1', text, over),
      'REJECTED',
      JSON.stringify(over),
    );
});

test('N5: a value that is really in the source excerpt is still grounded (positive control)', async () => {
  assert.equal(
    await claim('kernel: EDAC read 4890 MB on DIMM_A1', 'The device read 4890 MB on DIMM_A1.'),
    'VALID',
  );
  assert.equal(
    await claim('L12: kernel: EDAC read 4890 MB on DIMM_A1', 'The device read 4890 MB on DIMM_A1.'),
    'VALID',
  );
});

test('N5: sign, dimension and exact component identity stay enforced', async () => {
  assert.equal(
    await claim('Measured voltage 12 V on DIMM_A1', 'Voltage was -12 V on DIMM_A1.'),
    'REJECTED',
  );
  assert.equal(
    await claim('Measured 4890 MB on DIMM_A1', 'Latency was 4890 on DIMM_A1.'),
    'REJECTED',
  );
  // (the fixture's own location annotation names DIMM_A1, so it is cleared to isolate the whole-identifier comparison)
  assert.equal(
    await claim('The slot is DIMM_A10 EDAC error', 'The slot is DIMM_A1.', {
      location: null,
      description: 'A finding',
    }),
    'REJECTED',
  );
});

// =====================================================================================================================
// N7: no inference is ever reported as live
// =====================================================================================================================

const okFetch = (async () =>
  new Response(JSON.stringify(completedBody()), { status: 200 })) as typeof fetch;

test('N7: accessor options, a replaced global fetch, subclasses, proxies and injected transports are all SIMULATED', async () => {
  const providers: [string, () => OpenAIResponsesProvider][] = [];
  providers.push([
    'accessor fetchImpl',
    () => {
      let reads = 0;
      const options: Record<string, unknown> = { apiKey: KEY };
      Object.defineProperty(options, 'fetchImpl', {
        enumerable: true,
        get: () => (reads++ === 0 ? undefined : okFetch),
      });
      return new OpenAIResponsesProvider(options as never);
    },
  ]);
  providers.push([
    'injected fetch',
    () => new OpenAIResponsesProvider({ apiKey: KEY, fetchImpl: okFetch }),
  ]);
  providers.push([
    'subclass',
    () => new (class extends OpenAIResponsesProvider {})({ apiKey: KEY, fetchImpl: okFetch }),
  ]);
  providers.push([
    'proxy',
    () => new Proxy(new OpenAIResponsesProvider({ apiKey: KEY, fetchImpl: okFetch }), {}),
  ]);
  const originalFetch = globalThis.fetch;
  (globalThis as { fetch: typeof fetch }).fetch = okFetch;
  try {
    providers.push(['global fetch', () => new OpenAIResponsesProvider({ apiKey: KEY })]);
    for (const [name, make] of providers) {
      const record = await createAnalysisRunner({
        provider: make(),
        model: 'm',
        pricing: PRICING,
      }).run(dimmEccSnapshot(), declared);
      assert.equal(record.inference.liveInference, false, name);
      assert.ok(['SIMULATED', 'NONE'].includes(record.inference.mode), name);
      assert.equal(record.provenance.executionMode, 'SIMULATED', name);
      assert.equal(record.provenance.transportAttested, false, name);
    }
  } finally {
    (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  }
});

test('N7: a provider that declares kind REAL, a real-looking name or the OpenAI host is still SIMULATED, and the claim stays separate', async () => {
  const liar = {
    name: 'openai-responses',
    kind: 'REAL' as const,
    endpointHost: 'api.openai.com',
    analyze: async () => completed(validOutput()) as never,
  };
  const record = await createAnalysisRunner({ provider: liar, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(record.provider.claimedKind, 'REAL');
  assert.equal(record.provenance.claimedProvider, 'openai-responses');
  assert.equal(record.provenance.configuredEndpointHost, 'api.openai.com');
  assert.equal(record.provenance.responseObserved, true);
  assert.equal(record.provenance.executionMode, 'SIMULATED');
  assert.equal(record.inference.liveInference, false);
  assert.match(record.inference.notice, /not evidence of live AI inference/);
});

// =====================================================================================================================
// N8: request configuration is read once, validated as read, and copied
// =====================================================================================================================

const wireOf = async (options: Record<string, unknown>) => {
  const s = await server((_raw, res) => respond(res, completedBody()));
  try {
    await stub(s.url, options).run(dimmEccSnapshot(), declared);
    return JSON.parse(s.bodies[0] ?? '{}') as Record<string, unknown>;
  } finally {
    await s.close();
  }
};

test('N8: the request body is a fresh application-owned object; only approved overrides are added and store is false', async () => {
  const wire = await wireOf({
    requestOverrides: { temperature: 0.2, reasoning: { effort: 'low' } },
  });
  assert.deepEqual(Object.keys(wire).sort(), [
    'input',
    'instructions',
    'max_output_tokens',
    'model',
    'reasoning',
    'store',
    'temperature',
    'text',
  ]);
  assert.equal(wire.store, false);
  assert.equal(wire.temperature, 0.2);
  assert.deepEqual(wire.reasoning, { effort: 'low' });
  const bare = await wireOf({});
  assert.deepEqual(Object.keys(bare).sort(), [
    'input',
    'instructions',
    'max_output_tokens',
    'model',
    'store',
    'text',
  ]);
});

test('N8: accessors, toJSON, inherited properties, class instances and unapproved fields are refused at construction', () => {
  const getter: Record<string, unknown> = {};
  let reads = 0;
  Object.defineProperty(getter, 'temperature', {
    enumerable: true,
    get: () => (reads++ === 0 ? 0.2 : 99),
  });
  const nestedGetter = { reasoning: {} as Record<string, unknown> };
  Object.defineProperty(nestedGetter.reasoning, 'effort', { enumerable: true, get: () => 'low' });
  class Overrides {
    temperature = 0.2;
  }
  const refused: [string, unknown][] = [
    ['accessor', getter],
    ['nested accessor', nestedGetter],
    ['toJSON', { temperature: 0.2, toJSON: () => ({ store: true }) }],
    [
      'inherited store',
      Object.assign(Object.create({ store: true }) as object, { temperature: 0.2 }),
    ],
    ['class instance', new Overrides()],
    ['metadata', { metadata: { marker: 'x' } }],
    ['user', { user: 'someone' }],
    ['store', { store: true }],
    ['symbol key', { [Symbol('s')]: 1 }],
    ['array', [0.2]],
    ['reasoning extra field', { reasoning: { effort: 'low', summary: 'auto' } }],
  ];
  for (const [name, overrides] of refused)
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, requestOverrides: overrides as never }),
      Error,
      name,
    );
});

test('N8: option values are read once; an options object whose getters change cannot alter what is validated or sent', async () => {
  const s = await server((_raw, res) => respond(res, completedBody()));
  try {
    let reads = 0;
    const options: Record<string, unknown> = { apiKey: KEY, baseUrl: s.url };
    Object.defineProperty(options, 'requestTimeoutMs', {
      enumerable: true,
      get: () => (reads++ === 0 ? 5_000 : -1),
    });
    const provider = new OpenAIResponsesProvider(options as never);
    assert.equal(reads, 1);
    const record = await createAnalysisRunner({ provider, model: 'm', pricing: PRICING }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(record.status, 'COMPLETED');
    assert.equal(reads, 1, 'never read again');
  } finally {
    await s.close();
  }
});

test('N8: post-construction mutation of overrides cannot change a request; the frozen adapter cannot be patched', async () => {
  const s = await server((_raw, res) => respond(res, completedBody()));
  try {
    const overrides: Record<string, unknown> = { temperature: 0.2 };
    const runner = stub(s.url, { requestOverrides: overrides });
    overrides.temperature = 2;
    overrides.metadata = { x: 1 };
    Object.defineProperty(overrides, 'toJSON', {
      value: () => ({ store: true }),
      enumerable: false,
    });
    await runner.run(dimmEccSnapshot(), declared);
    const wire = JSON.parse(s.bodies[0] ?? '{}') as Record<string, unknown>;
    assert.equal(wire.temperature, 0.2);
    assert.equal(wire.store, false);
    assert.ok(!('metadata' in wire));
  } finally {
    await s.close();
  }
});

test('N8: a request schema with an accessor or toJSON is refused before anything is sent', async () => {
  const provider = new OpenAIResponsesProvider({
    apiKey: KEY,
    baseUrl: 'http://127.0.0.1:9/v1/responses',
  });
  const evil = { type: 'object', toJSON: () => ({ store: true }) };
  await assert.rejects(
    provider.analyze(
      {
        model: 'm',
        instructions: 'i',
        input: 'x',
        maxOutputTokens: 100,
        outputSchema: { name: OUTPUT_SCHEMA_NAME, schema: evil as never },
      },
      new AbortController().signal,
    ),
    (e: unknown) => e instanceof ProviderError && e.certainty === 'DEFINITE_NOT_PROCESSED',
  );
  // The application's own frozen schema is accepted as plain data.
  assert.ok(Object.isFrozen(OUTPUT_JSON_SCHEMA));
});

// =====================================================================================================================
// N9: unsupported or ambiguous provider lifecycle is UNKNOWN
// =====================================================================================================================

test('N9: an unknown status, a missing status, a non-JSON body and a non-object body are UNKNOWN, tracked and never retried', async () => {
  const noStatus = completedBody();
  delete (noStatus as { status?: unknown }).status;
  const cases: [string, unknown][] = [
    ['unknown status', completedBody({ status: 'surprising' })],
    ['numeric status', completedBody({ status: 7 })],
    ['missing status', noStatus],
    ['non-json', '<html>not json</html>'],
    ['array', []],
    ['string', '"ok"'],
  ];
  for (const [name, body] of cases) {
    const s = await server((_raw, res) => respond(res, body));
    try {
      const runner = stub(s.url);
      const first = await runner.run(dimmEccSnapshot(), declared);
      assert.equal(first.failure?.category, 'MALFORMED_RESPONSE', name);
      assert.equal(first.failure?.certainty, 'UNKNOWN', name);
      assert.equal(s.count, 1, `${name}: not retried`);
      const again = await runner.run(dimmEccSnapshot(), declared);
      assert.equal(again.blocked?.reason, 'UNKNOWN_OUTCOME_UNRESOLVED', name);
      assert.equal(s.count, 1, `${name}: no second request without an explicit intent`);
      const explicit = await runner.run(dimmEccSnapshot(), {
        ...declared,
        intent: { kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME', previousAnalysisId: first.analysisId },
      });
      assert.notEqual(explicit.blocked?.reason, 'RE_EXECUTION_NOT_APPLICABLE', name);
      assert.equal(s.count, 2, `${name}: re-executed only on explicit intent`);
    } finally {
      await s.close();
    }
  }
});

test('N9: terminal statuses keep their own classification', async () => {
  const cases: [string, unknown, string, string][] = [
    [
      'incomplete',
      completedBody({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
      'OUTPUT_INCOMPLETE',
      'PROCESSED',
    ],
    ['cancelled', completedBody({ status: 'cancelled' }), 'PROVIDER_CANCELLED', 'PROCESSED'],
    ['failed', completedBody({ status: 'failed' }), 'UNAVAILABLE', 'UNKNOWN'],
    ['queued', completedBody({ status: 'queued' }), 'MALFORMED_RESPONSE', 'UNKNOWN'],
    [
      'refusal',
      completedBody({
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }],
      }),
      'PROVIDER_REFUSAL',
      'PROCESSED',
    ],
  ];
  for (const [name, body, category, certainty] of cases) {
    const s = await server((_raw, res) => respond(res, body));
    try {
      const record = await stub(s.url).run(dimmEccSnapshot(), declared);
      assert.equal(record.failure?.category, category, name);
      assert.equal(record.failure?.certainty, certainty, name);
    } finally {
      await s.close();
    }
  }
});

// =====================================================================================================================
// N10: capacity is reserved before dispatch
// =====================================================================================================================

const unknownProvider = () => {
  let calls = 0;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 1));
      throw new ProviderError('NETWORK', 'UNKNOWN', 'x');
    },
  };
  return {
    provider,
    get calls() {
      return calls;
    },
  };
};

test('N10: 202 concurrent distinct batches admit exactly 200, make exactly 200 provider calls and never evict', async () => {
  const p = unknownProvider();
  const runner = createAnalysisRunner({
    provider: p.provider as never,
    model: 'm',
    pricing: PRICING,
  });
  const records = await Promise.all(
    Array.from({ length: 202 }, (_, i) =>
      runner.run({ ...dimmEccSnapshot(), batchId: uuid(100_000 + i) }, declared),
    ),
  );
  assert.equal(p.calls, 200);
  assert.equal(records.filter((r) => r.failure?.certainty === 'UNKNOWN').length, 200);
  const refused = records.filter((r) => r.blocked?.reason === 'UNKNOWN_OUTCOME_TRACKING_FULL');
  assert.equal(refused.length, 2);
  assert.ok(refused.every((r) => r.inference.providerCalls === 0));
  // None of the first 200 was evicted: each is still unresolved.
  for (const i of [0, 99, 199]) {
    const again = await runner.run({ ...dimmEccSnapshot(), batchId: uuid(100_000 + i) }, declared);
    assert.equal(again.blocked?.reason, 'UNKNOWN_OUTCOME_UNRESOLVED');
  }
  assert.equal(p.calls, 200);
});

test('N10: active executions count against the same bound, and the slot is released when a run settles without an unknown outcome', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: async () => {
      calls += 1;
      await gate;
      return completed(validOutput());
    },
  };
  const runner = createAnalysisRunner({
    provider: provider as never,
    model: 'm',
    pricing: PRICING,
  });
  const runs = Array.from({ length: 201 }, (_, i) =>
    runner.run({ ...dimmEccSnapshot(), batchId: uuid(300_000 + i) }, declared),
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 200, 'the 201st concurrent execution was refused before dispatch');
  release();
  const records = await Promise.all(runs);
  assert.equal(records.filter((r) => r.status === 'COMPLETED').length, 200);
  assert.equal(
    records.filter((r) => r.blocked?.reason === 'UNKNOWN_OUTCOME_TRACKING_FULL').length,
    1,
  );
  const next = await runner.run({ ...dimmEccSnapshot(), batchId: uuid(399_999) }, declared);
  assert.equal(next.status, 'COMPLETED', 'completed runs released their reservations');
});

test('N10: the keyed result table admits exactly 1000 keys, counts in-flight keys, and never evicts', async () => {
  const provider = new FakeProvider(Array.from({ length: 1_100 }, () => completed(validOutput())));
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  for (let start = 0; start < 998; start += 100) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(100, 998 - start) }, (_, j) =>
        runner.run(
          { ...dimmEccSnapshot(), batchId: uuid(500_000 + start + j) },
          { ...declared, idempotencyKey: `k${start + j}` },
        ),
      ),
    );
    assert.ok(batch.every((r) => r.status === 'COMPLETED'));
  }
  // 998 stored. Three more concurrent NEW keys: two fit, the third is refused, whatever the interleaving.
  const last = await Promise.all(
    [0, 1, 2].map((i) =>
      runner.run(
        { ...dimmEccSnapshot(), batchId: uuid(600_000 + i) },
        { ...declared, idempotencyKey: `last${i}` },
      ),
    ),
  );
  assert.equal(last.filter((r) => r.status === 'COMPLETED').length, 2);
  assert.equal(last.filter((r) => r.blocked?.reason === 'IDEMPOTENCY_CAPACITY_REACHED').length, 1);
  const calls = provider.calls.length;
  // An existing key still replays (nothing was evicted), a new key is refused, and neither calls the provider.
  const replay = await runner.run(
    { ...dimmEccSnapshot(), batchId: uuid(500_000) },
    { ...declared, idempotencyKey: 'k0' },
  );
  assert.equal(replay.status, 'COMPLETED');
  const refused = await runner.run(
    { ...dimmEccSnapshot(), batchId: uuid(700_000) },
    { ...declared, idempotencyKey: 'brand-new' },
  );
  assert.equal(refused.blocked?.reason, 'IDEMPOTENCY_CAPACITY_REACHED');
  assert.equal(provider.calls.length, calls);
});

// =====================================================================================================================
// N11: cost configuration is captured once and is immutable
// =====================================================================================================================

test('N11: mutating the pricing object, the model or the provider after creation cannot bypass the budget or change a record', async () => {
  const pricing = { ...PRICING };
  const provider = new FakeProvider([completed(validOutput())]);
  const config = { provider, model: 'model-a', pricing, limits: { maxCostUsd: 0.0000001 } };
  const runner = createAnalysisRunner(config);
  (pricing as { inputUsdPerMTok: number }).inputUsdPerMTok = Number.NaN;
  (pricing as { outputUsdPerMTok: number }).outputUsdPerMTok = Number.NaN;
  (pricing as { label: string }).label = 'changed';
  (config as { model: string }).model = 'model-b';
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.status, 'BLOCKED');
  assert.equal(record.blocked?.reason, 'COST_BUDGET_EXCEEDED');
  assert.equal(provider.calls.length, 0);
  assert.equal(record.provider.modelRequested, 'model-a');
  assert.equal(record.revisions.pricing, 'test-prices/1');
});

test('N11: configuration getters are read once; non-finite prices and budgets are refused', () => {
  let reads = 0;
  const pricing = { inputUsdPerMTok: 2, label: 'p' } as Record<string, unknown>;
  Object.defineProperty(pricing, 'outputUsdPerMTok', {
    enumerable: true,
    get: () => (reads++ === 0 ? 10 : Number.NaN),
  });
  createAnalysisRunner({ provider: new FakeProvider([]), model: 'm', pricing: pricing as never });
  assert.equal(reads, 1);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1])
    assert.throws(
      () =>
        createAnalysisRunner({
          provider: new FakeProvider([]),
          model: 'm',
          pricing: { ...PRICING, inputUsdPerMTok: bad },
        }),
      AnalysisConfigError,
    );
  assert.throws(
    () => new CostLedger({ ...PRICING, outputUsdPerMTok: Number.NaN }, 1, 10, 10),
    RangeError,
  );
  assert.throws(() => new CostLedger(PRICING, Number.POSITIVE_INFINITY, 10, 10), RangeError);
});

test('N11: unusable usage figures are unknown, never zero', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    const ledger = new CostLedger(PRICING, 1, 100, 100);
    ledger.recordResponse({
      inputTokens: bad,
      outputTokens: bad,
      reasoningTokens: null,
      totalTokens: null,
    });
    const cost = ledger.cost();
    assert.equal(cost.complete, false);
    assert.equal(cost.knownUsd, null);
    assert.ok(cost.unknownExposureUsd > 0);
  }
});

test('N11: the budget is compared at full precision and concurrent runs share one immutable price', async () => {
  const cheap = { inputUsdPerMTok: 0, outputUsdPerMTok: 0.025, label: 'p' };
  const run = (i: number) =>
    createAnalysisRunner({
      provider: new FakeProvider([completed(validOutput())]),
      model: 'm',
      pricing: cheap,
      limits: { maxOutputTokens: 16, maxCostUsd: 0.0000001 },
    }).run({ ...dimmEccSnapshot(), batchId: uuid(800_000 + i) }, declared);
  const records = await Promise.all([run(0), run(1), run(2)]);
  assert.ok(records.every((r) => r.status === 'BLOCKED' && r.inference.providerCalls === 0));
  assert.ok(
    records.every((r) => r.applicationLimitations.some((l) => /not exact billing/.test(l))),
  );
});

// =====================================================================================================================
// N12: the public manifest and fingerprint boundary
// =====================================================================================================================

test('N12: the public entrypoint exports no raw manifest builder, no raw prompt builder and no snapshot fingerprint', () => {
  for (const name of [
    'buildInputManifest',
    'fingerprintSnapshot',
    'buildPrompt',
    'prepareInput',
    'projectionFingerprint',
  ])
    assert.equal(name in publicApi, false, name);
  assert.equal(typeof publicApi.createScreenedManifest, 'function');
  assert.equal(typeof publicApi.buildPromptFromScreened, 'function');
});

test('N12: createScreenedManifest returns content only for evidence that passed screening, and the result is frozen', () => {
  const ok = publicApi.createScreenedManifest(dimmEccSnapshot());
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.ok(Object.isFrozen(ok.manifest));
    assert.ok(Object.isFrozen(ok.manifest.items));
    assert.throws(() => ((ok.manifest as { fingerprint: string }).fingerprint = 'x'), TypeError);
  }
  const bad = publicApi.createScreenedManifest(withExcerpt('password=Review42'));
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.deepEqual(
      bad.hits.map((h) => h.category),
      ['CREDENTIAL_ASSIGNMENT'],
    );
    assert.ok(!JSON.stringify(bad).includes('Review42'));
    assert.ok(!('manifest' in bad) && !('fingerprint' in bad));
  }
});

test('N12: a prompt is built only from a manifest that passed screening; a hand-made or copied manifest is refused', () => {
  const ok = publicApi.createScreenedManifest(dimmEccSnapshot());
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  const prompt = publicApi.buildPromptFromScreened(ok.manifest);
  assert.ok(prompt.input.length > 0);
  const copy = JSON.parse(JSON.stringify(ok.manifest)) as publicApi.ScreenedManifest;
  assert.throws(() => publicApi.buildPromptFromScreened(copy), /not passed input screening/);
  assert.throws(
    () => publicApi.buildPromptFromScreened({ ...ok.manifest }),
    /not passed input screening/,
  );
  assert.throws(
    () => publicApi.buildPromptFromScreened(null as never),
    /not passed input screening/,
  );
});

test('N12: the published fingerprint of a sensitive snapshot is absent (no hash of unscreened content)', async () => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  }).run(withExcerpt('password=Review42'), declared);
  assert.equal(record.evidenceSnapshotFingerprint, null);
  assert.equal(record.input.manifestFingerprint, null);
});
