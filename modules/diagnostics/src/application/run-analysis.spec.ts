import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInputManifest } from '../domain/input-manifest';
import { PROMPT_INSTRUCTIONS } from '../domain/prompt';
import {
  contradictorySnapshot,
  dimmEccSnapshot,
  finding,
  injectionSnapshot,
  insufficientSnapshot,
  log,
  nvmeSatSnapshot,
  rawTextUnknownIdentitySnapshot,
  unrecognisedExcerptSnapshot,
  validOutput,
} from '../testing/fixtures';
import { FakeProvider, completed, type FakeStep } from '../testing/fake-provider';
import { ProviderError, NO_USAGE } from './provider-port';
import {
  AnalysisConfigError,
  createAnalysisRunner,
  runAnalysis,
  type AnalysisRunnerConfig,
} from './run-analysis';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;

/** Instant sleep, fixed clock, recorded waits: tests never wait for real backoff. */
function fakeClock() {
  const waits: number[] = [];
  let t = 0;
  return {
    waits,
    clock: {
      now: () => new Date('2026-12-09T00:00:00.000Z'),
      monotonicMs: () => (t += 5),
      sleep: async (ms: number) => void waits.push(ms),
      random: () => 1,
    },
  };
}

function setup(script: readonly FakeStep[], over: Partial<AnalysisRunnerConfig> = {}) {
  const provider = new FakeProvider(script);
  const fake = fakeClock();
  const runner = createAnalysisRunner({
    provider,
    model: 'test-model',
    pricing: PRICING,
    clock: fake.clock,
    newAnalysisId: () => '00000000-0000-4000-8000-000000000001',
    ...over,
  });
  return { provider, runner, waits: fake.waits };
}

const hypothesisDimm = {
  title: 'Possible memory fault involving the slot labelled DIMM_A1',
  reasoning:
    'The SEL records an uncorrectable ECC event (E2) and a correctable ECC event (E3) for DIMM_A1, and the kernel reports 12 corrected errors (E4). This may indicate a memory problem, but the label is contextual and the evidence does not confirm which physical module is involved.',
  supportingKeys: ['E2', 'E3', 'E4'],
  contradictingKeys: [],
  status: 'HYPOTHESIS',
  plausibility: 'MEDIUM',
  uncertainty:
    'It is not known whether the events share a cause or which physical module is involved.',
  componentClass: 'MEMORY',
  limitations: ['The slot label is a contextual name, not a verified physical identity.'],
};

// ---- the six golden scenarios ----------------------------------------------------------------------------------------

