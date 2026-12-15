/**
 * AI-01R-F5 regression tests, one group per finding: N1 (fragmented token prefix), N5 (SEL record ids), N10 (snapshot ownership),
 * N8 (one-read output schema) and N11 (public CostLedger). Local fake servers and synthetic fixtures only; the real OpenAI endpoint
 * is never contacted.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { ProviderError } from '../../application/provider-port';
import { createAnalysisRunner } from '../../application/run-analysis';
import { MAX_REPORTED_TOKENS } from '../../domain/cost';
import { screenSensitiveContent } from '../../domain/screening';
import {
  SnapshotValidationError,
  validateEvidenceSnapshot,
} from '../../domain/snapshot-validation';
import * as publicApi from '../../public/index';
import { FakeProvider, completed } from '../../testing/fake-provider';
import { dimmEccSnapshot, finding, validOutput } from '../../testing/fixtures';
import { OpenAIResponsesProvider } from './responses-provider';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const KEY = 'sk-test-CANARYKEY1234567890abcdef';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
const run = (snapshot: unknown, provider = new FakeProvider([completed(validOutput())])) =>
  createAnalysisRunner({ provider, model: 'm', pricing: PRICING })
    .run(snapshot as never, declared)
    .then((record) => ({ record, provider }));

// =====================================================================================================================
// N1: a token fragmented immediately after its short prefix
// =====================================================================================================================

const FRAGMENT_BODY = 'AbCdEf123456GhIjKl7890';
const AFTER_PREFIX = [
  `key sk-\nproj-${FRAGMENT_BODY}`,
  `key sk- proj-${FRAGMENT_BODY}`,
  `key sk-\t${FRAGMENT_BODY}xyz`,
  `key sk-\nproj-AbCdEf\n123456GhIj\nKl7890`,
  `key sk-\r\n${FRAGMENT_BODY}`,
  'key eyJ\nhbGciOiJIUzI1NiJ9',
  'key eyJ hbGciOiJIUzI1NiJ9.eyJzdWIi',
  'key AIza\nSyA1b2C3d4E5f6G7h8I9j0K1l2M3',
  `key ghp_\n${FRAGMENT_BODY}`,
  'key xoxb-\n123456789012-abcdef',
];

test('N1: a token fragmented right after its short prefix is blocked before dispatch, with no content published anywhere', async () => {
  for (const form of AFTER_PREFIX) {
    const { record, provider } = await run(withExcerpt(`dmesg: ${form}`));
    assert.equal(record.status, 'BLOCKED', JSON.stringify(form));
    assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED', JSON.stringify(form));
    assert.equal(provider.calls.length, 0, `${JSON.stringify(form)}: nothing was dispatched`);
    assert.equal(record.input.manifest, null);
    assert.equal(record.input.manifestFingerprint, null);
    assert.equal(record.evidenceSnapshotFingerprint, null);
    const dump = JSON.stringify(record);
    assert.ok(
      !/AbCdEf|GhIjKl|hbGciOi|SyA1b2|123456789012/.test(dump),
      `${JSON.stringify(form)}: secret in record`,
    );
    const screened = publicApi.createScreenedManifest(withExcerpt(`dmesg: ${form}`));
    assert.equal(screened.ok, false, JSON.stringify(form));
    assert.ok(!JSON.stringify(screened).includes('AbCdEf'), 'secret in a public projection');
  }
});

test('N1: the fragmented-prefix rule applies at every screening boundary, and encoded forms are still caught', () => {
  assert.equal(screenSensitiveContent([`x sk-\n${FRAGMENT_BODY}`]).blocked, true);
  assert.equal(
    screenSensitiveContent([JSON.stringify({ input: `x sk-\n${FRAGMENT_BODY}` })]).blocked,
    true,
  );
  assert.equal(
    screenSensitiveContent([encodeURIComponent(`x sk-\n${FRAGMENT_BODY}`)]).blocked,
    true,
  );
  assert.equal(screenSensitiveContent(['x sk-' + FRAGMENT_BODY]).blocked, true);
  assert.equal(screenSensitiveContent(['x pass\nword=Review42']).blocked, true);
});

test('N1: ordinary text that merely resembles a prefix is not blocked (positive controls)', async () => {
  for (const line of [
    'disk-\nbased storage array reported a retry',
    'risk-\nassessment complete 2024',
    'task-\nrunner-0001 finished',
    'EDAC MC0: 1 CE memory read error on DIMM_A1 (channel:0 slot:0)',
    'The sk-\nstyle prefix is documented in the manual',
    'See also: eyJ is the base64 of a brace',
    'AIza is not followed by anything',
    'ghp_ is a prefix, shown on its own',
    'serial sk-12 was replaced during the swap',
    'part sk-7 and AIza9 are short labels',
  ]) {
    const { record, provider } = await run(withExcerpt(line));
    assert.notEqual(record.status, 'BLOCKED', JSON.stringify(line));
    assert.equal(provider.calls.length, 1, JSON.stringify(line));
  }
});

// =====================================================================================================================
// N5: structured SEL record ids, row ordinals, dates and times are not measurements
// =====================================================================================================================

const selSnapshot = (excerpt: string, origin = 'SEL') =>
  withExcerpt(excerpt, {
    origin,
    category: 'MEMORY',
    description: 'A SEL finding',
    location: null,
    limitations: [],
    occurrenceCount: 40,
  });
const claim = async (snapshot: unknown, text: string): Promise<string> => {
  const { record } = await run(
    snapshot,
    new FakeProvider([completed(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }))]),
  );
  return record.validationStatus;
};
const SEL_ROW = (id: number, event = 'Correctable ECC logging limit reached') =>
  `${id} | 05/01/2024 | 10:00:00 | Memory #0x01 | ${event} | Asserted`;

test('N5: a SEL record id cannot ground a measured value, with or without the parser row prefix', async () => {
  for (const id of [777, 41, 2048, 12]) {
    for (const excerpt of [
      `L${id}: ${SEL_ROW(id)}`,
      SEL_ROW(id),
      `L${id}: ${id} | 05/01/2024 | 10:00:00 | Memory #0x01 | ECC | Asserted`,
    ]) {
      assert.equal(
        await claim(selSnapshot(excerpt), `Measured memory value ${id}.`),
        'REJECTED',
        excerpt,
      );
      assert.equal(
        await claim(selSnapshot(excerpt), `The memory count was ${id}.`),
        'REJECTED',
        excerpt,
      );
    }
  }
});

test('N5: SEL dates, times and sensor numbers are not measurements either', async () => {
  const excerpt = `L9: ${SEL_ROW(9)}`;
  // Values of 10 or more that are not in the content are an error; a small unitless number is flagged as unsupported (a warning).
  for (const text of ['Measured memory value 2024.', 'The memory count was 10.'])
    assert.equal(await claim(selSnapshot(excerpt), text), 'REJECTED', text);
  for (const text of [
    'Measured memory value 05.',
    'The memory sensor reading was 1.',
    'Measured memory value 01.',
  ])
    assert.notEqual(await claim(selSnapshot(excerpt), text), 'VALID', text);
});

test('N5: ids and ordinals on EVERY row of a multi-line excerpt cannot ground a measurement', async () => {
  const excerpt = [
    'L777: ' + SEL_ROW(5001),
    'L778: ' + SEL_ROW(5002),
    'L779: ' + SEL_ROW(5003),
  ].join('\n');
  for (const n of [5001, 5002, 5003])
    assert.equal(
      await claim(selSnapshot(excerpt), `Measured memory value ${n}.`),
      'REJECTED',
      `row id ${n}`,
    );
  const generic = withExcerpt(
    'L10: kernel: EDAC memory error\nL11: kernel: EDAC memory error again\nL12: done',
  );
  for (const n of [10, 11, 12])
    assert.equal(await claim(generic, `The memory count was ${n}.`), 'REJECTED', String(n));
});

test('N5 (superseded by the F6 decision): a leading numeric cell of a non-SEL pipe-delimited line is evidence, not a stripped row id', async () => {
  // F5 dropped any leading `<digits> |` for every origin. The Owner ruled that overbroad (F6, Failure B): the cell is kept unless its
  // role as metadata is established. A SEL-shaped row is still recognised by its structure and loses its id, date and time.
  for (const origin of ['DMESG', 'TEST_SUMMARY', 'OTHER'])
    for (const id of [777, 5001]) {
      const kept = await claim(
        selSnapshot(`L${id}: ${id} | Memory error total | corrected`, origin),
        // AI-01R-F15 migration (Engineering Owner decision D3, no unitless-count leniency): this was `The memory count was ${id}.`, a COUNT claim
        // that the UNKNOWN-role leading cell used to support. The cell is still retained as evidence; the claim is now role-less.
        `Memory item ${id} was listed.`,
      );
      assert.notEqual(kept, 'REJECTED', `${origin} ${id}`);
      assert.equal(
        await claim(
          selSnapshot(
            `L${id}: ${id} | 05/01/2024 | 10:00:00 | Memory #0x01 | ECC | Asserted`,
            origin,
          ),
          `Measured memory value ${id}.`,
        ),
        'REJECTED',
        `SEL structure, ${origin} ${id}`,
      );
    }
});

test('N5: a SEL-origin line that is not a SEL row keeps all its content (the row shape is required)', async () => {
  const notARow = 'L4: Memory reading 777 C | a | b | c | d';
  assert.equal(await claim(selSnapshot(notARow), 'The memory reading was 777 C.'), 'VALID');
});

test('N5: a real measurement that happens to equal the record id or a line number remains valid (positive controls)', async () => {
  // The event text really reports the value, with a unit, and the record id is the same number.
  const temp = `L777: 777 | 05/01/2024 | 10:00:00 | Temperature #0x30 | Upper Critical going high - Reading 777 degrees C | Asserted`;
  assert.equal(
    await claim(selSnapshot(temp), 'The temperature reading was 777 degrees C.'),
    'VALID',
  );
  // A non-SEL line whose real measurement equals its line number.
  const edac = withExcerpt('L5: kernel: EDAC read 5 MB on DIMM_A1');
  assert.equal(await claim(edac, 'The device read 5 MB on DIMM_A1.'), 'VALID');
  // Ordinary source measurements are unchanged.
  assert.equal(
    await claim(
      withExcerpt('kernel: EDAC read 4890 MB on DIMM_A1'),
      'The device read 4890 MB on DIMM_A1.',
    ),
    'VALID',
  );
  assert.equal(
    await claim(
      withExcerpt('kernel: EDAC read 4890 MB on DIMM_A1'),
      'Latency was 4890 on DIMM_A1.',
    ),
    'REJECTED',
  );
});

// =====================================================================================================================
// N10: the snapshot is application-owned
// =====================================================================================================================

type Mutable = { batchId: string; logs: { findings: { excerpt: string }[] }[] };

test('N10: mutating the caller snapshot to batch B during a pending run leaves the record, manifest and reservation with batch A', async () => {
  const original = dimmEccSnapshot() as unknown as Mutable;
  const batchA = original.batchId;
  const batchB = uuid(424242);
  let runner: ReturnType<typeof createAnalysisRunner> | null = null;
  let calls = 0;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: () => {
      calls += 1;
      original.batchId = batchB;
      original.logs[0]!.findings[0]!.excerpt = 'password=Review42';
      return Promise.resolve(completed(validOutput()));
    },
  };
  runner = createAnalysisRunner({ provider: provider as never, model: 'm', pricing: PRICING });
  const first = await runner.run(original as never, declared);
  assert.equal(first.status, 'COMPLETED');
  assert.equal(first.batchId, batchA);
  assert.equal(first.input.manifest?.batchId, batchA);
  assert.ok(!JSON.stringify(first).includes('Review42'));
  // No stranded reservation: batch A can run again, and batch B was never reserved or recorded.
  const restored = { ...(dimmEccSnapshot() as unknown as Mutable) };
  const again = await runner.run(restored as never, declared);
  assert.equal(again.status, 'COMPLETED');
  assert.notEqual(again.blocked?.reason, 'ANALYSIS_ALREADY_IN_PROGRESS');
  assert.equal(calls, 2);
});

test('N10: mutation during the failure, cancellation and UNKNOWN paths cannot strand a reservation or mis-attribute an outcome', async () => {
  for (const mode of ['reject', 'unknown', 'cancel'] as const) {
    const original = dimmEccSnapshot() as unknown as Mutable;
    const batchA = original.batchId;
    const ctrl = new AbortController();
    const provider = {
      kind: 'DETERMINISTIC_TEST' as const,
      name: 'p',
      analyze: () => {
        original.batchId = uuid(500_000);
        if (mode === 'reject')
          return Promise.reject(new ProviderError('AUTH', 'DEFINITE_NOT_PROCESSED', 'no'));
        if (mode === 'unknown') return Promise.reject(new ProviderError('NETWORK', 'UNKNOWN', 'x'));
        ctrl.abort();
        return Promise.reject(new Error('aborted'));
      },
    };
    const runner = createAnalysisRunner({
      provider: provider as never,
      model: 'm',
      pricing: PRICING,
    });
    const record = await runner.run(original as never, { ...declared, signal: ctrl.signal });
    assert.equal(record.batchId, batchA, mode);
    assert.equal(record.status, 'FAILED', mode);
    const restored = dimmEccSnapshot();
    const next = await runner.run(restored, declared);
    assert.notEqual(
      next.blocked?.reason,
      'ANALYSIS_ALREADY_IN_PROGRESS',
      `${mode}: no stranded reservation for A`,
    );
    if (mode === 'unknown') {
      assert.equal(
        next.blocked?.reason,
        'UNKNOWN_OUTCOME_UNRESOLVED',
        'the unknown outcome stays attached to A',
      );
      const other = await runner.run({ ...dimmEccSnapshot(), batchId: uuid(500_000) }, declared);
      assert.notEqual(
        other.blocked?.reason,
        'UNKNOWN_OUTCOME_UNRESOLVED',
        'and is not attached to B',
      );
    }
  }
});

test('N10: nested caller data cannot change what was validated: a mutation made after validation never reaches the manifest', async () => {
  const original = dimmEccSnapshot() as unknown as Mutable;
  let seen: string | null = null;
  const provider = new FakeProvider([completed(validOutput())]);
  const runner = createAnalysisRunner({
    provider,
    model: 'm',
    pricing: PRICING,
    // Injectable code runs after validation and before the manifest is built.
    newAnalysisId: () => {
      original.batchId = 'AKIAABCDEFGHIJKLMNOP';
      original.logs[0]!.findings[0]!.excerpt = 'password=Review42';
      seen = 'mutated';
      return uuid(31);
    },
  });
  const record = await runner.run(original as never, declared);
  assert.equal(seen, 'mutated');
  assert.ok(!JSON.stringify(record).includes('AKIA'));
  assert.ok(!JSON.stringify(record).includes('Review42'));
  assert.equal(record.batchId, dimmEccSnapshot().batchId);
});

test('N10: a snapshot whose accessors change between reads is validated and consumed as one copy', async () => {
  const base = dimmEccSnapshot();
  let reads = 0;
  const tricky = { ...base } as Record<string, unknown>;
  Object.defineProperty(tricky, 'batchId', {
    enumerable: true,
    get: () => (reads++ === 0 ? base.batchId : 'AKIAABCDEFGHIJKLMNOP'),
  });
  const { record } = await run(tricky);
  assert.equal(record.batchId, base.batchId);
  assert.ok(!JSON.stringify(record).includes('AKIA'));
});

test('N10: capacity invariants and one-active-per-batch still hold with owned snapshots (no dispatch on refused admission)', async () => {
  let dispatched = 0;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: () => {
      dispatched += 1;
      return new Promise((_r, reject) =>
        setTimeout(() => reject(new ProviderError('NETWORK', 'UNKNOWN', 'x')), 5),
      );
    },
  };
  const runner = createAnalysisRunner({
    provider: provider as never,
    model: 'm',
    pricing: PRICING,
  });
  const records = await Promise.all(
    Array.from({ length: 205 }, (_, i) =>
      runner.run({ ...dimmEccSnapshot(), batchId: uuid(600_000 + i) }, declared),
    ),
  );
  assert.equal(dispatched, 200);
  assert.equal(
    records.filter((r) => r.blocked?.reason === 'UNKNOWN_OUTCOME_TRACKING_FULL').length,
    5,
  );
  // The same batch cannot run twice at once.
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const slow = createAnalysisRunner({
    provider: {
      kind: 'DETERMINISTIC_TEST',
      name: 'p',
      analyze: async () => (await gate, completed(validOutput())),
    } as never,
    model: 'm',
    pricing: PRICING,
  });
  const a = slow.run(dimmEccSnapshot(), declared);
  const b = await slow.run(dimmEccSnapshot(), declared);
  assert.equal(b.blocked?.reason, 'ANALYSIS_ALREADY_IN_PROGRESS');
  release();
  assert.equal((await a).status, 'COMPLETED');
});

// =====================================================================================================================
// N8: the output schema is read once
// =====================================================================================================================

async function server() {
  const bodies: string[] = [];
  const s = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'r',
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: JSON.stringify(validOutput()) }],
            },
          ],
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/responses`,
    bodies,
    close: () => new Promise<void>((r) => s.close(() => r())),
  };
}

test('N8: an outputSchema accessor that changes between reads cannot produce a mixed name and schema', async () => {
  const s = await server();
  try {
    const schemaA = { type: 'object', properties: { a: { type: 'string' } } };
    const schemaB = { type: 'object', properties: { b: { type: 'number' } } };
    let reads = 0;
    const request: Record<string, unknown> = {
      model: 'm',
      instructions: 'i',
      input: 'x',
      maxOutputTokens: 100,
    };
    Object.defineProperty(request, 'outputSchema', {
      enumerable: true,
      get: () =>
        reads++ === 0
          ? { name: 'schema_a', schema: schemaA }
          : { name: 'schema_b', schema: schemaB },
    });
    const provider = new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url });
    await provider.analyze(request as never, new AbortController().signal);
    assert.equal(reads, 1, 'outputSchema is read exactly once');
    const wire = JSON.parse(s.bodies[0] ?? '{}') as {
      text: { format: { name: string; schema: unknown } };
    };
    assert.equal(wire.text.format.name, 'schema_a');
    assert.deepEqual(wire.text.format.schema, schemaA, 'name and schema come from the same object');
  } finally {
    await s.close();
  }
});

test('N8: name and schema accessors inside outputSchema are each read once, and a later caller mutation cannot change the wire request', async () => {
  const s = await server();
  try {
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    let nameReads = 0;
    let schemaReads = 0;
    const outputSchema: Record<string, unknown> = {};
    Object.defineProperty(outputSchema, 'name', {
      enumerable: true,
      get: () => (nameReads++ === 0 ? 'schema_a' : 'schema_b'),
    });
    Object.defineProperty(outputSchema, 'schema', {
      enumerable: true,
      get: () => (schemaReads++ === 0 ? schema : { type: 'string' }),
    });
    const provider = new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url });
    await provider.analyze(
      { model: 'm', instructions: 'i', input: 'x', maxOutputTokens: 100, outputSchema } as never,
      new AbortController().signal,
    );
    assert.equal(nameReads, 1);
    assert.equal(schemaReads, 1);
    const wire = JSON.parse(s.bodies[0] ?? '{}') as {
      store: boolean;
      text: { format: { name: string; schema: unknown } };
    };
    assert.equal(wire.text.format.name, 'schema_a');
    assert.deepEqual(wire.text.format.schema, {
      type: 'object',
      properties: { a: { type: 'string' } },
    });
    assert.equal(wire.store, false);
    (schema.properties as Record<string, unknown>).evil = { type: 'string' };
    assert.deepEqual(JSON.parse(s.bodies[0] ?? '{}').text.format.schema, {
      type: 'object',
      properties: { a: { type: 'string' } },
    });
  } finally {
    await s.close();
  }
});

// =====================================================================================================================
// N11: the exported CostLedger
// =====================================================================================================================

const noNonFinite = (value: unknown): boolean => {
  const text = JSON.stringify(value);
  return (
    !/null|Infinity|NaN/.test(text) &&
    !JSON.stringify(Object.values(value as object)).includes('null')
  );
};

test('N11: the exported CostLedger refuses prices and bounds outside the supported range', () => {
  const L = publicApi.CostLedger;
  for (const price of [1_001, 1e6, 1e300, Number.MAX_VALUE])
    assert.throws(
      () => new L({ ...PRICING, inputUsdPerMTok: price }, 1, 100, 100),
      RangeError,
      String(price),
    );
  for (const price of [1_001, 1e300])
    assert.throws(
      () => new L({ ...PRICING, outputUsdPerMTok: price }, 1, 100, 100),
      RangeError,
      String(price),
    );
  assert.throws(() => new L(PRICING, 1_001, 100, 100), RangeError);
  assert.throws(() => new L(PRICING, 1, 1e9 + 1, 100), RangeError);
  assert.throws(() => new L(PRICING, 1, 100, 1e7 + 1), RangeError);
  assert.throws(() => new L(PRICING, 1, 100, 100.5), RangeError);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1])
    assert.throws(() => new L({ ...PRICING, inputUsdPerMTok: bad }, 1, 100, 100), RangeError);
  assert.doesNotThrow(
    () =>
      new L(
        { ...PRICING, inputUsdPerMTok: 1_000, outputUsdPerMTok: 1_000 },
        1_000,
        2_000_000,
        128_000,
      ),
  );
});

test('N11: a finite subtotal can no longer overflow during display rounding (the reported case)', () => {
  // The reported shape: a huge but finite price and the largest credible usage. It must be refused at the boundary.
  assert.throws(
    () =>
      new publicApi.CostLedger(
        { ...PRICING, inputUsdPerMTok: 1e300, outputUsdPerMTok: 1e300 },
        1e308,
        100,
        100,
      ),
    RangeError,
  );
  // At the largest SUPPORTED bounds, accounting stays finite and serialises truthfully.
  const ledger = new publicApi.CostLedger(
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
  assert.ok(Number.isFinite(cost.knownUsd as number));
  assert.ok(Number.isFinite(cost.estimatedExposureUsd) && Number.isFinite(cost.unknownExposureUsd));
  const text = JSON.stringify(cost);
  assert.ok(!/Infinity|NaN/.test(text));
  assert.ok(
    !(cost.complete && /"(?:knownUsd|estimatedExposureUsd|unknownExposureUsd)":null/.test(text)),
    text,
  );
  assert.equal(cost.complete, true);
});

test('N11: normal pricing, excessive usage and incomplete usage give truthful, finite, serialisable accounting', () => {
  const ledger = new publicApi.CostLedger(PRICING, 1, 1_000, 500);
  ledger.recordResponse({
    inputTokens: 1_000,
    outputTokens: 400,
    reasoningTokens: null,
    totalTokens: null,
  });
  const normal = ledger.cost();
  assert.equal(normal.complete, true);
  assert.equal(normal.knownUsd, 0.006);
  assert.equal(normal.estimatedExposureUsd, 0.006);
  assert.ok(noNonFinite({ a: normal.knownUsd, b: normal.estimatedExposureUsd }));
  for (const huge of [1e308, MAX_REPORTED_TOKENS * 10]) {
    const l = new publicApi.CostLedger(PRICING, 1, 1_000, 500);
    l.recordResponse({
      inputTokens: huge,
      outputTokens: huge,
      reasoningTokens: null,
      totalTokens: null,
    });
    const c = l.cost();
    assert.equal(c.complete, false);
    assert.equal(c.knownUsd, null);
    assert.ok(Number.isFinite(c.estimatedExposureUsd) && c.estimatedExposureUsd > 0);
  }
  const partial = new publicApi.CostLedger(PRICING, 1, 1_000, 500);
  partial.recordResponse({
    inputTokens: 1_000,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
  });
  const p = partial.cost();
  assert.equal(p.complete, false);
  assert.ok(p.unknownExposureUsd > 0 && Number.isFinite(p.estimatedExposureUsd));
  assert.ok(!/Infinity|NaN/.test(JSON.stringify(p)));
});

test('N11: the runner still compares admission at full precision and calls the exposure an estimate', async () => {
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: { inputUsdPerMTok: 0, outputUsdPerMTok: 0.025, label: 'p' },
    limits: { maxOutputTokens: 16, maxCostUsd: 0.0000001 },
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.blocked?.reason, 'COST_BUDGET_EXCEEDED');
  const ok = await run(dimmEccSnapshot());
  assert.ok(
    ok.record.applicationLimitations.some((l) => /not exact billing|not a guarantee/.test(l)),
  );
  assert.ok(!('maxPossibleUsd' in ok.record.cost));
  void finding;
});

test('N10: the run request is captured once: changing its fields during the run cannot change the record or the replay key', async () => {
  const request = { syntheticDataDeclared: true, idempotencyKey: 'key-a' } as {
    syntheticDataDeclared: boolean;
    idempotencyKey?: string;
  };
  let runner: ReturnType<typeof createAnalysisRunner> | null = null;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'p',
    analyze: () => {
      request.syntheticDataDeclared = false;
      request.idempotencyKey = 'key-b';
      return Promise.resolve(completed(validOutput()));
    },
  };
  runner = createAnalysisRunner({ provider: provider as never, model: 'm', pricing: PRICING });
  const record = await runner.run(dimmEccSnapshot(), request);
  assert.equal(record.syntheticDataDeclared, true);
  assert.equal(record.status, 'COMPLETED');
  // The result was stored under the key that was captured ('key-a'), so the replay needs no new dispatch.
  const replay = await runner.run(dimmEccSnapshot(), {
    syntheticDataDeclared: true,
    idempotencyKey: 'key-a',
  });
  assert.equal(replay.analysisId, record.analysisId);
});

test('N10: the validated snapshot is an owned, deeply frozen copy, never the caller object', () => {
  const input = dimmEccSnapshot();
  const owned = validateEvidenceSnapshot(input);
  assert.notEqual(owned, input);
  assert.notEqual(owned.logs, input.logs);
  assert.deepEqual(owned, input);
  assert.ok(
    Object.isFrozen(owned) && Object.isFrozen(owned.logs) && Object.isFrozen(owned.logs[0]),
  );
  assert.ok(Object.isFrozen(owned.logs[0]!.findings[0]));
  assert.throws(() => ((owned as { batchId: string }).batchId = 'x'), TypeError);
  // Non-data values cannot be copied and are refused without echoing anything.
  assert.throws(
    () => validateEvidenceSnapshot({ ...input, batchId: () => 'x' }),
    (e: unknown) => e instanceof SnapshotValidationError,
  );
  assert.throws(() => validateEvidenceSnapshot(new Proxy({}, {})), SnapshotValidationError);
});
