import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { newEntityId, timestampFromDate } from '@sdris/shared-kernel';
import type { InvestigationAuditEntry } from './audit-entry';
import {
  assertValidInvestigationAuditEntry,
  InvalidAuditEntryError,
} from './audit-entry-validation';

const at = (() => {
  const result = timestampFromDate(new Date(Date.UTC(2026, 10, 28, 9, 0, 0, 0)));
  if (!result.ok) throw new Error('bad time');
  return result.value;
})();
const actor = { entityType: 'Actor', id: newEntityId<'Actor'>() } as const;
const base = {
  auditId: newEntityId<'AuditRecord'>(),
  occurredAt: at,
  correlationId: '0190f0f0-0000-4000-8000-000000000001' as never,
  actor,
  actorKind: 'HUMAN',
  source: 'test',
  schemaVersion: 1,
} as const;
const caseId = newEntityId<'InvestigationCase'>();

const valid = {
  uut: {
    ...base,
    action: 'investigation.uut_registered',
    subject: { entityType: 'UUT', id: newEntityId<'UUT'>() },
    caseId: null,
    details: null,
  },
  attempt: {
    ...base,
    action: 'investigation.test_attempt_registered',
    subject: { entityType: 'TestAttempt', id: newEntityId<'TestAttempt'>() },
    caseId: null,
    details: { uutId: newEntityId<'UUT'>(), stage: 'IST' },
  },
  opened: {
    ...base,
    action: 'investigation.case_opened',
    subject: { entityType: 'InvestigationCase', id: caseId },
    caseId,
    details: { uutId: newEntityId<'UUT'>() },
  },
  linked: {
    ...base,
    action: 'investigation.attempt_linked',
    subject: { entityType: 'InvestigationCase', id: caseId },
    caseId,
    details: {
      attemptId: newEntityId<'TestAttempt'>(),
      role: 'RETEST',
      versionBefore: 1,
      versionAfter: 2,
    },
  },
} as const;
const clone = (entry: unknown): Record<string, unknown> =>
  JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
const rejects = (entry: unknown, rule?: RegExp) =>
  assert.throws(
    () => assertValidInvestigationAuditEntry(entry),
    (error) =>
      error instanceof InvalidAuditEntryError && (rule === undefined || rule.test(error.rule)),
  );

describe('assertValidInvestigationAuditEntry', () => {
  for (const [name, entry] of Object.entries(valid)) {
    it(`accepts a valid ${name} entry`, () => {
      assertValidInvestigationAuditEntry(entry as unknown as InvestigationAuditEntry);
    });
  }

  it('rejects an action outside the four, and an unknown or inherited action name', () => {
    rejects({ ...clone(valid.uut), action: 'investigation.case_closed' }, /action/);
    rejects({ ...clone(valid.uut), action: 'toString' }, /action/);
  });
  it('rejects non-objects and entries with extra or missing keys', () => {
    for (const bad of [null, undefined, 7, 'x', [], {}]) rejects(bad);
    rejects({ ...clone(valid.uut), causationId: null }, /keys/);
    const missing = clone(valid.uut);
    delete missing.source;
    rejects(missing, /keys/);
  });
  it('rejects a subject type that does not match the action', () => {
    rejects(
      { ...clone(valid.uut), subject: { entityType: 'TestAttempt', id: newEntityId() } },
      /subject type/,
    );
    rejects({ ...clone(valid.linked), subject: { entityType: 'UUT', id: caseId } }, /subject type/);
  });
  it('enforces the caseId rule in both directions', () => {
    rejects({ ...clone(valid.uut), caseId }, /caseId/);
    rejects({ ...clone(valid.opened), caseId: null }, /caseId/);
    rejects({ ...clone(valid.opened), caseId: newEntityId<'InvestigationCase'>() }, /caseId/);
  });
  it('rejects details outside the allowlist, extra keys and wrong values', () => {
    rejects({ ...clone(valid.uut), details: {} }, /details/);
    rejects(
      { ...clone(valid.attempt), details: { uutId: newEntityId(), stage: 'IST', serial: 'SN-1' } },
      /details/,
    );
    rejects(
      { ...clone(valid.attempt), details: { uutId: newEntityId(), stage: 'FINAL' } },
      /stage/,
    );
    rejects({ ...clone(valid.opened), details: { uutId: 'not-a-uuid' } }, /uutId/);
    rejects(
      {
        ...clone(valid.linked),
        details: { ...(valid.linked.details as object), role: 'ROOT_CAUSE' },
      },
      /role/,
    );
  });
  it('requires versionAfter = versionBefore + 1 within 1..2147483647', () => {
    const details = valid.linked.details;
    rejects({ ...clone(valid.linked), details: { ...details, versionAfter: 3 } }, /versionAfter/);
    rejects(
      { ...clone(valid.linked), details: { ...details, versionBefore: 0, versionAfter: 1 } },
      /versions/,
    );
    rejects(
      {
        ...clone(valid.linked),
        details: { ...details, versionBefore: 2147483647, versionAfter: 2147483648 },
      },
      /versions/,
    );
    rejects(
      { ...clone(valid.linked), details: { ...details, versionBefore: 1.5, versionAfter: 2.5 } },
      /versions/,
    );
    rejects(
      { ...clone(valid.linked), details: { ...details, versionBefore: '1', versionAfter: 2 } },
      /versions/,
    );
  });
  it('rejects provenance outside the closed sets', () => {
    rejects({ ...clone(valid.uut), source: 'worker' }, /source/);
    rejects({ ...clone(valid.uut), source: 'request-supplied' }, /source/);
    rejects({ ...clone(valid.uut), schemaVersion: 2 }, /schemaVersion/);
    rejects({ ...clone(valid.uut), actorKind: 'ROBOT' }, /actorKind/);
    rejects({ ...clone(valid.uut), actor: { entityType: 'UUT', id: newEntityId() } }, /actor/);
    rejects({ ...clone(valid.uut), actor: { entityType: 'Actor', id: 'x' } }, /actor/);
  });
  it('rejects a correlation id that is not a lowercase canonical UUID', () => {
    for (const bad of [
      'SN-12345',
      '0190F0F0-0000-4000-8000-000000000001',
      ' 0190f0f0-0000-4000-8000-000000000001',
      '',
    ]) {
      rejects({ ...clone(valid.uut), correlationId: bad }, /correlationId/);
    }
  });
  it('rejects an invalid audit id or timestamp', () => {
    rejects({ ...clone(valid.uut), auditId: 'nope' }, /auditId/);
    rejects({ ...clone(valid.uut), occurredAt: '2026-11-28 09:00' }, /occurredAt/);
  });
  it('the error message names the rule and never a value', () => {
    try {
      assertValidInvestigationAuditEntry({ ...clone(valid.uut), correlationId: 'SECRET-SERIAL' });
      assert.fail('should throw');
    } catch (error) {
      assert.ok(!String((error as Error).message).includes('SECRET-SERIAL'));
    }
  });
});
