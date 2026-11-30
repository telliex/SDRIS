import { executorOf, type PersistenceHandle } from '@sdris/database';
import { sql } from 'drizzle-orm';

/**
 * The completeness query of specification 6.2: DETECTION, not proof. It compares domain rows with audit rows by id
 * and subject, never by timestamp (timestamps are caller-generated and a legacy writer can write any value). It can
 * only find unaudited rows that exist; a deleted row or SQL run by an owner or superuser leaves nothing to compare. It
 * never back-fills audit rows. It performs no write and is safe on a read-only connection.
 */
export interface Baseline {
  readonly uuts: readonly string[];
  readonly attempts: readonly string[];
  readonly cases: readonly string[];
  readonly links: ReadonlyArray<{ caseId: string; attemptId: string; role: string }>;
}
export interface UnauditedRows {
  readonly uuts: readonly string[];
  readonly attempts: readonly string[];
  readonly cases: readonly string[];
  readonly links: ReadonlyArray<{ caseId: string; attemptId: string; role: string }>;
}

export async function captureBaseline(persistence: PersistenceHandle): Promise<Baseline> {
  const executor = executorOf(persistence);
  const ids = async (table: string): Promise<string[]> =>
    (
      await executor.execute<{ id: string }>(
        sql`select id::text as id from ${sql.raw(`investigation.${table}`)}`,
      )
    ).rows.map((r) => r.id);
  const links = (
    await executor.execute<{ caseId: string; attemptId: string; role: string }>(
      sql`select case_id::text as "caseId", attempt_id::text as "attemptId", role::text as role from investigation.case_test_attempt_link`,
    )
  ).rows;
  return {
    uuts: await ids('uut'),
    attempts: await ids('test_attempt'),
    cases: await ids('investigation_case'),
    links: links.map((l) => ({ caseId: l.caseId, attemptId: l.attemptId, role: l.role })),
  };
}

export async function findUnauditedRows(
  persistence: PersistenceHandle,
  baseline: Baseline,
): Promise<UnauditedRows> {
  const executor = executorOf(persistence);
  const known = (values: readonly string[]) => sql`${JSON.stringify(values)}::jsonb`;
  const ids = async (
    table: string,
    action: string,
    subjectType: string,
    baselineIds: readonly string[],
  ) =>
    (
      await executor.execute<{ id: string }>(sql`
        select d.id::text as id from ${sql.raw(`investigation.${table}`)} d
        where d.id::text not in (select jsonb_array_elements_text(${known(baselineIds)}))
          and not exists (
            select 1 from investigation.audit_record a
            where a.action = ${action} and a.subject_type = ${subjectType} and a.subject_id = d.id)`)
    ).rows.map((r) => r.id);
  const knownLinks = JSON.stringify(baseline.links.map((l) => [l.caseId, l.attemptId, l.role]));
  const links = (
    await executor.execute<{ caseId: string; attemptId: string; role: string }>(sql`
      select l.case_id::text as "caseId", l.attempt_id::text as "attemptId", l.role::text as role
      from investigation.case_test_attempt_link l
      where not exists (
          select 1 from jsonb_array_elements(${knownLinks}::jsonb) k
          where k->>0 = l.case_id::text and k->>1 = l.attempt_id::text and k->>2 = l.role::text)
        and not exists (
          select 1 from investigation.audit_record a
          where a.action = 'investigation.attempt_linked' and a.case_id = l.case_id
            and a.details->>'attemptId' = l.attempt_id::text and a.details->>'role' = l.role::text)`)
  ).rows;
  return {
    uuts: await ids('uut', 'investigation.uut_registered', 'UUT', baseline.uuts),
    attempts: await ids(
      'test_attempt',
      'investigation.test_attempt_registered',
      'TestAttempt',
      baseline.attempts,
    ),
    cases: await ids(
      'investigation_case',
      'investigation.case_opened',
      'InvestigationCase',
      baseline.cases,
    ),
    links: links.map((l) => ({ caseId: l.caseId, attemptId: l.attemptId, role: l.role })),
  };
}
