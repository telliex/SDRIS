import type { InvestigationAuditAction } from './audit-entry';

/**
 * Classification of an UNKNOWN create outcome (S0-06 specification 6.4, register C16, UI-1 to UI-8).
 *
 * When a commit acknowledgment is lost the service throws; the outcome is UNKNOWN. This pure rule decides whether
 * documented evidence settles it. It is deliberately narrow:
 *
 * - COMMITTED needs operation-specific affirmative evidence tied to THIS request (UI-4).
 * - NOT_COMMITTED needs an observed rollback of this very unit AND evidence that the session and transaction ended
 *   (UI-5). A search result, however empty, never produces it (UI-7).
 * - Everything else is UNKNOWN, indefinitely (UI-8). A signature, a risk acceptance, an administrative approval, a
 *   unique candidate, an apparently unique serial number or external reference, the correlation id and a missing row,
 *   alone or together, change nothing (UI-3, UI-7).
 *
 * It performs no I/O, resubmits nothing and has no way to: it is given values and returns a classification. Only
 * `resubmissionPermitted` for a settled NOT_COMMITTED allows a NEW command, and then only through the normal command
 * contract (UI-6); this module never issues one.
 */
export type CreateCommand = 'registerUut' | 'registerTestAttempt' | 'openCase';
export type OutcomeClassification = 'COMMITTED' | 'NOT_COMMITTED' | 'UNKNOWN';

const ACTION_OF: Record<CreateCommand, InvestigationAuditAction> = {
  registerUut: 'investigation.uut_registered',
  registerTestAttempt: 'investigation.test_attempt_registered',
  openCase: 'investigation.case_opened',
};

/** The original operation whose acknowledgment was lost. `requestId` is a request-scoped identifier from outside S0-06. */
export interface UnknownOperation {
  readonly requestId: string;
  readonly command: CreateCommand;
  readonly actorId: string;
}

/** An audit row found by the read-only candidate search. A candidate narrows the search; it never settles anything. */
export interface CandidateRecord {
  readonly auditId: string;
  readonly action: string;
  readonly subjectId: string;
  readonly actorId: string;
  readonly occurredAt: string;
  readonly correlationId: string;
}

/** Evidence the specification accepts (6.4, "What counts as operation-specific evidence"). */
export type SettlingEvidence =
  /** COMMITTED (a): the generated entity id taken from a record of this very request (response, request-scoped record). */
  | {
      readonly kind: 'request_scoped_entity_id';
      readonly requestId: string;
      readonly entityId: string;
    }
  /** COMMITTED (b) and (c): independent operator-held evidence, outside the stored rows, tying the entity to this request. */
  | {
      readonly kind: 'independent_request_evidence';
      readonly requestId: string;
      readonly entityId: string;
      readonly establishedOutsideStoredRows: true;
    }
  /** NOT_COMMITTED, part one: an observed, request-scoped record of the rollback of this very unit. */
  | { readonly kind: 'observed_rollback'; readonly requestId: string }
  /** NOT_COMMITTED, part two: evidence that the request's session and transaction have ended (nothing can still commit). */
  | { readonly kind: 'session_and_transaction_ended'; readonly requestId: string };

/** Things that look like evidence and are not. They are accepted as input only so that ignoring them can be tested. */
export type NonEvidence =
  | { readonly kind: 'operator_signature' | 'risk_acceptance' | 'administrative_approval' }
  | { readonly kind: 'unique_candidate' | 'correlation_id_match' | 'missing_row' }
  | { readonly kind: 'unique_serial_number' | 'unique_external_reference'; readonly value: string };

export interface OutcomeInput {
  readonly operation: UnknownOperation;
  readonly candidates: readonly CandidateRecord[];
  readonly evidence?: readonly (SettlingEvidence | NonEvidence)[];
}

export interface OutcomeResult {
  readonly classification: OutcomeClassification;
  readonly basis: string;
}

export function classifyOutcome(input: OutcomeInput): OutcomeResult {
  const { operation, candidates } = input;
  const evidence = input.evidence ?? [];
  const action = ACTION_OF[operation.command];
  const tied = (item: { requestId: string }) => item.requestId === operation.requestId;

  const committing = evidence.filter(
    (item): item is Extract<SettlingEvidence, { entityId: string }> =>
      (item.kind === 'request_scoped_entity_id' || item.kind === 'independent_request_evidence') &&
      tied(item),
  );
  for (const item of committing) {
    const row = candidates.find(
      (c) =>
        c.subjectId === item.entityId && c.action === action && c.actorId === operation.actorId,
    );
    if (row) {
      return {
        classification: 'COMMITTED',
        basis: `the entity id of this request has its audit row (${item.kind})`,
      };
    }
  }

  const rolledBack = evidence.some((e) => e.kind === 'observed_rollback' && tied(e));
  const ended = evidence.some((e) => e.kind === 'session_and_transaction_ended' && tied(e));
  if (rolledBack && ended) {
    return {
      classification: 'NOT_COMMITTED',
      basis: 'an observed rollback of this unit and evidence that its transaction ended',
    };
  }
  return {
    classification: 'UNKNOWN',
    basis: 'no operation-specific affirmative evidence; hold and escalate',
  };
}

/** UI-2 and UI-6: only a settled NOT_COMMITTED permits a NEW command, through the normal command contract. */
export function resubmissionPermitted(classification: OutcomeClassification): boolean {
  return classification === 'NOT_COMMITTED';
}
