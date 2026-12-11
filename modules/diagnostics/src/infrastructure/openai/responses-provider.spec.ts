import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { ProviderError, type ProviderRequest } from '../../application/provider-port';
import { createAnalysisRunner } from '../../application/run-analysis';
import { OUTPUT_JSON_SCHEMA, OUTPUT_SCHEMA_NAME } from '../../domain/output';
import { dimmEccSnapshot, validOutput } from '../../testing/fixtures';
import { OpenAIResponsesProvider } from './responses-provider';

const KEY = 'sk-test-CANARYKEY1234567890abcdef';

const REQUEST: ProviderRequest = {
  model: 'some-model',
  instructions: 'INSTRUCTIONS',
  input: '{"evidence":[]}',
  outputSchema: { name: OUTPUT_SCHEMA_NAME, schema: OUTPUT_JSON_SCHEMA },
  maxOutputTokens: 1234,
};

interface Seen {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function stub(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void,
) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const entry: Seen = { method: req.method, url: req.url, headers: req.headers, body: {} };
      try {
        entry.body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        /* not json */
      }
      seen.push(entry);
      handler(req, res, entry);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/responses`;
  return { url, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const json = (
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

const okBody = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'resp_123',
  object: 'response',
  status: 'completed',
  model: 'some-model-2026-12-01',
  output: [
    { type: 'reasoning', summary: [] },
    {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    },
  ],
  usage: {
    input_tokens: 800,
    output_tokens: 300,
    total_tokens: 1100,
    output_tokens_details: { reasoning_tokens: 120 },
  },
  ...extra,
});

async function failure(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ProviderError, 'expected a ProviderError');
    return error;
  }
  assert.fail('expected the call to fail');
}

test('the request: strict json_schema format, store false, no tools, bearer key, the configured model and output budget', async () => {
  const s = await stub((_req, res) => json(res, 200, okBody('{"ok":true}')));
  try {
    const provider = new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url });
    const result = await provider.analyze(REQUEST, new AbortController().signal);
    const seen = s.seen[0];
    assert.equal(seen?.method, 'POST');
    assert.equal(seen?.headers.authorization, `Bearer ${KEY}`);
    assert.equal(seen?.headers['content-type'], 'application/json');
    const body = seen?.body ?? {};
    assert.equal(body.model, 'some-model');
    assert.equal(body.store, false);
    assert.equal(body.instructions, 'INSTRUCTIONS');
    assert.equal(body.input, '{"evidence":[]}');
    assert.equal(body.max_output_tokens, 1234);
    assert.deepEqual(body.text, {
      format: {
        type: 'json_schema',
        name: OUTPUT_SCHEMA_NAME,
        schema: JSON.parse(JSON.stringify(OUTPUT_JSON_SCHEMA)),
        strict: true,
      },
    });
    for (const forbidden of [
      'tools',
      'tool_choice',
      'previous_response_id',
      'conversation',
      'background',
      'stream',
      'temperature',
      'reasoning',
    ]) {
      assert.ok(
        !(forbidden in body),
        `${forbidden} must not be sent unless supplied by the caller`,
      );
    }
    assert.equal(result.kind, 'COMPLETED');
    if (result.kind === 'COMPLETED') {
      assert.equal(result.outputText, '{"ok":true}');
      assert.equal(result.modelResolved, 'some-model-2026-12-01');
      assert.equal(result.responseId, 'resp_123');
      assert.deepEqual(result.usage, {
        inputTokens: 800,
        outputTokens: 300,
        reasoningTokens: 120,
        totalTokens: 1100,
      });
    }
    // A loopback stub is a test double, never "real".
    assert.equal(provider.kind, 'DETERMINISTIC_TEST');
  } finally {
    await s.close();
  }
});

test('caller-verified request fields are passed through; reserved fields are refused', async () => {
  const s = await stub((_req, res) => json(res, 200, okBody('{}')));
  try {
    const provider = new OpenAIResponsesProvider({
      apiKey: KEY,
      baseUrl: s.url,
      requestOverrides: { reasoning: { effort: 'low' } },
    });
    await provider.analyze(REQUEST, new AbortController().signal);
    assert.deepEqual(s.seen[0]?.body.reasoning, { effort: 'low' });
  } finally {
    await s.close();
  }
  for (const reserved of ['store', 'tools', 'text', 'model', 'previous_response_id']) {
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, requestOverrides: { [reserved]: 1 } }),
      /reserved/,
    );
  }
});

test('the provider only ever sends the key to the OpenAI API or a loopback test address', () => {
  assert.equal(new OpenAIResponsesProvider({ apiKey: KEY }).kind, 'REAL');
  for (const bad of [
    'https://evil.example.com/v1/responses',
    'http://api.openai.com/v1/responses',
    'http://10.0.0.5:8080/',
    'ftp://127.0.0.1/',
    'not a url',
  ]) {
    assert.throws(() => new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: bad }), /provider URL/);
  }
  assert.throws(() => new OpenAIResponsesProvider({ apiKey: '' }), /API key/);
  assert.throws(() => new OpenAIResponsesProvider({ apiKey: 'has space' }), /API key/);
});

test('the key never appears when the provider is serialised or when a failure is reported', async () => {
  const provider = new OpenAIResponsesProvider({ apiKey: KEY });
  assert.ok(!JSON.stringify(provider).includes(KEY));
  assert.ok(!String(Object.values(provider)).includes(KEY));
  const s = await stub((_req, res) =>
    json(res, 401, {
      error: { code: 'invalid_api_key', message: `Incorrect API key provided: ${KEY}` },
    }),
  );
  try {
    const p = new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url });
    const error = await failure(p.analyze(REQUEST, new AbortController().signal));
    assert.equal(error.category, 'AUTH');
    assert.equal(error.certainty, 'DEFINITE_NOT_PROCESSED');
    assert.ok(
      !error.message.includes(KEY) &&
        !JSON.stringify(error).includes(KEY) &&
        !String(error.stack).includes(KEY),
    );
    assert.equal(error.message, 'HTTP 401 (invalid_api_key)');
  } finally {
    await s.close();
  }
});

test('a refusal item and an incomplete response are returned as such, never as output text', async () => {
  const refusal = await stub((_req, res) =>
    json(res, 200, {
      id: 'r',
      model: 'm',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot assist.' }] }],
    }),
  );
  const incomplete = await stub((_req, res) =>
    json(res, 200, {
      id: 'r',
      model: 'm',
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"part' }] }],
      usage: { input_tokens: 10, output_tokens: 8000 },
    }),
  );
  try {
    const a = await new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: refusal.url }).analyze(
      REQUEST,
      new AbortController().signal,
    );
    assert.equal(a.kind, 'REFUSED');
    const b = await new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: incomplete.url }).analyze(
      REQUEST,
      new AbortController().signal,
    );
    assert.equal(b.kind, 'INCOMPLETE');
    if (b.kind === 'INCOMPLETE') assert.equal(b.reason, 'max_output_tokens');
    assert.ok(!('outputText' in b));
  } finally {
    await refusal.close();
    await incomplete.close();
  }
});

test('HTTP errors are classified: 429 (rate limit vs quota, Retry-After in seconds and as a date), 4xx, 5xx', async () => {
  const cases: {
    status: number;
    body: unknown;
    headers?: Record<string, string>;
    category: string;
    certainty: string;
    retryable: boolean;
  }[] = [
    {
      status: 429,
      body: { error: { code: 'rate_limit_exceeded', type: 'rate_limit_error' } },
      headers: { 'retry-after': '3' },
      category: 'RATE_LIMITED',
      certainty: 'DEFINITE_NOT_PROCESSED',
      retryable: true,
    },
    {
      status: 429,
      body: { error: { code: 'insufficient_quota', type: 'insufficient_quota' } },
      category: 'QUOTA_EXHAUSTED',
      certainty: 'DEFINITE_NOT_PROCESSED',
      retryable: false,
    },
    {
      status: 429,
      body: { error: { code: 'project_spend_limit_exceeded' } },
      category: 'QUOTA_EXHAUSTED',
      certainty: 'DEFINITE_NOT_PROCESSED',
      retryable: false,
    },
    {
      status: 400,
      body: { error: { code: 'invalid_request_error' } },
      category: 'REJECTED_REQUEST',
      certainty: 'DEFINITE_NOT_PROCESSED',
      retryable: false,
    },
    {
      status: 403,
      body: {},
      category: 'AUTH',
      certainty: 'DEFINITE_NOT_PROCESSED',
      retryable: false,
    },
    {
      status: 500,
      body: { error: { code: 'server_error' } },
      category: 'UNAVAILABLE',
      certainty: 'UNKNOWN',
      retryable: false,
    },
    {
      status: 503,
      body: { error: { code: 'server_is_overloaded' } },
      headers: { 'retry-after': '2' },
      category: 'UNAVAILABLE',
      certainty: 'UNKNOWN',
      retryable: false,
    },
  ];
  for (const c of cases) {
    const s = await stub((_req, res) => json(res, c.status, c.body, c.headers));
    try {
      const error = await failure(
        new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url }).analyze(
          REQUEST,
          new AbortController().signal,
        ),
      );
      assert.equal(error.category, c.category, `${c.status}`);
      assert.equal(error.certainty, c.certainty, `${c.status}`);
      assert.equal(error.retryable, c.retryable, `${c.status}`);
      assert.equal(error.options.httpStatus, c.status);
    } finally {
      await s.close();
    }
  }
  const dated = await stub((_req, res) =>
    json(res, 429, {}, { 'retry-after': new Date(Date.now() + 5_000).toUTCString() }),
  );
  try {
    const error = await failure(
      new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: dated.url }).analyze(
        REQUEST,
        new AbortController().signal,
      ),
    );
    assert.ok(
      (error.options.retryAfterMs ?? 0) > 2_000 && (error.options.retryAfterMs ?? 0) <= 5_000,
    );
  } finally {
    await dated.close();
  }
  const seconds = await stub((_req, res) => json(res, 429, {}, { 'retry-after': '3' }));
  try {
    const error = await failure(
      new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: seconds.url }).analyze(
        REQUEST,
        new AbortController().signal,
      ),
    );
    assert.equal(error.options.retryAfterMs, 3_000);
  } finally {
    await seconds.close();
  }
});

test('a response body is never copied into an error', async () => {
  const s = await stub((_req, res) =>
    json(res, 500, { error: { code: 'server_error', message: 'SECRET-LOG-CONTENT-IN-ERROR' } }),
  );
  try {
    const error = await failure(
      new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url }).analyze(
        REQUEST,
        new AbortController().signal,
      ),
    );
    assert.ok(!JSON.stringify(error).includes('SECRET-LOG-CONTENT-IN-ERROR'));
    assert.ok(!error.message.includes('SECRET'));
  } finally {
    await s.close();
  }
});

test('malformed successes are unusable: not JSON is UNKNOWN, no output text is PROCESSED, oversized is UNKNOWN, a failed status is UNKNOWN', async () => {
  const bodies: {
    name: string;
    send: (res: http.ServerResponse) => void;
    options?: { maxResponseBytes: number };
    category: string;
    certainty: string;
  }[] = [
    {
      name: 'not json',
      send: (res) => {
        res.writeHead(200);
        res.end('<html>');
      },
      category: 'MALFORMED_RESPONSE',
      certainty: 'UNKNOWN',
    },
    {
      name: 'no output text',
      send: (res) => json(res, 200, { id: 'r', status: 'completed', output: [] }),
      category: 'MALFORMED_RESPONSE',
      certainty: 'PROCESSED',
    },
    {
      name: 'oversized',
      send: (res) => json(res, 200, okBody('x'.repeat(5_000))),
      options: { maxResponseBytes: 1_024 },
      category: 'MALFORMED_RESPONSE',
      certainty: 'UNKNOWN',
    },
    {
      name: 'failed status',
      send: (res) => json(res, 200, { id: 'r', status: 'failed', error: { code: 'server_error' } }),
      category: 'UNAVAILABLE',
      certainty: 'UNKNOWN',
    },
  ];
  for (const b of bodies) {
    const s = await stub((_req, res) => b.send(res));
    try {
      const error = await failure(
        new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url, ...b.options }).analyze(
          REQUEST,
          new AbortController().signal,
        ),
      );
      assert.equal(error.category, b.category, b.name);
      assert.equal(error.certainty, b.certainty, b.name);
    } finally {
      await s.close();
    }
  }
});

test('timeouts and cancellation are unknown outcomes; a refused connection is definitely not processed', async () => {
  const hang = await stub(() => undefined);
  try {
    const slow = new OpenAIResponsesProvider({
      apiKey: KEY,
      baseUrl: hang.url,
      requestTimeoutMs: 50,
    });
    const timeout = await failure(slow.analyze(REQUEST, new AbortController().signal));
    assert.equal(timeout.category, 'ATTEMPT_TIMEOUT');
    assert.equal(timeout.certainty, 'UNKNOWN');
    assert.equal(timeout.retryable, false);
    const controller = new AbortController();
    const pending = new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: hang.url }).analyze(
      REQUEST,
      controller.signal,
    );
    setTimeout(() => controller.abort(), 30);
    const aborted = await failure(pending);
    assert.equal(aborted.category, 'CALLER_CANCELLED');
    assert.equal(aborted.options.cancellationOrigin, 'CALLER');
    assert.equal(aborted.certainty, 'UNKNOWN');
  } finally {
    await hang.close();
  }
  const closed = await stub(() => undefined);
  const deadUrl = closed.url;
  await closed.close();
  const network = await failure(
    new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: deadUrl }).analyze(
      REQUEST,
      new AbortController().signal,
    ),
  );
  assert.equal(network.category, 'CONNECTION_FAILED');
  assert.equal(network.certainty, 'DEFINITE_NOT_PROCESSED');
  assert.equal(network.retryable, true);
});

test('a redirect is refused: the key is never forwarded to the redirect target', async () => {
  const target = await stub((_req, res) => json(res, 200, okBody('{}')));
  const origin = await stub((_req, res) => {
    res.writeHead(307, { location: target.url });
    res.end();
  });
  try {
    const error = await failure(
      new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: origin.url }).analyze(
        REQUEST,
        new AbortController().signal,
      ),
    );
    assert.equal(error.category, 'NETWORK');
    assert.equal(origin.seen.length, 1);
    assert.equal(target.seen.length, 0, 'the redirect target must receive no request');
  } finally {
    await origin.close();
    await target.close();
  }
});

test('end to end through the runner against the stub: usage, latency and a clear non-live label', async () => {
  const s = await stub((_req, res) => json(res, 200, okBody(JSON.stringify(validOutput()))));
  try {
    const provider = new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url });
    const runner = createAnalysisRunner({
      provider,
      model: 'some-model',
      pricing: { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'p/1' },
    });
    const record = await runner.run(dimmEccSnapshot(), { syntheticDataDeclared: true });
    assert.equal(record.validationStatus, 'VALID');
    assert.equal(record.provider.modelResolved, 'some-model-2026-12-01');
    assert.equal(record.usage.inputTokens, 800);
    assert.equal(record.cost.knownUsd, 0.0046);
    assert.equal(record.inference.liveInference, false);
    assert.equal(record.inference.mode, 'SIMULATED');
    // The request body that crossed the wire holds the evidence payload but never the key or any database id.
    const sent = JSON.stringify(s.seen[0]?.body);
    assert.ok(!sent.includes(KEY));
    assert.ok(!sent.includes('00000000-0000-4000-8000'));
    assert.ok(!JSON.stringify(record).includes(KEY));
  } finally {
    await s.close();
  }
});

test('a call cancelled before it starts sends nothing and is definitely not processed', async () => {
  const s = await stub((_req, res) => json(res, 200, okBody('{}')));
  try {
    const controller = new AbortController();
    controller.abort();
    const error = await failure(
      new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: s.url }).analyze(
        REQUEST,
        controller.signal,
      ),
    );
    assert.equal(error.category, 'CALLER_CANCELLED');
    assert.equal(error.certainty, 'DEFINITE_NOT_PROCESSED');
    assert.equal(s.seen.length, 0);
  } finally {
    await s.close();
  }
});

test('an endless response is cut at the size limit while streaming, not buffered whole', async () => {
  let written = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      let open = true;
      res.on('close', () => (open = false));
      const pump = () => {
        while (open && written < 50_000_000) {
          const chunk = 'x'.repeat(64 * 1024);
          written += chunk.length;
          if (!res.write(chunk)) {
            res.once('drain', pump);
            return;
          }
        }
      };
      pump();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/responses`;
  try {
    const error = await failure(
      new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: url, maxResponseBytes: 200_000 }).analyze(
        REQUEST,
        new AbortController().signal,
      ),
    );
    assert.equal(error.category, 'MALFORMED_RESPONSE');
    assert.equal(error.certainty, 'UNKNOWN');
    assert.ok(written < 20_000_000, `the adapter kept reading (${written} bytes written)`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
