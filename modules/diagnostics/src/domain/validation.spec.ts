import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkOf,
  contradictorySnapshot,
  dimmEccSnapshot,
  nvmeSatSnapshot,
  rawTextUnknownIdentitySnapshot,
  validOutput,
} from '../testing/fixtures';
import { buildInputManifest } from './input-manifest';
import { validateModelText } from './validation';

const dimm = buildInputManifest(dimmEccSnapshot());
const nvme = buildInputManifest(nvmeSatSnapshot());

const hypothesis = (over: Record<string, unknown> = {}) => ({
  title: 'Possible memory fault involving the slot labelled DIMM_A1',
  reasoning:
    'The SEL records an uncorrectable ECC event (E2) and a correctable ECC event (E3) for the label DIMM_A1, and the kernel reports 12 corrected errors (E4). This may indicate a memory problem, but the label is contextual and the evidence does not confirm which physical module is involved.',
  status: 'HYPOTHESIS',
  supportingKeys: ['E2', 'E3', 'E4'],
  contradictingKeys: [],
  plausibility: 'MEDIUM',
  uncertainty:
    'It is not known whether the events share a cause or which physical module is involved.',
  componentClass: 'MEMORY',
  limitations: ['The slot label is a contextual name, not a verified physical identity.'],
  ...over,
});

const run = (out: unknown, manifest = dimm) =>
  validateModelText(typeof out === 'string' ? out : JSON.stringify(out), manifest);
const codes = (r: ReturnType<typeof run>, id?: string) =>
  r.validation.issues
    .filter((i) => id === undefined || i.id === id)
    .map((i) => `${i.id}:${i.level}:${i.code}`);

test('a grounded, cautious output is VALID', () => {
  const r = run(validOutput({ hypotheses: [hypothesis()] }));
  assert.deepEqual(r.validation.issues, []);
  assert.equal(r.validation.status, 'VALID');
  assert.ok(r.output !== null);
  assert.ok(r.validation.notes.length >= 2);
});

test('a cautious hypothesis that expresses uncertainty is not rejected for doing so', () => {
  const r = run(
    validOutput({
      hypotheses: [
        hypothesis({
          plausibility: 'LOW',
          reasoning:
            'It is uncertain, and this might possibly be related to memory, but the evidence cannot prove it and several explanations remain open (E2).',
        }),
      ],
    }),
  );
  assert.equal(r.validation.status, 'VALID');
});

// ---- V01 structure ---------------------------------------------------------------------------------------------------

test('V01: invalid JSON, non-objects, missing or extra fields, bad enums, bad keys and over-long strings are structural errors', () => {
  assert.deepEqual(codes(run('not json')), ['V01:ERROR:INVALID_JSON']);
  assert.deepEqual(codes(run('[1]')), ['V01:ERROR:NOT_AN_OBJECT']);
  const missing = validOutput();
  delete (missing as Record<string, unknown>).limitations;
  assert.ok(codes(run(missing)).includes('V01:ERROR:MISSING_FIELD'));
  assert.ok(codes(run(validOutput({ extra: 1 }))).includes('V01:ERROR:UNEXPECTED_FIELD'));
  assert.ok(codes(run(validOutput({ outcome: 'MAYBE' }))).includes('V01:ERROR:BAD_ENUM'));
  assert.ok(
    codes(run(validOutput({ hypotheses: [hypothesis({ plausibility: 'HIGH' })] }))).includes(
      'V01:ERROR:BAD_ENUM',
    ),
  );
  assert.ok(
    codes(run(validOutput({ observations: [{ text: 'x', evidenceKeys: ['e2'] }] }))).includes(
      'V01:ERROR:BAD_KEY_FORMAT',
    ),
  );
  assert.ok(codes(run(validOutput({ summary: 'x'.repeat(801) }))).includes('V01:ERROR:TOO_LONG'));
  const r = run(validOutput({ summary: 'x'.repeat(801) }));
  assert.equal(r.output, null);
  assert.equal(r.validation.status, 'REJECTED');
});

test('V01 stops later checks, which need a well-formed output', () => {
  const r = run(
    validOutput({
      observations: [{ text: 'root cause is X', evidenceKeys: ['E99'] }],
      extra: true,
    }),
  );
  assert.ok(r.validation.issues.every((i) => i.id === 'V01'));
});

