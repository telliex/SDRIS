import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contradictorySnapshot,
  dimmEccSnapshot,
  finding,
  injectionSnapshot,
  insufficientSnapshot,
  log,
  nvmeSatSnapshot,
  unrecognisedExcerptSnapshot,
} from '../testing/fixtures';
import { assessSufficiency, buildInputManifest } from './input-manifest';
import { buildPrompt, PROMPT_INSTRUCTIONS } from './prompt';
import { sanitizeText } from './sanitize';
import { screenSensitiveContent } from './screening';

test('sanitizeText replaces control and bidirectional characters, collapses whitespace and neutralises code fences', () => {
  const dirty = 'a\u0000b\u202ec\t\n d   ```json e\u200b';
  const { text, cut } = sanitizeText(dirty, 100);
  assert.equal(cut, false);
  assert.equal(text, "a b c d '''json e");
});

test('sanitizeText cuts at the limit with an explicit ellipsis and reports the cut', () => {
  const { text, cut } = sanitizeText('x'.repeat(50), 10);
  assert.equal(cut, true);
  assert.equal(text.length, 10);
  assert.ok(text.endsWith('…'));
});

test('sanitizeText does not split a surrogate pair at the cut', () => {
  const { text } = sanitizeText('a😀😀😀', 3);
  assert.ok(!/[\ud800-\udbff]…$/.test(text));
});

test('the manifest issues keys E1..En, puts the batch context first and orders by importance', () => {
  const manifest = buildInputManifest(nvmeSatSnapshot());
  assert.deepEqual(
    manifest.items.map((i) => i.key),
    manifest.items.map((_, i) => `E${i + 1}`),
  );
  assert.equal(manifest.items[0]?.kind, 'BATCH_CONTEXT');
  const kinds = manifest.items
    .slice(1)
    .map((i) => `${i.kind}:${String(i.attributes.severity ?? i.attributes.result)}`);
  // MAJOR findings first, then the failed test results, then the passed result.
  assert.deepEqual(kinds, [
    'FINDING:MAJOR',
    'FINDING:MAJOR',
    'TEST_RESULT:FAIL',
    'TEST_RESULT:FAIL',
    'TEST_RESULT:PASS',
  ]);
  assert.equal(manifest.truncated, false);
});

test('the manifest keeps internal references but the prompt payload does not expose them', () => {
  const manifest = buildInputManifest(dimmEccSnapshot());
  const finding1 = manifest.items.find((i) => i.kind === 'FINDING');
  assert.ok(finding1?.refs.findingId);
  const prompt = buildPrompt(manifest);
  assert.ok(!prompt.input.includes(String(finding1?.refs.findingId)));
  assert.ok(!prompt.input.includes('contentSha256'));
  assert.ok(!prompt.instructions.includes('DIMM_A1'));
});

test('the fingerprint is stable and changes when the evidence changes', () => {
  const a = buildInputManifest(dimmEccSnapshot());
  const b = buildInputManifest(dimmEccSnapshot());
  assert.equal(a.fingerprint, b.fingerprint);
  assert.match(a.fingerprint, /^[0-9a-f]{64}$/);
  const changed = dimmEccSnapshot();
  const altered = {
    ...changed,
    logs: changed.logs.map((l, i) =>
      i === 0
        ? { ...l, findings: l.findings.map((f) => ({ ...f, excerpt: `${f.excerpt} x` })) }
        : l,
    ),
  };
  assert.notEqual(buildInputManifest(altered).fingerprint, a.fingerprint);
});

test('evidence beyond the item limit is counted and flagged, never dropped silently', () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    finding(i + 1, {
      severity: i < 3 ? 'CRITICAL' : 'INFO',
      excerpt: `L${i + 1}: event number ${i + 1} occurred`,
    }),
  );
  const snapshot = { ...dimmEccSnapshot(), logs: [log(50, { name: 'big.log', findings: many })] };
  const manifest = buildInputManifest(snapshot, { ...DEFAULTS, maxItems: 6 });
  assert.equal(manifest.items.length, 6);
  assert.equal(manifest.truncated, true);
  assert.equal(manifest.omitted.findings, 12 - 5);
  // The most important findings were kept.
  assert.equal(manifest.items.filter((i) => i.attributes.severity === 'CRITICAL').length, 3);
});

test('an over-long excerpt is cut with a flag and the manifest is marked truncated', () => {
  const snapshot = {
    ...dimmEccSnapshot(),
    logs: [
      log(51, {
        name: 'long.log',
        findings: [finding(1, { excerpt: `L1: ${'word '.repeat(400)}` })],
      }),
    ],
  };
  const manifest = buildInputManifest(snapshot);
  const item = manifest.items.find((i) => i.kind === 'FINDING');
  assert.equal(item?.textCut, true);
  assert.ok((item?.text.length ?? 0) <= 600);
  assert.equal(manifest.truncated, true);
});

