import { assertRoleName, type FenceReport } from './fence';
import type { IsolationFinding } from './activation';

/**
 * Restore and PITR isolation (S0-06 specification 6.3.1, SI-10), the mechanism selected in WP-05 under decision D6.
 *
 * SELECTED MECHANISM: a dedicated restore server whose client-authentication rules (`pg_hba.conf`) are supplied from
 * OUTSIDE the restored data directory, and which admits only the named recovery administrator.
 *
 * Why this and not another: a restore brings back an older catalogue, with its legacy login roles, passwords, grants
 * and NOLOGIN settings, so nothing stored in the restored database can protect the restoration window. The access
 * rules of a server are read from a file the restore does not overwrite (it is passed with `-c hba_file=`), they are
 * evaluated before any role attribute or password, and a rejection by them is distinguishable from a restored role
 * setting. The restore host or port is also not the address applications use, so pooled and long-lived application
 * sessions never reach it. A database-level `ALLOW_CONNECTIONS` flag or a connection limit were rejected: they live
 * in the restored cluster's own catalogue, and a superuser role restored with the backup bypasses a connection limit.
 *
 * Limits (disclosed, not hidden): the rules are enforced by PostgreSQL, but the placement of the restore server on a
 * host or port that applications cannot reach, and any firewall in front of it, are operational and are described in
 * the runbook; they are not tested here. A restored superuser role is still a documented bypass role (OBL-AUD-1).
 */

/** Admits the recovery administrator only; every other connection is rejected before login. */
export function isolationRules(recoveryAdmin: string): string {
  const admin = assertRoleName(recoveryAdmin);
  return [
    '# Isolation: only the named recovery administrator may connect (specification 6.3.1).',
    '# Unix sockets are NOT trusted: another process on the restore host can reach the socket directory, so the',
    '# administrator needs a password there too and every other local connection is rejected.',
    `local   all   ${admin}                 scram-sha-256`,
    'local   all   all                      reject',
    `host    all   ${admin}   0.0.0.0/0     scram-sha-256`,
    `host    all   ${admin}   ::/0          scram-sha-256`,
    'host    all   all        0.0.0.0/0     reject',
    'host    all   all        ::/0          reject',
    '',
  ].join('\n');
}

/**
 * Release (6.3.1 step 5): the recovery administrator and the audited writer role only. Legacy roles are NOT listed,
 * so they stay rejected at this layer in addition to F1. `extraRoles` exists for the tests that need to show F1 holds
 * on its own and is never used by the procedure.
 */
export function releaseRules(input: {
  readonly recoveryAdmin: string;
  readonly writerRole: string;
  readonly extraRoles?: readonly string[];
}): string {
  const roles = [input.recoveryAdmin, input.writerRole, ...(input.extraRoles ?? [])].map(
    assertRoleName,
  );
  return [
    '# Release: the recovery administrator and the audited writer only (specification 6.3.1 step 5).',
    '# No unrestricted local path comes back: the socket admits the administrator with a password and nothing else.',
    `local   all   ${assertRoleName(input.recoveryAdmin)}                 scram-sha-256`,
    'local   all   all                      reject',
    ...roles.flatMap((role) => [
      `host    all   ${role}   0.0.0.0/0     scram-sha-256`,
      `host    all   ${role}   ::/0          scram-sha-256`,
    ]),
    'host    all   all        0.0.0.0/0     reject',
    'host    all   all        ::/0          reject',
    '',
  ].join('\n');
}

/** True when the error is a rejection by the server's access rules, not by a role setting or a wrong password. */
export function isRejectedByAccessRules(error: unknown): boolean {
  const message = (error as { message?: unknown } | undefined)?.message;
  return typeof message === 'string' && /pg_hba\.conf rejects connection/.test(message);
}

export interface RestoreReleaseSteps {
  /** Observed, not assumed: a probe connection by a non-administrator is rejected by the access rules right now. */
  isolationInForce(): Promise<boolean>;
  /** Re-applies F1 inside the isolation (6.2 steps 2 and 4). */
  reestablishFence(): Promise<void>;
  verifyFence(): Promise<FenceReport>;
  checkCredentialIsolation(): {
    readonly ok: boolean;
    readonly findings: readonly IsolationFinding[];
  };
  /** Lifts the isolation for the audited writer only. */
  releaseToWriter(): Promise<void>;
  /** Puts the isolation back (WRITE HOLD for a restored target). */
  isolate(): Promise<void>;
  /** The negative checks of 6.2 step 6(b), repeated after release. */
  verifyLegacyStillRefused(): Promise<boolean>;
}

/**
 * `WRITE_HOLD` means the hold was REQUESTED. `isolationVerified` says whether the target was then OBSERVED isolated
 * (`isolationInForce()` after `isolate()`); when it is false the enforcement is incomplete, the restored target may be
 * reachable by legacy connections, and the Engineering Owner must be told. A failed re-isolation is never suppressed.
 */
export type RestoreReleaseOutcome =
  | { readonly state: 'RELEASED' }
  | {
      readonly state: 'WRITE_HOLD';
      readonly reason: string;
      readonly isolationVerified: boolean;
      readonly enforcementFailures: readonly string[];
      readonly escalation: string;
    };

export async function releaseRestoredTarget(
  steps: RestoreReleaseSteps,
): Promise<RestoreReleaseOutcome> {
  const hold = async (reason: string): Promise<RestoreReleaseOutcome> => {
    const failures: string[] = [];
    try {
      await steps.isolate();
    } catch (error) {
      failures.push(
        `re-isolation failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    let verified = false;
    try {
      verified = await steps.isolationInForce();
    } catch (error) {
      failures.push(
        `isolation could not be verified: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    if (!verified) failures.push('the restored target is not observed to be isolated');
    return {
      state: 'WRITE_HOLD',
      reason,
      isolationVerified: verified,
      enforcementFailures: failures,
      escalation: verified
        ? 'The target is isolated and verified. Repair the cause and repeat the release procedure.'
        : 'ENFORCEMENT IS INCOMPLETE: the restored target may be reachable. Do not release or activate it; escalate to the Engineering Owner and isolate it by hand.',
    };
  };
  try {
    // Step 1 and the variant of 6.5 item 21(f): isolation must already be in force before anything else happens.
    if (!(await steps.isolationInForce()))
      return await hold('isolation was not in force before F1 verification');
    await steps.reestablishFence();
    const fence = await steps.verifyFence();
    if (!fence.ok) return await hold('the effective-privilege check failed on the restored target');
    const credentials = steps.checkCredentialIsolation();
    if (!credentials.ok) return await hold('credential isolation is not demonstrated');
    if (!(await steps.isolationInForce()))
      return await hold('isolation was withdrawn during verification');
    await steps.releaseToWriter();
    if (!(await steps.verifyLegacyStillRefused()))
      return await hold('a legacy connection succeeded after release');
    return { state: 'RELEASED' };
  } catch (error) {
    return hold(
      `the procedure failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
}
