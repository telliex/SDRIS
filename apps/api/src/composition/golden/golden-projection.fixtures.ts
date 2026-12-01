import type {
  AbsentMarker,
  AuditRow,
  JsonValue,
  LinkRow,
  Outcome,
} from './golden-expectation-types.fixtures';

/**
 * S0-09 WP-B: result projection and normalization (specification 8). Test-local and database-free: it turns what
 * the service returned and what the observer read into the plain values the comparator compares. It is not a
 * product mapper, serializer or runtime validator, and it never hides a meaningful difference: `null` stays `null`,
 * an absent property stays absent, order is kept, and anything that is not plain JSON data is refused, not coerced.
 */

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Plain JSON data. A `Date` becomes its canonical ISO string. A property whose value is `undefined` is dropped (it
 * is an absent property); `null` is kept. Arrays keep their order. A bigint, symbol, function, non-finite number or
 * class instance is refused, because converting it would lose information.
 */
export function normalizeValue(value: unknown, path = '$'): JsonValue {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      if (!Number.isFinite(value))
        throw new TypeError(`${path}: a non-finite number cannot be normalized`);
      return value;
    case 'object': {
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new TypeError(`${path}: an invalid date`);
        return value.toISOString();
      }
      if (Array.isArray(value)) {
        return value.map((item: unknown, index) => normalizeValue(item, `${path}[${index}]`));
      }
      if (!isPlainObject(value)) {
        throw new TypeError(`${path}: only plain data can be normalized`);
      }
      const out: Record<string, JsonValue> = {};
      for (const key of Object.keys(value).sort()) {
        const member = value[key];
        if (member === undefined) continue;
        out[key] = normalizeValue(member, `${path}.${key}`);
      }
      return out;
    }
    default:
      throw new TypeError(`${path}: a ${typeof value} cannot be normalized`);
  }
}

// ---- service results -----------------------------------------------------------------------------------------------

export interface ProjectedOutcome {
  readonly outcome: Outcome;
  readonly payload?: JsonValue | AbsentMarker;
}

/**
 * Projects the `Result` a service operation returned. A success carries its value as the payload, and a read that
 * found nothing (`undefined`) is the explicit `{ absent: true }`. An error carries its code and its `details` (the
 * message text is not part of the comparison). A value that is not a `Result` is refused.
 */
export function projectOutcome(result: unknown): ProjectedOutcome {
  if (result === null || typeof result !== 'object') {
    throw new TypeError('the service answered something that is not a Result');
  }
  const r = result as { ok?: unknown; value?: unknown; error?: unknown };
  if (r.ok === true) {
    if (r.value === undefined) return { outcome: 'success', payload: { absent: true } };
    return { outcome: 'success', payload: normalizeValue(r.value, '$.value') };
  }
  if (r.ok === false) {
    const error = r.error as { code?: unknown; details?: unknown } | null | undefined;
    if (error === null || typeof error !== 'object' || typeof error.code !== 'string') {
      throw new TypeError('an error result without a code');
    }
    const code = error.code as Extract<Outcome, { error: unknown }>['error'];
    return error.details === undefined
      ? { outcome: { error: code } }
      : { outcome: { error: code }, payload: normalizeValue(error.details, '$.error.details') };
  }
  throw new TypeError('the service answered something that is not a Result');
}

// ---- committed audit rows ------------------------------------------------------------------------------------------

/** The 14 columns of `investigation.audit_record`, in a fixed order. */
export const AUDIT_COLUMNS = [
  'audit_id',
  'action',
  'actor_type',
  'actor_id',
  'actor_kind',
  'subject_type',
  'subject_id',
  'case_id',
  'occurred_at',
  'correlation_id',
  'causation_id',
  'source',
  'schema_version',
  'details',
] as const;

/** The explicit select list for the observer: every column named, never `select *`. */
export const AUDIT_SELECT_SQL = `select ${AUDIT_COLUMNS.join(', ')} from investigation.audit_record`;

