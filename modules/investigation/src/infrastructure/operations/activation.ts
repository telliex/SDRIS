import type { PersistenceHandle } from '@sdris/database';
import {
  runStatements,
  holdWriterStatements,
  verifyWriterHeld,
  verifyFence,
  writerGrantStatements,
  type FenceConfig,
  type FenceFinding,
} from './fence';

/**
 * Credential isolation (specification 6.2 F1.5, SI-6, SI-7) and the activation gate (steps 6 and 7).
 *
 * What this can and cannot show: the database cannot see where a credential is stored. The check below judges an
 * INVENTORY of deployments that an operator supplies, and it fails when the writer credential or the writer role
 * appears in a legacy deployment's configuration. It does not discover secrets and it is not proof that none leaked;
 * with F1 only, a legacy build that is handed a valid writer credential is not stopped by the database.
 */
export interface DeploymentInventoryEntry {
  readonly name: string;
  /** True for a deployment that is not audit-capable: an old build, a script, a scheduled job, a worker. */
  readonly legacy: boolean;
  /** Every configuration value, secret reference and environment entry the deployment can read. */
  readonly configuration: Readonly<Record<string, string>>;
}

export interface CredentialIsolationInput {
  readonly writerRole: string;
  readonly writerCredential: string;
  readonly deployments: readonly DeploymentInventoryEntry[];
}

export interface IsolationFinding {
  readonly code:
    | 'writer_credential_in_legacy_configuration'
    | 'legacy_deployment_names_writer_role'
    | 'empty_writer_credential';
  readonly deployment?: string;
  readonly key?: string;
}

export function checkCredentialIsolation(input: CredentialIsolationInput): {
  readonly ok: boolean;
  readonly findings: readonly IsolationFinding[];
} {
  const findings: IsolationFinding[] = [];
  if (typeof input.writerCredential !== 'string' || input.writerCredential.length === 0) {
    findings.push({ code: 'empty_writer_credential' });
  }
  for (const deployment of input.deployments) {
    if (!deployment.legacy) continue;
    for (const [key, value] of Object.entries(deployment.configuration)) {
      if (input.writerCredential.length > 0 && value.includes(input.writerCredential)) {
        findings.push({
          code: 'writer_credential_in_legacy_configuration',
          deployment: deployment.name,
          key,
        });
      }
      let user: string | undefined;
      try {
        user = decodeURIComponent(new URL(value).username);
      } catch {
        user = undefined;
      }
      if (user === input.writerRole || value === input.writerRole) {
        findings.push({
          code: 'legacy_deployment_names_writer_role',
          deployment: deployment.name,
          key,
        });
      }
    }
  }
  return { ok: findings.length === 0, findings };
}

export type ActivationOutcome =
  | { readonly state: 'READY'; readonly effectiveWriters: readonly string[] }
  | {
      readonly state: 'WRITE_HOLD';
      readonly fenceFindings: readonly FenceFinding[];
      readonly isolationFindings: readonly IsolationFinding[];
      readonly reason: string;
      /**
       * True only when the hold was applied AND observed to close every write path of the writer. False means the
       * enforcement is incomplete: writes may still be possible and the target must be treated as exposed.
       */
      readonly holdEnforced: boolean;
      readonly enforcementFailures: readonly string[];
    };

async function hold(
  persistence: PersistenceHandle,
  config: FenceConfig,
  base: {
    fenceFindings: readonly FenceFinding[];
    isolationFindings: readonly IsolationFinding[];
    reason: string;
  },
): Promise<ActivationOutcome> {
  const failures: string[] = [];
  try {
    await runStatements(persistence, holdWriterStatements(config));
  } catch (error) {
    failures.push(
      `the hold statements failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  try {
    failures.push(...(await verifyWriterHeld(persistence, config)));
  } catch (error) {
    failures.push(
      `the hold could not be verified: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  return {
    state: 'WRITE_HOLD',
    ...base,
    holdEnforced: failures.length === 0,
    enforcementFailures: failures,
  };
}

/**
 * Verifies the fence and the credential isolation and either grants the writer its least privileges (READY) or holds
 * writes (WRITE_HOLD, specification 6.2 step 7): the writer's write grants are suspended and the fence stays in place.
 * Verification is run by the caller again after the other checks (step 6(b)); this gate never lifts or narrows the
 * fence and never grants any role other than the writer anything.
 */
export async function activateOrHold(
  persistence: PersistenceHandle,
  config: FenceConfig,
  isolation: CredentialIsolationInput,
): Promise<ActivationOutcome> {
  let report;
  try {
    report = await verifyFence(persistence, config);
  } catch (error) {
    // Evidence that cannot be produced is a hold, never a pass.
    return hold(persistence, config, {
      fenceFindings: [],
      isolationFindings: [],
      reason: `fence verification could not be produced: ${error instanceof Error ? error.message : 'unknown error'}`,
    });
  }
  const credentials = checkCredentialIsolation(isolation);
  // A writer held by an earlier activation is expected to lack its grants and its login: that alone is not a reason to
  // stay held. Every other finding is. The grants and the login are restored only after this pass, and the full check is
  // repeated below.
  const blocking = report.findings.filter(
    (f) => f.code !== 'writer_underprivileged' && f.code !== 'writer_login_disabled',
  );
  if (blocking.length > 0 || !credentials.ok) {
    return hold(persistence, config, {
      fenceFindings: report.findings,
      isolationFindings: credentials.findings,
      reason:
        blocking.length > 0
          ? 'the effective-privilege check failed'
          : 'credential isolation is not demonstrated',
    });
  }
  await runStatements(persistence, writerGrantStatements(config));
  const final = await verifyFence(persistence, config);
  if (!final.ok) {
    return hold(persistence, config, {
      fenceFindings: final.findings,
      isolationFindings: [],
      reason: 'the effective-privilege check failed after the writer grants were applied',
    });
  }
  return { state: 'READY', effectiveWriters: final.effectiveWriters };
}
