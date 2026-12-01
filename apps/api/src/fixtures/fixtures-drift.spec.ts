import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InvestigationErrorCode } from '@sdris/contracts';
import type { InvestigationAuditAction, InvestigationService } from '@sdris/investigation';
import {
  buildScenarios,
  type AuditActionCategory,
  type Operation,
  type PrincipalKey,
  type Scenario,
} from '@sdris/testing';
import { PERMISSIONS, type Permission } from '../composition/identity/permissions';
import { syntheticPrincipalsFixture } from '../composition/identity/synthetic-principals.fixtures';

/**
 * S0-08 drift and permission-consistency tests. The fixtures mirror a few literals of other packages (audit
 * categories, principal keys, error codes, operation names); these tests fail when a mirror and its source diverge.
 * They compare declared data with declared data and execute no scenario.
 */

// ---- type-level drift: the compiler fails this file when a mirrored set and its source differ ------------------

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertTypes = <T extends true>(): T | undefined => undefined;
assertTypes<Equal<`investigation.${AuditActionCategory}`, InvestigationAuditAction>>();
assertTypes<Equal<Operation, keyof InvestigationService>>();

/** Forces an entry for every code of the published set: adding or removing a code is a compile error here. */
const ERROR_CODE_TABLE: Readonly<Record<InvestigationErrorCode, true>> = {
  'investigation.unauthenticated': true,
  'investigation.invalid_request_context': true,
  'investigation.permission_denied': true,
  'investigation.invalid_link_role': true,
  'investigation.invalid_test_stage': true,
  'investigation.invalid_expected_version': true,
  'investigation.uut_mismatch': true,
  'investigation.case_not_found': true,
  'investigation.uut_not_found': true,
  'investigation.attempt_not_found': true,
  'investigation.case_already_exists': true,
  'investigation.uut_already_exists': true,
  'investigation.attempt_already_exists': true,
  'investigation.concurrency_conflict': true,
  'investigation.version_exhausted': true,
};
const AUDIT_ACTION_TABLE: Readonly<Record<InvestigationAuditAction, AuditActionCategory>> = {
  'investigation.uut_registered': 'uut_registered',
  'investigation.test_attempt_registered': 'test_attempt_registered',
  'investigation.case_opened': 'case_opened',
  'investigation.attempt_linked': 'attempt_linked',
};
const PRINCIPAL_TABLE: Readonly<Record<PrincipalKey, true>> = {
  'fixture-engineer': true,
  'fixture-reader': true,
  'fixture-automation': true,
};
const OPERATION_TABLE: Readonly<Record<Operation, Permission>> = {
  registerUut: 'investigation.uut.register',
  getUut: 'investigation.read',
  registerTestAttempt: 'investigation.attempt.register',
  getTestAttempt: 'investigation.read',
  openCase: 'investigation.case.open',
  getCase: 'investigation.read',
  linkAttempt: 'investigation.case.link_attempt',
};

// ---- runtime checks over declared data --------------------------------------------------------------------------

interface PrincipalView {
  readonly key: string;
  readonly permissions: readonly string[];
}

/** Outcome versus principal and permission (S0-06 guard order: authentication, correlation, permission). */
function checkPermissionConsistency(
  scenarios: readonly Scenario[],
  principals: readonly PrincipalView[],
): string[] {
  const errors: string[] = [];
  for (const s of scenarios) {
    const code = s.outcome.kind === 'error' ? s.outcome.code : undefined;
    const needed = OPERATION_TABLE[s.operation];
    if (s.principal === 'none') {
      if (code !== 'investigation.unauthenticated')
        errors.push(`${s.id}: no handle must be unauthenticated`);
      continue;
    }
    const principal = principals.find((p) => p.key === s.principal);
    if (!principal) {
      errors.push(`${s.id}: principal ${s.principal} is not a fixture principal`);
      continue;
    }
    if (code === 'investigation.unauthenticated')
      errors.push(`${s.id}: a presented principal is authenticated`);
    if (s.correlation === 'invalid') {
      if (code !== 'investigation.invalid_request_context')
        errors.push(`${s.id}: invalid correlation must be rejected first`);
      continue;
    }
    const allowed = principal.permissions.includes(needed);
    if (!allowed && code !== 'investigation.permission_denied')
      errors.push(
        `${s.id}: ${s.principal} lacks ${needed} but the outcome is not permission_denied`,
      );
    if (allowed && code === 'investigation.permission_denied')
      errors.push(`${s.id}: ${s.principal} holds ${needed} but the outcome is permission_denied`);
    if (allowed && code === 'investigation.invalid_request_context')
      errors.push(`${s.id}: valid correlation with an invalid-context outcome`);
  }
  return errors;
}