/** The column to property mapping of specification 5.1, in one table. */
export const AUDIT_COLUMN_PROPERTY = {
  audit_id: 'auditId',
  action: 'action',
  actor_type: 'actor.entityType',
  actor_id: 'actor.id',
  actor_kind: 'actorKind',
  subject_type: 'subject.entityType',
  subject_id: 'subject.id',
  case_id: 'caseId',
  occurred_at: 'occurredAt',
  correlation_id: 'correlationId',
  causation_id: 'causationId',
  source: 'source',
  schema_version: 'schemaVersion',
  details: 'details',
} as const satisfies Record<(typeof AUDIT_COLUMNS)[number], string>;

const text = (raw: Record<string, unknown>, column: string): string => {
  const value = raw[column];
  if (typeof value !== 'string') throw new TypeError(`audit column ${column} must be text`);
  return value;
};
const nullableText = (raw: Record<string, unknown>, column: string): string | null => {
  const value = raw[column];
  if (value === null) return null;
  if (typeof value !== 'string') throw new TypeError(`audit column ${column} must be text or null`);
  return value;
};

/**
 * One raw database row to an `AuditRow`. The row must have exactly the 14 columns: a missing column or an extra
 * one (for example from `select *` after a schema change) is refused, so a column can never be silently dropped
 * from, or added to, the comparison. `occurred_at` is the canonical ISO string. SQL NULL is `null`.
 */
export function projectAuditRow(raw: Record<string, unknown>): AuditRow {
  const present = Object.keys(raw);
  const missing = AUDIT_COLUMNS.filter((c) => !present.includes(c));
  const extra = present.filter((c) => !(AUDIT_COLUMNS as readonly string[]).includes(c));
  if (missing.length > 0 || extra.length > 0) {
    throw new TypeError(
      `audit row columns differ: missing [${missing.join(', ')}], unexpected [${extra.join(', ')}]`,
    );
  }
  const occurredAt = raw['occurred_at'];
  if (!(occurredAt instanceof Date))
    throw new TypeError('audit column occurred_at must be a timestamp');
  const version = raw['schema_version'];
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new TypeError('audit column schema_version must be an integer');
  }
  const details = raw['details'];
  if (details !== null && !isPlainObject(details)) {
    throw new TypeError('audit column details must be an object or null');
  }
  return {
    auditId: text(raw, 'audit_id'),
    action: text(raw, 'action'),
    actor: { entityType: text(raw, 'actor_type'), id: text(raw, 'actor_id') },
    actorKind: text(raw, 'actor_kind'),
    subject: { entityType: text(raw, 'subject_type'), id: text(raw, 'subject_id') },
    caseId: nullableText(raw, 'case_id'),
    occurredAt: normalizeValue(occurredAt) as string,
    correlationId: text(raw, 'correlation_id'),
    causationId: nullableText(raw, 'causation_id'),
    source: text(raw, 'source'),
    schemaVersion: version,
    details:
      details === null ? null : (normalizeValue(details, '$.details') as AuditRow['details']),
  };
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Audit rule order: `occurred_at` ascending, then `audit_id`. Rows of a table have no inherent order. */
export const compareAuditOrder = (a: AuditRow, b: AuditRow): number =>
  byText(a.occurredAt, b.occurredAt) || byText(a.auditId, b.auditId);

export function projectAuditRows(rows: readonly Record<string, unknown>[]): AuditRow[] {
  return rows.map(projectAuditRow).sort(compareAuditOrder);
}

// ---- links ------------------------------------------------------------------------------------------------------------

/** Link rule order: `linkedAt` ascending, then attempt id, then role. */
export const compareLinkOrder = (a: LinkRow, b: LinkRow): number =>
  byText(a.linkedAt, b.linkedAt) || byText(a.attemptId, b.attemptId) || byText(a.role, b.role);

/** The authored order of links is checked against the rule, so an expectation cannot silently use another order. */
export function linkOrderViolations(links: readonly LinkRow[]): string[] {
  const violations: string[] = [];
  for (let i = 1; i < links.length; i += 1) {
    if (compareLinkOrder(links[i - 1]!, links[i]!) > 0) {
      violations.push(`links[${i - 1}] sorts after links[${i}]`);
    }
  }
  return violations;
}

/** Same check for authored audit rows. */
export function auditOrderViolations(rows: readonly AuditRow[]): string[] {
  const violations: string[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    if (compareAuditOrder(rows[i - 1]!, rows[i]!) > 0) {
      violations.push(`audit[${i - 1}] sorts after audit[${i}]`);
    }
  }
  return violations;
}
