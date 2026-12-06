# ADR-026 — Effective Policy (traceability summary)

- **Document type:** effective-policy summary (derived). **This is not an ADR and has no Status of its own.**
- **Date:** 2026-12-06
- **Decision Owner:** SDRIS Engineering Owner
- **Scope:** ADR-026 (Evidence context persistence dependencies, MVP v1)
- **Related:** [ADR-026](ADR-026-evidence-persistence-dependencies.md), [approval checklist](ADR-025-approval-checklist.md) section 5B,
  [ADR-025 effective policy](ADR-025-effective-policy.md) (A1 and A2, the precedent; not modified by this file), [ADR README](README.md)
  (conventions "Effective-policy records" and "Status statements")

## How to read this file

- **Append-only.** Follows the convention of the ADR README: added after the Owner's decision is recorded in the approval checklist
  and before the record's Status commit.
- **In force only from the Status commit of ADR-026** (the commit whose subject is `docs(adr): accept ADR-026`), and **not in force
  before it.** This file states no current status; the ADR's own Status line is authoritative.
- **It adds traceability, never a rule.** If it ever disagrees with the ADR text, **the ADR text prevails.**

---

## ADR-026 — Evidence Context Persistence Dependencies

**In force from:** the Status commit `docs(adr): accept ADR-026` (not before it).

### Owner decision

**ACCEPTED**, decided by the Engineering Owner on 2026-12-06 and recorded in the approval checklist, section 5B (commit subject
`docs(adr): record the Owner decision on ADR-026`), without substantive change to the text. Executed by Claude Code under ADR
governance G-2, against reviewed content `4de3250dba2a49c202ea5a3a31b6da3bc436d204` (ADR-026 blob
`2a6696d52703d89674b2622e0bad285381afbfaa`) and the same execution-start HEAD. The approval is not blanket authority to change
architecture rules.

### Applicable rules

Source: the ADR-026 text, section 2 (the ADR text prevails).

1. **Evidence schema ownership.** The `evidence` schema is read and written only by the Evidence module's Context Infrastructure
   (`modules/evidence/src/infrastructure/**`), behind a port defined in the Evidence application layer.
2. **Context Infrastructure allowlist.** Only that infrastructure may use `@sdris/database` and `drizzle-orm`; domain, application
   and public code stay persistence-free.
3. **Restricted API composition root.** `@sdris/evidence/composition` may be imported only by `@sdris/api`, only from
   `apps/api/src/evidence/**`, and exposes factories and contracts only.
4. **No direct API SQL.** The API never issues SQL against `evidence.*` tables.
5. **No module-to-module dependency.** `moduleDependencies` stays empty; no shared utility package; no checker change.
6. **No cross-context foreign key.** `case_id` columns are plain references; Investigation ownership and its contracts are unchanged.

### Dependencies and activation conditions

- **Follows the precedent** of ADR-025 A1 and A2 for Investigation (both ACCEPTED). It does not modify or extend them.
- The two dependency-matrix entries of ADR-026 section 3 are applied in a **separate commit after the Status commit**; before that
  commit `pnpm check:architecture` still rejects the Evidence adapter.
- It does not authorize implementation beyond what the Owner's MVP v1 instructions authorize, and it authorizes no merge.

### Status transition that activates this policy

The `Status` bullet of ADR-026 changes from `PROPOSED` to `ACCEPTED`, in the commit whose subject is `docs(adr): accept ADR-026`.
That commit changes the Status bullet, the lifecycle metadata that would otherwise state that the text was never reviewed, the
ADR-026 row of the ADR README index, and the row 10 "Current status" cell of the approval checklist. ADR-026 sections 1 to 4 are not
edited.

### Limitations and deferred obligations (unchanged by ADR-026)

- **Outstanding decisions:** authentication and authorization of the import API; audit of finding decisions; retention; and the move
  of raw evidence to object storage (MVP v1 stores raw bytes in PostgreSQL with immutability triggers).
- **OBL-AUD-1** and **OBL-SEC-1** stay open and are not waived. **Accepting an ADR is not security acceptance.**
- Independent G-2 verification of the acceptance transaction is recorded in the approval checklist, section 5B, when it exists.