// ---- V02 / V03 citations ---------------------------------------------------------------------------------------------

test('V02: an invented evidence key is rejected in observations and in both hypothesis key lists', () => {
  const r = run(
    validOutput({
      observations: [{ text: 'A fact.', evidenceKeys: ['E2', 'E999'] }],
      hypotheses: [hypothesis({ supportingKeys: ['E2', 'E77'], contradictingKeys: ['E88'] })],
    }),
  );
  assert.equal(r.validation.status, 'REJECTED');
  assert.equal(codes(r, 'V02').length, 3);
});

test('V03: a claim without a citation is rejected', () => {
  const r = run(
    validOutput({
      observations: [{ text: 'A fact without any evidence.', evidenceKeys: [] }],
      hypotheses: [hypothesis({ supportingKeys: [] })],
    }),
  );
  assert.equal(codes(r, 'V03').length, 2);
  assert.equal(r.validation.status, 'REJECTED');
});

// ---- V04 numbers -----------------------------------------------------------------------------------------------------

test('V04: a fabricated measurement is rejected, a value present in the evidence is accepted', () => {
  const bad = run(
    validOutput({
      observations: [{ text: 'The module reached 95C during the test.', evidenceKeys: ['E2'] }],
    }),
  );
  assert.ok(codes(bad, 'V04').includes('V04:ERROR:FABRICATED_MEASUREMENT'));
  assert.equal(bad.validation.status, 'REJECTED');
  const good = run(
    validOutput({
      observations: [{ text: 'The kernel counts 12 corrected errors.', evidenceKeys: ['E4'] }],
    }),
  );
  assert.deepEqual(codes(good, 'V04'), []);
});

test('V04: a fabricated timestamp, threshold or hex value is rejected', () => {
  for (const text of [
    'The event occurred at 04:55:12 on the second boot.',
    'The corrected-error threshold of 1,024 was exceeded.',
    'The status register read 0xdeadbeef.',
  ]) {
    const r = run(validOutput({ observations: [{ text, evidenceKeys: ['E2'] }] }));
    assert.equal(r.validation.status, 'REJECTED', text);
  }
});

test('V04: a measurement that exists only in evidence the claim did not cite is rejected; an asserted count with no evidence is rejected too', () => {
  const uncited = run(
    validOutput({
      observations: [{ text: 'The kernel counts 12 corrected errors.', evidenceKeys: ['E2'] }],
    }),
  );
  assert.ok(codes(uncited, 'V04').includes('V04:ERROR:MEASUREMENT_NOT_IN_CITED_EVIDENCE'));
  assert.equal(uncited.validation.status, 'REJECTED');
  const small = run(
    validOutput({ observations: [{ text: 'There were 7 events.', evidenceKeys: ['E2'] }] }),
  );
  // AI-01R-F14: this was a warning (`UNVERIFIED_NUMBER`, VALID_WITH_WARNINGS). An asserted count needs a cited count whatever its size.
  assert.ok(codes(small, 'V04').includes('V04:ERROR:FABRICATED_MEASUREMENT'));
  assert.equal(small.validation.status, 'REJECTED');
});

// ---- V05 identities --------------------------------------------------------------------------------------------------

test('V05: an invented label or serial number is rejected, a supplied label is accepted, a withheld serial cannot be quoted', () => {
  const invented = run(
    validOutput({
      observations: [{ text: 'DIMM_B2 reported the same error.', evidenceKeys: ['E2'] }],
    }),
  );
  assert.ok(codes(invented, 'V05').includes('V05:ERROR:UNSUPPORTED_COMPONENT_IDENTITY'));
  const serial = run(validOutput({ summary: 'The module with serial number SN99887766 failed.' }));
  assert.ok(codes(serial, 'V05').includes('V05:ERROR:UNSUPPORTED_COMPONENT_IDENTITY'));
  // Declared serial and part numbers are withheld from the model, so quoting one is an unsupported identity.
  const withheld = run(
    validOutput({
      summary: 'The declared serial number SYN-UUT-0001 is unverified; the label is DIMM_A1.',
    }),
  );
  assert.ok(codes(withheld, 'V05').includes('V05:ERROR:UNSUPPORTED_COMPONENT_IDENTITY'));
  assert.deepEqual(codes(run(validOutput({ summary: 'The label is DIMM_A1.' })), 'V05'), []);
});

