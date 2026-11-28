import { executorOf, type PersistenceHandle } from '@sdris/database';
import { sql } from 'drizzle-orm';

/** Read-only catalogue check for the future audit activation gate. WP-04 leaves startup wiring to WP-05. */
export async function assertAuditSchemaReady(persistence: PersistenceHandle): Promise<void> {
  const result = await executorOf(persistence).execute<{ ready: boolean }>(sql`
    with target as (
      select c.oid from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'investigation' and c.relname = 'audit_record' and c.relkind = 'r'
    ), expected_columns(name, data_type, required) as (
      values
        ('audit_id', 'uuid', true), ('action', 'text', true), ('actor_type', 'text', true),
        ('actor_id', 'uuid', true), ('actor_kind', 'text', true), ('subject_type', 'text', true),
        ('subject_id', 'uuid', true), ('case_id', 'uuid', false),
        ('occurred_at', 'timestamp with time zone', true), ('correlation_id', 'text', true),
        ('causation_id', 'uuid', false), ('source', 'text', true),
        ('schema_version', 'integer', true), ('details', 'jsonb', false)
    ), actual_columns as (
      select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as data_type,
        a.attnotnull as required, a.atthasdef as has_default
      from pg_catalog.pg_attribute a join target t on t.oid = a.attrelid
      where a.attnum > 0 and not a.attisdropped
    ), expected_triggers(name, event_type) as (
      values ('audit_record_no_update', 19), ('audit_record_no_delete', 11),
        ('audit_record_no_truncate', 34)
    )
    select
      not exists (
        select 1 from expected_columns e
        full join actual_columns a using (name, data_type, required)
        where e.name is null or a.name is null or a.has_default
      )
      and 4 = (
        select count(*) from pg_catalog.pg_constraint c join target t on t.oid = c.conrelid
        where c.contype = 'c' and c.convalidated and c.conname in (
          'audit_record_ids_check', 'audit_record_metadata_check',
          'audit_record_case_check', 'audit_record_action_details_check'
        )
      )
      and exists (
        select 1 from pg_catalog.pg_constraint c join target t on t.oid = c.conrelid
        join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attname = 'audit_id'
        where c.contype = 'p' and c.convalidated and c.conkey = array[a.attnum]
      )
      and exists (
        select 1 from pg_catalog.pg_constraint c join target t on t.oid = c.conrelid
        join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attname = 'case_id'
        join pg_catalog.pg_attribute b on b.attrelid = c.confrelid and b.attname = 'id'
        where c.contype = 'f' and c.convalidated and c.confdeltype = 'a'
          and c.confrelid = to_regclass('investigation.investigation_case')
          and c.conkey = array[a.attnum] and c.confkey = array[b.attnum]
      )
      and 3 = (
        select count(*) from pg_catalog.pg_trigger g join target t on t.oid = g.tgrelid
        join expected_triggers e on e.name = g.tgname and e.event_type = g.tgtype
        where not g.tgisinternal and g.tgenabled in ('O', 'A')
          and g.tgfoid = to_regprocedure('investigation.reject_audit_mutation()')
      ) as ready
  `);
  if (result.rows[0]?.ready !== true) {
    throw new Error('Investigation audit schema is not ready.');
  }
}
