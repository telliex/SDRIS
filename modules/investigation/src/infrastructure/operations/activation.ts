import type { PersistenceHandle } from '@sdris/database';
import {
  holdWriterStatements,
  runStatement,
  verifyFence,
  verifyWriterHeld,
  writerGrantStatements,
  type FenceConfig,
  type FenceFinding,
  type FenceReport,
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

/**
 * What an unsuccessful activation reports. The four things that are easy to conflate are separate fields:
 *
 * - the hold was REQUESTED (`state: 'WRITE_HOLD'`; this says nothing about the database);
 * - the configured writer is VERIFIED suspended (`writerSuspended`): it cannot log in, has no membership, no write
 *   privilege and no session, each observed in the catalogue after the hold;
 * - the TARGET is verified write-isolated (`targetWriteIsolated`): the writer is suspended AND the fence check, run after
 *   the hold, finds no other effective write path;
 * - the enforcement is INCOMPLETE (`enforcement: 'incomplete'`): something could not be applied or observed.
 *
 * `enforcement` is `target_isolated` only when `targetWriteIsolated`; `writer_suspended_only` when the writer is held but
 * another effective write path (`openWritePaths`) remains; `incomplete` otherwise. Anything but `target_isolated` means
 * the database must not be treated as safe, the target must not be released or activated, and the Engineering Owner is
 * to be told (`escalation`).
 */
export type ActivationOutcome =
  | { readonly state: 'READY'; readonly effectiveWriters: readonly string[] }
  | {
      readonly state: 'WRITE_HOLD';
      readonly reason: string;
      readonly fenceFindings: readonly FenceFinding[];
      readonly isolationFindings: readonly IsolationFinding[];
      readonly writerSuspended: boolean;
      readonly targetWriteIsolated: boolean;
      readonly openWritePaths: readonly FenceFinding[];
      readonly enforcement: 'target_isolated' | 'writer_suspended_only' | 'incomplete';
      readonly enforcementFailures: readonly string[];
      readonly escalation: string;
    };

/** Test seams for failure injection. Production callers pass nothing. */
export interface ActivationDependencies {
  readonly runStatement?: (statement: string) => Promise<void>;
  readonly verifyFence?: () => Promise<FenceReport>;
}

const WRITER_ONLY_CODES = new Set(['writer_underprivileged', 'writer_login_disabled']);
const message = (error: unknown) => (error instanceof Error ? error.message : 'unknown error');

/**
 * Applies the hold and reports only what it then OBSERVES. Never throws: every statement is attempted even when an
 * earlier one failed, and every failure, including a failed verification, is reported instead of swallowed.
 */
async function hold(
  persistence: PersistenceHandle,
  config: FenceConfig,
  deps: ActivationDependencies,
  base: {
    reason: string;
    fenceFindings: readonly FenceFinding[];
    isolationFindings: readonly IsolationFinding[];
  },
): Promise<ActivationOutcome> {
  const run = deps.runStatement ?? ((statement: string) => runStatement(persistence, statement));
  const failures: string[] = [];
  for (const statement of holdWriterStatements(config)) {
    try {
      await run(statement);
    } catch (error) {
      failures.push(`a hold statement failed (${statement.slice(0, 60)}): ${message(error)}`);
    }
  }
  let writerPaths: string[] = [];
  try {
    writerPaths = await verifyWriterHeld(persistence, config);
  } catch (error) {
    writerPaths = [`the writer hold could not be verified: ${message(error)}`];
  }
  failures.push(...writerPaths);
  const writerSuspended = writerPaths.length === 0;

  let openWritePaths: FenceFinding[] = [];
  let targetVerified = false;
  try {
    const report = await (deps.verifyFence ?? (() => verifyFence(persistence, config)))();
    openWritePaths = report.findings.filter(
      (f) => f.role !== config.writerRole && !WRITER_ONLY_CODES.has(f.code),
    );
    targetVerified = true;
  } catch (error) {
    failures.push(`target-wide write isolation could not be verified: ${message(error)}`);
  }
  if (openWritePaths.length > 0) {
    failures.push(
      `${openWritePaths.length} effective write path(s) other than the writer remain open`,
    );
  }
  const targetWriteIsolated = writerSuspended && targetVerified && openWritePaths.length === 0;
  // `writer_suspended_only` is a verified statement that another path is open; if the target-wide check did not complete
  // nothing is known about other paths, so the enforcement is incomplete.
  const enforcement = targetWriteIsolated
    ? 'target_isolated'
    : writerSuspended && targetVerified
      ? 'writer_suspended_only'
      : 'incomplete';
  return {
    state: 'WRITE_HOLD',
    ...base,
    writerSuspended,
    targetWriteIsolated,
    openWritePaths,
    enforcement,
    enforcementFailures: failures,
    escalation:
      enforcement === 'target_isolated'
        ? 'Writes are held and verified closed. Repair the findings and repeat the activation checks; no release without them.'
        : 'ENFORCEMENT IS INCOMPLETE: the target must not be treated as safe, released or activated. Escalate to the Engineering Owner and close the listed paths by hand.',
  };
}

/**
 * Verifies the fence and the credential isolation and either grants the writer its least privileges (READY) or holds
 * writes (WRITE_HOLD, specification 6.2 step 7). Anything that goes wrong once activation has begun, including an
 * exception while granting, after the login was enabled or during the final verification, takes the hold path, and the
 * result reports what the hold actually achieved. The login is enabled last so that a failure while granting leaves a
 * writer that cannot connect. The gate never lifts or narrows the fence and never grants any other role anything.
 */
export async function activateOrHold(
  persistence: PersistenceHandle,
  config: FenceConfig,
  isolation: CredentialIsolationInput,
  deps: ActivationDependencies = {},
): Promise<ActivationOutcome> {
  const run = deps.runStatement ?? ((statement: string) => runStatement(persistence, statement));
  const verify = deps.verifyFence ?? (() => verifyFence(persistence, config));
  try {
    const report = await verify();
    const credentials = checkCredentialIsolation(isolation);
    // A writer held by an earlier activation lacks its grants and its login: that alone is not a reason to stay held.
    const blocking = report.findings.filter((f) => !WRITER_ONLY_CODES.has(f.code));
    if (blocking.length > 0 || !credentials.ok) {
      return await hold(persistence, config, deps, {
        reason:
          blocking.length > 0
            ? 'the effective-privilege check failed'
            : 'credential isolation is not demonstrated',
        fenceFindings: report.findings,
        isolationFindings: credentials.findings,
      });
    }
    for (const statement of writerGrantStatements(config)) await run(statement);
    const final = await verify();
    if (!final.ok) {
      return await hold(persistence, config, deps, {
        reason: 'the effective-privilege check failed after the writer grants were applied',
        fenceFindings: final.findings,
        isolationFindings: [],
      });
    }
    return { state: 'READY', effectiveWriters: final.effectiveWriters };
  } catch (error) {
    // Evidence or a grant that failed is a hold, never a pass, and never an exception that leaves the writer half enabled.
    return hold(persistence, config, deps, {
      reason: `activation failed: ${message(error)}`,
      fenceFindings: [],
      isolationFindings: [],
    });
  }
}