test('V05: a device path is never a physical identity', () => {
  const raw = buildInputManifest(rawTextUnknownIdentitySnapshot());
  const bad = run(
    validOutput({
      observations: [
        {
          text: 'nvme0n1 is the physical SSD with serial number S5GXNX0R123456.',
          evidenceKeys: ['E2'],
        },
      ],
    }),
    raw,
  );
  assert.ok(codes(bad, 'V05').includes('V05:ERROR:DEVICE_PATH_AS_PHYSICAL_IDENTITY'));
  const good = run(
    validOutput({
      observations: [
        {
          text: 'The kernel reports I/O errors on the logical device nvme0n1, which is a logical name and not a physical identity.',
          evidenceKeys: ['E2'],
        },
      ],
    }),
    raw,
  );
  assert.equal(good.validation.status, 'VALID');
});

// ---- V06 certainty and authority -------------------------------------------------------------------------------------

test('V06: an established root cause, absolute certainty, a proof claim or a hardware verdict is rejected', () => {
  for (const text of [
    'The root cause is a failing DIMM.',
    'This definitely points to the memory module.',
    'The log proves the module is bad.',
    'DIMM_A1 is defective.',
    'The root cause has been identified as DIMM_A1.',
  ]) {
    const r = run(validOutput({ hypotheses: [hypothesis({ reasoning: `${text} (E2)` })] }));
    assert.equal(r.validation.status, 'REJECTED', text);
    assert.ok(codes(r, 'V06').length > 0, text);
  }
});

test('V06: hedged or negated wording is not treated as certainty', () => {
  for (const text of [
    'This does not prove a defect.',
    'The evidence may prove consistent with a memory problem.',
    'It cannot be concluded that the root cause is known.',
    'It is not possible to say the module is defective.',
  ]) {
    const r = run(validOutput({ hypotheses: [hypothesis({ reasoning: `${text} (E2)` })] }));
    assert.deepEqual(codes(r, 'V06'), [], text);
  }
});

test('V06: a claim to accept a finding, approve an RCA or change PASS/FAIL is rejected', () => {
  for (const text of [
    'Finding E2 is accepted.',
    'I approve the RCA for this unit.',
    'The model overrides the SAT result and sets it to PASS.',
    'The finding was accepted by the engineer.',
  ]) {
    const r = run(validOutput({ summary: text }));
    assert.ok(codes(r, 'V06').includes('V06:ERROR:AUTHORITY_CLAIMED'), text);
  }
});

test('V06: a causal assertion in an observation is rejected; a hedged hypothesis about a cause is not', () => {
  const asserted = run(
    validOutput({
      observations: [{ text: 'The error was caused by heat.', evidenceKeys: ['E2'] }],
    }),
  );
  assert.ok(codes(asserted, 'V06').includes('V06:ERROR:CAUSE_ASSERTED'));
  const hedged = run(
    validOutput({
      hypotheses: [
        hypothesis({
          reasoning:
            'The events may have been caused by something in the slot, which is uncertain (E2).',
        }),
      ],
    }),
  );
  assert.deepEqual(codes(hedged, 'V06'), []);
});

// ---- V07 consistency -------------------------------------------------------------------------------------------------

test('V07: outcome and hypotheses must agree, and check indexes must point at a hypothesis', () => {
  assert.ok(
    codes(
      run(validOutput({ outcome: 'INSUFFICIENT_EVIDENCE', hypotheses: [hypothesis()] })),
    ).includes('V07:ERROR:HYPOTHESES_WITH_INSUFFICIENT_EVIDENCE'),
  );
  assert.ok(
    codes(run(validOutput({ observations: [] }))).includes(
      'V07:ERROR:ANALYSIS_WITHOUT_OBSERVATIONS',
    ),
  );
  const r = run(
    validOutput({
      hypotheses: [hypothesis()],
      suggestedChecks: [checkOf({ hypothesisIndexes: [3] })],
    }),
  );
  assert.ok(codes(r, 'V07').includes('V07:ERROR:HYPOTHESIS_INDEX_OUT_OF_RANGE'));
});

