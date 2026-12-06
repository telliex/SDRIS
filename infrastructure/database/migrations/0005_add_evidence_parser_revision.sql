-- Parser revision of an immutable analysis (AGENTS.md section 6: parser results are versioned interpretations).
-- Each imported log records the revision of the Evidence rules that actually analysed it; its parsed test results, unparsed
-- sections and finding drafts trace to that revision through their existing log id.
--
-- Rows that exist before this migration were analysed by a revision that was never recorded, so they cannot be given one
-- honestly: they receive the explicit value 'legacy-unknown'. The value is applied as a column default only for the
-- existing rows (a constant default is stored in the catalogue, no row is rewritten and the immutability trigger is not
-- involved) and the default is DROPPED in this same migration, so a future insert that does not state its revision fails
-- instead of being silently labelled with a revision it did not execute.

alter table evidence.imported_log
  add column parser_revision text not null default 'legacy-unknown';

alter table evidence.imported_log
  alter column parser_revision drop default;

alter table evidence.imported_log
  add constraint imported_log_parser_revision_not_blank check (btrim(parser_revision) <> '');

comment on column evidence.imported_log.parser_revision is
  'Revision of the Evidence parsing rules that produced this log''s analysis; ''legacy-unknown'' for rows imported before it was recorded. Immutable with the row.';
