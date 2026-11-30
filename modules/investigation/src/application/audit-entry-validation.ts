import { isEntityId, isTimestamp } from '@sdris/shared-kernel';
import { LINK_ROLES } from '../domain/investigation-case';
import { TEST_STAGES } from '../domain/test-attempt';
import type { InvestigationAuditEntry } from './audit-entry';

/**
 * Thrown before any row is written when an audit entry does not satisfy the Investigation vocabulary
 * (specification 4.6). It is an internal defect signal, not an operational result: the unit of work rolls back and
 * the command throws. The message names the rule, never a value, so it cannot carry caller data.
 */
export class InvalidAuditEntryError extends Error {
  readonly code = 'INVALID_AUDIT_ENTRY';
  constructor(readonly rule: string) {
    super(`Invalid Investigation audit entry: ${rule}.`);
    this.name = 'InvalidAuditEntryError';
  }
}

const MAX_VERSION = 2147483647;
const STRICT_CORRELATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENVELOPE_KEYS = [
  'auditId',
  'occurredAt',
  'correlationId',
  'actor',
  'actorKind',
  'source',
  'schemaVersion',
  'action',
  'subject',
  'caseId',
  'details',
];
const SUBJECT_TYPE = {
  'investigation.uut_registered': 'UUT',
  'investigation.test_attempt_registered': 'TestAttempt',
  'investigation.case_opened': 'InvestigationCase',
  'investigation.attempt_linked': 'InvestigationCase',
} as const;
const DETAIL_KEYS = {
  'investigation.uut_registered': [],
  'investigation.test_attempt_registered': ['uutId', 'stage'],
  'investigation.case_opened': ['uutId'],
  'investigation.attempt_linked': ['attemptId', 'role', 'versionBefore', 'versionAfter'],
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sameKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
};
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_VERSION;

/**
 * Validates an entry against the closed vocabulary of specification 4.4 and the provenance rules of 4.6 and throws
 * `InvalidAuditEntryError` on the first violated rule. It runs before the first write of a command. The database
 * check constraints repeat the same rules as defence in depth.
 */
export function assertValidInvestigationAuditEntry(
  entry: unknown,
): asserts entry is InvestigationAuditEntry {
  const fail = (rule: string): never => {
    throw new InvalidAuditEntryError(rule);
  };
  if (!isRecord(entry)) return fail('entry is not an object');
  if (!sameKeys(entry, ENVELOPE_KEYS)) return fail('entry keys are not exactly the allowlist');

  const action = entry.action;
  if (typeof action !== 'string' || !Object.hasOwn(SUBJECT_TYPE, action)) {
    return fail('action is outside the four Investigation actions');
  }
  const known = action as keyof typeof SUBJECT_TYPE;

  if (!isEntityId(entry.auditId)) fail('auditId is not a UUIDv7');
  if (!isTimestamp(entry.occurredAt)) fail('occurredAt is not a valid timestamp');
  if (typeof entry.correlationId !== 'string' || !STRICT_CORRELATION.test(entry.correlationId)) {
    fail('correlationId is not a lowercase canonical UUID');
  }
  if (entry.source !== 'api' && entry.source !== 'test') fail('source is outside the closed set');
  if (entry.schemaVersion !== 1) fail('schemaVersion is not 1');
  if (entry.actorKind !== 'HUMAN' && entry.actorKind !== 'SYSTEM') fail('actorKind is not allowed');

  const actor = entry.actor;
  if (!isRecord(actor) || !sameKeys(actor, ['entityType', 'id'])) fail('actor is not an EntityRef');
  const actorRef = actor as Record<string, unknown>;
  if (actorRef.entityType !== 'Actor' || !isEntityId(actorRef.id))
    fail('actor is not an Actor ref');

  const subject = entry.subject;
  if (!isRecord(subject) || !sameKeys(subject, ['entityType', 'id']))
    fail('subject is not an EntityRef');
  const subjectRef = subject as Record<string, unknown>;
  if (subjectRef.entityType !== SUBJECT_TYPE[known]) fail('subject type does not match the action');
  if (!isEntityId(subjectRef.id)) fail('subject id is not a UUIDv7');

  if (subjectRef.entityType === 'InvestigationCase') {
    if (entry.caseId !== subjectRef.id) fail('caseId must equal the subject id for a case subject');
  } else if (entry.caseId !== null) {
    fail('caseId must be null for a non-case subject');
  }

  const details = entry.details;
  if (known === 'investigation.uut_registered') {
    if (details !== null) fail('details must be null for uut_registered');
    return;
  }
  if (!isRecord(details) || !sameKeys(details, DETAIL_KEYS[known])) {
    return fail('details keys are not exactly the allowlist of the action');
  }
  if (known === 'investigation.test_attempt_registered') {
    if (!isEntityId(details.uutId)) fail('details.uutId is not a UUIDv7');
    if (!(TEST_STAGES as readonly unknown[]).includes(details.stage))
      fail('details.stage is not allowed');
  } else if (known === 'investigation.case_opened') {
    if (!isEntityId(details.uutId)) fail('details.uutId is not a UUIDv7');
  } else {
    if (!isEntityId(details.attemptId)) fail('details.attemptId is not a UUIDv7');
    if (!(LINK_ROLES as readonly unknown[]).includes(details.role))
      fail('details.role is not allowed');
    if (!isVersion(details.versionBefore) || !isVersion(details.versionAfter)) {
      fail('details versions are not integers from 1 to 2147483647');
    }
    if ((details.versionAfter as number) !== (details.versionBefore as number) + 1) {
      fail('versionAfter must equal versionBefore + 1');
    }
  }
}
