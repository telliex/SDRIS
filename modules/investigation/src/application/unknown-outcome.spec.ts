import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyOutcome,
  resubmissionPermitted,
  type CandidateRecord,
  type NonEvidence,
  type OutcomeInput,
  type SettlingEvidence,
} from './unknown-outcome';

/**
 * S0-06 WP-05, specification 6.4 and 6.5 items 10(c), 11, 18, 19 and 20 at rule level. The rule is pure: it receives
 * values and returns a classification, so what it ignores can be shown exhaustively. Database behaviour is in the
 * integration test.
 */
const operation = { requestId: 'req-A', command: 'registerUut', actorId: 'actor-1' } as const;
const candidate = (over: Partial<CandidateRecord> = {}): CandidateRecord => ({
  auditId: 'audit-1',
  action: 'investigation.uut_registered',
  subjectId: 'uut-1',
  actorId: 'actor-1',
  occurredAt: '2026-11-28T09:00:00.000Z',
  correlationId: 'c-1',
  ...over,
});
const classify = (input: Partial<OutcomeInput>) =>
  classifyOutcome({ operation, candidates: [], ...input }).classification;

const nonEvidence: NonEvidence[] = [
  { kind: 'operator_signature' },
  { kind: 'risk_acceptance' },
  { kind: 'administrative_approval' },
  { kind: 'unique_candidate' },
  { kind: 'correlation_id_match' },
  { kind: 'missing_row' },
  { kind: 'unique_serial_number', value: 'SN-1' },
  { kind: 'unique_external_reference', value: 'ref-1' },
];
const settling: SettlingEvidence[] = [
  { kind: 'request_scoped_entity_id', requestId: 'req-A', entityId: 'uut-1' },
  {
    kind: 'independent_request_evidence',
    requestId: 'req-A',
    entityId: 'uut-1',
    establishedOutsideStoredRows: true,
  },
  { kind: 'observed_rollback', requestId: 'req-A' },
  { kind: 'session_and_transaction_ended', requestId: 'req-A' },
];

