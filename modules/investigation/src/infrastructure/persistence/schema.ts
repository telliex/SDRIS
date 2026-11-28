import { integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Drizzle table definitions for the Investigation context. They mirror the SQL migrations,
 * which remain the authoritative schema definitions.
 * ORM models are an internal detail of this adapter and never become domain entities.
 */
const investigation = pgSchema('investigation');

export const uut = investigation.table('uut', {
  id: uuid('id').primaryKey(),
  serialNumber: text('serial_number'),
  hostname: text('hostname'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const testAttempt = investigation.table('test_attempt', {
  id: uuid('id').primaryKey(),
  uutId: uuid('uut_id').notNull(),
  stage: text('stage').notNull(),
  externalExecutionReference: text('external_execution_reference'),
  registeredAt: timestamp('registered_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const investigationCase = investigation.table('investigation_case', {
  id: uuid('id').primaryKey(),
  uutId: uuid('uut_id').notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true, mode: 'date' }).notNull(),
  version: integer('version').notNull().default(1),
});

export const caseTestAttemptLink = investigation.table('case_test_attempt_link', {
  caseId: uuid('case_id').notNull(),
  attemptId: uuid('attempt_id').notNull(),
  uutId: uuid('uut_id').notNull(),
  role: text('role').notNull(),
  linkedAt: timestamp('linked_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const auditRecord = investigation.table('audit_record', {
  auditId: uuid('audit_id').primaryKey(),
  action: text('action').notNull(),
  actorType: text('actor_type').notNull(),
  actorId: uuid('actor_id').notNull(),
  actorKind: text('actor_kind').notNull(),
  subjectType: text('subject_type').notNull(),
  subjectId: uuid('subject_id').notNull(),
  caseId: uuid('case_id').references(() => investigationCase.id),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull(),
  correlationId: text('correlation_id').notNull(),
  causationId: uuid('causation_id'),
  source: text('source').notNull(),
  schemaVersion: integer('schema_version').notNull(),
  details: jsonb('details'),
});
