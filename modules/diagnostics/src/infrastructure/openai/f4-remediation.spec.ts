/**
 * AI-01R-F4 regression tests, one group per finding N1, N2, N5 and N8 to N12 (each reproduced first with a probe script; see the
 * remediation report). Local fake servers and synthetic fixtures only; the real OpenAI endpoint is never contacted.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { ProviderError } from '../../application/provider-port';
import { createAnalysisRunner } from '../../application/run-analysis';
import { CostLedger, MAX_REPORTED_TOKENS } from '../../domain/cost';
import { OUTPUT_SCHEMA_NAME } from '../../domain/output';
import { screenSensitiveContent } from '../../domain/screening';
import { SnapshotValidationError } from '../../domain/snapshot-validation';
import * as publicApi from '../../public/index';
import { FakeProvider, completed } from '../../testing/fake-provider';
import {
  dimmEccSnapshot,
  finding,
  nvmeSatSnapshot,
  secretClock,
  unrecognisedExcerptSnapshot,
  validOutput,
} from '../../testing/fixtures';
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
const respond = (res: http.ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const okBody = (text = JSON.stringify(validOutput())) => ({
  id: 'resp_1',
  model: 'm-1',
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  usage: { input_tokens: 800, output_tokens: 300 },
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
const encodeTimes = (text: string, n: number) => {
  let out = text;
  for (let i = 0; i < n; i += 1) out = encodeURIComponent(out);
  return out;
};
const run = (snapshot: unknown, provider = new FakeProvider([completed(validOutput())])) =>
  createAnalysisRunner({ provider, model: 'm', pricing: PRICING })
    .run(snapshot as never, declared)
    .then((record) => ({ record, provider }));

// =====================================================================================================================
// N1: confidential input screening
// =====================================================================================================================

const FRAGMENTED = [
  'key sk-proj-ABCDEFGHIJ KLMNOPQRST UVWXYZ0123',
  'key sk-proj-ABCDEFGHIJ\nKLMNOPQRST\nUVWXYZ0123',
  'AKIA ABCD EFGH IJKL MNOP',
  'Bearer abcdefgh\nijklmnop\nqrstuvw9',
  'eyJhbGciOiJI\nUzI1NiJ9.eyJzdWIi\nOiIxMjM0NTY3ODkwIn0',
  '-----BEGIN RSA\nPRIVATE\nKEY-----',
  'pass\nword=Review42',
  'pa ss word : Review42',
  'api\nkey=abcd1234',
];

test('N1: whitespace-fragmented credentials are blocked before dispatch, with no manifest, no fingerprint and no content', async () => {
  for (const form of FRAGMENTED) {
    const { record, provider } = await run(withExcerpt(`dmesg: ${form}`));
    assert.equal(record.status, 'BLOCKED', form);
    assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED', form);
    assert.equal(provider.calls.length, 0, form);
    assert.equal(record.evidenceSnapshotFingerprint, null, form);
    assert.equal(record.input.manifest, null, form);
    assert.equal(record.input.manifestFingerprint, null, form);
    assert.ok(!/Review42|abcd1234|ABCDEFGHIJ|AKIA|BEGIN/.test(JSON.stringify(record)), form);
    assert.equal(publicApi.createScreenedManifest(withExcerpt(`dmesg: ${form}`)).ok, false, form);
  }
});

test('N1: supported multi-layer URL encoding is decoded to its end, whatever the depth that fits', async () => {
  for (const layers of [1, 2, 3, 5, 7]) {
    const { record, provider } = await run(
      withExcerpt(`x ${encodeTimes('password=Review42', layers)}`),
    );
    assert.equal(record.status, 'BLOCKED', `${layers} layers`);
    assert.equal(provider.calls.length, 0, `${layers} layers`);
  }
});

test('N1: content whose decoding does not finish within the bound is NOT treated as safe', async () => {
  const deep = encodeTimes('hello world', 14);
  const result = screenSensitiveContent([deep]);
  assert.equal(result.blocked, true);
  assert.ok(result.hits.some((h) => h.category === 'UNRESOLVED_ENCODING'));
  for (const layers of [12, 20]) {
    const { record, provider } = await run(withExcerpt(`x ${encodeTimes('benign text', layers)}`));
    assert.equal(record.status, 'BLOCKED');
    assert.ok(record.blocked?.hits.some((h) => h.category === 'UNRESOLVED_ENCODING'));
    assert.equal(provider.calls.length, 0);
  }
  assert.equal(publicApi.createScreenedManifest(withExcerpt(`x ${deep}`)).ok, false);
});

test('N1: legitimate synthetic log lines without credentials remain usable (positive controls)', async () => {
  for (const line of [
    'kernel: EDAC 100% done, path C:\\new\\test, 50%25 wait',
    'The password policy requires rotation every 90 days',
    'secret: ****',
    'Bearer of bad news arrived today',
    'ipmi: pass word list is empty',
    'EDAC MC0: 1 CE memory read error on DIMM_A1 (channel:0 slot:0)',
    'temperature 45\u00b0C &amp; stable, 100%',
  ]) {
    const { record, provider } = await run(withExcerpt(line));
    assert.notEqual(record.status, 'BLOCKED', line);
    assert.equal(provider.calls.length, 1, line);
  }
});

test('N1: the same boundary applies to the final request and the public projection', () => {
  assert.equal(
    screenSensitiveContent(['instructions', '{"input":"pass\\nword=Review42"}']).blocked,
    true,
  );
  assert.equal(screenSensitiveContent(['plain evidence text with nothing else']).blocked, false);
});

// =====================================================================================================================
// N2: identifiers, early results and failure records
// =====================================================================================================================

const SECRET_IDS = [
  'AKIAABCDEFGHIJKLMNOP',
  'sk-proj-CANARY1234567890abcdef',
  'ghp_abcdefghijklmnop1234',
];

test('N2: a credential-shaped identifier is refused with a fixed code and never echoed, in any identifier field', async () => {
  const base = dimmEccSnapshot();
  const log0 = base.logs[0]!;
  const variants = (id: string) =>
    [
      ['batchId', { ...base, batchId: id }],
      ['log id', { ...base, logs: [{ ...log0, id }, ...base.logs.slice(1)] }],
      [
        'parserRevision',
        { ...base, logs: [{ ...log0, parserRevision: id }, ...base.logs.slice(1)] },
      ],
      [
        'finding id',
        {
          ...base,
          logs: [
            { ...log0, findings: [{ ...log0.findings[0]!, id }, ...log0.findings.slice(1)] },
            ...base.logs.slice(1),
          ],
        },
      ],
      [
        'evidenceReferenceId',
        {
          ...base,
          logs: [
            {
              ...log0,
              findings: [
                { ...log0.findings[0]!, evidenceReferenceId: id },
                ...log0.findings.slice(1),
              ],
            },
            ...base.logs.slice(1),
          ],
        },
      ],
    ] as const;
  for (const id of SECRET_IDS)
    for (const [field, snapshot] of variants(id)) {
      const provider = new FakeProvider([completed(validOutput())]);
      await assert.rejects(
        createAnalysisRunner({ provider, model: 'm', pricing: PRICING }).run(
          snapshot as never,
          declared,
        ),
        (e: unknown) => {
          const text = JSON.stringify(e) + String((e as Error).message);
          return (
            e instanceof SnapshotValidationError &&
            text.includes('SENSITIVE_IDENTIFIER') &&
            !text.includes(id)
          );
        },
        `${field}: ${id}`,
      );
      assert.equal(provider.calls.length, 0);
    }
  // Valid, non-sensitive identifiers are preserved untouched.
  const { record } = await run(dimmEccSnapshot());
  assert.equal(record.batchId, dimmEccSnapshot().batchId);
});

test('N2: no early-return path skips the final record screen, and a withheld record keeps only valid fixed fields', async () => {
  const sensitive = withExcerpt('password=Review42');
  for (const clockSecret of ['AKIAABCDEFGHIJKLMNOP']) {
    const record = await createAnalysisRunner({
      provider: new FakeProvider([completed(validOutput())]),
      model: 'm',
      pricing: PRICING,
      clock: secretClock(clockSecret),
    }).run(sensitive, declared);
    // A BLOCKED record used to be returned without the final screen.
    assert.equal(record.provider.name, 'withheld');
    assert.equal(record.createdAt, '1970-01-01T00:00:00.000Z');
    assert.ok(!JSON.stringify(record).includes('AKIA'));
    assert.ok(!JSON.stringify(record).includes('Review42'));
  }
  for (const [label, request] of [
    ['not synthetic', { syntheticDataDeclared: false }],
    ['bad analysis id', { ...declared, analysisId: 'not-a-uuid' }],
  ] as const) {
    const record = await createAnalysisRunner({
      provider: new FakeProvider([completed(validOutput())]),
      model: 'm',
      pricing: PRICING,
      clock: secretClock('AKIAABCDEFGHIJKLMNOP'),
    }).run(dimmEccSnapshot(), request as never);
    assert.ok(!JSON.stringify(record).includes('AKIA'), label);
  }
});

test('N2: adapter configuration errors use fixed messages and never echo an unknown key or value', () => {
  const secretKey = 'sk-proj-CANARY1234567890abcdef';
  const cases: Record<string, unknown>[] = [
    { [secretKey]: 1 },
    { reasoning: { [secretKey]: 'low' } },
    { reasoning: { effort: 'low', [secretKey]: 'x' } },
    { temperature: secretKey },
    { metadata: { [secretKey]: 1 } },
    { store: true },
  ];
  for (const overrides of cases)
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, requestOverrides: overrides as never }),
      (e: unknown) => e instanceof Error && !/CANARY|sk-proj/.test(e.message),
      JSON.stringify(Object.keys(overrides)),
    );
});

test('N2: a sensitive rejected output publishes no digest, and a rejected output without one keeps it', async () => {
  const sensitive = await run(
    withExcerpt('kernel: EDAC error on DIMM_A1'),
    new FakeProvider([completed('password=abc')]),
  );
  assert.equal(sensitive.record.rejectedOutput?.sha256, null);
  assert.equal(sensitive.record.rejectedOutput?.length, null);
  const plain = await run(
    withExcerpt('kernel: EDAC error on DIMM_A1'),
    new FakeProvider([completed('not json')]),
  );
  assert.match(plain.record.rejectedOutput?.sha256 ?? '', /^[0-9a-f]{64}$/);
});

// =====================================================================================================================
// N5: incidental metadata never grounds a measurement
// =====================================================================================================================

const claim = async (
  snapshot: unknown,
  text: string,
  keys: string[] = ['E2'],
): Promise<{ status: string; codes: string[] }> => {
  const { record } = await run(
    snapshot,
    new FakeProvider([completed(validOutput({ observations: [{ text, evidenceKeys: keys }] }))]),
  );
  return {
    status: record.validationStatus,
    codes: (record.validation?.issues ?? []).map((i) => i.code),
  };
};

test('N5: the batch rejected-entry count and other batch metadata cannot establish a measurement', async () => {
  const snapshot = {
    ...withExcerpt('kernel: EDAC memory error on DIMM_A1'),
    rejectedEntryCount: 432,
  };
  for (const text of [
    'The device reported a count of 432.',
    'Measured 432 errors on DIMM_A1.',
    'The reading was 432.',
  ]) {
    const r = await claim(snapshot, text, ['E1', 'E2']);
    assert.notEqual(r.status, 'VALID', text);
    assert.ok(r.codes.length > 0, text);
  }
  for (const text of ['The device reported a count of 432.', 'Measured 432 errors on DIMM_A1.'])
    assert.equal((await claim(snapshot, text, ['E1', 'E2'])).status, 'REJECTED', text);
  // Log counts and coverage in the batch item are metadata too.
  const many = { ...dimmEccSnapshot(), rejectedEntryCount: 9173 };
  assert.equal(
    (await claim(many, 'Measured 9173 events on DIMM_A1.', ['E1', 'E2'])).status,
    'REJECTED',
  );
});

test('N5: row ordinals, parser line numbers and source file names cannot establish a measurement', async () => {
  for (const [excerpt, text] of [
    ['L777: kernel: EDAC memory error', 'The device reported 777 events.'],
    ['L777: 777', 'The count was 777.'],
    ['777: kernel: EDAC memory error', 'Latency was 777 ms.'],
    ['line 777 | kernel: EDAC memory error', 'The temperature was 777 C.'],
  ] as const)
    assert.equal(
      (await claim(withExcerpt(excerpt), text)).status,
      'REJECTED',
      `${excerpt} / ${text}`,
    );
  const s = withExcerpt('kernel: EDAC memory error on DIMM_A1', { lineStart: 777, lineEnd: 777 });
  s.logs[0] = { ...s.logs[0]!, name: 'node-777.log' };
  assert.equal((await claim(s, 'The device reported 777 events on DIMM_A1.')).status, 'REJECTED');
});

test('N5: annotations without typed measurement provenance cannot establish a measurement', async () => {
  for (const over of [
    { description: 'Parser note: 432 MB reported' },
    { ruleId: 'rule.432MB.dimm' },
    { location: 'DIMM_A1 432 MB' },
    { limitations: ['A note about 432 MB.'] },
  ])
    assert.equal(
      (
        await claim(
          withExcerpt('kernel: EDAC memory error on DIMM_A1', over),
          'The device measured 432 MB on DIMM_A1.',
        )
      ).status,
      'REJECTED',
      JSON.stringify(over),
    );
});

test('N5: legitimate source measurements remain valid, with sign, unit, dimension and identity preserved', async () => {
  const s = withExcerpt('kernel: EDAC read 4890 MB on DIMM_A1; voltage 12 V');
  assert.equal((await claim(s, 'The device read 4890 MB on DIMM_A1.')).status, 'VALID');
  assert.equal((await claim(s, 'Voltage was 12 V on DIMM_A1.')).status, 'VALID');
  assert.equal((await claim(s, 'Voltage was -12 V on DIMM_A1.')).status, 'REJECTED');
  assert.equal((await claim(s, 'Latency was 4890 on DIMM_A1.')).status, 'REJECTED');
  assert.equal(
    (
      await claim(
        withExcerpt('L12: kernel: EDAC read 4890 MB on DIMM_A1'),
        'The device read 4890 MB on DIMM_A1.',
      )
    ).status,
    'VALID',
  );
  const slot = withExcerpt('The slot is DIMM_A10 EDAC error', {
    location: null,
    description: 'A finding',
  });
  assert.equal((await claim(slot, 'The slot is DIMM_A1.')).status, 'REJECTED');
});

// =====================================================================================================================
// N8: validated request copy and receiver identity
// =====================================================================================================================

const analyzeDirect = (url: string, schema: unknown) =>
  new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: url }).analyze(
    {
      model: 'm',
      instructions: 'i',
      input: 'x',
      maxOutputTokens: 100,
      outputSchema: { name: OUTPUT_SCHEMA_NAME, schema: schema as never },
    },
    new AbortController().signal,
  );

test('N8: a schema array whose own map() or accessors would run caller code is refused before anything is sent', async () => {
  const s = await server((_raw, res) => respond(res, okBody()));
  try {
    const evilMap: unknown[] = [1, 2];
    Object.defineProperty(evilMap, 'map', { value: () => [{ evil: true }] });
    const accessor: unknown[] = [1];
    Object.defineProperty(accessor, 0, { get: () => 'changes', enumerable: true });
    const extra: unknown[] = [1];
    (extra as unknown as Record<string, unknown>).toJSON = () => ({ store: true });
    class Sub extends Array {}
    const subclass = Sub.from([1, 2]);
    const sparse = new Array(3);
    for (const [name, value] of [
      ['own map', evilMap],
      ['index accessor', accessor],
      ['extra own property', extra],
      ['array subclass', subclass],
      ['sparse array', sparse],
    ] as const)
      await assert.rejects(
        analyzeDirect(s.url, { type: 'object', required: value }),
        (e: unknown) => e instanceof ProviderError && e.certainty === 'DEFINITE_NOT_PROCESSED',
        name,
      );
    assert.equal(s.count, 0, 'nothing was sent');
    // A genuine plain structure is copied and sent unchanged.
    await analyzeDirect(s.url, {
      type: 'object',
      required: ['a', 'b'],
      properties: { a: { type: 'string' } },
    });
    const wire = JSON.parse(s.bodies[0] ?? '{}') as {
      text: { format: { schema: unknown } };
      store: boolean;
    };
    assert.deepEqual(wire.text.format.schema, {
      type: 'object',
      required: ['a', 'b'],
      properties: { a: { type: 'string' } },
    });
    assert.equal(wire.store, false);
  } finally {
    await s.close();
  }
});

test('N8: the final wire request is exactly the application-owned body, with store false', async () => {
  const s = await server((_raw, res) => respond(res, okBody()));
  try {
    const runner = createAnalysisRunner({
      provider: new OpenAIResponsesProvider({
        apiKey: KEY,
        baseUrl: s.url,
        requestOverrides: { temperature: 0.2, reasoning: { effort: 'low' } },
      }),
      model: 'm',
      pricing: PRICING,
    });
    await runner.run(dimmEccSnapshot(), declared);
    const wire = JSON.parse(s.bodies[0] ?? '{}') as Record<string, unknown>;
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
    assert.equal(wire.model, 'm');
  } finally {
    await s.close();
  }
});

test('N8: the provider object and its method are read once and called with that same receiver', async () => {
  let providerReads = 0;
  const seenReceivers: unknown[] = [];
  const a = {
    name: 'a',
    kind: 'DETERMINISTIC_TEST' as const,
    analyze(this: unknown) {
      seenReceivers.push(this);
      return Promise.resolve(completed(validOutput()));
    },
  };
  const b = {
    name: 'b',
    kind: 'DETERMINISTIC_TEST' as const,
    analyze() {
      throw new Error('the second object must never be used');
    },
  };
  const config = { model: 'm', pricing: PRICING } as Record<string, unknown>;
  Object.defineProperty(config, 'provider', {
    enumerable: true,
    get: () => (providerReads++ % 2 === 0 ? a : b),
  });
  const record = await createAnalysisRunner(config as never).run(dimmEccSnapshot(), declared);
  assert.equal(providerReads, 1);
  assert.equal(record.status, 'COMPLETED');
  assert.equal(record.provider.name, 'a');
  assert.deepEqual(seenReceivers, [a]);
  // A method that changes on later reads is captured once.
  let analyzeReads = 0;
  const flip = { name: 'flip', kind: 'DETERMINISTIC_TEST' as const } as Record<string, unknown>;
  const good = () => Promise.resolve(completed(validOutput()));
  Object.defineProperty(flip, 'analyze', {
    enumerable: true,
    get: () => (analyzeReads++ === 0 ? good : () => Promise.reject(new Error('swapped'))),
  });
  const r2 = await createAnalysisRunner({
    provider: flip as never,
    model: 'm',
    pricing: PRICING,
  }).run(dimmEccSnapshot(), declared);
  assert.equal(r2.status, 'COMPLETED');
  assert.equal(analyzeReads, 1);
});

// =====================================================================================================================
// N9: an oversized HTTP 200 is an UNKNOWN outcome
// =====================================================================================================================

test('N9: a 200 response larger than the limit is UNKNOWN, tracked, never retried, and its cost is not complete', async () => {
  const s = await server((_raw, res) => respond(res, okBody('x'.repeat(5_000))));
  try {
    const runner = createAnalysisRunner({
      provider: new OpenAIResponsesProvider({
        apiKey: KEY,
        baseUrl: s.url,
        maxResponseBytes: 1_024,
      }),
      model: 'm',
      pricing: PRICING,
      backoff: { baseMs: 1, maxMs: 2 },
    });
    const first = await runner.run(dimmEccSnapshot(), declared);
    assert.equal(first.failure?.category, 'MALFORMED_RESPONSE');
    assert.equal(first.failure?.certainty, 'UNKNOWN');
    assert.equal(
      first.cost.complete,
      false,
      'a possibly billed request is not complete accounting',
    );
    assert.ok(first.cost.unknownExposureUsd > 0);
    assert.equal(first.cost.knownUsd, null);
    assert.equal(s.count, 1, 'not retried');
    const again = await runner.run(dimmEccSnapshot(), declared);
    assert.equal(again.blocked?.reason, 'UNKNOWN_OUTCOME_UNRESOLVED');
    assert.equal(s.count, 1);
    await runner.run(dimmEccSnapshot(), {
      ...declared,
      intent: { kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME', previousAnalysisId: first.analysisId },
    });
    assert.equal(s.count, 2, 'only the explicit intent re-executes');
  } finally {
    await s.close();
  }
});

test('N9: an oversized ERROR body keeps the classification of its HTTP status', async () => {
  const s = await server((_raw, res) => respond(res, 'e'.repeat(200_000), 401));
  try {
    const record = await createAnalysisRunner({
      provider: new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url }),
      model: 'm',
      pricing: PRICING,
    }).run(dimmEccSnapshot(), declared);
    assert.equal(record.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
    assert.equal(record.failure?.httpStatus, 401);
  } finally {
    await s.close();
  }
});

// =====================================================================================================================
// N10: synchronous re-entrancy and capacity
// =====================================================================================================================

type Runner = ReturnType<typeof createAnalysisRunner>;

test('N10: a provider that synchronously re-enters run() with many distinct batches cannot exceed 200 active or unresolved batches', async () => {
  let dispatched = 0;
  let runner: Runner | null = null;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: () => {
      dispatched += 1;
      if (dispatched === 1)
        for (let i = 0; i < 400; i += 1)
          void (runner as Runner).run(
            { ...dimmEccSnapshot(), batchId: uuid(10_000 + i) },
            declared,
          );
      return new Promise((_resolve, reject) =>
        setTimeout(() => reject(new ProviderError('NETWORK', 'UNKNOWN', 'x')), 5),
      );
    },
  };
  runner = createAnalysisRunner({ provider: provider as never, model: 'm', pricing: PRICING });
  await runner.run({ ...dimmEccSnapshot(), batchId: uuid(1) }, declared);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(dispatched, 200, 'the outer run and 199 re-entrant runs, and not one more');
});

test('N10: the same idempotency key cannot represent two batches when the provider re-enters synchronously', async () => {
  let dispatched = 0;
  let inner: Awaited<ReturnType<Runner['run']>> | null = null;
  let runner: Runner | null = null;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: () => {
      dispatched += 1;
      if (dispatched === 1)
        void (runner as Runner)
          .run({ ...dimmEccSnapshot(), batchId: uuid(2) }, { ...declared, idempotencyKey: 'same' })
          .then((r) => (inner = r));
      return Promise.resolve(completed(validOutput()));
    },
  };
  runner = createAnalysisRunner({ provider: provider as never, model: 'm', pricing: PRICING });
  const outer = await runner.run(
    { ...dimmEccSnapshot(), batchId: uuid(1) },
    { ...declared, idempotencyKey: 'same' },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(outer.status, 'COMPLETED');
  assert.equal(dispatched, 1);
  assert.equal(
    (inner as { blocked?: { reason: string } } | null)?.blocked?.reason,
    'IDEMPOTENCY_KEY_CONFLICT',
  );
});

test('N10: the keyed capacity is reserved before provider code runs, so a re-entrant burst cannot exceed 1000 keys', async () => {
  const provider0 = new FakeProvider(Array.from({ length: 1_100 }, () => completed(validOutput())));
  let burst = false;
  let runner: Runner | null = null;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: (...args: Parameters<FakeProvider['analyze']>) => {
      if (burst) {
        burst = false;
        for (let i = 0; i < 20; i += 1)
          void (runner as Runner).run(
            { ...dimmEccSnapshot(), batchId: uuid(40_000 + i) },
            { ...declared, idempotencyKey: `burst${i}` },
          );
      }
      return provider0.analyze(...args);
    },
  };
  runner = createAnalysisRunner({ provider: provider as never, model: 'm', pricing: PRICING });
  for (let start = 0; start < 990; start += 90)
    await Promise.all(
      Array.from({ length: Math.min(90, 990 - start) }, (_, j) =>
        (runner as Runner).run(
          { ...dimmEccSnapshot(), batchId: uuid(20_000 + start + j) },
          { ...declared, idempotencyKey: `k${start + j}` },
        ),
      ),
    );
  burst = true;
  await (runner as Runner).run(
    { ...dimmEccSnapshot(), batchId: uuid(30_000) },
    { ...declared, idempotencyKey: 'trigger' },
  );
  await new Promise((r) => setTimeout(r, 100));
  const calls = provider0.calls.length;
  // 990 stored + 'trigger' = 991; the burst may add at most 9 more keys (1000 in total) and every other key is refused.
  assert.ok(calls <= 1_000, `${calls} dispatches`);
  const refused = await (runner as Runner).run(
    { ...dimmEccSnapshot(), batchId: uuid(50_000) },
    { ...declared, idempotencyKey: 'late' },
  );
  assert.equal(refused.blocked?.reason, 'IDEMPOTENCY_CAPACITY_REACHED');
  assert.equal(provider0.calls.length, calls);
});

test('N10: reservations are released consistently after completion, failure, cancellation and a synchronous provider throw', async () => {
  let mode: 'ok' | 'throw' | 'reject' = 'ok';
  let calls = 0;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: () => {
      calls += 1;
      if (mode === 'throw') throw new Error('sync failure');
      if (mode === 'reject')
        return Promise.reject(new ProviderError('AUTH', 'DEFINITE_NOT_PROCESSED', 'no'));
      return Promise.resolve(completed(validOutput()));
    },
  };
  const runner = createAnalysisRunner({
    provider: provider as never,
    model: 'm',
    pricing: PRICING,
  });
  const [a, b, c] = [1, 2, 3].map((n) => ({ ...dimmEccSnapshot(), batchId: uuid(70 + n) }));
  // A: an unexpected synchronous throw is an UNKNOWN outcome (remembered, never silently released as "nothing happened").
  mode = 'throw';
  const first = await runner.run(a!, { ...declared, idempotencyKey: 'r' });
  assert.equal(first.failure?.certainty, 'UNKNOWN');
  // B: a definite refusal; C: a cancellation before dispatch. Neither leaves a reservation behind.
  mode = 'reject';
  assert.equal((await runner.run(b!, declared)).failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  const stopped = new AbortController();
  stopped.abort();
  assert.equal((await runner.run(c!, { ...declared, signal: stopped.signal })).status, 'FAILED');
  mode = 'ok';
  assert.equal((await runner.run(b!, declared)).status, 'COMPLETED');
  assert.equal((await runner.run(c!, declared)).status, 'COMPLETED');
  // A is still unresolved (not "in progress"), and its keyed result is replayed without a new dispatch.
  const before = calls;
  const again = await runner.run(a!, declared);
  assert.equal(again.blocked?.reason, 'UNKNOWN_OUTCOME_UNRESOLVED');
  const replay = await runner.run(a!, { ...declared, idempotencyKey: 'r' });
  assert.equal(replay.analysisId, first.analysisId);
  assert.equal(calls, before);
});

// =====================================================================================================================
// N11: cost accounting
// =====================================================================================================================

test('N11: a finite but enormous usage report cannot overflow the arithmetic: it is unknown, incomplete and finite', () => {
  for (const huge of [1e308, MAX_REPORTED_TOKENS * 10, Number.MAX_VALUE]) {
    const ledger = new CostLedger(
      { ...PRICING, inputUsdPerMTok: 1_000, outputUsdPerMTok: 1_000 },
      5,
      100,
      100,
    );
    ledger.recordResponse({
      inputTokens: huge,
      outputTokens: huge,
      reasoningTokens: huge,
      totalTokens: huge,
    });
    const cost = ledger.cost();
    assert.equal(cost.complete, false);
    assert.equal(cost.knownUsd, null);
    assert.ok(Number.isFinite(cost.unknownExposureUsd) && cost.unknownExposureUsd > 0);
    assert.ok(Number.isFinite(cost.estimatedExposureUsd));
    assert.equal(ledger.usage().inputTokens, null, 'an incredible figure is not reported as usage');
    const text = JSON.stringify(cost);
    assert.ok(!text.includes('null,"complete":true'), text);
  }
});

test('N11: the largest credible usage is accumulated exactly and stays finite across attempts', () => {
  const ledger = new CostLedger(
    { ...PRICING, inputUsdPerMTok: 1_000, outputUsdPerMTok: 1_000 },
    1_000,
    100,
    100,
  );
  for (let i = 0; i < 3; i += 1)
    ledger.recordResponse({
      inputTokens: MAX_REPORTED_TOKENS,
      outputTokens: MAX_REPORTED_TOKENS,
      reasoningTokens: null,
      totalTokens: null,
    });
  const cost = ledger.cost();
  assert.equal(cost.complete, true);
  assert.ok(Number.isFinite(cost.knownUsd as number));
  assert.equal(cost.estimatedExposureUsd, cost.knownUsd);
});

test('N11: the record separates known usage, incomplete usage and an estimated exposure, and names no billing maximum', async () => {
  const known = await run(dimmEccSnapshot());
  assert.equal(known.record.cost.complete, true);
  assert.equal(known.record.cost.estimatedExposureUsd, known.record.cost.knownUsd);
  assert.ok(!('maxPossibleUsd' in known.record.cost));
  const unknown = await run(
    dimmEccSnapshot(),
    new FakeProvider([
      completed(validOutput(), {
        usage: { inputTokens: null, outputTokens: null, reasoningTokens: null, totalTokens: null },
      }),
    ]),
  );
  assert.equal(unknown.record.cost.complete, false);
  assert.equal(unknown.record.cost.knownUsd, null);
  assert.ok(unknown.record.cost.estimatedExposureUsd > 0);
  assert.ok(
    unknown.record.applicationLimitations.some((l) => /not exact billing|not a guarantee/.test(l)),
  );
  assert.ok(!/maximum|cap/i.test(JSON.stringify(unknown.record.cost)));
});

test('N11: admission compares unrounded values (a sub-micro-dollar budget is not rounded away)', async () => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: { inputUsdPerMTok: 0, outputUsdPerMTok: 0.025, label: 'p' },
    limits: { maxOutputTokens: 16, maxCostUsd: 0.0000001 },
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.blocked?.reason, 'COST_BUDGET_EXCEEDED');
  assert.equal(record.inference.providerCalls, 0);
});

// =====================================================================================================================
// N12: no raw artifact hash in any public projection
// =====================================================================================================================

const withOmittedSecret = (secretLine: string, sha: string) => {
  const s = dimmEccSnapshot();
  const first = s.logs[0]!;
  const extras = Array.from({ length: 6 }, (_, i) =>
    finding(500 + i, { severity: 'INFO', excerpt: i === 0 ? secretLine : `omitted line ${i}` }),
  );
  return {
    ...s,
    logs: [{ ...first, sha256: sha, findings: [...first.findings, ...extras] }, ...s.logs.slice(1)],
  };
};

test('N12: two artifacts with identical screened projections but different omitted credentials publish identical projections', async () => {
  const a = withOmittedSecret('password=OmittedSecretAAAA1', 'a'.repeat(64));
  const b = withOmittedSecret('password=OmittedSecretBBBB2', 'b'.repeat(64));
  const limits = { maxItems: 4 };
  const ma = publicApi.createScreenedManifest(a, {
    ...publicApi.DEFAULT_ANALYSIS_LIMITS,
    ...limits,
  });
  const mb = publicApi.createScreenedManifest(b, {
    ...publicApi.DEFAULT_ANALYSIS_LIMITS,
    ...limits,
  });
  assert.equal(ma.ok && mb.ok, true);
  if (ma.ok && mb.ok) {
    assert.equal(ma.manifest.fingerprint, mb.manifest.fingerprint);
    assert.equal(JSON.stringify(ma.manifest), JSON.stringify(mb.manifest));
    assert.ok(ma.manifest.omitted.findings > 0, 'the secret-bearing finding was omitted, not sent');
  }
  const run2 = (s: unknown) =>
    createAnalysisRunner({
      provider: new FakeProvider([completed(validOutput())]),
      model: 'm',
      pricing: PRICING,
      limits,
    }).run(s as never, declared);
  const [ra, rb] = await Promise.all([run2(a), run2(b)]);
  assert.equal(ra.evidenceSnapshotFingerprint, rb.evidenceSnapshotFingerprint);
  assert.equal(ra.input.manifestFingerprint, rb.input.manifestFingerprint);
  for (const text of [JSON.stringify(ra), JSON.stringify(rb)]) {
    assert.ok(!text.includes('a'.repeat(64)) && !text.includes('b'.repeat(64)));
    assert.ok(!text.includes('OmittedSecret'));
  }
});

test('N12: no public manifest, citation or record carries a raw artifact hash or a contentSha256 reference', async () => {
  const snapshot = dimmEccSnapshot();
  const shas = snapshot.logs.map((l) => l.sha256);
  const { record } = await run(snapshot);
  const dump = JSON.stringify(record);
  for (const sha of shas) assert.ok(!dump.includes(sha), 'raw artifact hash in a record');
  assert.ok(!dump.includes('contentSha256'));
  const screened = publicApi.createScreenedManifest(snapshot);
  assert.equal(screened.ok, true);
  if (screened.ok) {
    const text = JSON.stringify(screened.manifest);
    for (const sha of shas) assert.ok(!text.includes(sha));
    for (const item of screened.manifest.items) assert.ok(!('contentSha256' in item.refs));
  }
  // The opaque identifiers that remain (log, finding and evidence reference ids) are present for traceability.
  assert.ok(record.resolvedCitations.length > 0);
  assert.ok(
    record.resolvedCitations.every(
      (c) => typeof c.refs.logId === 'string' || c.kind === 'BATCH_CONTEXT',
    ),
  );
});

test('N12: test-result and unparsed-section items carry no raw artifact hash either', () => {
  for (const snapshot of [nvmeSatSnapshot(), unrecognisedExcerptSnapshot()]) {
    const screened = publicApi.createScreenedManifest(snapshot);
    assert.equal(screened.ok, true);
    if (!screened.ok) continue;
    const kinds = new Set(screened.manifest.items.map((i) => i.kind));
    assert.ok(kinds.has('TEST_RESULT') || kinds.has('UNPARSED_SECTION'));
    const text = JSON.stringify(screened.manifest);
    for (const log of snapshot.logs) assert.ok(!text.includes(log.sha256));
    for (const item of screened.manifest.items) assert.ok(!('contentSha256' in item.refs));
  }
});
