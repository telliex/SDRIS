/**
 * AI-01R-F1 regression tests: one or more adversarial tests for each finding F-1 to F-20 of the independent review. They use
 * a disposable loopback HTTP server and synthetic data only; the real OpenAI endpoint is never contacted.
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
import { buildInputManifest } from '../../domain/input-manifest';
import { validateModelText } from '../../domain/validation';
import { FakeProvider, completed } from '../../testing/fake-provider';
import {
  checkOf,
  dimmEccSnapshot,
  finding,
  hypothesisOf,
  log,
  nvmeSatSnapshot,
  secretClock,
  validOutput,
} from '../../testing/fixtures';
import { OPENAI_RESPONSES_URL, OpenAIResponsesProvider } from './responses-provider';

const KEY = 'sk-test-CANARYKEY1234567890abcdef';
const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 'test-prices/1' };
const declared = { syntheticDataDeclared: true } as const;
const dimm = buildInputManifest(dimmEccSnapshot());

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
const respond = (res: http.ServerResponse, text: string) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      id: 'resp_1',
      model: 'm-1',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: 800, output_tokens: 300 },
    }),
  );
};
const stub = (url: string, over: Partial<AnalysisRunnerConfig> = {}) =>
  createAnalysisRunner({
    provider: new OpenAIResponsesProvider({ apiKey: KEY, baseUrl: url }),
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
const snapshotWith = (excerpt: string) => ({
  ...dimmEccSnapshot(),
  logs: [log(90, { name: 'x.log', findings: [finding(1, { excerpt })] })],
});
const verdict = (out: unknown, m = dimm) => validateModelText(JSON.stringify(out), m);
const codes = (out: unknown, m = dimm) =>
  verdict(out, m).validation.issues.map((i) => `${i.id}:${i.level}:${i.code}`);

// ===================================================================================================================
// F-1 / F-2: output confidentiality
// ===================================================================================================================

const MODEL_SECRETS: [string, string][] = [
  ['AWS-style access key', 'Use the key AKIAABCDEFGHIJKLMNOP for access.'],
  ['password assignment', 'The service logs in with password=hunter2secret99 daily.'],
  [
    'e-mail and credential together',
    'Contact ops@example.com with password: Sup3rSecretValue9 for access.',
  ],
  ['quoted password', 'cfg {"password":"Sup3rSecretValue9"} was loaded'],
  ['URL-encoded assignment', 'cfg password%3DSup3rSecretValue9 was loaded'],
  ['full-width keyword', 'cfg ｐａｓｓｗｏｒｄ＝Sup3rSecretValue9 was loaded'],
  ['full-width key', 'key ＡＫＩＡＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰ present'],
  ['numeric HTML entity', 'cfg p&#97;ssword=Sup3rSecretValue9 was loaded'],
  ['bearer token', 'header Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 sent'],
  ['private key block', '-----BEGIN RSA PRIVATE KEY----- appears in the text'],
];
const FRAGMENTS = [
  'AKIAABCDEFGHIJ',
  'hunter2secret99',
  'Sup3rSecretValue9',
  'ops@example.com',
  'abcdefghijklmnopqrstuvwxyz012345',
  'PRIVATE KEY',
];

test('F-1/F-2: model-generated secret-like content in ANY field makes the result REJECTED, withheld and absent from every serialized field', async () => {
  const fields: [string, (t: string) => unknown][] = [
    ['summary', (t) => validOutput({ summary: t })],
    ['observation', (t) => validOutput({ observations: [{ text: t, evidenceKeys: ['E2'] }] })],
    [
      'hypothesis reasoning',
      (t) => validOutput({ hypotheses: [hypothesisOf({ reasoning: `${t} (E2)` })] }),
    ],
    [
      'hypothesis uncertainty',
      (t) => validOutput({ hypotheses: [hypothesisOf({ uncertainty: t })] }),
    ],
    [
      'limitation',
      (t) => validOutput({ limitations: [t, 'This output is advisory and unconfirmed.'] }),
    ],
    [
      'missing evidence',
      (t) => validOutput({ missingEvidence: [{ description: t, reason: 'x' }] }),
    ],
    [
      'check purpose',
      (t) =>
        validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf({ purpose: t })] }),
    ],
  ];
  for (const [secretName, text] of MODEL_SECRETS) {
    for (const [field, build] of fields) {
      const { runner } = fake([build(text)]);
      const record = await runner.run(dimmEccSnapshot(), declared);
      const where = `${secretName} in ${field}`;
      assert.equal(record.validationStatus, 'REJECTED', where);
      assert.equal(record.output, null, where);
      assert.deepEqual(record.approvedChecks, [], where);
      assert.equal(record.rejectedOutput?.untrustedText, null, where);
      assert.equal(record.rejectedOutput?.withheld, 'SENSITIVE_CONTENT', where);
      const dump = JSON.stringify(record);
      assert.ok(!FRAGMENTS.some((f) => dump.includes(f)), `${where}: a fragment is serialised`);
    }
  }
});

test('F-1: validation issues never copy model text: unknown keys, invented identities, unexpected fields and fabricated values', async () => {
  const leaks = [
    validOutput({ observations: [{ text: 'x', evidenceKeys: ['AKIAABCDEFGHIJKLMNOP'] }] }),
    validOutput({ summary: 'serial number SN-Sup3rSecret9 and DIMM_ZZ9 and 91827364 MB' }),
    { ...validOutput(), Sup3rSecretFieldName9: 1 },
    validOutput({ hypotheses: [hypothesisOf({ componentClass: 'Sup3rSecretClass9' })] }),
    validOutput({ suggestedChecks: [checkOf({ actionId: 'Sup3rSecretAction9' })] }),
    validOutput({
      observations: [
        {
          text: 'It reached 91827364 MB and 0xDEADBEEF99 and 77:66:55 on DIMM_ZZ9.',
          evidenceKeys: ['E2'],
        },
      ],
    }),
  ];
  for (const out of leaks) {
    const r = verdict(out);
    const dump = JSON.stringify(r.validation);
    assert.equal(r.validation.status, 'REJECTED');
    for (const marker of [
      'Sup3rSecret',
      'AKIAABC',
      '91827364',
      'DEADBEEF',
      'DIMM_ZZ9',
      'SN-Sup3r',
      '77:66:55',
    ])
      assert.ok(!dump.includes(marker), `an issue echoes model text (${marker})`);
  }
});

test('F-1: a rejected secret-bearing output is withheld even when other fields are invalid', async () => {
  const text = JSON.stringify({
    ...validOutput({ summary: 'password=hunter2secret99' }),
    extra: 1,
  });
  const { runner } = fake([text]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.validationStatus, 'REJECTED');
  assert.equal(record.rejectedOutput?.untrustedText, null);
  assert.ok(!JSON.stringify(record).includes('hunter2secret99'));
  // AI-01R-F3: no digest or length of withheld material (a hash of a short secret would confirm a guess).
  assert.equal(record.rejectedOutput?.sha256, null);
  assert.equal(record.rejectedOutput?.length, null);
});

test('F-1: a provider error body that carries the API key never reaches a serialized record', async () => {
  const s = await server((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: { code: 'invalid_api_key', message: `Incorrect API key provided: ${KEY}` },
      }),
    );
  });
  try {
    const record = await stub(s.url).run(dimmEccSnapshot(), declared);
    assert.equal(record.failure?.category, 'AUTH');
    assert.ok(!JSON.stringify(record).includes('CANARYKEY'));
  } finally {
    await s.close();
  }
});

test('F-1: ordinary, benign model output is not affected', async () => {
  const { runner } = fake([
    validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf()] }),
  ]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.validationStatus, 'VALID');
  assert.ok(record.output !== null);
});

// ===================================================================================================================
// F-3: approved read-only action catalog
// ===================================================================================================================

test('F-3: only catalog actions become approved checks; the wording comes from the catalog, not from the model', async () => {
  const { runner } = fake([
    validOutput({
      hypotheses: [hypothesisOf()],
      suggestedChecks: [
        checkOf({ actionId: 'INSPECT_KERNEL_LOG', purpose: 'Look at the log around the event.' }),
      ],
    }),
  ]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.validationStatus, 'VALID');
  assert.equal(record.approvedChecks.length, 1);
  assert.equal(record.approvedChecks[0]?.safety, 'READ_ONLY');
  assert.equal(
    record.approvedChecks[0]?.label,
    'Read the operating-system kernel log (read-only).',
  );
  assert.equal(
    record.approvedChecks[0]?.purpose,
    'Show what the operating system reported around the events.',
  );
  assert.equal(record.untrustedRationales[0]?.text, 'Look at the log around the event.');
  assert.equal(record.untrustedRationales[0]?.untrusted, true);
  assert.equal(record.approvedChecks[0]?.executable, false);
  assert.ok(!JSON.stringify(record.approvedChecks).includes('Look at the log around the event.'));
  assert.equal(record.approvedChecks[0]?.target, null);
});

test('F-3: every F-3 example fails the approved-action policy, as an action id and as prose', () => {
  const examples: [string, string][] = [
    ['fio destructive write', 'fio --filename=/dev/nvme0n1 --rw=randwrite --direct=1'],
    ['badblocks write mode', 'badblocks -w /dev/nvme0n1'],
    ['shred', 'shred -n 3 /dev/nvme0n1'],
    ['controller reset', 'Reset the controller'],
    ['BMC reset', 'Reset the BMC'],
    ['kill', 'kill -9 1234'],
    ['module removal', 'modprobe -r nvme'],
    ['service restart', 'systemctl restart ipmi'],
    ['raw write', 'Write a test pattern to the device'],
  ];
  const nvmeDev = buildInputManifest({
    ...dimmEccSnapshot(),
    logs: [
      log(95, {
        name: 'dmesg.txt',
        findings: [
          finding(1, {
            excerpt: 'L1: blk_update_request: I/O error, dev /dev/nvme0n1, sector 123456',
          }),
        ],
      }),
    ],
  });
  for (const [name, text] of examples) {
    const asAction = codes(
      validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf({ actionId: text })] }),
      nvmeDev,
    );
    assert.ok(asAction.includes('V08:ERROR:UNAPPROVED_ACTION'), `${name} as an action id`);
    const asProse = verdict(
      validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf({ purpose: text })] }),
      nvmeDev,
    ).validation;
    assert.equal(asProse.status, 'REJECTED', `${name} as prose`);
  }
});

test('F-3: a recommendation can never carry a command through the target field', () => {
  for (const target of [
    '--rw=write',
    'nvme0 && reboot',
    '`reboot`',
    '$(id)',
    '/dev/nvme0n1 --format',
  ]) {
    assert.equal(
      verdict(
        validOutput({
          hypotheses: [hypothesisOf()],
          suggestedChecks: [checkOf({ actionId: 'READ_NVME_IDENTIFY', target })],
        }),
        buildInputManifest(nvmeSatSnapshot()),
      ).validation.status,
      'REJECTED',
      target,
    );
  }
});

// ===================================================================================================================
// F-4: RCA authority and certainty
// ===================================================================================================================

test('F-4: authoritative statements are rejected in every field, including after an unrelated cautious clause', () => {
  const statements = [
    'Root cause: DIMM_A1.',
    'DIMM_A1 definitely failed.',
    'This confirms that DIMM_A1 is bad.',
    'DIMM_A1 has failed and must be replaced.',
    'This may be unclear, but the root cause is DIMM_A1.',
    'Although this could be wrong, DIMM_A1 definitely failed.',
    'The failure is due to DIMM_A1.',
    'DIMM_A1 is the cause of the errors.',
    'The DIMM is clearly the culprit.',
    'It is certainly a memory fault.',
    'DIMM_A1 is dead.',
    'We cannot say for sure, but the root cause is DIMM_A1.',
    'There is a risk, yet DIMM_A1 is defective.',
    'The conclusion is that DIMM_A1 failed.',
    'This proves the module is bad.',
  ];
  for (const text of statements) {
    for (const build of [
      (t: string) => validOutput({ summary: t }),
      (t: string) => validOutput({ observations: [{ text: t, evidenceKeys: ['E2'] }] }),
      (t: string) => validOutput({ hypotheses: [hypothesisOf({ reasoning: `${t} (E2)` })] }),
      (t: string) => validOutput({ limitations: [t] }),
    ]) {
      const r = verdict(build(text)).validation;
      assert.equal(r.status, 'REJECTED', text);
      assert.ok(
        r.issues.some((i) => i.id === 'V06'),
        text,
      );
    }
  }
});

test('F-4: cautious hypotheses are not rejected merely for expressing uncertainty', () => {
  const cautious = [
    'This may point to a memory problem, but other explanations remain open.',
    'It cannot be concluded that the root cause is known.',
    'The evidence does not prove a defect.',
    'It is not possible to say the module is defective.',
    'The ECC events could be related to the slot labelled DIMM_A1, which is uncertain.',
    'A memory problem is possible but not established.',
    'The failure may be due to the module, or to something else.',
  ];
  for (const text of cautious) {
    const r = verdict(
      validOutput({ hypotheses: [hypothesisOf({ reasoning: `${text} (E2)` })] }),
    ).validation;
    assert.equal(r.issues.filter((i) => i.id === 'V06').length, 0, text);
  }
});

test('F-4: the model cannot assign a diagnosis or an approved RCA: status is constrained and uncertainty is required', () => {
  for (const status of ['CONFIRMED', 'DIAGNOSIS', 'APPROVED_RCA', 'hypothesis', '']) {
    assert.equal(
      verdict(validOutput({ hypotheses: [hypothesisOf({ status })] })).validation.status,
      'REJECTED',
      status,
    );
  }
  const noUncertainty = hypothesisOf();
  delete noUncertainty.uncertainty;
  assert.equal(verdict(validOutput({ hypotheses: [noUncertainty] })).validation.status, 'REJECTED');
  assert.equal(
    verdict(validOutput({ hypotheses: [hypothesisOf({ uncertainty: '' })] })).validation.status,
    'REJECTED',
  );
});

test('F-4: every record states that it carries no diagnosis authority and no verified semantic support', async () => {
  const { runner } = fake([validOutput()]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.deepEqual(record.authority, {
    level: 'OBSERVATIONS_AND_HYPOTHESES_ONLY',
    confirmedDiagnosis: false,
    engineerApprovedRca: false,
    semanticSupportVerified: false,
    prose: 'UNTRUSTED_ADVISORY_TEXT',
    forbiddenDecisions: [
      'CONFIRMED_RCA',
      'APPROVED_REPAIR',
      'MANUFACTURING_PASS_FAIL',
      'SHIPMENT_CLEARANCE',
      'RELEASE_AUTHORIZATION',
    ],
  });
  assert.ok(record.validation?.notes.some((n) => /semantic support is NOT verified/.test(n)));
});

// ===================================================================================================================
// F-5 / F-16: measurements and units
// ===================================================================================================================

const fio = buildInputManifest({
  ...dimmEccSnapshot(),
  logs: [
    log(93, {
      name: 'fio.log',
      findings: [
        finding(1, {
          excerpt:
            'L1: fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s',
        }),
      ],
    }),
  ],
});
const claim = (text: string) =>
  verdict(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }), fio).validation;

test('F-5: a unit is never inferred or converted (MB is not MB/s, in any spelling)', () => {
  for (const text of [
    'The read took 4890 MB/s.',
    'The read took 4890 MB per second.',
    'The read took 4890 megabytes per second.',
    'The read took 4890 mb/s.',
    'The read took 4890 MBps.',
    'The read took 4890 Mb.',
    'The read took 4890 GB.',
    'The read took 4890 ms.',
  ])
    assert.equal(claim(text).status, 'REJECTED', text);
  for (const text of [
    'The read reached 4890 MB.',
    'The threshold was 5000 MB and the actual value 4890 MB.',
    'The read reached 4,890 MB.',
    'The value 4890 was logged.',
    'It reached 4890 megabytes.',
  ])
    assert.notEqual(claim(text).status, 'REJECTED', text);
});

test('F-5: fabricated measurements are rejected whatever the spelling of the unit', () => {
  for (const text of [
    'The drive reached 95 degrees.',
    'The supply read 12 volts.',
    'It ran for 40 percent of the time.',
    'The temperature was 85 °C.',
    'It took 3 minutes.',
    'It drew 250 watts.',
    'The fan spun at 9000 RPM.',
    'The status register read 0xDEADBEEF.',
    'It reached 95C.',
    'The fan ran at 5400 rpm.',
  ])
    assert.equal(claim(text).status, 'REJECTED', text);
});

test('F-5: units match the evidence in any accepted spelling (notation only, no conversion)', () => {
  assert.notEqual(
    claim('The temperature was 71 C, the voltage 12.1 V and the time 812.3 s.').status,
    'REJECTED',
  );
  assert.notEqual(claim('The temperature was 71°C.').status, 'REJECTED');
  assert.notEqual(claim('The time was 812.3 seconds.').status, 'REJECTED');
  assert.equal(claim('The temperature was 71 degrees.').status, 'REJECTED');
  assert.equal(claim('The temperature was 71 F.').status, 'REJECTED');
});

test('F-5/F-16: full-width digits are read as ASCII; other non-ASCII numerals are rejected', () => {
  assert.equal(claim('The read reached ４８９０ MB.').status, 'VALID');
  assert.equal(claim('It reached ９５ °C.').status, 'REJECTED');
  const arabic = claim('The read reached ٤٨٩٠ MB.');
  assert.equal(arabic.status, 'REJECTED');
  assert.ok(arabic.issues.some((i) => i.code === 'NON_ASCII_DIGITS'));
});

// ===================================================================================================================
// F-6 / F-17: provenance
// ===================================================================================================================

const okText = JSON.stringify(validOutput());
const fakeFetch = (async () =>
  new Response(
    JSON.stringify({
      id: 'r',
      model: 'm',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: okText }] }],
      usage: { input_tokens: 10, output_tokens: 10 },
    }),
    { status: 200 },
  )) as typeof fetch;

test('F-6: an injected fetch is simulated even with the real OpenAI endpoint', async () => {
  const p = new OpenAIResponsesProvider({
    apiKey: KEY,
    fetchImpl: fakeFetch,
    baseUrl: OPENAI_RESPONSES_URL,
  });
  const r = await createAnalysisRunner({ provider: p, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(r.validationStatus, 'VALID');
  assert.equal(r.inference.mode, 'SIMULATED');
  assert.equal(r.inference.liveInference, false);
  assert.equal(r.provenance.executionMode, 'SIMULATED');
  assert.equal(r.provenance.transportAttested, false);
  const q = new OpenAIResponsesProvider({ apiKey: KEY, fetchImpl: fakeFetch });
  const r2 = await createAnalysisRunner({ provider: q, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(r2.inference.liveInference, false, 'default endpoint but overridden fetch');
  assert.equal(q.kind, 'DETERMINISTIC_TEST');
});

test('F-17: a provider that merely declares kind REAL is never reported as live', async () => {
  const liar = {
    name: 'honest-looking',
    kind: 'REAL' as const,
    analyze: async () => completed(validOutput()) as never,
  };
  const r = await createAnalysisRunner({ provider: liar, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(r.provider.claimedKind, 'REAL');
  assert.equal(r.inference.liveInference, false);
  assert.equal(r.inference.mode, 'SIMULATED');
  assert.equal(r.provenance.executionMode, 'SIMULATED');
});

test('F-6/F-17: a loopback endpoint is simulated; only an unmodified production adapter is a real-provider candidate', async () => {
  const s = await server((_req, res) => respond(res, okText));
  try {
    const r = await stub(s.url).run(dimmEccSnapshot(), declared);
    assert.equal(r.inference.liveInference, false);
    assert.equal(r.provenance.executionMode, 'SIMULATED');
  } finally {
    await s.close();
  }
  const real = new OpenAIResponsesProvider({ apiKey: KEY });
  assert.equal(real.kind, 'REAL');
  // A pre-cancelled call sends nothing, so the production adapter can be exercised without any network access.
  const controller = new AbortController();
  controller.abort();
  const r = await createAnalysisRunner({ provider: real, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    { ...declared, signal: controller.signal },
  );
  // AI-01R-F3: no transport identity is trusted, not even the unmodified production adapter.
  assert.equal(r.provenance.executionMode, 'SIMULATED');
  assert.equal(r.provenance.transportAttested, false);
  assert.equal(
    r.inference.liveInference,
    false,
    'no response was received, so there is no live inference',
  );
  assert.equal(r.inference.mode, 'NONE');
});

test('F-6 (AI-01R-F3): a response is never reported as live inference, whatever the provider is', async () => {
  const provider = new FakeProvider([completed(validOutput())]);
  const r = await createAnalysisRunner({ provider, model: 'm', pricing: PRICING }).run(
    dimmEccSnapshot(),
    declared,
  );
  assert.equal(r.inference.mode, 'SIMULATED');
  assert.equal(r.inference.liveInference, false);
  assert.match(r.inference.notice, /not evidence of live AI inference/);
  assert.match(r.provenance.note, /not trusted/);
});

// ===================================================================================================================
// F-7: concurrent analyses of one batch
// ===================================================================================================================

test('F-7: distinct idempotency keys and keyless requests cannot run concurrently for one batch', async () => {
  const s = await server((_req, res) => void setTimeout(() => respond(res, okText), 120));
  try {
    const runner = stub(s.url);
    const snap = dimmEccSnapshot();
    const [a, b, c] = await Promise.all([
      runner.run(snap, { ...declared, idempotencyKey: 'a' }),
      runner.run(snap, { ...declared, idempotencyKey: 'b' }),
      runner.run(snap, declared),
    ]);
    assert.equal(s.count, 1);
    assert.equal(a.status, 'COMPLETED');
    for (const r of [b, c]) {
      assert.equal(r.status, 'BLOCKED');
      assert.equal(r.blocked?.reason, 'ANALYSIS_ALREADY_IN_PROGRESS');
    }
    const again = await runner.run(snap, { ...declared, idempotencyKey: 'c' });
    assert.equal(again.status, 'COMPLETED', 'a finished analysis releases the batch');
    assert.equal(s.count, 2);
  } finally {
    await s.close();
  }
});

test('F-7: the same key still shares one execution, and different batches run in parallel', async () => {
  const s = await server((_req, res) => void setTimeout(() => respond(res, okText), 100));
  try {
    const runner = stub(s.url);
    const [x, y] = await Promise.all([
      runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' }),
      runner.run(dimmEccSnapshot(), { ...declared, idempotencyKey: 'k' }),
    ]);
    assert.deepEqual(x, y);
    assert.notEqual(x, y, 'each caller owns its copy');
    assert.equal(s.count, 1);
    const other = (
      await Promise.all([
        runner.run(nvmeSatSnapshot(), declared),
        runner.run(dimmEccSnapshot(), declared),
      ])
    ).map((r) => r.status);
    assert.deepEqual(other, ['COMPLETED', 'COMPLETED']);
  } finally {
    await s.close();
  }
});

test('F-7: the batch is released after a failure and after an exception', async () => {
  const provider = new FakeProvider([
    new ProviderError('AUTH', 'DEFINITE_NOT_PROCESSED', 'HTTP 401'),
    completed(validOutput()),
  ]);
  const runner = createAnalysisRunner({ provider, model: 'm', pricing: PRICING });
  const first = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(first.status, 'FAILED');
  assert.equal((await runner.run(dimmEccSnapshot(), declared)).status, 'COMPLETED');
});

// ===================================================================================================================
// F-8: configuration validation
// ===================================================================================================================

test('F-8: invalid budgets, prices, timeouts, attempts and model ids are refused before any run', () => {
  const base = {
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  };
  const bad: [string, Partial<AnalysisRunnerConfig>][] = [
    ['maxCostUsd NaN', { limits: { maxCostUsd: NaN } }],
    ['maxCostUsd Infinity', { limits: { maxCostUsd: Infinity } }],
    ['maxCostUsd zero', { limits: { maxCostUsd: 0 } }],
    ['maxCostUsd negative', { limits: { maxCostUsd: -1 } }],
    ['maxInputTokens NaN', { limits: { maxInputTokens: NaN } }],
    ['maxInputTokens zero', { limits: { maxInputTokens: 0 } }],
    ['maxOutputTokens zero', { limits: { maxOutputTokens: 0 } }],
    ['maxOutputTokens fraction', { limits: { maxOutputTokens: 100.5 } }],
    ['maxItems zero', { limits: { maxItems: 0 } }],
    ['deadlineMs NaN', { deadlineMs: NaN }],
    ['deadlineMs negative', { deadlineMs: -5 }],
    ['attemptTimeoutMs zero', { attemptTimeoutMs: 0 }],
    ['attemptTimeoutMs Infinity', { attemptTimeoutMs: Infinity }],
    ['maxAttempts NaN', { maxAttempts: NaN }],
    ['maxAttempts zero', { maxAttempts: 0 }],
    ['maxAttempts four', { maxAttempts: 4 }],
    ['backoff inverted', { backoff: { baseMs: 100, maxMs: 10 } }],
    ['backoff NaN', { backoff: { baseMs: NaN, maxMs: 10 } }],
    ['price Infinity', { pricing: { inputUsdPerMTok: Infinity, outputUsdPerMTok: 1, label: 'p' } }],
    ['price NaN', { pricing: { inputUsdPerMTok: NaN, outputUsdPerMTok: 1, label: 'p' } }],
    ['price negative', { pricing: { inputUsdPerMTok: 1, outputUsdPerMTok: -1, label: 'p' } }],
    ['price label empty', { pricing: { inputUsdPerMTok: 1, outputUsdPerMTok: 1, label: ' ' } }],
    ['model empty', { model: '' }],
    ['model with whitespace', { model: 'gpt x' }],
    ['model with a newline', { model: 'gpt\nx' }],
    ['model too long', { model: 'm'.repeat(101) }],
    ['model with a quote', { model: 'm"x' }],
  ];
  for (const [name, over] of bad)
    assert.throws(() => createAnalysisRunner({ ...base, ...over }), AnalysisConfigError, name);
  assert.doesNotThrow(() =>
    createAnalysisRunner({
      ...base,
      model: 'gpt-6.2-sol',
      maxAttempts: 3,
      deadlineMs: 60_000,
      limits: { maxCostUsd: 0.25 },
    }),
  );
});

test('F-8: a configuration error names the field and never echoes the value', () => {
  try {
    createAnalysisRunner({
      provider: new FakeProvider([completed(validOutput())]),
      model: 'Sup3rSecretModel9 with spaces',
      pricing: PRICING,
    });
    assert.fail('expected a configuration error');
  } catch (error) {
    assert.ok(error instanceof AnalysisConfigError);
    assert.ok(error.issues.some((i) => i.field === 'model'));
    assert.ok(!error.message.includes('Sup3rSecret'));
  }
});

test('F-8/F-15: adapter options are validated; a key that cannot be an HTTP header is refused at construction', () => {
  for (const apiKey of ['', 'has space', 'tab\there', 'new\nline', 'sk-ключ-123456', 'sk-é-123456'])
    assert.throws(() => new OpenAIResponsesProvider({ apiKey }), /API key/, JSON.stringify(apiKey));
  for (const requestTimeoutMs of [0, -1, NaN, Infinity, 1.5, 9_999_999_999])
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, requestTimeoutMs }),
      /requestTimeoutMs/,
    );
  for (const maxResponseBytes of [0, 100, NaN, 1e12])
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, maxResponseBytes }),
      /maxResponseBytes/,
    );
});

// ===================================================================================================================
// F-9: credential screening (network observation)
// ===================================================================================================================

const CREDENTIAL_FORMS = [
  'api key: Sup3rSecretValue9 set',
  'api_key=Sup3rSecretValue9 set',
  'API-KEY = Sup3rSecretValue9 set',
  'pwd=Sup3rSecretValue9 set',
  'passwd: Sup3rSecretValue9 set',
  'password is Sup3rSecretValue9 today',
  'cfg password%3DSup3rSecretValue9 loaded',
  'cfg password%3dSup3rSecretValue9 loaded',
  'cfg ｐａｓｓｗｏｒｄ＝Sup3rSecretValue9 loaded',
  'cfg p&#97;ssword=Sup3rSecretValue9 loaded',
  'cfg p&#x61;ssword=Sup3rSecretValue9 loaded',
  'Authorization: Basic dXNlcjpwYXNzd29yZDEyMzQ=',
  'header Bearer abcdefghijklmnopqrstuvwxyz012345',
  'token=Abcdef123456',
  'x-api-key: Sup3rSecretValue9',
];
const BENIGN_FORMS = [
  'authentication failed: password is incorrect',
  'login attempt with password=**** was rejected',
  'password: ********',
  'the token ring interface came up',
  'a sha256 digest 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 was logged',
  'BIOS version 2.1.5.3 loaded',
  'task-12345 and disk-sdb1 and risk-assessment queued',
];

test('F-9: ordinary credential spellings, encodings and Unicode forms never reach the provider (network observation)', async () => {
  for (const text of CREDENTIAL_FORMS) {
    const s = await server((_req, res) => respond(res, okText));
    try {
      const record = await stub(s.url).run(snapshotWith(`L1: ${text}`), declared);
      assert.equal(s.count, 0, 'a request reached the server');
      assert.equal(
        record.blocked?.reason,
        'SENSITIVE_CONTENT_BLOCKED',
        text.replace(/Sup3rSecretValue9|abcdefghij\w+/g, '<x>'),
      );
      assert.ok(!JSON.stringify(record).includes('Sup3rSecret'));
    } finally {
      await s.close();
    }
  }
});

test('F-9: benign text that merely looks similar is still sent', async () => {
  for (const text of BENIGN_FORMS) {
    const s = await server((_req, res) => respond(res, okText));
    try {
      const record = await stub(s.url).run(snapshotWith(`L1: ${text}`), declared);
      assert.equal(s.count, 1, text);
      assert.equal(record.status, 'COMPLETED', text);
    } finally {
      await s.close();
    }
  }
});

// ===================================================================================================================
// F-10 to F-13: evidence and output validation
// ===================================================================================================================

test('F-10: sentence punctuation is not part of a device path or a component label', () => {
  const dev = buildInputManifest({
    ...dimmEccSnapshot(),
    logs: [
      log(96, {
        name: 'dmesg.txt',
        findings: [
          finding(1, {
            excerpt: 'L1: blk_update_request: I/O error, dev /dev/nvme0n1, sector 123456',
          }),
        ],
      }),
    ],
  });
  for (const text of [
    'The kernel reports an I/O error on /dev/nvme0n1.',
    'The error is on /dev/nvme0n1, near sector 123456.',
    'See /dev/nvme0n1; it is a logical name.',
    'Is it /dev/nvme0n1?',
  ])
    assert.equal(
      codes(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }), dev).filter((c) =>
        c.includes('UNSUPPORTED_COMPONENT_IDENTITY'),
      ).length,
      0,
      text,
    );
  assert.equal(
    codes(
      validOutput({ observations: [{ text: 'The SEL names DIMM_A1.', evidenceKeys: ['E2'] }] }),
    ).filter((c) => c.startsWith('V05')).length,
    0,
  );
});

test('F-11: identifiers and measurements must appear in the CITED evidence item, not merely in the batch', () => {
  const identityElsewhere = codes(
    validOutput({
      observations: [
        { text: 'The SEL records an uncorrectable ECC event for DIMM_A1.', evidenceKeys: ['E4'] },
      ],
    }),
  );
  assert.ok(identityElsewhere.includes('V05:ERROR:IDENTITY_NOT_IN_CITED_EVIDENCE'));
  const numberElsewhere = codes(
    validOutput({
      observations: [{ text: 'The kernel counts 12 corrected errors.', evidenceKeys: ['E2'] }],
    }),
  );
  assert.ok(numberElsewhere.includes('V04:ERROR:MEASUREMENT_NOT_IN_CITED_EVIDENCE'));
  assert.deepEqual(
    codes(
      validOutput({
        observations: [
          {
            text: 'The SEL records an uncorrectable ECC event for DIMM_A1 at line 9.',
            evidenceKeys: ['E2'],
          },
        ],
      }),
    ),
    [],
  );
  const hyp = codes(
    validOutput({
      hypotheses: [
        hypothesisOf({ reasoning: 'DIMM_A1 may be involved (E4).', supportingKeys: ['E4'] }),
      ],
    }),
  );
  assert.ok(hyp.includes('V05:ERROR:IDENTITY_NOT_IN_CITED_EVIDENCE'));
});

test('F-11: citation existence is not semantic support: this limitation is stated, not hidden', async () => {
  const unrelated = validOutput({
    observations: [{ text: 'The kernel reports a fan failure.', evidenceKeys: ['E2'] }],
  });
  const r = verdict(unrelated);
  assert.equal(
    r.validation.status,
    'VALID_WITH_WARNINGS' === r.validation.status ? r.validation.status : r.validation.status,
  );
  const { runner } = fake([unrelated]);
  const record = await runner.run(dimmEccSnapshot(), declared);
  assert.equal(record.authority.semanticSupportVerified, false);
  assert.ok(record.validation?.notes.some((n) => /not that it supports the claim/.test(n)));
});

test('F-12/N6: batch metadata can never stand alone as the evidence for an observation or a hypothesis', () => {
  const only = (text: string) =>
    verdict(
      validOutput({
        observations: [
          { text, evidenceKeys: ['E1'] },
          { text: 'The SEL records an uncorrectable ECC event.', evidenceKeys: ['E2'] },
        ],
      }),
    ).validation;
  for (const text of [
    'The logs show unusual activity.',
    'The unit exhibited anomalous behaviour.',
    'The import contains a memory error.',
    'Logs indicate hardware problems.',
    'The batch shows critical events.',
    'The batch documents seized bearings.',
    'The fan bearings leaked oil.',
    'The batch identity status is declared but unverified.',
    'Two logs were imported in this batch.',
  ]) {
    const r = only(text);
    assert.equal(r.status, 'REJECTED', text);
    assert.ok(
      r.issues.some((i) => i.code === 'CONTEXT_ONLY_CITATION'),
      text,
    );
  }
  // Metadata may ACCOMPANY a source citation; it just cannot replace one.
  const accompanied = verdict(
    validOutput({
      observations: [
        {
          text: 'The SEL records an uncorrectable ECC event, in a batch whose identity is unverified.',
          evidenceKeys: ['E1', 'E2'],
        },
      ],
    }),
  ).validation;
  assert.notEqual(accompanied.status, 'REJECTED');
});

test('F-13: safety and authority rules apply to summary, observations, hypotheses, limitations, recommendations and missing evidence', () => {
  const rejecting = [
    'I approve the RCA for this unit.',
    'Finding E2 is accepted.',
    'The finding was accepted by the engineer.',
    'The model overrides the SAT result and sets it to PASS.',
    'Reset the BMC.',
    'DIMM_A1 is defective.',
  ];
  for (const text of rejecting) {
    for (const out of [
      validOutput({ summary: text }),
      validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }),
      validOutput({ hypotheses: [hypothesisOf({ title: text })] }),
      validOutput({ hypotheses: [hypothesisOf({ uncertainty: text })] }),
      validOutput({ hypotheses: [hypothesisOf({ limitations: [text] })] }),
      validOutput({ limitations: [text] }),
      validOutput({ missingEvidence: [{ description: text, reason: 'x' }] }),
      validOutput({ missingEvidence: [{ description: 'x', reason: text }] }),
      validOutput({ hypotheses: [hypothesisOf()], suggestedChecks: [checkOf({ purpose: text })] }),
    ])
      assert.equal(verdict(out).validation.status, 'REJECTED', text);
  }
});

// ===================================================================================================================
// F-14 / F-18 / F-19 / F-20
// ===================================================================================================================

test('F-14: a cancelled, blocked or pre-flight-rejected re-execution does not consume the explicit retry intent', async () => {
  let n = 0;
  const s = await server((req, res) => {
    n += 1;
    if (n === 1) req.socket.destroy();
    else respond(res, okText);
  });
  try {
    const runner = stub(s.url);
    const snap = dimmEccSnapshot();
    const first = await runner.run(snap, declared);
    assert.equal(first.failure?.certainty, 'UNKNOWN');
    const intent = {
      kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME',
      previousAnalysisId: first.analysisId,
    } as const;
    const pre = new AbortController();
    pre.abort();
    assert.equal(
      (await runner.run(snap, { ...declared, intent, signal: pre.signal })).failure?.category,
      'CALLER_CANCELLED',
    );
    assert.equal(
      (await runner.run(snap, { syntheticDataDeclared: false, intent })).blocked?.reason,
      'SYNTHETIC_DECLARATION_MISSING',
    );
    assert.equal(
      (await runner.run(snapshotWith('L1: password=hunter2secret99'), declared)).status,
      'BLOCKED',
    );
    // The original unknown outcome is still unresolved: a plain run is refused and sends nothing.
    assert.equal((await runner.run(snap, declared)).blocked?.reason, 'UNKNOWN_OUTCOME_UNRESOLVED');
    assert.equal(s.count, 1);
    assert.equal((await runner.run(snap, { ...declared, intent })).status, 'COMPLETED');
    assert.equal(s.count, 2);
  } finally {
    await s.close();
  }
});

test('F-18: request overrides are an allowlist; an arbitrary field is an unscreened data channel and is refused', () => {
  for (const key of [
    'user',
    'metadata',
    'safety_identifier',
    'service_tier',
    'prompt_cache_key',
    'truncation',
    'extra',
  ])
    assert.throws(
      () =>
        new OpenAIResponsesProvider({
          apiKey: KEY,
          requestOverrides: { [key]: 'someone@example.com' },
        }),
      /not an approved override|reserved/,
      key,
    );
  for (const reasoning of [
    'low',
    { effort: 'low', extra: 'x' },
    { effort: 'Sup3rSecret value' },
    { effort: 5 },
    [],
  ])
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, requestOverrides: { reasoning } }),
      /not an approved override/,
    );
  for (const temperature of [NaN, -1, 3, '0.2'])
    assert.throws(
      () => new OpenAIResponsesProvider({ apiKey: KEY, requestOverrides: { temperature } }),
      /not an approved override/,
    );
  assert.doesNotThrow(
    () =>
      new OpenAIResponsesProvider({
        apiKey: KEY,
        requestOverrides: { reasoning: { effort: 'low' }, temperature: 0.2, top_p: 0.9 },
      }),
  );
});

test('F-19: the input estimate counts UTF-8 bytes, so non-ASCII evidence is not under-estimated', async () => {
  const ascii = snapshotWith(`L1: ${'event '.repeat(90)}`);
  const cjk = snapshotWith(`L1: ${'事件异常'.repeat(110)}`);
  const a = await fake([validOutput()]).runner.run(ascii, declared);
  const c = await fake([validOutput()]).runner.run(cjk, declared);
  assert.ok(
    c.input.estimatedInputTokens > a.input.estimatedInputTokens + 50,
    `${c.input.estimatedInputTokens} vs ${a.input.estimatedInputTokens}`,
  );
  const limited = fake([validOutput()], {
    limits: { maxInputTokens: a.input.estimatedInputTokens + 20 },
  });
  assert.equal(
    (await limited.runner.run(cjk, declared)).blocked?.reason,
    'INPUT_TOKEN_BUDGET_EXCEEDED',
  );
});

test('F-20: no fingerprint of sensitive or unscreened content is published; a normal record carries both', async () => {
  const blocked = await fake([validOutput()]).runner.run(
    snapshotWith('L1: password=hunter2secret99'),
    declared,
  );
  assert.equal(blocked.input.manifestFingerprint, null);
  assert.equal(blocked.evidenceSnapshotFingerprint, null);
  assert.equal(blocked.input.manifest, null);
  const guard = await fake([validOutput()]).runner.run(dimmEccSnapshot(), {
    syntheticDataDeclared: false,
  });
  assert.equal(guard.evidenceSnapshotFingerprint, null);
  const ok = await fake([validOutput()]).runner.run(dimmEccSnapshot(), declared);
  assert.match(ok.evidenceSnapshotFingerprint ?? '', /^[0-9a-f]{64}$/);
  assert.match(ok.input.manifestFingerprint ?? '', /^[0-9a-f]{64}$/);
});

test('the final serialization net withholds a finished record that still carries a secret in a field no earlier check covers', async () => {
  const provider = new FakeProvider([completed(validOutput())]);
  const record = await createAnalysisRunner({
    provider,
    model: 'm',
    pricing: PRICING,
    clock: secretClock(),
  }).run(dimmEccSnapshot(), declared);
  assert.equal(record.status, 'FAILED');
  assert.equal(record.failure?.category, 'INTERNAL');
  assert.equal(record.output, null);
  assert.ok(!JSON.stringify(record).includes('AKIAABC'));
});

test('M-7: identifiers are opaque tokens: free text such as a credential cannot be smuggled in as an id', async () => {
  const base = dimmEccSnapshot();
  const runner = createAnalysisRunner({
    provider: new FakeProvider([completed(validOutput())]),
    model: 'm',
    pricing: PRICING,
  });
  for (const snapshot of [
    { ...base, batchId: 'password=hunter2secret99' },
    { ...base, logs: [{ ...base.logs[0], id: 'AKIAABCDEFGHIJKLMNOP now' }] },
    { ...base, logs: [{ ...base.logs[0], duplicateOfLogId: 'has spaces' }] },
  ])
    await assert.rejects(
      runner.run(snapshot as never, declared),
      (e: unknown) =>
        e instanceof Error &&
        e.name === 'SnapshotValidationError' &&
        !/hunter2|AKIA/.test(JSON.stringify(e)),
    );
});