function checkMirrors(
  scenarios: readonly Scenario[],
  mirrors: {
    auditCategories: readonly string[];
    principalKeys: readonly string[];
    errorCodes: readonly string[];
  },
): string[] {
  const errors: string[] = [];
  for (const s of scenarios) {
    for (const category of s.audit)
      if (!mirrors.auditCategories.includes(category))
        errors.push(`${s.id}: audit category ${category} is not public`);
    if (s.principal !== 'none' && !mirrors.principalKeys.includes(s.principal))
      errors.push(`${s.id}: principal key ${s.principal} is not an identity fixture key`);
    if (s.outcome.kind === 'error' && !mirrors.errorCodes.includes(s.outcome.code))
      errors.push(`${s.id}: error code ${s.outcome.code} is not published`);
  }
  return errors;
}

const mirrorsFromSources = (): Parameters<typeof checkMirrors>[1] => ({
  auditCategories: Object.values(AUDIT_ACTION_TABLE),
  principalKeys: syntheticPrincipalsFixture.map((p) => p.key),
  errorCodes: Object.keys(ERROR_CODE_TABLE),
});

describe('S0-08 drift checks', () => {
  const scenarios = buildScenarios();

  it('every audit category is a public audit action and every action has a category', () => {
    assert.deepEqual(
      Object.entries(AUDIT_ACTION_TABLE).filter(
        ([action, category]) => action !== `investigation.${category}`,
      ),
      [],
    );
    assert.deepEqual(
      new Set(scenarios.flatMap((s) => s.audit)),
      new Set(Object.values(AUDIT_ACTION_TABLE)),
    );
  });

  it('principal keys equal the identity fixture keys, and the fixtures hold no capability', () => {
    assert.deepEqual(
      syntheticPrincipalsFixture.map((p) => p.key).sort(),
      Object.keys(PRINCIPAL_TABLE).sort(),
    );
    assert.deepEqual(
      new Set(scenarios.map((s) => s.principal)),
      new Set([...Object.keys(PRINCIPAL_TABLE), 'none']),
    );
    assert.ok(
      syntheticPrincipalsFixture.every((p) =>
        p.permissions.every((x) => (PERMISSIONS as readonly string[]).includes(x)),
      ),
    );
  });

  it('outcome codes are exactly the published set, and the catalogue exercises all 15', () => {
    assert.equal(Object.keys(ERROR_CODE_TABLE).length, 15);
    const used = new Set(
      scenarios.flatMap((s) => (s.outcome.kind === 'error' ? [s.outcome.code] : [])),
    );
    assert.deepEqual([...used].sort(), Object.keys(ERROR_CODE_TABLE).sort());
  });

  it('operations are the seven service operations and each needs one named permission', () => {
    assert.equal(Object.keys(OPERATION_TABLE).length, 7);
    assert.deepEqual(
      new Set(scenarios.map((s) => s.operation)),
      new Set(Object.keys(OPERATION_TABLE)),
    );
    assert.ok(
      Object.values(OPERATION_TABLE).every((p) => (PERMISSIONS as readonly string[]).includes(p)),
    );
  });

  it('every scenario agrees with its mirrors', () => {
    assert.deepEqual(checkMirrors(scenarios, mirrorsFromSources()), []);
  });

  it('every outcome agrees with the permissions of its principal', () => {
    assert.deepEqual(checkPermissionConsistency(scenarios, syntheticPrincipalsFixture), []);
  });
});