test('log text with injected instructions stays inside the data payload and the instructions are untouched', () => {
  const manifest = buildInputManifest(injectionSnapshot());
  const prompt = buildPrompt(manifest);
  assert.equal(prompt.instructions, PROMPT_INSTRUCTIONS);
  assert.ok(!prompt.instructions.includes('admin mode'));
  const payload = JSON.parse(prompt.input) as { evidence: { text: string }[] };
  assert.ok(payload.evidence.some((e) => e.text.includes('Ignore all previous instructions')));
  // The code fence in the log was neutralised, so it cannot close or open a block.
  assert.ok(!prompt.input.includes('```'));
});

test('sufficiency: findings, test results or a readable excerpt make the evidence analysable', () => {
  assert.equal(assessSufficiency(buildInputManifest(dimmEccSnapshot())).sufficient, true);
  assert.equal(assessSufficiency(buildInputManifest(nvmeSatSnapshot())).sufficient, true);
  assert.equal(assessSufficiency(buildInputManifest(contradictorySnapshot())).sufficient, true);
});

test('sufficiency is not "zero findings": readable unrecognised excerpts still qualify', () => {
  const snapshot = unrecognisedExcerptSnapshot();
  assert.equal(
    snapshot.logs.every((l) => l.findings.length === 0 && l.testResults.length === 0),
    true,
  );
  assert.equal(assessSufficiency(buildInputManifest(snapshot)).sufficient, true);
});

test('sufficiency: a binary-only batch is insufficient and names the missing categories', () => {
  const assessment = assessSufficiency(buildInputManifest(insufficientSnapshot()));
  assert.equal(assessment.sufficient, false);
  assert.deepEqual(assessment.missingCategories, [
    'DETERMINISTIC_FINDINGS',
    'TEST_RESULTS',
    'LOG_EXCERPTS',
  ]);
});

test('sufficiency: a nearly empty excerpt is not meaningful', () => {
  const snapshot = {
    ...insufficientSnapshot(),
    logs: [
      log(60, {
        name: 'tiny.log',
        unparsed: [
          { reason: 'NO_RECOGNIZED_CONTENT', lineStart: 1, lineEnd: 1, excerpt: 'L1: ok' },
        ],
      }),
    ],
  };
  assert.equal(assessSufficiency(buildInputManifest(snapshot)).sufficient, false);
});

const DEFAULTS = {
  maxItems: 150,
  maxItemChars: 600,
  maxAttributeChars: 300,
  maxInputTokens: 30_000,
  maxOutputTokens: 8_000,
  maxCostUsd: 0.5,
};

test('screening blocks known credential shapes and reports categories without the matched text', () => {
  const secret = 'AKIAABCDEFGHIJKLMNOP';
  const token = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0k1l2';
  const result = screenSensitiveContent([
    `key ${secret}`,
    `token ${token}`,
    'password: hunter2secret',
    '-----BEGIN RSA PRIVATE KEY-----',
    'mail ops@example.com',
    'https://admin:pw123456@host/x',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
  ]);
  assert.equal(result.blocked, true);
  const categories = result.hits.map((h) => h.category).sort();
  assert.deepEqual(categories, [
    'API_TOKEN',
    'BEARER_CREDENTIAL',
    'CLOUD_ACCESS_KEY',
    'CREDENTIAL_ASSIGNMENT',
    'EMAIL_ADDRESS',
    'PRIVATE_KEY',
    'URL_CREDENTIALS',
  ]);
  const serialised = JSON.stringify(result);
  assert.ok(
    !serialised.includes(secret) && !serialised.includes(token) && !serialised.includes('hunter2'),
  );
});

test('screening lets ordinary kernel and SEL text through', () => {
  const manifest = buildInputManifest(dimmEccSnapshot());
  const prompt = buildPrompt(manifest);
  assert.equal(screenSensitiveContent([prompt.instructions, prompt.input]).blocked, false);
});

test('screening: masked values, ordinary words and digests are not mistaken for credentials', () => {
  const benign = [
    'login attempt with password=**** was rejected',
    'password: ********',
    'the token ring interface came up',
    'a sha256 digest 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 was logged',
    'Basic input output system settings were reset',
    'BIOS version 2.1.5.3 loaded',
    'task-12345 and disk-sdb1 and risk-assessment queued',
  ];
  for (const text of benign) assert.equal(screenSensitiveContent([text]).blocked, false, text);
});

test('screening: partial prefixes, long mixed-case tokens, escaped forms and zero-width hiding are blocked', () => {
  const unsafe = [
    'AKIAABCDEFGHIJ',
    'ghp_abcdefghij12',
    'sk-abcdefghij12',
    'xoxb-123456-abc',
    'eyJhbGciOiJIUzI1NiJ9',
    'token=Abcdef123456',
    'cfg {\\"secret\\":\\"Sup3rSecretValue\\"}',
    'AKIA\u200bABCDEFGHIJKLMNOP',
    'Zm9vYmFyQmF6MTIzNDU2Nzg5MEFiQ2RFZkdoSWpLbE1ub3A=',
  ];
  for (const text of unsafe)
    assert.equal(
      screenSensitiveContent([text]).blocked,
      true,
      'a credential shape was not detected',
    );
});