describe('classifyOutcome (UI-1 to UI-8)', () => {
  it('no evidence is UNKNOWN: no candidate, one candidate and several candidates alike', () => {
    assert.equal(classify({}), 'UNKNOWN');
    assert.equal(classify({ candidates: [candidate()] }), 'UNKNOWN');
    assert.equal(
      classify({
        candidates: [candidate(), candidate({ auditId: 'audit-2', subjectId: 'uut-2' })],
      }),
      'UNKNOWN',
    );
  });

  it('item 10(c): an empty or any search result never yields NOT_COMMITTED, whatever non-evidence is added', () => {
    const subsets = (items: NonEvidence[]): NonEvidence[][] =>
      items.reduce<NonEvidence[][]>((all, item) => all.concat(all.map((s) => [...s, item])), [[]]);
    for (const evidence of subsets(nonEvidence)) {
      for (const candidates of [[], [candidate()], [candidate(), candidate({ auditId: 'a2' })]]) {
        assert.notEqual(classify({ candidates, evidence }), 'NOT_COMMITTED');
        assert.equal(classify({ candidates, evidence }), 'UNKNOWN');
      }
    }
  });

  it('item 11: the entity id of this request with a matching audit row is COMMITTED, and only that', () => {
    for (const evidence of [settling[0]!, settling[1]!]) {
      assert.equal(classify({ candidates: [candidate()], evidence: [evidence] }), 'COMMITTED');
    }
    // an id from a record of a DIFFERENT request
    assert.equal(
      classify({
        candidates: [candidate()],
        evidence: [{ kind: 'request_scoped_entity_id', requestId: 'req-B', entityId: 'uut-1' }],
      }),
      'UNKNOWN',
    );
    // no id; an id without a matching row; a row of another action or another actor
    assert.equal(classify({ candidates: [candidate()], evidence: [] }), 'UNKNOWN');
    assert.equal(classify({ candidates: [], evidence: [settling[0]!] }), 'UNKNOWN');
    assert.equal(
      classify({
        candidates: [candidate({ action: 'investigation.case_opened' })],
        evidence: [settling[0]!],
      }),
      'UNKNOWN',
    );
    assert.equal(
      classify({ candidates: [candidate({ actorId: 'someone-else' })], evidence: [settling[0]!] }),
      'UNKNOWN',
    );
    assert.equal(
      classify({ candidates: [candidate({ subjectId: 'uut-2' })], evidence: [settling[0]!] }),
      'UNKNOWN',
    );
  });

  it('item 18: an operator signature, a risk acceptance and an administrative approval cannot override UNKNOWN', () => {
    const records: NonEvidence[] = [
      { kind: 'operator_signature' },
      { kind: 'risk_acceptance' },
      { kind: 'administrative_approval' },
    ];
    for (const candidates of [[], [candidate()]]) {
      const result = classifyOutcome({ operation, candidates, evidence: records });
      assert.equal(result.classification, 'UNKNOWN');
      assert.equal(resubmissionPermitted(result.classification), false);
    }
  });

  it('item 19: unsupported uniqueness assumptions stay UNKNOWN, including with a missing row and a correlation match', () => {
    const unsupported: NonEvidence[][] = [
      [{ kind: 'unique_serial_number', value: 'SN-1' }],
      [{ kind: 'unique_external_reference', value: 'ref-1' }],
      [{ kind: 'unique_candidate' }, { kind: 'correlation_id_match' }],
      [{ kind: 'missing_row' }, { kind: 'unique_candidate' }, { kind: 'correlation_id_match' }],
    ];
    for (const evidence of unsupported) {
      assert.equal(classify({ candidates: [candidate()], evidence }), 'UNKNOWN');
    }
    // only independent evidence from outside the stored rows tying the entity to this request gives COMMITTED
    assert.equal(classify({ candidates: [candidate()], evidence: [settling[1]!] }), 'COMMITTED');
  });

  it('item 20: NOT_COMMITTED needs the observed rollback AND the ended session of THIS request', () => {
    assert.equal(classify({ evidence: [settling[2]!, settling[3]!] }), 'NOT_COMMITTED');
    assert.equal(
      classify({ evidence: [settling[2]!] }),
      'UNKNOWN',
      'a rollback without proof that nothing can still commit',
    );
    assert.equal(classify({ evidence: [settling[3]!] }), 'UNKNOWN');
    assert.equal(
      classify({
        evidence: [
          { kind: 'observed_rollback', requestId: 'req-B' },
          { kind: 'session_and_transaction_ended', requestId: 'req-A' },
        ],
      }),
      'UNKNOWN',
      'a rollback record of another request',
    );
    assert.equal(
      classify({
        evidence: [
          { kind: 'observed_rollback', requestId: 'req-A' },
          { kind: 'session_and_transaction_ended', requestId: 'req-B' },
        ],
      }),
      'UNKNOWN',
    );
    // non-evidence does not complete the pair
    assert.equal(
      classify({
        evidence: [settling[2]!, { kind: 'operator_signature' }, { kind: 'missing_row' }],
      }),
      'UNKNOWN',
    );
  });

  it('a new command is permitted only after a settled NOT_COMMITTED (UI-2, UI-6)', () => {
    assert.equal(resubmissionPermitted('UNKNOWN'), false);
    assert.equal(resubmissionPermitted('COMMITTED'), false, 'use the entity; do not resend');
    assert.equal(resubmissionPermitted('NOT_COMMITTED'), true);
  });

  it('the rule is a pure function of its input: it does not mutate it and gives the same answer twice', () => {
    const input = Object.freeze({
      operation,
      candidates: Object.freeze([candidate()]),
      evidence: Object.freeze([settling[0]!]),
    });
    assert.deepEqual(classifyOutcome(input), classifyOutcome(input));
  });
});