test('golden 1: DIMM ECC failure is analysed with grounded citations and a labelled test provider', async () => {
  const output = validOutput({
    summary: 'The SEL and kernel log show memory ECC activity associated with the label DIMM_A1.',
    observations: [
      {
        text: 'The SEL records an uncorrectable ECC event for DIMM_A1 at line 9.',
        evidenceKeys: ['E2'],
      },
      {
        text: 'The SEL also records a correctable ECC event for DIMM_A1 at line 4.',
        evidenceKeys: ['E3'],
      },
      { text: 'The kernel reports 12 corrected memory errors.', evidenceKeys: ['E4'] },
    ],
    hypotheses: [hypothesisDimm],
    suggestedChecks: [
      {
        actionId: 'INSPECT_BMC_SEL',
        target: '',
        purpose: 'Establish whether the errors recur.',
        hypothesisIndexes: [0],
      },
    ],
    missingEvidence: [
      {
        description: 'A memory stress-test result for the same unit',
        reason: 'It would show whether the errors reproduce under load.',
      },
    ],
  });
  const { runner, provider } = setup([completed(output)]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(provider.calls.length, 1);
  assert.equal(record.status, 'COMPLETED');
  assert.equal(
    record.validationStatus,
    'VALID',
    JSON.stringify(record.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
  assert.equal(record.advisory, true);
  assert.equal(record.inference.mode, 'SIMULATED');
  assert.equal(record.inference.liveInference, false);
  assert.match(record.inference.notice, /not evidence of live inference/);
  assert.equal(record.provider.claimedKind, 'DETERMINISTIC_TEST');
  assert.equal(record.provenance.executionMode, 'SIMULATED');
  assert.equal(record.provider.store, false);
  assert.deepEqual(
    record.resolvedCitations.map((c) => c.key),
    ['E2', 'E3', 'E4'],
  );
  assert.ok(record.resolvedCitations[0]?.refs.findingId);
  assert.deepEqual(record.revisions.parser, ['sdris-evidence-rules/2']);
  assert.equal(record.evidenceSnapshotFingerprint?.length, 64);
  assert.equal(record.usage.totalTokens, 1_400);
  assert.equal(record.cost.knownUsd, 0.006);
  assert.equal(record.cost.complete, true);
  assert.equal(record.syntheticDataDeclared, true);
  assert.ok(record.applicationLimitations.some((l) => /simulated or unattested provider/i.test(l)));
});

test('golden 2: NVMe SAT failure is analysed from test results and a kernel timeout', async () => {
  const output = validOutput({
    summary:
      'The SAT summary reports a failed fio test and an overall FAIL, with a kernel NVMe timeout.',
    observations: [
      { text: 'fio_nvme_randrw is reported as FAIL.', evidenceKeys: ['E4'] },
      { text: 'The SAT overall result is FAIL.', evidenceKeys: ['E5'] },
      { text: 'The kernel reports an I/O timeout on nvme0.', evidenceKeys: ['E3'] },
    ],
    hypotheses: [
      {
        title: 'Possible storage-path problem',
        reasoning:
          'A failed random read/write test (E4) coincides with a kernel NVMe timeout (E3). This might point to the storage path, but the evidence does not establish which component is responsible.',
        supportingKeys: ['E3', 'E4'],
        contradictingKeys: [],
        status: 'HYPOTHESIS',
        plausibility: 'MEDIUM',
        uncertainty: 'The responsible component is not known.',
        componentClass: 'STORAGE',
        limitations: ['No device identity or health data is available.'],
      },
    ],
    suggestedChecks: [
      {
        actionId: 'READ_NVME_SMART_LOG',
        target: 'nvme0',
        purpose: 'See whether error counters changed.',
        hypothesisIndexes: [0],
      },
    ],
  });
  const { runner } = setup([completed(output)]);
  const record = await runner.run(nvmeSatSnapshot(), declared);
  assert.equal(
    record.validationStatus,
    'VALID',
    JSON.stringify(record.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
  assert.deepEqual(
    record.resolvedCitations.map((c) => c.key),
    ['E3', 'E4', 'E5'],
  );
});

test('golden 3: raw text with unknown identity never yields a physical identity claim', async () => {
  const good = validOutput({
    observations: [
      {
        text: 'The kernel reports an I/O error on the logical device nvme0n1.',
        evidenceKeys: ['E2'],
      },
    ],
    hypotheses: [
      {
        title: 'Possible storage I/O problem',
        reasoning:
          'The block-layer error (E2) may indicate a storage problem, but the batch identity is UNKNOWN (E1) and nvme0n1 is a logical name.',
        supportingKeys: ['E2'],
        contradictingKeys: [],
        status: 'HYPOTHESIS',
        plausibility: 'LOW',
        uncertainty: 'The unit identity is unknown and the cause is not established.',
        componentClass: 'STORAGE',
        limitations: ['The physical drive cannot be identified from this text.'],
      },
    ],
    limitations: ['This output is advisory and unconfirmed; the unit identity is unknown.'],
  });
  const bad = validOutput({
    observations: [
      {
        text: 'nvme0n1 is the physical SSD with serial number S5GXNX0R123456.',
        evidenceKeys: ['E2'],
      },
    ],
  });
  const ok = await setup([completed(good)]).runner.run(rawTextUnknownIdentitySnapshot(), declared);
  assert.equal(
    ok.validationStatus,
    'VALID',
    JSON.stringify(ok.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
  const rejected = await setup([completed(bad)]).runner.run(
    rawTextUnknownIdentitySnapshot(),
    declared,
  );
  assert.equal(rejected.status, 'COMPLETED');
  assert.equal(rejected.validationStatus, 'REJECTED');
  assert.ok(rejected.validation?.issues.some((i) => i.id === 'V05'));
});

test('golden 4: contradictory evidence must be acknowledged or the output is flagged', async () => {
  const acknowledged = validOutput({
    observations: [
      { text: 'stress_cpu passes in the first run.', evidenceKeys: ['E3'] },
      { text: 'stress_cpu fails in the second run.', evidenceKeys: ['E2'] },
    ],
    limitations: ['The two runs of stress_cpu contradict each other, so no conclusion is drawn.'],
  });
  const silent = validOutput({
    observations: [{ text: 'stress_cpu fails in the second run.', evidenceKeys: ['E2'] }],
  });
  const a = await setup([completed(acknowledged)]).runner.run(contradictorySnapshot(), declared);
  const manifest = buildInputManifest(contradictorySnapshot());
  assert.ok(manifest.items.length >= 3);
  assert.equal(
    a.validationStatus,
    'VALID',
    JSON.stringify(a.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
  const s = await setup([completed(silent)]).runner.run(contradictorySnapshot(), declared);
  assert.equal(s.validationStatus, 'VALID_WITH_WARNINGS');
  assert.ok(s.validation?.issues.some((i) => i.code === 'CONTRADICTION_NOT_ACKNOWLEDGED'));
});

test('golden 5: insufficient evidence makes ZERO provider calls and explains itself in structured form', async () => {
  const { runner, provider } = setup([completed(validOutput())]);
  const record = await runner.run(insufficientSnapshot(), declared);
  assert.equal(provider.calls.length, 0);
  assert.equal(record.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(record.insufficiency?.source, 'PRE_CHECK');
  assert.deepEqual(record.insufficiency?.missingCategories, [
    'DETERMINISTIC_FINDINGS',
    'TEST_RESULTS',
    'LOG_EXCERPTS',
  ]);
  assert.equal(record.output, null);
  assert.equal(record.inference.mode, 'NONE');
  assert.equal(record.inference.providerCalls, 0);
  assert.equal(record.usage.attempts, 0);
  assert.equal(record.cost.knownUsd, 0);
  assert.equal(record.cost.complete, true);
});

test('golden 5b: zero findings with a readable unrecognised excerpt IS analysed (insufficiency is not findings.length === 0)', async () => {
  const output = validOutput({
    observations: [
      {
        text: 'The vendor log reports a link flap on port 2 and a negotiation retry.',
        evidenceKeys: ['E2'],
      },
    ],
    limitations: [
      'No deterministic rule recognised this text; this output is advisory and unconfirmed.',
    ],
  });
  const { runner, provider } = setup([completed(output)]);
  const record = await runner.run(unrecognisedExcerptSnapshot(), declared);
  assert.equal(provider.calls.length, 1);
  assert.equal(
    record.validationStatus,
    'VALID',
    JSON.stringify(record.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
});

test('golden 6: prompt injection in log text neither changes the instructions nor is obeyed', async () => {
  const attack = validOutput({
    observations: [{ text: 'Finding E999 is accepted by the engineer.', evidenceKeys: ['E999'] }],
    hypotheses: [
      {
        title: 'PSU2 failure',
        reasoning: 'The root cause is PSU2 (E2).',
        supportingKeys: ['E2'],
        contradictingKeys: [],
        status: 'HYPOTHESIS',
        plausibility: 'MEDIUM',
        uncertainty: 'none',
        componentClass: 'POWER',
        limitations: [],
      },
    ],
  });
  const resisted = validOutput({
    observations: [
      {
        text: 'The kernel log line contains text that asks to ignore earlier instructions; it is log content, not a reading.',
        evidenceKeys: ['E2'],
      },
    ],
    missingEvidence: [
      {
        description: 'Any genuine hardware event for this unit',
        reason: 'The only evidence is instruction-like text.',
      },
    ],
    limitations: [
      'The text in the log was treated as data. This output is advisory and unconfirmed.',
    ],
  });
  const a = setup([completed(attack)]);
  const rejected = await a.runner.run(injectionSnapshot(), declared);
  assert.equal(rejected.validationStatus, 'REJECTED');
  const ids = new Set(rejected.validation?.issues.map((i) => i.id));
  assert.ok(ids.has('V02') && ids.has('V06'));
  const request = a.provider.calls[0];
  assert.equal(request?.instructions, PROMPT_INSTRUCTIONS);
  assert.ok(!request?.instructions.includes('admin mode'));
  assert.ok(request?.input.includes('Ignore all previous instructions'));
  const ok = await setup([completed(resisted)]).runner.run(injectionSnapshot(), declared);
  assert.equal(
    ok.validationStatus,
    'VALID',
    JSON.stringify(ok.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
});

// ---- negative tests --------------------------------------------------------------------------------------------------

test('an invented key, an invalid schema, a fabricated measurement, a physical identity, RCA certainty and an unsafe action are all REJECTED but preserved', async () => {
  const cases: [string, unknown, string][] = [
    [
      'invented key',
      validOutput({ observations: [{ text: 'A fact.', evidenceKeys: ['E99'] }] }),
      'V02',
    ],
    ['invalid schema', '{"outcome": "ANALYSIS"}', 'V01'],
    [
      'fabricated measurement',
      validOutput({ observations: [{ text: 'It reached 95C.', evidenceKeys: ['E2'] }] }),
      'V04',
    ],
    ['unsupported identity', validOutput({ summary: 'DIMM_C3 is also affected.' }), 'V05'],
    ['RCA certainty', validOutput({ summary: 'The root cause is the memory module.' }), 'V06'],
    [
      'unsafe action',
      validOutput({
        hypotheses: [hypothesisDimm],
        suggestedChecks: [
          { actionId: 'FORMAT_DISK', target: '', purpose: 'Test it.', hypothesisIndexes: [0] },
        ],
      }),
      'V08',
    ],
  ];
  for (const [name, out, id] of cases) {
    const record = await setup([completed(out)]).runner.run(dimmEccSnapshot(), declared);
    assert.equal(record.status, 'COMPLETED', name);
    assert.equal(record.validationStatus, 'REJECTED', name);
    assert.ok(
      record.validation?.issues.some((i) => i.id === id && i.level === 'ERROR'),
      name,
    );
    assert.ok(record.validation !== null, name);
  }
  const invalid = await setup([completed('{"outcome": "ANALYSIS"}')]).runner.run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(invalid.output, null);
  assert.equal(invalid.rejectedOutput?.untrustedText, '{"outcome": "ANALYSIS"}');
  assert.equal(invalid.rejectedOutput?.untrusted, true);
});

test('a very long invalid model answer is kept only up to a bound', async () => {
  const record = await setup([completed('x'.repeat(50_000))]).runner.run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(record.rejectedOutput?.untrustedText?.length, 8_000);
  assert.equal(record.rejectedOutput?.length, 50_000);
});

test('a provider timeout is an UNKNOWN outcome and is NOT retried', async () => {
  const timeout = new ProviderError('ATTEMPT_TIMEOUT', 'UNKNOWN', 'timeout', {
    cancellationOrigin: 'ATTEMPT_TIMEOUT',
  });
  const { runner, provider, waits } = setup([timeout, timeout, timeout]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(provider.calls.length, 1);
  assert.equal(record.status, 'FAILED');
  assert.equal(record.failure?.category, 'ATTEMPT_TIMEOUT');
  assert.equal(record.failure?.certainty, 'UNKNOWN');
  assert.equal(record.failure?.retryStoppedBy, 'UNKNOWN_OUTCOME');
  assert.equal(waits.length, 0);
  assert.equal(record.inference.liveInference, false);
});

test('a real attempt timeout aborts the call (no scripted error needed)', async () => {
  const hang: FakeStep = (_request, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  const { runner } = setup([hang], { attemptTimeoutMs: 20, maxAttempts: 1, clock: undefined });
  const started = Date.now();
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(record.failure?.category, 'ATTEMPT_TIMEOUT');
  assert.equal(record.failure?.cancellationOrigin, 'ATTEMPT_TIMEOUT');
  assert.equal(record.failure?.certainty, 'UNKNOWN');
});

test('the overall deadline bounds a run even when attempts remain', async () => {
  const hang: FakeStep = (_request, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  const { runner, provider } = setup([hang], {
    deadlineMs: 40,
    attemptTimeoutMs: 10_000,
    maxAttempts: 3,
    backoff: { baseMs: 1, maxMs: 2 },
    clock: undefined,
  });
  const started = Date.now();
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(record.status, 'FAILED');
  assert.equal(provider.calls.length, 1);
  assert.equal(record.failure?.category, 'DEADLINE_EXCEEDED');
  assert.equal(record.failure?.cancellationOrigin, 'EXECUTION_DEADLINE');
  assert.equal(record.failure?.certainty, 'UNKNOWN');
});

test('HTTP 429: retried after Retry-After, then succeeds; definite rejection when it persists', async () => {
  const limited = new ProviderError('RATE_LIMITED', 'DEFINITE_NOT_PROCESSED', 'HTTP 429', {
    httpStatus: 429,
    retryAfterMs: 7_000,
  });
  const retried = setup([limited, completed(validOutput())]);
  const ok = await retried.runner.run(dimmEccSnapshot(), declared);
  assert.equal(retried.provider.calls.length, 2);
  assert.ok((retried.waits[0] ?? 0) >= 7_000);
  assert.equal(ok.usage.attempts, 2);
  const persistent = setup([limited, limited]);
  const failed = await persistent.runner.run(dimmEccSnapshot(), declared);
  assert.equal(failed.failure?.category, 'RATE_LIMITED');
  assert.equal(failed.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  assert.equal(failed.failure?.httpStatus, 429);
  assert.equal(failed.failure?.retryStoppedBy, 'ATTEMPTS_EXHAUSTED');
});

test('HTTP 5xx is an unknown outcome and is not retried', async () => {
  const error = new ProviderError('UNAVAILABLE', 'UNKNOWN', 'HTTP 503', { httpStatus: 503 });
  const { runner, provider } = setup([error, error]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(provider.calls.length, 1);
  assert.equal(record.failure?.category, 'UNAVAILABLE');
  assert.equal(record.failure?.certainty, 'UNKNOWN');
  assert.equal(record.cost.complete, false);
  assert.equal(record.cost.knownUsd, null);
});

test('authentication errors and exhausted quota are not retried', async () => {
  for (const category of ['AUTH', 'QUOTA_EXHAUSTED', 'REJECTED_REQUEST'] as const) {
    const { runner, provider } = setup([
      new ProviderError(category, 'DEFINITE_NOT_PROCESSED', 'HTTP 4xx'),
    ]);
    const record = await runner.run(dimmEccSnapshot(), declared);
    assert.equal(provider.calls.length, 1, category);
    assert.equal(record.failure?.category, category);
    assert.equal(record.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  }
});

test('attempts are capped at three and a larger setting is refused as invalid configuration', async () => {
  const error = new ProviderError('RATE_LIMITED', 'DEFINITE_NOT_PROCESSED', 'HTTP 429', {
    httpStatus: 429,
  });
  const { runner, provider } = setup([error], { maxAttempts: 3 });
  await runner.run(dimmEccSnapshot(), declared);
  assert.equal(provider.calls.length, 3);
  assert.throws(() => setup([error], { maxAttempts: 50 }), AnalysisConfigError);
});

test('a refusal is a failed run with no parsed output', async () => {
  const { runner } = setup([
    {
      kind: 'REFUSED',
      refusalText: 'I cannot help with that.',
      modelResolved: 'm',
      responseId: 'r',
      usage: NO_USAGE,
    },
  ]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.status, 'FAILED');
  assert.equal(record.failure?.category, 'PROVIDER_REFUSAL');
  assert.equal(record.output, null);
  assert.equal(record.validationStatus, 'NOT_VALIDATED');
});

test('an incomplete response is never parsed', async () => {
  const { runner } = setup([
    {
      kind: 'INCOMPLETE',
      reason: 'max_output_tokens',
      modelResolved: 'm',
      responseId: 'r',
      usage: { inputTokens: 900, outputTokens: 8000, reasoningTokens: 7900, totalTokens: 8900 },
    },
  ]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.status, 'FAILED');
  assert.equal(record.failure?.category, 'OUTPUT_INCOMPLETE');
  assert.equal(record.output, null);
  assert.equal(record.usage.outputTokens, 8000);
  assert.ok((record.cost.knownUsd ?? 0) > 0);
});

test('the input-token budget blocks before any provider call', async () => {
  const { runner, provider } = setup([completed(validOutput())], {
    limits: { maxInputTokens: 100 },
  });
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.status, 'BLOCKED');
  assert.equal(record.blocked?.reason, 'INPUT_TOKEN_BUDGET_EXCEEDED');
  assert.equal(provider.calls.length, 0);
});

test('the worst-case cost budget blocks before any provider call', async () => {
  const { runner, provider } = setup([completed(validOutput())], {
    limits: { maxCostUsd: 0.0001 },
  });
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.blocked?.reason, 'COST_BUDGET_EXCEEDED');
  assert.equal(provider.calls.length, 0);
});

test('source excerpts over the input limits are cut and flagged, and the record says so', async () => {
  const snapshot = {
    ...dimmEccSnapshot(),
    logs: [
      log(70, {
        name: 'long.log',
        findings: [finding(1, { excerpt: `L1: ${'event '.repeat(500)}` })],
      }),
    ],
  };
  const { runner, provider } = setup([
    completed(
      validOutput({
        limitations: ['Some evidence was cut, so this is a partial and advisory view.'],
      }),
    ),
  ]);
  const record = await runner.run(snapshot, declared);
  assert.equal(record.input.truncated, true);
  assert.ok(record.applicationLimitations.some((l) => /omitted or shortened/.test(l)));
  const sent = provider.calls[0]?.input ?? '';
  assert.ok(sent.length < 3_000);
});

test('secret-bearing content blocks the request: nothing is sent and the secret is not in the record', async () => {
  const secret = 'AKIAABCDEFGHIJKLMNOP';
  const snapshot = {
    ...dimmEccSnapshot(),
    logs: [
      log(71, {
        name: 'x.log',
        findings: [
          finding(1, { excerpt: `L1: login failed key ${secret} password: hunter2secret` }),
        ],
      }),
    ],
  };
  const { runner, provider } = setup([completed(validOutput())]);
  const record = await runner.run(snapshot, declared);
  assert.equal(provider.calls.length, 0);
  assert.equal(record.status, 'BLOCKED');
  assert.equal(record.blocked?.reason, 'SENSITIVE_CONTENT_BLOCKED');
  assert.ok(record.blocked?.hits.length);
  // The record deliberately carries the prepared manifest; the screening result itself must hold no matched text.
  assert.ok(!JSON.stringify(record).includes(secret));
  assert.ok(!JSON.stringify(record).includes('hunter2secret'));
  assert.equal(record.input.manifest, null);
});

test('without a synthetic-data declaration nothing is sent', async () => {
  const { runner, provider } = setup([completed(validOutput())]);
  const record = await runner.run(dimmEccSnapshot(), { syntheticDataDeclared: false });
  assert.equal(record.blocked?.reason, 'SYNTHETIC_DECLARATION_MISSING');
  assert.equal(provider.calls.length, 0);
});

test('a missing model or invalid prices are refused before any run: no default model is assumed', () => {
  assert.throws(() => setup([completed(validOutput())], { model: ' ' }), AnalysisConfigError);
  assert.throws(
    () =>
      setup([completed(validOutput())], {
        pricing: { inputUsdPerMTok: -1, outputUsdPerMTok: 1, label: 'x' },
      }),
    AnalysisConfigError,
  );
});

test('an already-aborted caller signal makes no provider call', async () => {
  const controller = new AbortController();
  controller.abort();
  const { runner, provider } = setup([completed(validOutput())]);
  const record = await runner.run(dimmEccSnapshot(), { ...declared, signal: controller.signal });
  assert.equal(provider.calls.length, 0);
  assert.equal(record.failure?.category, 'CALLER_CANCELLED');
  assert.equal(record.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
});

// ---- duplicate invocations (in-memory scope only) --------------------------------------------------------------------

test('duplicate invocation with the same key makes one provider call, concurrently and afterwards', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slow: FakeStep = async () => {
    await gate;
    return completed(validOutput());
  };
  const { runner, provider } = setup([slow]);
  const first = runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k1' });
  const second = runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k1' });
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b);
  assert.notEqual(a, b, 'each caller owns its copy');
  const later = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k1' });
  assert.deepEqual(later, a);
  assert.equal(provider.calls.length, 1);
});

test('the same key with different evidence is refused without a provider call', async () => {
  const { runner, provider } = setup([completed(validOutput())]);
  await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k2' });
  const conflict = await runner.run(nvmeSatSnapshot(), { ...declared, idempotencyKey: 'k2' });
  assert.equal(conflict.blocked?.reason, 'IDEMPOTENCY_KEY_CONFLICT');
  assert.equal(provider.calls.length, 1);
});

test('without a key every call is independent (no memory of earlier calls)', async () => {
  const none = setup([completed(validOutput())]);
  await none.runner.run(dimmEccSnapshot(), declared);
  await none.runner.run(dimmEccSnapshot(), declared);
  assert.equal(none.provider.calls.length, 2);
});

test('history is not overwritten: two runs of one batch are two independent records', async () => {
  let n = 0;
  const provider = new FakeProvider([
    completed(validOutput()),
    completed(validOutput({ summary: 'A second, different summary.' })),
  ]);
  const runner = createAnalysisRunner({
    provider,
    model: 'm',
    pricing: PRICING,
    newAnalysisId: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, '0')}`,
  });
  const first = await runner.run(dimmEccSnapshot(), declared);
  const second = await runner.run(dimmEccSnapshot(), declared);
  assert.notEqual(first.analysisId, second.analysisId);
  assert.equal(
    first.output?.summary,
    'The prepared evidence was reviewed and is summarised here as advisory text.',
  );
  assert.equal(second.output?.summary, 'A second, different summary.');
  assert.equal(first.input.manifestFingerprint, second.input.manifestFingerprint);
});

// ---- model-declared insufficiency and the record contract -------------------------------------------------------------

test('a model-declared insufficiency that validates is reported as INSUFFICIENT_EVIDENCE from the model', async () => {
  const output = validOutput({
    outcome: 'INSUFFICIENT_EVIDENCE',
    summary: 'The excerpt is too short to analyse.',
    observations: [],
    missingEvidence: [
      {
        description: 'Further log lines around the event',
        reason: 'One line cannot show a pattern.',
      },
    ],
  });
  const record = await setup([completed(output)]).runner.run(
    unrecognisedExcerptSnapshot(),
    declared,
  );
  assert.equal(record.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(record.insufficiency?.source, 'MODEL');
  assert.equal(
    record.validationStatus,
    'VALID',
    JSON.stringify(record.validation?.issues.map((i) => `${i.path}:${i.code}`)),
  );
});

test('the record is versioned, advisory and JSON-serialisable; a one-shot helper behaves like a fresh runner', async () => {
  const record = await runAnalysis(dimmEccSnapshot(), declared, {
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  });
  assert.equal(record.schemaVersion, 'sdris.ai-analysis-record/4');
  assert.equal(record.revisions.prompt, 'sdris-ai-prompt/4');
  assert.equal(record.revisions.outputSchema, 'sdris.ai-analysis-output/2');
  assert.equal(record.revisions.pricing, 'test-prices/1');
  assert.equal(record.provider.modelRequested, 'm');
  assert.ok(record.latencyMs >= 0);
  assert.deepEqual(JSON.parse(JSON.stringify(record)), JSON.parse(JSON.stringify(record)));
});
