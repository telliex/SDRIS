import { executorOf, type PersistenceHandle } from '@sdris/database';
import { sql } from 'drizzle-orm';
import type { CandidateRecord } from '../../application/unknown-outcome';

/**
 * The read-only candidate query of specification 6.4. It SELECTs audit rows by action, actor and a time window, and
 * optionally by correlation id. The result is a set of CANDIDATES for an operator's reconciliation: the correlation id
 * is a search aid, not an idempotency key, and a unique candidate may belong to another operation. It writes nothing,
 * so it runs under a role that holds only SELECT on the audit table, and it never retries or resubmits anything.
 */
export interface CandidateQuery {
  readonly action: string;
  readonly actorId: string;
  readonly from: Date;
  readonly to: Date;
  readonly correlationId?: string;
}

export async function findCandidates(
  persistence: PersistenceHandle,
  query: CandidateQuery,
): Promise<CandidateRecord[]> {
  const result = await executorOf(persistence).execute<{
    auditId: string;
    action: string;
    subjectId: string;
    actorId: string;
    occurredAt: string;
    correlationId: string;
  }>(sql`
    select audit_id::text as "auditId", action, subject_id::text as "subjectId", actor_id::text as "actorId",
           to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
           correlation_id as "correlationId"
    from investigation.audit_record
    where action = ${query.action} and actor_id = ${query.actorId}::uuid
      and occurred_at >= ${query.from.toISOString()}::timestamptz and occurred_at <= ${query.to.toISOString()}::timestamptz
      ${query.correlationId === undefined ? sql`` : sql`and correlation_id = ${query.correlationId}`}
    order by occurred_at, audit_id`);
  return (result.rows as CandidateRecord[]).map((r) => ({ ...r }));
}
