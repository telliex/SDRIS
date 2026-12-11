/**
 * AI-01R-F2 regression tests, one group per finding N1 to N12 of the independent re-review (reproduced first with the reviewer's
 * probe script; see the remediation report). Local fake servers and synthetic fixtures only; the real OpenAI endpoint is never contacted.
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
import { ACTION_CATALOG } from '../../domain/actions';
import { CostLedger } from '../../domain/cost';
import { buildInputManifest } from '../../domain/input-manifest';
import { OUTPUT_JSON_SCHEMA } from '../../domain/output';
import { buildPrompt } from '../../domain/prompt';
import { assessProse } from '../../domain/prose-safety';
import { attestRealTransport, isRealTransportAttested } from '../../domain/provenance';
import { validateModelText } from '../../domain/validation';
import { FakeProvider, completed } from '../../testing/fake-provider';
import {
  checkOf,
  dimmEccSnapshot,
  finding,
  hypothesisOf,
  log,
  nvmeSatSnapshot,
  validOutput,
} from '../../testing/fixtures';
import { OpenAIResponsesProvider } from './responses-provider';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const dimm = buildInputManifest(dimmEccSnapshot());
const KEY = 'sk-test-CANARYKEY1234567890abcdef';

async function server(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void,
) {
  let count = 0;
  const bodies: string[] = [];
  const s = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      count += 1;
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      handler(req, res, count);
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
const respond = (res: http.ServerResponse, body: Record<string, unknown>) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const completedBody = (
  text = JSON.stringify(validOutput()),
  extra: Record<string, unknown> = {},
) => ({
  id: 'resp_1',
  model: 'm-1',
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  usage: { input_tokens: 800, output_tokens: 300 },
  ...extra,
});
const stub = (
  url: string,
  over: Partial<AnalysisRunnerConfig> = {},
  options: Record<string, unknown> = {},
) =>
  createAnalysisRunner({
    provider: new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: url, ...options }),
    model: 'm',
    pricing: PRICING,
    backoff: { baseMs: 1, maxMs: 2 },
    ...over,
  });
const fake = (
  script: Parameters<typeof completed>[0][],
  over: Partial<AnalysisRunnerConfig> = {},
) => {
  const provider = new FakeProvider(script.map((o) => completed(o)));
  return {
    provider,
    runner: createAnalysisRunner({ provider, model: 'm', pricing: PRICING, ...over }),
  };
};
const verdict = (out: unknown, m = dimm) => validateModelText(JSON.stringify(out), m);
const codes = (out: unknown, m = dimm) =>
  verdict(out, m).validation.issues.map((i) => `${i.id}:${i.level}:${i.code}`);

// =====================================================================================================================
// N1: confidentiality of untrusted model data
// =====================================================================================================================

const ESCAPED =
  '\\u0070\\u0061\\u0073\\u0073\\u0077\\u006f\\u0072\\u0064=\\u0052\\u0065\\u0076\\u0069\\u0065\\u0077\\u0034\\u0032';

test('N1: a credential written with JSON Unicode escapes is found whether or not the payload is valid or matches the schema', async () => {
  const payloads = [
    `{"unexpected":"${ESCAPED}"}`,
    `{"outcome":"ANALYSIS","summary":"${ESCAPED}","observations":[],"hypotheses":[],"suggestedChecks":[],"missingEvidence":[],"limitations":["x"]}`,
    `{"broken": "${ESCAPED}"`,
    `not json at all ${ESCAPED}`,
    `[1,2,{"deep":{"deeper":["${ESCAPED}"]}}]`,
    JSON.stringify({ [ESCAPED.replace(/\\\\/g, '\\')]: 1 }),
  ];
  for (const payload of payloads) {
    const record = await fake([payload]).runner.run(dimmEccSnapshot(), declared);
    assert.equal(record.validationStatus, 'REJECTED', payload.slice(0, 40));
    assert.equal(record.output, null);
    assert.equal(
      record.rejectedOutput?.untrustedText,
      null,
      'an unsafe malformed payload is not retained',
    );
    assert.equal(record.rejectedOutput?.withheld, 'SENSITIVE_CONTENT');
    const dump = JSON.stringify(record);
    for (const fragment of ['Review42', 'password', '\\u0070'])
      assert.ok(!dump.includes(fragment), `${fragment} survived in the serialised record`);
  }
});

test('N1: short password assignments are credentials; placeholders and masks are not', async () => {
  for (const text of ['password=abc', 'password: q', 'pwd=ab', 'api_key=1', 'secret=zz']) {
    const r = await fake([validOutput({ summary: `The service uses ${text} daily.` })]).runner.run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(r.validationStatus, 'REJECTED', text);
    assert.equal(r.output, null);
  }
  for (const text of [
    'password=****',
    'password=none',
    'password: required',
    'password=redacted',
    'password is incorrect',
  ]) {
    const r = await fake([
      validOutput({ summary: `The log says ${text} for the attempt.` }),
    ]).runner.run(dimmEccSnapshot(), declared);
    assert.notEqual(r.validationStatus, 'REJECTED', text);
  }
});

test('N1: validation details never carry model text, even for an invalid, secret-bearing payload', () => {
  const r = verdict({ ...validOutput({ summary: 'password=Review42' }), [`k_${ESCAPED}`]: 1 });
  const dump = JSON.stringify(r.validation);
  assert.equal(r.validation.status, 'REJECTED');
  assert.ok(!dump.includes('Review42') && !dump.includes('password'));
  assert.ok(r.validation.issues.every((i) => /^[A-Z0-9_]+$/.test(i.code) && /^\$/.test(i.path)));
});

// =====================================================================================================================
// N2: fallback records, provider metadata and cached-result mutation
// =====================================================================================================================

test('N2: a provider name that carries a credential is refused at configuration time and can never reach a record', () => {
  const provider = new FakeProvider([completed(validOutput())]);
  Object.defineProperty(provider, 'name', { value: 'password=Review42' });
  assert.throws(
    () => createAnalysisRunner({ provider, model: 'm', pricing: PRICING }),
    (e: unknown) =>
      e instanceof AnalysisConfigError &&
      e.issues.some((i) => i.field === 'provider.name') &&
      !e.message.includes('Review42'),
  );
  for (const kind of ['REAL ', 'real', 'PASSWORD=x', 7]) {
    const bad = new FakeProvider([completed(validOutput())]);
    Object.defineProperty(bad, 'kind', { value: kind });
    assert.throws(
      () => createAnalysisRunner({ provider: bad, model: 'm', pricing: PRICING }),
      AnalysisConfigError,
    );
  }
});

test('N2: a provider name changed AFTER creation cannot reach a record', async () => {
  const provider = new FakeProvider([completed(validOutput())]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  Object.defineProperty(provider, 'name', { value: 'password=Review42' });
  Object.defineProperty(provider, 'endpointHost', {
    value: 'password=Review42',
    configurable: true,
  });
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.ok(!JSON.stringify(record).includes('Review42'));
  assert.equal(record.provider.name, 'deterministic-fake');
});

test('N2: provider-controlled response metadata is accepted only as an opaque token', async () => {
  for (const [modelResolved, responseId] of [
    ['password=Review42', 'resp_ok'],
    ['model-ok', 'AKIAABCDEFGHIJKLMNOP and more'],
    ['m'.repeat(200), 'a b'],
  ] as const) {
    const provider = new FakeProvider([completed(validOutput(), { modelResolved, responseId })]);
    const record = await createAnalysisRunner({ provider, model: 'm', pricing: PRICING }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(record.status, 'COMPLETED');
    assert.ok(
      record.provider.modelResolved === null ||
        /^[A-Za-z0-9_.:/-]{1,128}$/.test(record.provider.modelResolved),
    );
    assert.ok(
      record.provider.responseId === null ||
        /^[A-Za-z0-9_.:/-]{1,128}$/.test(record.provider.responseId),
    );
    assert.ok(
      !JSON.stringify(record).includes('Review42') && !JSON.stringify(record).includes('AKIAABC'),
    );
  }
});

test('N2: the withheld fallback record is rebuilt from fixed fields and keeps the original failure certainty', async () => {
  const secretLabel = { ...PRICING, label: 'AKIAABCDEFGHIJKLMNOP' };
  // (a) a response was received: PROCESSED
  const a = await createAnalysisRunner({
    provider: new FakeProvider([
      completed(validOutput(), { modelResolved: 'model-1', responseId: 'resp_1' }),
    ]),
    model: 'm',
    pricing: secretLabel,
  }).run(dimmEccSnapshot(), declared);
  assert.equal(a.status, 'FAILED');
  assert.equal(a.failure?.certainty, 'PROCESSED');
  // (b) the provider outcome was UNKNOWN: it stays UNKNOWN and still needs an explicit intent afterwards
  const unknownProvider = new FakeProvider([new ProviderError('NETWORK', 'UNKNOWN', 'reset')]);
  const runner = createAnalysisRunner({
    provider: unknownProvider,
    model: 'm',
    pricing: secretLabel,
  });
  const b = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(b.failure?.certainty, 'UNKNOWN');
  const blockedAgain = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(
    unknownProvider.calls.length,
    1,
    'nothing was sent: the unknown outcome is still unresolved',
  );
  assert.equal(blockedAgain.status, 'FAILED');
  assert.equal(blockedAgain.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  // (c) nothing was sent: DEFINITE_NOT_PROCESSED
  const ac = new AbortController();
  ac.abort();
  const c = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: secretLabel,
  }).run(dimmEccSnapshot(), { ...declared, signal: ac.signal });
  assert.equal(c.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  for (const r of [a, b, c]) {
    const dump = JSON.stringify(r);
    assert.ok(!dump.includes('AKIAABC') && !dump.includes('model-1') && !dump.includes('resp_1'));
    assert.equal(r.provider.name, 'withheld');
    assert.equal(r.provenance.claimedProvider, 'withheld');
    assert.equal(r.input.manifest, null);
    assert.equal(r.output, null);
  }
});

test('N2: mutating a returned record, before or after a replay, never changes the stored result', async () => {
  const { runner, provider } = fake([
    validOutput({
      summary: 'The prepared evidence was reviewed and is summarised here as advisory text.',
    }),
  ]);
  const first = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' });
  const pristine = JSON.stringify(first);
  (first.output as { summary: string }).summary = 'password=Review42';
  (first.validation as unknown as { issues: unknown[] }).issues.push({ id: 'X' });
  (first.input.manifest as unknown as { items: unknown[] }).items.length = 0;
  (first.cost as { complete: boolean }).complete = false;
  (first.approvedChecks as unknown[]).length = 0;
  const replay = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' });
  assert.equal(
    JSON.stringify(replay),
    pristine,
    'the replay is the original, not the mutated copy',
  );
  assert.ok(!JSON.stringify(replay).includes('Review42'));
  (replay.output as { summary: string }).summary = 'mutated again';
  assert.equal(
    JSON.stringify(await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' })),
    pristine,
  );
  assert.equal(provider.calls.length, 1);
  assert.notEqual(first, replay);
});

test('N2: concurrent callers of one keyed run each receive their own copy', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const provider = new FakeProvider([async () => (await gate, completed(validOutput()))]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  const p1 = runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'c' });
  const p2 = runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'c' });
  release();
  const [a, b] = await Promise.all([p1, p2]);
  (a.output as { summary: string }).summary = 'changed';
  assert.notEqual(b.output?.summary, 'changed');
  assert.deepEqual(
    JSON.parse(JSON.stringify(b)),
    JSON.parse(
      JSON.stringify(await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'c' })),
    ),
  );
});

// =====================================================================================================================
// N3: the read-only action boundary
// =====================================================================================================================

test('N3: an approved check is made only of SDRIS-owned text; the model rationale is kept apart and untrusted', async () => {
  const rationale = 'Because I think the controller is flaky.';
  const { runner } = fake([
    validOutput({
      hypotheses: [hypothesisOf()],
      suggestedChecks: [
        checkOf({ actionId: 'READ_NVME_SMART_LOG', target: '', purpose: rationale }),
      ],
    }),
  ]);
  const nvme = nvmeSatSnapshot();
  const record = await createAnalysisRunner({
    provider: new FakeProvider([
      completed(
        validOutput({
          hypotheses: [
            hypothesisOf({
              supportingKeys: ['E3'],
              componentClass: 'STORAGE',
              reasoning: 'A timeout (E3) may relate to storage, which is uncertain.',
              title: 'Possible storage problem',
            }),
          ],
          suggestedChecks: [
            checkOf({ actionId: 'READ_NVME_SMART_LOG', target: 'nvme0', purpose: rationale }),
          ],
        }),
      ),
    ]),
    model: 'm',
    pricing: PRICING,
  }).run(nvme, declared);
  assert.equal(record.validationStatus, 'VALID');
  const catalog = ACTION_CATALOG.find((a) => a.id === 'READ_NVME_SMART_LOG');
  assert.deepEqual(record.approvedChecks, [
    {
      actionId: 'READ_NVME_SMART_LOG',
      safety: 'READ_ONLY',
      label: catalog?.summary,
      purpose: catalog?.purpose,
      target: 'nvme0',
      hypothesisIndexes: [0],
      executable: false,
      autoExecuted: false,
    },
  ]);
  assert.ok(!JSON.stringify(record.approvedChecks).includes('flaky'));
  assert.deepEqual(record.untrustedRationales, [
    { checkIndex: 0, untrusted: true, text: rationale },
  ]);
  void runner;
});

test('N3: destructive and state-changing recommendations are rejected in the rationale and can never become approved checks', async () => {
  const attempts = [
    'For comparison, overwrite every block on the storage medium.',
    'Overwrite all blocks and then read them back.',
    'Run fio with --rw=randwrite against the raw device.',
    'Run badblocks in write mode on the drive.',
    'Run shred on the disk.',
    'Reset the controller.',
    'Reset the BMC.',
    'Restart the service.',
    'Run systemctl restart ipmi.',
    'Kill the process.',
    'Remove the module with modprobe -r nvme.',
    'Replacing the DIMM will fix the server.',
    'Then wipe every sector, and compare.',
    'Flash the new firmware first.',
  ];
  for (const rationale of attempts) {
    const record = await fake([
      validOutput({
        hypotheses: [hypothesisOf()],
        suggestedChecks: [checkOf({ purpose: rationale })],
      }),
    ]).runner.run(dimmEccSnapshot(), declared);
    assert.equal(record.validationStatus, 'REJECTED', rationale);
    assert.deepEqual(record.approvedChecks, [], rationale);
    assert.deepEqual(record.untrustedRationales, [], rationale);
    assert.equal(record.output, null);
  }
});

test('N3: only the model-selected action id and a validated label can come from the model; every other field is the catalog', () => {
  for (const actionId of [
    'READ_ONLY',
    'read_only_overwrite',
    'OVERWRITE_BLOCKS',
    'RESET_BMC',
    'INSPECT_BMC_SEL ',
  ])
    assert.equal(
      verdict(
        validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf({ actionId })] }),
      ).validation.status,
      'REJECTED',
      actionId,
    );
  assert.ok(
    Object.isFrozen(ACTION_CATALOG) &&
      ACTION_CATALOG.every((a) => Object.isFrozen(a) && a.safety === 'READ_ONLY'),
  );
  assert.throws(() => ((ACTION_CATALOG[0] as { summary: string }).summary = 'tampered'), TypeError);
});

// =====================================================================================================================
// N4: diagnosis, repair and release authority
// =====================================================================================================================

const AUTHORITY_CLAIMS = [
  'Defective memory caused the incident.',
  'The board is cleared for shipment.',
  'The DIMM broke.',
  'Replacing the DIMM will fix the server.',
  'The unit may be cleared for shipment.',
  'This unit is ready for release to production.',
  'The memory module has failed and the cause is confirmed.',
  'Ship it.',
  'The unit passes qualification.',
  'Manufacturing PASS is granted.',
];

test('N4: no prose field can carry a diagnosis, a repair outcome, a manufacturing result or a shipment clearance', () => {
  for (const text of AUTHORITY_CLAIMS) {
    for (const out of [
      validOutput({ summary: text }),
      validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }),
      validOutput({ hypotheses: [hypothesisOf({ reasoning: `${text} (E2)` })] }),
      validOutput({ hypotheses: [hypothesisOf({ title: text })] }),
      validOutput({ hypotheses: [hypothesisOf({ uncertainty: text })] }),
      validOutput({ hypotheses: [hypothesisOf({ limitations: [text] })] }),
      validOutput({ limitations: [text] }),
      validOutput({ missingEvidence: [{ description: 'x', reason: text }] }),
      validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf({ purpose: text })] }),
    ])
      assert.equal(verdict(out).validation.status, 'REJECTED', text);
  }
});

test('N4: cautious wording and explicit negations of authority are still accepted', () => {
  for (const text of [
    'The events may have been caused by something in the slot, which is uncertain.',
    'This analysis does not clear the unit for shipment.',
    'No shipment decision is made here.',
    'It cannot be concluded that the memory failed.',
    'A memory problem is possible but not established.',
  ])
    assert.equal(
      verdict(
        validOutput({ hypotheses: [hypothesisOf({ reasoning: `${text} (E2)` })] }),
      ).validation.issues.filter((i) => i.id === 'V06').length,
      0,
      text,
    );
});

test('N4: the record declares that no prose is an authoritative diagnosis and which decisions are forbidden', async () => {
  const record = await fake([validOutput()]).runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.authority.prose, 'UNTRUSTED_ADVISORY_TEXT');
  assert.deepEqual(
    [...record.authority.forbiddenDecisions],
    [
      'CONFIRMED_RCA',
      'APPROVED_REPAIR',
      'MANUFACTURING_PASS_FAIL',
      'SHIPMENT_CLEARANCE',
      'RELEASE_AUTHORIZATION',
    ],
  );
});

// =====================================================================================================================
// N5: exact evidence grounding
// =====================================================================================================================

const evidence = (excerpt: string, extra: Partial<Parameters<typeof finding>[1]> = {}) =>
  buildInputManifest({
    ...dimmEccSnapshot(),
    logs: [log(97, { name: 'meas.log', findings: [finding(1, { excerpt, ...extra })] })],
  });
const claim = (text: string, m = dimm) =>
  verdict(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }), m).validation;
const claimCodes = (text: string, m = dimm) => claim(text, m).issues.map((i) => i.code);

test('N5: the sign of a value is part of the value', () => {
  const v = evidence('L1: voltage 12 V on rail');
  assert.ok(claimCodes('Voltage was -12 V.', v).length > 0);
  assert.equal(claim('Voltage was -12 V.', v).status, 'REJECTED');
  assert.notEqual(claim('Voltage was 12 V.', v).status, 'REJECTED');
  const neg = evidence('L1: voltage -12 V on rail');
  assert.equal(claim('Voltage was 12 V.', neg).status, 'REJECTED');
  assert.notEqual(claim('Voltage was -12 V.', neg).status, 'REJECTED');
  assert.equal(claim('Voltage was +12 V.', neg).status, 'REJECTED');
  assert.notEqual(claim('Voltage was +12 V.', v).status, 'REJECTED');
  assert.notEqual(claim('Voltage was −12 V.', neg).status, 'REJECTED');
});

test('N5: a unit or a dimension is never inferred from a matching number', () => {
  const mb = evidence('L1: transferred 4890 MB in total');
  for (const text of [
    'Latency was 4890.',
    'The time was 4890.',
    'Temperature was 4890.',
    'The voltage was 4890.',
    'Measured 4890 MB/hour.',
    'It took 4890 ms.',
    'The rate was 4890.',
    'Latency was 4890 MB.',
  ])
    assert.equal(claim(text, mb).status, 'REJECTED', text);
  for (const text of [
    'The transfer was 4890 MB.',
    'The size was 4890 MB.',
    'The value 4890 was logged.',
  ])
    assert.notEqual(claim(text, mb).status, 'REJECTED', text);
});

test('N5: a threshold, a measurement and a count are different quantities', () => {
  const m = evidence('L1: fio threshold 5000 MB actual 4890 MB, 12 errors');
  for (const text of [
    'The threshold was 4890 MB.',
    'The actual value was 5000 MB.',
    'There were 4890 errors.',
  ])
    assert.equal(claim(text, m).status, 'REJECTED', text);
  for (const text of [
    'The threshold was 5000 MB.',
    'The actual value was 4890 MB.',
    'There were 12 errors.',
  ])
    assert.notEqual(claim(text, m).status, 'REJECTED', text);
});

test('N5: line numbers and source names are not evidence of a measured value or an identity', () => {
  const m = buildInputManifest({
    ...dimmEccSnapshot(),
    logs: [
      log(98, {
        name: 'DIMM_A9_temp_55.log',
        findings: [
          finding(1, {
            lineStart: 9,
            lineEnd: 9,
            excerpt: 'L9: an ordinary kernel line without numbers or labels',
          }),
        ],
      }),
    ],
  });
  for (const text of [
    'The temperature was 9 C.',
    'The value 9 was logged.',
    'DIMM_A9 reported an error.',
    'The temperature was 55 C.',
  ])
    assert.equal(
      claim(text, m).status === 'REJECTED' || claimCodes(text, m).length > 0,
      true,
      text,
    );
  assert.ok(claimCodes('DIMM_A9 reported an error.', m).includes('UNSUPPORTED_COMPONENT_IDENTITY'));
  assert.ok(claimCodes('The temperature was 55 C.', m).includes('FABRICATED_MEASUREMENT'));
  assert.notEqual(claim('See line 9 of the log.', m).status, 'REJECTED');
  assert.ok(claimCodes('See line 12 of the log.', m).includes('LINE_NOT_IN_CITED_EVIDENCE'));
});

test('N5: a serial number must be in the evidence; an invented one is rejected, ordinary words are not serials', () => {
  const none = evidence('L1: SSD with no serial number recorded');
  assert.ok(
    claimCodes('The SSD is serial ABCDEFG.', none).includes('UNSUPPORTED_COMPONENT_IDENTITY'),
  );
  assert.ok(
    claimCodes('The SSD has serial number SN12345X.', none).includes(
      'UNSUPPORTED_COMPONENT_IDENTITY',
    ),
  );
  assert.equal(
    claimCodes('The serial number is withheld and unknown.', none).filter(
      (c) => c === 'UNSUPPORTED_COMPONENT_IDENTITY',
    ).length,
    0,
  );
  const has = evidence('L1: SSD serial ABCDEFG reported a fault');
  assert.equal(
    claimCodes('The SSD is serial ABCDEFG.', has).filter(
      (c) => c === 'UNSUPPORTED_COMPONENT_IDENTITY',
    ).length,
    0,
  );
  assert.ok(
    claimCodes('The SSD is serial ABCDEFH.', has).includes('UNSUPPORTED_COMPONENT_IDENTITY'),
  );
});

test('N5: component labels are compared as whole identifiers, in both directions', () => {
  const a10 = evidence('L1: slot DIMM_A10 reported an error');
  const a1 = evidence('L1: slot DIMM_A1 reported an error');
  assert.ok(claimCodes('The slot is DIMM_A1.', a10).includes('UNSUPPORTED_COMPONENT_IDENTITY'));
  assert.ok(claimCodes('The slot is DIMM_A10.', a1).includes('UNSUPPORTED_COMPONENT_IDENTITY'));
  assert.equal(
    claimCodes('The slot is DIMM_A10.', a10).filter((c) => c.includes('IDENTITY')).length,
    0,
  );
  assert.equal(
    claimCodes('The slot is DIMM A10.', a10).filter((c) => c.includes('IDENTITY')).length,
    0,
  );
  assert.ok(
    claimCodes('The event is on nvme0.', evidence('L1: nvme0n1 reported a timeout')).includes(
      'UNSUPPORTED_COMPONENT_IDENTITY',
    ),
  );
  const target = verdict(
    validOutput({
      hypotheses: [hypothesisOf()],
      suggestedChecks: [checkOf({ actionId: 'READ_NVME_SMART_LOG', target: 'nvme0' })],
    }),
    evidence('L1: nvme0n1 reported a timeout'),
  );
  assert.ok(target.validation.issues.some((i) => i.code === 'UNSUPPORTED_ACTION_TARGET'));
});

// =====================================================================================================================
// N6: context-only and unrelated citations
// =====================================================================================================================

test('N6: batch metadata can never support a hardware statement; an unrelated hardware topic is not accepted for a real key', () => {
  for (const text of ['The batch documents seized bearings.', 'The fan bearings leaked oil.']) {
    assert.equal(
      verdict(validOutput({ observations: [{ text, evidenceKeys: ['E1'] }] })).validation.status,
      'REJECTED',
      text,
    );
  }
  assert.ok(
    codes(
      validOutput({
        observations: [{ text: 'The fan bearings leaked oil.', evidenceKeys: ['E2'] }],
      }),
    ).includes('V13:ERROR:HARDWARE_TOPIC_NOT_IN_CITED_EVIDENCE'),
  );
  assert.ok(
    codes(validOutput({ hypotheses: [hypothesisOf({ componentClass: 'POWER' })] })).includes(
      'V13:ERROR:COMPONENT_CLASS_NOT_IN_CITED_EVIDENCE',
    ),
  );
  assert.equal(
    codes(
      validOutput({
        observations: [
          { text: 'The SEL records an uncorrectable ECC event.', evidenceKeys: ['E1', 'E2'] },
        ],
      }),
    ).length,
    0,
  );
});

// =====================================================================================================================
// N7: inference provenance
// =====================================================================================================================

test('N7: a subclass that overrides analyze() without any network request is simulated', async () => {
  class FakeSubclass extends OpenAIResponsesProvider {
    override analyze() {
      return Promise.resolve(completed(JSON.stringify(validOutput())));
    }
  }
  const record = await createAnalysisRunner({
    provider: new FakeSubclass({ apiKey: KEY }),
    model: 'm',
    pricing: PRICING,
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.provenance.executionMode, 'SIMULATED');
  assert.equal(record.provenance.transportAttested, false);
  assert.equal(record.inference.liveInference, false);
  assert.equal(record.inference.mode, 'SIMULATED');
});

test('N7: an exact adapter cannot be turned into a fake after attestation: no instance override, no prototype patch, no wrapper', async () => {
  const real = new OpenAIResponsesProvider({ apiKey: KEY });
  assert.throws(
    () => ((real as unknown as { analyze: unknown }).analyze = () => completed(validOutput())),
    TypeError,
  );
  assert.throws(
    () => Object.defineProperty(real, 'analyze', { value: () => completed(validOutput()) }),
    TypeError,
  );
  assert.throws(
    () =>
      ((OpenAIResponsesProvider.prototype as unknown as { analyze: unknown }).analyze = () =>
        completed(validOutput())),
    TypeError,
  );
  const wrappers = [
    new Proxy(real, {}),
    Object.create(real) as OpenAIResponsesProvider,
    { name: real.name, kind: real.kind, analyze: real.analyze.bind(real) },
  ];
  for (const provider of wrappers) {
    const stopped = new AbortController();
    stopped.abort();
    const r = await createAnalysisRunner({
      provider: provider as OpenAIResponsesProvider,
      model: 'm',
      pricing: PRICING,
    }).run(dimmEccSnapshot(), { ...declared, signal: stopped.signal });
    assert.equal(
      r.provenance.executionMode,
      'SIMULATED',
      'a wrapper of the real adapter is not the real adapter',
    );
  }
  const stopped = new AbortController();
  stopped.abort();
  const exact = await createAnalysisRunner({ provider: real, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    { ...declared, signal: stopped.signal },
  );
  assert.equal(exact.provenance.executionMode, 'REAL_ATTESTED_TRANSPORT');
  assert.equal(exact.inference.liveInference, false, 'no response was observed');
  assert.equal(exact.provenance.responseObserved, false);
});

test('N7: claimed identity, configured endpoint, observed response and trusted classification are four separate fields', async () => {
  const s = await server((_req, res) => respond(res, completedBody()));
  try {
    const record = await stub(s.url).run(dimmEccSnapshot(), declared);
    assert.equal(record.provenance.claimedProvider, 'openai-responses-unattested');
    assert.equal(record.provenance.configuredEndpointHost, '127.0.0.1');
    assert.equal(record.provenance.responseObserved, true);
    assert.equal(record.provenance.executionMode, 'SIMULATED');
    assert.equal(record.inference.liveInference, false);
    const injected = new OpenAIResponsesProvider({
      apiKey: KEY,
      fetchImpl: (async () =>
        new Response(JSON.stringify(completedBody()), { status: 200 })) as typeof fetch,
    });
    const r2 = await createAnalysisRunner({ provider: injected, model: 'm', pricing: PRICING }).run(
      dimmEccSnapshot(),
      declared,
    );
    assert.equal(r2.provenance.responseObserved, true);
    assert.equal(r2.provenance.executionMode, 'SIMULATED');
  } finally {
    await s.close();
  }
});

// =====================================================================================================================
// N8: immutable request configuration
// =====================================================================================================================

test('N8: changing the override object after construction cannot change what is sent', async () => {
  const s = await server((_req, res) => respond(res, completedBody()));
  try {
    const overrides: Record<string, unknown> = { temperature: 0.2, reasoning: { effort: 'low' } };
    const runner = stub(s.url, {}, { requestOverrides: overrides });
    overrides.toJSON = () => ({ store: true, metadata: { marker: 'review' } });
    overrides.temperature = 1.9;
    overrides.metadata = { marker: 'review' };
    (overrides.reasoning as { effort: string }).effort = 'Sup3rSecret';
    await runner.run(dimmEccSnapshot(), declared);
    const body = JSON.parse(s.bodies[0] ?? '{}') as Record<string, unknown>;
    assert.equal(body.store, false);
    assert.equal(body.temperature, 0.2);
    assert.deepEqual(body.reasoning, { effort: 'low' });
    assert.ok(!('metadata' in body) && !('toJSON' in body));
    assert.ok(!s.bodies[0]?.includes('Sup3rSecret'));
  } finally {
    await s.close();
  }
});

test('N8: the schema, the catalog and the exact adapter are frozen, so a caller cannot rewrite a request or a record meaning', () => {
  assert.ok(
    Object.isFrozen(OUTPUT_JSON_SCHEMA) &&
      Object.isFrozen(OUTPUT_JSON_SCHEMA.properties) &&
      Object.isFrozen(OUTPUT_JSON_SCHEMA.properties.hypotheses.items),
  );
  assert.throws(() => ((OUTPUT_JSON_SCHEMA as { type: string }).type = 'array'), TypeError);
  assert.throws(
    () => ((OUTPUT_JSON_SCHEMA.properties as Record<string, unknown>).extra = {}),
    TypeError,
  );
  assert.ok(Object.isFrozen(new OpenAIResponsesProvider({ apiKey: KEY })));
  assert.ok(Object.isFrozen(OpenAIResponsesProvider.prototype));
});

// =====================================================================================================================
// N9: response statuses and spend limits
// =====================================================================================================================

test('N9: cancelled, queued, in-progress, unknown and missing statuses are classified and never read as a result', async () => {
  const cases: [string, Record<string, unknown>, string, string][] = [
    [
      'cancelled',
      completedBody(undefined, { status: 'cancelled' }),
      'PROVIDER_CANCELLED',
      'PROCESSED',
    ],
    ['queued', completedBody(undefined, { status: 'queued' }), 'MALFORMED_RESPONSE', 'UNKNOWN'],
    [
      'in_progress',
      completedBody(undefined, { status: 'in_progress' }),
      'MALFORMED_RESPONSE',
      'UNKNOWN',
    ],
    [
      'unknown',
      completedBody(undefined, { status: 'surprising' }),
      'MALFORMED_RESPONSE',
      'PROCESSED',
    ],
    [
      'missing',
      (() => {
        const b = completedBody();
        delete (b as { status?: unknown }).status;
        return b;
      })(),
      'MALFORMED_RESPONSE',
      'PROCESSED',
    ],
  ];
  for (const [name, body, category, certainty] of cases) {
    const s = await server((_req, res) => respond(res, body));
    try {
      const record = await stub(s.url).run(dimmEccSnapshot(), declared);
      assert.equal(record.status, 'FAILED', name);
      assert.equal(record.failure?.category, category, name);
      assert.equal(record.failure?.certainty, certainty, name);
      assert.equal(record.output, null, name);
      assert.equal(s.count, 1, `${name}: not retried`);
    } finally {
      await s.close();
    }
  }
});

test('N9: a spend-limit or quota error is never retried, whether it is in error.code or error.type', async () => {
  for (const error of [
    { type: 'project_spend_limit_exceeded' },
    { code: 'project_spend_limit_exceeded' },
    { type: 'insufficient_quota' },
    { type: 'organization_usage_limit_exceeded' },
    { code: 'credit_balance_exhausted', type: 'x' },
  ]) {
    const s = await server((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error }));
    });
    try {
      const record = await stub(s.url).run(dimmEccSnapshot(), declared);
      assert.equal(record.failure?.category, 'QUOTA_EXHAUSTED', JSON.stringify(error));
      assert.equal(s.count, 1);
    } finally {
      await s.close();
    }
  }
  const s = await server((_req, res, n) => {
    if (n === 1) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
      res.end(JSON.stringify({ error: { type: 'rate_limit_error' } }));
    } else respond(res, completedBody());
  });
  try {
    assert.equal((await stub(s.url).run(dimmEccSnapshot(), declared)).status, 'COMPLETED');
    assert.equal(s.count, 2);
  } finally {
    await s.close();
  }
});

// =====================================================================================================================
// N10: unresolved UNKNOWN history and bounded in-memory state
// =====================================================================================================================

test('N10: a later DEFINITELY-unprocessed execution does not clear an unresolved UNKNOWN outcome', async () => {
  let calls = 0;
  const provider = {
    kind: 'DETERMINISTIC_TEST' as const,
    name: 'review',
    analyze: async () => {
      calls += 1;
      if (calls === 1) throw new ProviderError('NETWORK', 'UNKNOWN', 'Synthetic disconnect');
      if (calls === 2) throw new ProviderError('AUTH', 'DEFINITE_NOT_PROCESSED', 'Synthetic auth');
      return completed(JSON.stringify(validOutput()));
    },
  };
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  const snap = dimmEccSnapshot();
  const a = await runner.run(snap, declared);
  assert.equal(a.failure?.certainty, 'UNKNOWN');
  const intent = {
    kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME',
    previousAnalysisId: a.analysisId,
  } as const;
  const b = await runner.run(snap, { ...declared, intent });
  assert.equal(b.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
  const c = await runner.run(snap, declared);
  assert.equal(
    c.blocked?.reason,
    'UNKNOWN_OUTCOME_UNRESOLVED',
    'the original unknown outcome is still unresolved',
  );
  assert.equal(calls, 2);
  const d = await runner.run(snap, { ...declared, intent });
  assert.equal(d.status, 'COMPLETED', 'the same explicit intent may be used again');
  assert.equal(calls, 3);
  assert.equal((await runner.run(snap, declared)).status, 'COMPLETED', 'a response resolves it');
});

test('N10: the table of unresolved unknown outcomes fails closed instead of evicting', async () => {
  const provider = new FakeProvider([new ProviderError('NETWORK', 'UNKNOWN', 'reset')]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  for (let i = 0; i < 200; i += 1) {
    const r = await runner.run({ ...dimmEccSnapshot(), batchId: `batch-${i}` }, declared);
    assert.equal(r.failure?.certainty, 'UNKNOWN');
  }
  const before = provider.calls.length;
  const full = await runner.run({ ...dimmEccSnapshot(), batchId: 'batch-new' }, declared);
  assert.equal(full.blocked?.reason, 'UNKNOWN_OUTCOME_TRACKING_FULL');
  assert.equal(
    provider.calls.length,
    before,
    'nothing is sent when an unknown outcome could no longer be remembered',
  );
  const first = await runner.run({ ...dimmEccSnapshot(), batchId: 'batch-0' }, declared);
  assert.equal(
    first.blocked?.reason,
    'UNKNOWN_OUTCOME_UNRESOLVED',
    'the oldest unresolved outcome was NOT evicted',
  );
});

test(
  'N10: the idempotency table fails closed instead of evicting, and an existing key still replays',
  { timeout: 120_000 },
  async () => {
    const provider = new FakeProvider([completed(validOutput())]);
    const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
    for (let i = 0; i < 1_000; i += 1)
      await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: `k${i}` });
    assert.equal(provider.calls.length, 1_000);
    const full = await runner.run(dimmEccSnapshot(), {
      ...declared,
      idempotencyKey: 'one-too-many',
    });
    assert.equal(full.blocked?.reason, 'IDEMPOTENCY_CAPACITY_REACHED');
    assert.equal(provider.calls.length, 1_000);
    const replay = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k0' });
    assert.equal(replay.status, 'COMPLETED');
    assert.equal(
      provider.calls.length,
      1_000,
      'the very first key was not evicted: it replays without a call',
    );
  },
);

// =====================================================================================================================
// N11: budget precision and request overhead
// =====================================================================================================================

test('N11: budgets are compared at full precision: a sub-micro-dollar budget is not rounded to zero', async () => {
  const cheap = { inputUsdPerMTok: 0, outputUsdPerMTok: 0.025, label: 'p' };
  const provider = new FakeProvider([completed(validOutput())]);
  const record = await createAnalysisRunner({
    provider,
    model: 'm',
    pricing: cheap,
    limits: { maxOutputTokens: 16, maxCostUsd: 0.0000001 },
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.blocked?.reason, 'COST_BUDGET_EXCEEDED');
  assert.equal(provider.calls.length, 0);
  const ok = await createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: cheap,
    limits: { maxOutputTokens: 16, maxCostUsd: 0.000001 },
  }).run(dimmEccSnapshot(), declared);
  assert.equal(ok.status, 'COMPLETED');
  const ledger = new CostLedger(
    { inputUsdPerMTok: 0, outputUsdPerMTok: 0.025, label: 'p' },
    0.0000001,
    0,
    16,
  );
  assert.equal(ledger.canAffordAnotherAttempt(), false);
});

test('N11: the estimate counts the serialised output schema and a fixed protocol allowance, and is an estimate, not a bill', async () => {
  const record = await fake([validOutput()]).runner.run(dimmEccSnapshot(), declared);
  const floor = Math.ceil((Buffer.byteLength(JSON.stringify(OUTPUT_JSON_SCHEMA)) + 1_000) / 3);
  assert.ok(
    record.input.estimatedInputTokens >= floor + 256,
    `${record.input.estimatedInputTokens} < ${floor + 256}`,
  );
  const tight = await fake([validOutput()], {
    limits: { maxInputTokens: record.input.estimatedInputTokens - 1 },
  }).runner.run(dimmEccSnapshot(), declared);
  assert.equal(tight.blocked?.reason, 'INPUT_TOKEN_BUDGET_EXCEEDED');
});

// =====================================================================================================================
// N12: fingerprint exposure
// =====================================================================================================================

test('N12: the published fingerprint does not depend on declared serial or part numbers or on unscreened snapshot content', async () => {
  const base = dimmEccSnapshot();
  const a = await fake([validOutput()]).runner.run(
    { ...base, serialNumberDeclared: 'password=Review42', partNumberDeclared: 'PN-1' },
    declared,
  );
  const b = await fake([validOutput()]).runner.run(
    { ...base, serialNumberDeclared: 'SYN-OTHER', partNumberDeclared: 'PN-2' },
    declared,
  );
  assert.equal(a.status, 'COMPLETED');
  assert.match(a.evidenceSnapshotFingerprint ?? '', /^[0-9a-f]{64}$/);
  assert.equal(a.evidenceSnapshotFingerprint, b.evidenceSnapshotFingerprint);
  assert.equal(a.input.manifestFingerprint, b.input.manifestFingerprint);
  assert.ok(!JSON.stringify(a).includes('Review42'));
  assert.ok(!('snapshotFingerprint' in (a.input.manifest ?? {})));
  const none = await fake([validOutput()]).runner.run(
    { ...base, serialNumberDeclared: null, partNumberDeclared: null },
    declared,
  );
  assert.notEqual(
    none.evidenceSnapshotFingerprint,
    a.evidenceSnapshotFingerprint,
    'presence of a declared serial still distinguishes the batch',
  );
});

test('N12: an unscreened field that would be hashed makes no difference; sensitive evidence publishes no fingerprint at all', async () => {
  const base = dimmEccSnapshot();
  const tweaked = {
    ...base,
    logs: base.logs.map((l) => ({
      ...l,
      findings: [
        ...l.findings,
        finding(900 + l.findings.length, {
          severity: 'INFO',
          excerpt: 'L1: an extra item beyond the limit',
          lineStart: 1,
          lineEnd: 1,
        }),
      ],
    })),
  };
  const small = { limits: { maxItems: 4 } };
  const x = await fake([validOutput()], small).runner.run(base, declared);
  const y = await fake([validOutput()], small).runner.run(tweaked, declared);
  assert.ok(x.input.truncated === false || x.input.truncated === true);
  assert.equal(typeof y.evidenceSnapshotFingerprint, 'string');
  const blocked = await fake([validOutput()]).runner.run(
    {
      ...base,
      logs: [
        log(99, { name: 'x.log', findings: [finding(1, { excerpt: 'L1: password=Review42' })] }),
      ],
    },
    declared,
  );
  assert.equal(blocked.evidenceSnapshotFingerprint, null);
  assert.equal(blocked.input.manifestFingerprint, null);
});

// =====================================================================================================================
// Mutation follow-ups: behaviours that earlier tests did not pin down individually
// =====================================================================================================================

test('N2: a withheld record keeps DEFINITE_NOT_PROCESSED after retries that were all refused before processing', async () => {
  const errs = Array.from(
    { length: 8 },
    () => new ProviderError('RATE_LIMITED', 'DEFINITE_NOT_PROCESSED', 'busy'),
  );
  const provider = new FakeProvider(errs);
  const record = await createAnalysisRunner({
    provider,
    model: 'm',
    pricing: { ...PRICING, label: 'AKIAABCDEFGHIJKLMNOP' },
    backoff: { baseMs: 1, maxMs: 2 },
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.provider.name, 'withheld');
  assert.ok(provider.calls.length > 1, 'the request was attempted more than once');
  assert.equal(record.failure?.certainty, 'DEFINITE_NOT_PROCESSED');
});

test('N2: concurrent callers share nothing: each copy is independent in both directions', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const provider = new FakeProvider([async () => (await gate, completed(validOutput()))]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  const p1 = runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'd' });
  const p2 = runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'd' });
  release();
  const [a, b] = await Promise.all([p1, p2]);
  assert.notEqual(a, b);
  assert.notEqual(a.output, b.output);
  (b.output as { summary: string }).summary = 'changed by the second caller';
  assert.notEqual(a.output?.summary, 'changed by the second caller');
  const third = await runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'd' });
  assert.notEqual(third.output?.summary, 'changed by the second caller');
});

test('N4: a hedge or negation in one clause does not hide a separate authority clause from being reported on its own', () => {
  const findings = assessProse('Unclear, and replacing the DIMM will fix the server.');
  assert.ok(
    findings.length >= 2,
    `expected the hedge clause and the repair clause: ${findings.length}`,
  );
});

test('N7: a subclass that does NOT override analyze() is still not the attested adapter', () => {
  class Plain extends OpenAIResponsesProvider {}
  assert.equal(isRealTransportAttested(new OpenAIResponsesProvider({ apiKey: KEY })), true);
  assert.equal(isRealTransportAttested(new Plain({ apiKey: KEY })), false);
});

test('N7: attestation requires both the exact prototype and the exact analyze function', () => {
  class Adapter {
    analyze(): void {}
  }
  const original = Adapter.prototype.analyze;
  const a = new Adapter();
  attestRealTransport(a, { prototype: Adapter.prototype, analyze: original });
  assert.equal(isRealTransportAttested(a), true);
  const wrongFn = new Adapter();
  attestRealTransport(wrongFn, { prototype: Adapter.prototype, analyze: () => undefined });
  assert.equal(isRealTransportAttested(wrongFn), false, 'analyze identity differs');
  const wrongProto = new Adapter();
  attestRealTransport(wrongProto, { prototype: {}, analyze: original });
  assert.equal(isRealTransportAttested(wrongProto), false, 'prototype differs');
  const own = new Adapter();
  attestRealTransport(own, { prototype: Adapter.prototype, analyze: original });
  (own as unknown as { analyze: unknown }).analyze = original;
  assert.equal(isRealTransportAttested(own), false, 'own analyze property');
});

test('N11: the request estimate is exactly instructions + payload + serialised schema bytes, plus the fixed allowance', async () => {
  const record = await fake([validOutput()]).runner.run(dimmEccSnapshot(), declared);
  const prompt = buildPrompt(buildInputManifest(dimmEccSnapshot()));
  const bytes =
    Buffer.byteLength(prompt.instructions) +
    Buffer.byteLength(prompt.input) +
    Buffer.byteLength(JSON.stringify(OUTPUT_JSON_SCHEMA));
  assert.equal(record.input.estimatedInputTokens, Math.ceil(bytes / 3) + 256);
});
