import type { DatabaseConnection } from '@sdris/database';
import type { AuditRow, LinkRow, PersistedState } from './golden-expectation-types.fixtures';
import {
  AUDIT_SELECT_SQL,
  compareLinkOrder,
  normalizeValue,
  projectAuditRows,
} from './golden-projection.fixtures';

/**
 * S0-09 WP-C1: the SQL read side of the harness. It receives an existing database handle (the observer connection
 * the entry test file opened) and never creates a database, so it needs none of the test-only entrypoints. It only
 * reads: every statement is a `select`. It observes through its own connection, independent of the service's.
 */

type Rows = Record<string, unknown>[];

const select = async (observer: DatabaseConnection, text: string): Promise<Rows> =>
  (await observer.pool.query(text)).rows as Rows;

const countOf = async (observer: DatabaseConnection, table: string): Promise<number> => {
  const rows = await select(observer, `select count(*)::int as n from investigation.${table}`);
  const n: unknown = rows[0]?.['n'];
  if (typeof n !== 'number') throw new TypeError(`the count of ${table} is not a number`);
  return n;
};

/** Every committed audit row, all 14 columns, in the audit rule order. */
export async function readAuditRows(observer: DatabaseConnection): Promise<AuditRow[]> {
  return projectAuditRows(await select(observer, AUDIT_SELECT_SQL));
}

/**
 * The Audit Delta of a step: the rows that were not present before it. Setup rows (the baseline) are subtracted by
 * identity (`auditId`), never by position or count, so a replaced row cannot hide behind an equal count.
 */
export function auditDelta(baseline: readonly AuditRow[], after: readonly AuditRow[]): AuditRow[] {
  const before = new Set(baseline.map((row) => row.auditId));
  const missing = baseline.filter((row) => !after.some((a) => a.auditId === row.auditId));
  if (missing.length > 0) {
    throw new Error(`audit rows disappeared: ${missing.map((r) => r.auditId).join(', ')}`);
  }
  return after.filter((row) => !before.has(row.auditId));
}

const text = (row: Record<string, unknown>, column: string): string => {
  const value = row[column];
  if (typeof value !== 'string') throw new TypeError(`column ${column} must be text`);
  return value;
};

/** The persisted links, in the link rule order (linkedAt, attempt id, role). */
export async function readLinks(observer: DatabaseConnection): Promise<LinkRow[]> {
  const rows = await select(
    observer,
    'select case_id, attempt_id, uut_id, role, linked_at from investigation.case_test_attempt_link',
  );
  return rows
    .map((row): LinkRow => ({
      caseId: text(row, 'case_id'),
      attemptId: text(row, 'attempt_id'),
      uutId: text(row, 'uut_id'),
      role: text(row, 'role'),
      linkedAt: normalizeValue(row['linked_at']) as string,
    }))
    .sort(compareLinkOrder);
}

/** L4: counts, case versions, links and the audit total, read after the step. */
export async function readPersistedState(observer: DatabaseConnection): Promise<PersistedState> {
  const versions = await select(
    observer,
    'select id, version from investigation.investigation_case',
  );
  const caseVersions: Record<string, number> = {};
  for (const row of versions) {
    const version = row['version'];
    if (typeof version !== 'number') throw new TypeError('a case version is not a number');
    caseVersions[text(row, 'id')] = version;
  }
  const links = await readLinks(observer);
  return {
    uutCount: await countOf(observer, 'uut'),
    attemptCount: await countOf(observer, 'test_attempt'),
    caseCount: await countOf(observer, 'investigation_case'),
    linkCount: await countOf(observer, 'case_test_attempt_link'),
    caseVersions,
    links,
    auditTotal: await countOf(observer, 'audit_record'),
  };
}