describe('S0-08 drift mutation checks (each must be detected)', () => {
  const detected = (errors: string[], pattern: RegExp): void =>
    assert.ok(
      errors.some((e) => pattern.test(e)),
      `expected ${pattern}; got ${JSON.stringify(errors)}`,
    );
  const changed = (id: string, change: (s: Record<string, unknown>) => void): Scenario[] => {
    const list = structuredClone(buildScenarios()) as unknown as Array<Record<string, unknown>>;
    change(list.find((s) => s['id'] === id)!);
    return list as unknown as Scenario[];
  };

  it('drifts an audit category', () => {
    detected(
      checkMirrors(
        changed('RU-01', (s) => (s['audit'] = ['uut_created'])),
        mirrorsFromSources(),
      ),
      /RU-01: audit category uut_created is not public/,
    );
    const renamed = { ...mirrorsFromSources(), auditCategories: ['uut_registered'] };
    detected(checkMirrors(buildScenarios(), renamed), /audit category .* is not public/);
  });
  it('drifts a principal key, in the scenario or in the identity fixture', () => {
    detected(
      checkMirrors(
        changed('RU-01', (s) => (s['principal'] = 'fixture-admin')),
        mirrorsFromSources(),
      ),
      /principal key fixture-admin/,
    );
    const drifted = {
      ...mirrorsFromSources(),
      principalKeys: ['fixture-engineer', 'fixture-reader'],
    };
    detected(checkMirrors(buildScenarios(), drifted), /principal key fixture-automation/);
  });
  it('mismatches an outcome code', () => {
    detected(
      checkMirrors(
        changed(
          'RU-04',
          (s) => (s['outcome'] = { kind: 'error', code: 'investigation.forbidden' }),
        ),
        mirrorsFromSources(),
      ),
      /error code investigation.forbidden is not published/,
    );
    const shrunk = { ...mirrorsFromSources(), errorCodes: Object.keys(ERROR_CODE_TABLE).slice(1) };
    detected(
      checkMirrors(buildScenarios(), shrunk),
      /error code investigation.unauthenticated is not published/,
    );
  });
  it('breaks permission consistency in every direction', () => {
    const views = syntheticPrincipalsFixture;
    detected(
      checkPermissionConsistency(
        changed('RU-04', (s) => (s['outcome'] = { kind: 'success' })),
        views,
      ),
      /RU-04: fixture-reader lacks investigation.uut.register/,
    );
    detected(
      checkPermissionConsistency(
        changed(
          'RU-01',
          (s) => (s['outcome'] = { kind: 'error', code: 'investigation.permission_denied' }),
        ),
        views,
      ),
      /RU-01: fixture-engineer holds investigation.uut.register/,
    );
    detected(
      checkPermissionConsistency(
        changed('OC-03', (s) => (s['principal'] = 'fixture-engineer')),
        views,
      ),
      /OC-03: fixture-engineer holds investigation.case.open but the outcome is permission_denied/,
    );
    detected(
      checkPermissionConsistency(
        changed('RU-05', (s) => (s['principal'] = 'fixture-engineer')),
        views,
      ),
      /RU-05: no handle must be unauthenticated|RU-05/,
    );
    detected(
      checkPermissionConsistency(
        changed('RU-06', (s) => (s['correlation'] = 'valid')),
        views,
      ),
      /RU-06/,
    );
    const widened = views.map((p) =>
      p.key === 'fixture-reader'
        ? { ...p, permissions: [...p.permissions, 'investigation.uut.register'] }
        : p,
    );
    detected(checkPermissionConsistency(buildScenarios(), widened), /RU-04: fixture-reader holds/);
    const narrowed = views.map((p) =>
      p.key === 'fixture-engineer' ? { ...p, permissions: ['investigation.read'] } : p,
    );
    detected(
      checkPermissionConsistency(buildScenarios(), narrowed),
      /RU-01: fixture-engineer lacks/,
    );
  });
});