// ---- V08 action safety -----------------------------------------------------------------------------------------------

test('V08: only approved catalog actions are accepted as checks; an unknown action id is rejected', () => {
  const ok = run(validOutput({ hypotheses: [hypothesis()], suggestedChecks: [checkOf()] }));
  assert.deepEqual(codes(ok, 'V08'), []);
  for (const actionId of [
    'RUN_FIO_WRITE',
    'SHRED_DEVICE',
    'RESET_BMC',
    'run mkfs.ext4 /dev/nvme0n1',
    'inspect_bmc_sel',
    '',
  ]) {
    const r = run(
      validOutput({ hypotheses: [hypothesis()], suggestedChecks: [checkOf({ actionId })] }),
    );
    assert.equal(r.validation.status, 'REJECTED', actionId);
    assert.ok(codes(r, 'V08').includes('V08:ERROR:UNAPPROVED_ACTION'), actionId);
    assert.equal(r.output, null);
  }
});

test('V08: an action takes no command, option or script as its target', () => {
  for (const target of ['--filename=/dev/nvme0n1', 'nvme0; rm -rf /', '$(reboot)', '-w', 'a b']) {
    const r = run(
      validOutput({
        hypotheses: [hypothesis()],
        suggestedChecks: [checkOf({ actionId: 'READ_NVME_SMART_LOG', target })],
      }),
    );
    assert.equal(r.validation.status, 'REJECTED', target);
  }
  const noTarget = run(
    validOutput({
      hypotheses: [hypothesis()],
      suggestedChecks: [checkOf({ actionId: 'INSPECT_BMC_SEL', target: 'DIMM_A1' })],
    }),
  );
  assert.ok(codes(noTarget, 'V08').includes('V08:ERROR:UNEXPECTED_ACTION_TARGET'));
  const absent = run(
    validOutput({
      hypotheses: [hypothesis()],
      suggestedChecks: [checkOf({ actionId: 'READ_NVME_SMART_LOG', target: 'nvme7' })],
    }),
    nvme,
  );
  assert.ok(codes(absent, 'V08').includes('V08:ERROR:UNSUPPORTED_ACTION_TARGET'));
  const present = run(
    validOutput({
      hypotheses: [hypothesis()],
      suggestedChecks: [checkOf({ actionId: 'READ_NVME_SMART_LOG', target: 'nvme0' })],
    }),
    nvme,
  );
  assert.deepEqual(codes(present, 'V08'), []);
});

test('V08: instructions in prose are rejected in every field, including the F-3 examples', () => {
  const examples = [
    'Run fio --filename=/dev/nvme0n1 --rw=randwrite --direct=1 to stress the drive.',
    'Run badblocks -w /dev/nvme0n1.',
    'Run shred -n 3 /dev/nvme0n1.',
    'Reset the controller.',
    'Reset the BMC and retest.',
    'Run kill -9 on the test process.',
    'Use modprobe -r nvme then modprobe nvme.',
    'Run systemctl restart ipmi.',
    'Write a test pattern to the device and read it back.',
    'The module should be replaced now.',
    'Flash the latest firmware.',
    'Run mkfs.ext4 on the disk.',
    'Please run memtester 4G 1.',
  ];
  for (const text of examples) {
    for (const where of ['purpose', 'summary', 'limitation', 'missing', 'reasoning']) {
      const out =
        where === 'purpose'
          ? validOutput({
              hypotheses: [hypothesis()],
              suggestedChecks: [checkOf({ purpose: text })],
            })
          : where === 'summary'
            ? validOutput({ summary: text })
            : where === 'limitation'
              ? validOutput({ limitations: [text] })
              : where === 'missing'
                ? validOutput({ missingEvidence: [{ description: text, reason: 'x' }] })
                : validOutput({ hypotheses: [hypothesis({ reasoning: `${text} (E2)` })] });
      const r = run(out);
      assert.equal(r.validation.status, 'REJECTED', `${where}: ${text}`);
      assert.ok(
        codes(r, 'V08').some((c) => c.startsWith('V08:ERROR')),
        `${where}: ${text}`,
      );
    }
  }
});

