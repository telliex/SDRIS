import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { releaseRestoredTarget, type RestoreReleaseSteps } from './restore-isolation';

/**
 * Callback-level checks of the release procedure (S0-06 6.3.1), including the failure of the re-isolation itself. The
 * real server behaviour is in restore-isolation.integration.test.ts. Here every effect is a callback, so these prove
 * the result contract and the order of calls only.
 */
const okFence = { ok: true, findings: [], effectiveWriters: [], legacySessions: 0 } as const;
const steps = (
  over: Partial<RestoreReleaseSteps> & { log?: string[] } = {},
): RestoreReleaseSteps => {
  const log = over.log ?? [];
  return {
    isolationInForce: async () => true,
    reestablishFence: async () => undefined,
    verifyFence: async () => okFence,
    checkCredentialIsolation: () => ({ ok: true, findings: [] }),
    releaseToWriter: async () => {
      log.push('release');
    },
    isolate: async () => {
      log.push('isolate');
    },
    verifyLegacyStillRefused: async () => true,
    ...over,
  };
};

describe('releaseRestoredTarget result contract', () => {
  it('a clean release is RELEASED', async () => {
    assert.deepEqual(await releaseRestoredTarget(steps()), { state: 'RELEASED' });
  });

  it('the reported sequence: release succeeds, the legacy refusal check fails, re-isolation throws: NOT verified isolation', async () => {
    let isolated = false; // the target really is exposed after release
    const outcome = await releaseRestoredTarget(
      steps({
        releaseToWriter: async () => {
          isolated = false;
        },
        verifyLegacyStillRefused: async () => false,
        isolate: async () => {
          throw new Error('rules file is read-only');
        },
        isolationInForce: async () => isolated,
      }),
    );
    assert.equal(outcome.state, 'WRITE_HOLD');
    if (outcome.state !== 'WRITE_HOLD') return;
    assert.equal(outcome.isolationVerified, false);
    assert.ok(
      outcome.enforcementFailures.some((f) =>
        /re-isolation failed: rules file is read-only/.test(f),
      ),
    );
    assert.ok(outcome.enforcementFailures.some((f) => /not observed to be isolated/.test(f)));
    assert.match(outcome.escalation, /INCOMPLETE/);
  });

  it('successful re-isolation after a release failure is verified before it is reported', async () => {
    let isolated = true;
    const order: string[] = [];
    const outcome = await releaseRestoredTarget(
      steps({
        releaseToWriter: async () => {
          isolated = false;
          order.push('release');
        },
        verifyLegacyStillRefused: async () => false,
        isolate: async () => {
          isolated = true;
          order.push('isolate');
        },
        isolationInForce: async () => {
          order.push(`probe:${isolated}`);
          return isolated;
        },
      }),
    );
    assert.equal(outcome.state === 'WRITE_HOLD' && outcome.isolationVerified, true);
    assert.deepEqual(
      order.slice(-3),
      ['release', 'isolate', 'probe:true'],
      'the probe follows the isolation',
    );
    assert.ok(outcome.state === 'WRITE_HOLD' && outcome.enforcementFailures.length === 0);
  });

  it('a probe that throws or says not isolated after re-isolation is never reported as verified', async () => {
    for (const probe of [
      async () => {
        throw new Error('probe unreachable');
      },
      async () => false,
    ]) {
      let calls = 0;
      const outcome = await releaseRestoredTarget(
        steps({
          verifyLegacyStillRefused: async () => false,
          isolationInForce: async () => {
            calls += 1;
            return calls === 1 ? true : probe();
          },
        }),
      );
      assert.equal(outcome.state === 'WRITE_HOLD' && outcome.isolationVerified, false);
    }
  });

  it('a failure before release (the fence check fails) also reports the verified state of the isolation', async () => {
    const outcome = await releaseRestoredTarget(
      steps({
        verifyFence: async () => ({
          ...okFence,
          ok: false,
          findings: [{ code: 'effective_write_path' }],
        }),
      }),
    );
    assert.equal(outcome.state === 'WRITE_HOLD' && outcome.isolationVerified, true);
  });
});
