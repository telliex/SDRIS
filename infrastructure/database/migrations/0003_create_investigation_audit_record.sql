-- ADR-025 A5: Investigation owns this append-only record. Command wiring is a separate work package.
create table investigation.audit_record (
  audit_id uuid primary key,
  action text not null,
  actor_type text not null,
  actor_id uuid not null,
  actor_kind text not null,
  subject_type text not null,
  subject_id uuid not null,
  case_id uuid references investigation.investigation_case (id),
  occurred_at timestamptz not null,
  correlation_id text not null,
  causation_id uuid,
  source text not null,
  schema_version integer not null,
  details jsonb,
  constraint audit_record_ids_check check (
    audit_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    and actor_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    and subject_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  constraint audit_record_metadata_check check (
    actor_type = 'Actor'
    and actor_kind in ('HUMAN', 'SYSTEM')
    and length(correlation_id) = 36
    and correlation_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and causation_id is null
    and source in ('api', 'test')
    and schema_version = 1
    and isfinite(occurred_at)
  ),
  constraint audit_record_case_check check (
    (subject_type = 'InvestigationCase') = (case_id is not null)
    and (case_id is null or case_id = subject_id)
  ),
  -- IS TRUE rejects NULL from missing JSON keys. CASE keeps casts and object operations off malformed shapes.
  constraint audit_record_action_details_check check ((case action
    when 'investigation.uut_registered' then subject_type = 'UUT' and details is null
    when 'investigation.test_attempt_registered' then case when jsonb_typeof(details) = 'object' then
      subject_type = 'TestAttempt'
      and details - array['uutId', 'stage'] = '{}'::jsonb
      and details ->> 'uutId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and details ->> 'stage' in ('IST', 'SAT')
      end
    when 'investigation.case_opened' then case when jsonb_typeof(details) = 'object' then
      subject_type = 'InvestigationCase'
      and details - 'uutId' = '{}'::jsonb
      and details ->> 'uutId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      end
    when 'investigation.attempt_linked' then case
      when jsonb_typeof(details) = 'object'
        and jsonb_typeof(details -> 'versionBefore') = 'number'
        and jsonb_typeof(details -> 'versionAfter') = 'number'
      then subject_type = 'InvestigationCase'
        and details - array['attemptId', 'role', 'versionBefore', 'versionAfter'] = '{}'::jsonb
        and details ->> 'attemptId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and details ->> 'role' in ('INITIAL_FAILURE', 'RETEST', 'SUPPORTING', 'CONTEXT')
        and (details ->> 'versionBefore')::numeric between 1 and 2147483647
        and (details ->> 'versionAfter')::numeric between 1 and 2147483647
        and (details ->> 'versionBefore')::numeric = trunc((details ->> 'versionBefore')::numeric)
        and (details ->> 'versionAfter')::numeric = (details ->> 'versionBefore')::numeric + 1
      end
    end) is true)
);

create function investigation.reject_audit_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'audit_record is append-only' using errcode = 'restrict_violation';
end
$$;

create trigger audit_record_no_update before update on investigation.audit_record
  for each row execute function investigation.reject_audit_mutation();
create trigger audit_record_no_delete before delete on investigation.audit_record
  for each row execute function investigation.reject_audit_mutation();
create trigger audit_record_no_truncate before truncate on investigation.audit_record
  for each statement execute function investigation.reject_audit_mutation();

comment on table investigation.audit_record is 'Owner: Investigation context (ADR-025 A5). Append-only audit of committed mutations.';
