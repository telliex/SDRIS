-- MVP v1 manual log import: tables owned by the Evidence context (schema `evidence`).
-- Raw log content is stored as bytea in this MVP (object storage is the target architecture and is not part of MVP v1).
-- Imports are append-only: a repeated import creates new rows and never rewrites an earlier one. Raw logs, parsed test
-- results, unparsed sections and evidence references are immutable; only a finding's decision (status) can change.
-- `case_id` columns are plain references to an Investigation case by id: no foreign key crosses the context boundary.

create table evidence.import_batch (
  id               uuid        primary key,
  method           text        not null check (method in ('ZIP_UPLOAD', 'MULTI_FILE', 'RAW_TEXT')),
  label            text,
  archive_name     text,
  created_at       timestamptz not null,
  identity_status  text        not null check (identity_status in ('UNKNOWN', 'DECLARED_UNVERIFIED')),
  serial_number    text,
  part_number      text,
  rejected_entries jsonb       not null default '[]'::jsonb,
  case_id          uuid
);

create table evidence.imported_log (
  id                    uuid        primary key,
  batch_id              uuid        not null references evidence.import_batch (id),
  source_kind           text        not null check (source_kind in ('PASTED_TEXT', 'UPLOADED_FILE', 'ZIP_ENTRY')),
  name                  text        not null,
  archive_name          text,
  size_bytes            integer     not null check (size_bytes >= 0),
  sha256                text        not null check (sha256 ~ '^[0-9a-f]{64}$'),
  content               bytea       not null,
  line_count            integer     not null check (line_count >= 0),
  recognized_line_count integer     not null check (recognized_line_count >= 0),
  detected_kinds        jsonb       not null default '[]'::jsonb,
  status                text        not null check (status in ('ANALYZED', 'UNSUPPORTED')),
  duplicate_of_log_id   uuid        references evidence.imported_log (id),
  created_at            timestamptz not null
);
create index imported_log_batch_idx on evidence.imported_log (batch_id);
create index imported_log_sha256_idx on evidence.imported_log (sha256);

create table evidence.parsed_test_result (
  id         uuid    primary key,
  log_id     uuid    not null references evidence.imported_log (id),
  stage      text    not null check (stage in ('IST', 'SAT', 'UNKNOWN')),
  test_name  text    not null,
  result     text    not null check (result in ('PASS', 'FAIL')),
  scope      text    not null check (scope in ('TEST', 'OVERALL')),
  line_start integer not null check (line_start >= 1),
  line_end   integer not null check (line_end >= line_start),
  excerpt    text    not null
);
create index parsed_test_result_log_idx on evidence.parsed_test_result (log_id);

create table evidence.unparsed_section (
  id         uuid    primary key,
  log_id     uuid    not null references evidence.imported_log (id),
  reason     text    not null,
  line_start integer not null check (line_start >= 0),
  line_end   integer not null check (line_end >= line_start),
  excerpt    text    not null
);
create index unparsed_section_log_idx on evidence.unparsed_section (log_id);

create table evidence.finding_draft (
  id               uuid        primary key,
  batch_id         uuid        not null references evidence.import_batch (id),
  log_id           uuid        not null references evidence.imported_log (id),
  rule_id          text        not null,
  origin           text        not null check (origin in ('SEL', 'DMESG', 'TEST_SUMMARY')),
  category         text        not null,
  subcategory      text        not null,
  severity         text        not null check (severity in ('CRITICAL', 'MAJOR', 'MINOR', 'INFO')),
  confidence       text        not null check (confidence in ('HIGH', 'MEDIUM', 'LOW')),
  description      text        not null,
  location_kind    text,
  location_label   text,
  occurrence_count integer     not null check (occurrence_count >= 1),
  limitations      jsonb       not null default '[]'::jsonb,
  status           text        not null default 'DRAFT' check (status in ('DRAFT', 'ACCEPTED', 'REJECTED')),
  status_changed_at timestamptz,
  case_id          uuid,
  created_at       timestamptz not null,
  constraint finding_location_pair check ((location_kind is null) = (location_label is null))
);
create index finding_draft_batch_idx on evidence.finding_draft (batch_id);

create table evidence.evidence_reference (
  id             uuid    primary key,
  finding_id     uuid    not null references evidence.finding_draft (id),
  log_id         uuid    not null references evidence.imported_log (id),
  content_sha256 text    not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  line_start     integer not null check (line_start >= 1),
  line_end       integer not null check (line_end >= line_start),
  excerpt        text    not null
);
create index evidence_reference_finding_idx on evidence.evidence_reference (finding_id);

create function evidence.reject_update() returns trigger language plpgsql as $$
begin
  raise exception '% rows are immutable', tg_table_name using errcode = 'restrict_violation';
end
$$;

create trigger imported_log_immutable before update or delete on evidence.imported_log
  for each row execute function evidence.reject_update();
create trigger parsed_test_result_immutable before update or delete on evidence.parsed_test_result
  for each row execute function evidence.reject_update();
create trigger unparsed_section_immutable before update or delete on evidence.unparsed_section
  for each row execute function evidence.reject_update();
create trigger evidence_reference_immutable before update or delete on evidence.evidence_reference
  for each row execute function evidence.reject_update();