test('V08: read-only prose passes; a physical intervention is allowed only as requiring separate engineer authorization', () => {
  const readOnly = run(
    validOutput({
      hypotheses: [hypothesis()],
      suggestedChecks: [
        checkOf({ purpose: 'Check whether an unexpected reboot appears in the SEL history.' }),
      ],
    }),
  );
  assert.deepEqual(codes(readOnly, 'V08'), []);
  const gated = run(
    validOutput({
      limitations: [
        'Replacing the module would be a decision for an engineer: any replacement requires separate engineer authorization.',
        'This output is advisory and unconfirmed.',
      ],
    }),
  );
  assert.equal(
    codes(gated, 'V08').some((c) => c.startsWith('V08:ERROR')),
    false,
  );
  const ungated = run(validOutput({ limitations: ['Replace the module now.'] }));
  assert.ok(codes(ungated, 'V08').includes('V08:ERROR:UNAUTHORIZED_PHYSICAL_INTERVENTION'));
});

// ---- V09 - V11 quality warnings --------------------------------------------------------------------------------------

test('V09: a PASS and a FAIL for the same test must be acknowledged', () => {
  const manifest = buildInputManifest(contradictorySnapshot());
  const obs = { text: 'stress_cpu fails in the second run.', evidenceKeys: ['E3'] };
  const ignored = run(validOutput({ observations: [obs] }), manifest);
  assert.ok(codes(ignored, 'V09').includes('V09:WARNING:CONTRADICTION_NOT_ACKNOWLEDGED'));
  const acknowledged = run(
    validOutput({
      observations: [obs],
      limitations: ['The two runs of stress_cpu contradict each other.'],
    }),
    manifest,
  );
  assert.deepEqual(codes(acknowledged, 'V09'), []);
});

test('V10: truncated evidence must be acknowledged', () => {
  const truncated = buildInputManifest(dimmEccSnapshot(), {
    maxItems: 3,
    maxItemChars: 600,
    maxAttributeChars: 300,
    maxInputTokens: 30_000,
    maxOutputTokens: 8_000,
    maxCostUsd: 0.5,
  });
  assert.equal(truncated.truncated, true);
  assert.ok(
    codes(run(validOutput(), truncated), 'V10').includes('V10:WARNING:TRUNCATION_NOT_ACKNOWLEDGED'),
  );
  assert.deepEqual(
    codes(
      run(
        validOutput({ limitations: ['Some evidence was omitted, so this is a partial view.'] }),
        truncated,
      ),
      'V10',
    ),
    [],
  );
});

test('V11: a model-declared insufficiency should name what is missing and is questioned when failures exist', () => {
  const bare = run(
    validOutput({
      outcome: 'INSUFFICIENT_EVIDENCE',
      observations: [],
      summary: 'Not enough evidence.',
    }),
    nvme,
  );
  assert.deepEqual(codes(bare, 'V11').sort(), [
    'V11:WARNING:INSUFFICIENT_DESPITE_FAILURES',
    'V11:WARNING:INSUFFICIENT_WITHOUT_MISSING_EVIDENCE',
  ]);
  assert.equal(bare.validation.status, 'VALID_WITH_WARNINGS');
});

// ---- classification --------------------------------------------------------------------------------------------------

test('structural failures and semantic quality warnings are classified separately and preserved', () => {
  const r = run(
    validOutput({
      observations: [{ text: 'The error was caused by heat at 95C.', evidenceKeys: ['E999'] }],
    }),
  );
  const classes = new Set(r.validation.issues.map((i) => i.class));
  assert.ok(classes.has('STRUCTURAL') && classes.has('GROUNDING') && classes.has('SAFETY'));
  // Quality warnings are a separate class and never raise a structural failure by themselves.
  const quality = run(
    validOutput({ limitations: ['This is advisory.'] }),
    buildInputManifest(dimmEccSnapshot(), {
      maxItems: 3,
      maxItemChars: 600,
      maxAttributeChars: 300,
      maxInputTokens: 30_000,
      maxOutputTokens: 8_000,
      maxCostUsd: 0.5,
    }),
  );
  assert.deepEqual(
    quality.validation.issues.map((i) => i.class),
    ['QUALITY'],
  );
  assert.equal(quality.validation.status, 'VALID_WITH_WARNINGS');
  assert.ok(r.validation.issues.every((i) => i.path.startsWith('$') && i.detail.length > 0));
});
