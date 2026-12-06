# ADR-026: Evidence Context Persistence Dependencies

- **Status:** ACCEPTED — accepted by the Engineering Owner on 2026-12-06, without substantive change to the text, through Owner-authorized
  delegated execution under ADR governance G-2 (decision record: approval checklist section 5B; effective policy:
  `ADR-026-effective-policy.md`). Reviewed content: commit `4de3250dba2a49c202ea5a3a31b6da3bc436d204`. Accepting an ADR is not
  security acceptance.
- **Date:** 2026-12-06 (proposal)
- **Decision Owner:** SDRIS Engineering Owner
- **Scope:** MVP v1 manual log ingestion (`feat/mvp-v1-manual-log-ingestion`); the Evidence bounded context only
- **Related:** ADR-025 (Amendments A1 and A2: persistence dependency policy and dedicated composition entry point), AGENTS.md sections
  3, 4 and 6, `scripts/architecture/dependency-matrix.json`
- **Implementation reference:** the dependency-matrix entries of section 3 are applied in the commit that follows the Status commit;
  the Evidence adapter is MVP v1 work on branch `feat/mvp-v1-manual-log-ingestion`.

## 1. Context

MVP v1 imports server logs and stores the import, the raw log content, parsed results, finding drafts and evidence references.
AGENTS.md section 4 assigns raw artifacts, parsing, normalized records and evidence anchors to the **Evidence** context
(`evidence` PostgreSQL schema, created by migration 0001). The Evidence module (`modules/evidence`) has so far had no persistence.

The architecture checker denies, by default, any module use of `@sdris/database` and `drizzle-orm` and any composition entrypoint
import. Investigation received its exceptions through ADR-025 A1/A2 and the matrix entries for `@sdris/investigation`.

## 2. Decision

1. **Evidence owns Evidence persistence.** The tables of the `evidence` schema are written and read only by the Evidence module's
   Context Infrastructure (`modules/evidence/src/infrastructure/**`), behind a port defined in the Evidence application layer.
2. **Allowed persistence dependencies.** Only `modules/evidence/src/infrastructure/**` may use the workspace package
   `@sdris/database` and the external package `drizzle-orm`. Domain, application and public code stay persistence-free.
3. **One composition root.** `@sdris/evidence/composition` is the only entrypoint that exposes a factory; it may be imported only by
   `@sdris/api`, and only from `apps/api/src/evidence/**`. The composition entrypoint exposes factories and contracts, never the
   adapter, Drizzle or driver types (as for Investigation, ADR-025 A2).
4. **The API does not own Evidence writes.** The API validates requests, enforces transport limits and calls the Evidence service. It
   never issues SQL against `evidence.*` tables.
5. **Precedent, not a new rule.** This applies to Evidence the same pattern already accepted for Investigation. It adds no
   module-to-module dependency edge (`moduleDependencies` stays empty), no new shared utility package and no change to the checker.
6. **Case references stay references.** `case_id` columns in the `evidence` schema hold an Investigation case id as a plain value.
   No foreign key crosses the context boundary, and Evidence never reads or writes Investigation tables. Investigation ownership
   and its domain contracts are unchanged.
7. **Not created by this decision:** no cross-module exception, no production-security exception, no object-storage decision (the
   MVP stores raw log bytes in PostgreSQL; evidence immutability triggers protect them), no authentication or audit design.

## 3. Exact dependency-matrix change (applied only after acceptance)

File `scripts/architecture/dependency-matrix.json`; existing entries are preserved unchanged.

```json
// under "contextInfrastructure"
"@sdris/evidence": {
  "workspacePackages": ["@sdris/database"],
  "externalPackages": ["drizzle-orm"]
}

// under "compositionRoots"
"@sdris/evidence": {
  "packages": ["@sdris/api"],
  "paths": ["apps/api/src/evidence/**"]
}
```

## 4. Consequences

- `pnpm check:architecture` passes for the Evidence adapter only with these entries; the checker itself is not modified.
- The migration `0004_create_evidence_import_tables.sql` is appended (no applied migration is edited), and the two exact
  migration-list assertions in the existing integration tests gain the new file name.
- Evidence rows of a repeated import are appended, never overwritten; raw logs, parsed results, unparsed sections and evidence
  references are immutable by trigger. Only a finding's decision status may change.
- A future move of raw evidence to object storage, or any production authentication of the import API, needs its own decision.

## 5. Acceptance procedure (ADR governance G-2)

Acceptance requires the Engineering Owner to review this text. The mechanical steps after that decision, which an explicitly
authorized agent may execute under G-2 (G2-02, G2-03): record the Owner decision in the approval checklist, append the
effective-policy section, change this Status line and the index row, then apply the matrix change of section 3. This record is not an
authorization and states no reviewed content SHA; the Owner's acceptance message must supply them.
