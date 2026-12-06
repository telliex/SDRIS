# ADR-025 and S0-05 — Engineering Owner Approval Checklist

> **Status snapshot note (added 2026-11-17).** Statements in this document that ADR-025 and Amendments A1 to A4 are `PROPOSED` (or not yet accepted) describe the state when the document was written, **before** the status transitions of commits `bec7381` to `93baa76` (2026-11-17). They are dated snapshots and are not updated by status commits. **The current status of each record is its own `Status` line in `docs/adr/ADR-025-postgresql-persistence-architecture.md`** (ADR-025 also in the ADR README index). This note changes no other content and does not change this document's own status. Statements that the S0-05 Architecture Acceptance or Closure is `DRAFT` or pending describe the state before the Engineering Owner decisions of 2026-11-17 recorded in the acceptance record (section 12) and the closure record (section 7); the current status of those two records is their own `Status` line.

**Status of this checklist:** a working document for the Engineering Owner. It records evidence and open points; it
approves nothing. **Each document's own Status line is authoritative; statements about status in this checklist are dated snapshots (at the refresh of commit `a99699c` no document below was marked ACCEPTED; the Phase 3 status transitions came later).** A document changes status only after the Engineering Owner's
explicit written approval is recorded in that document's sign-off block below, and the status change is then made in its own
commit.

**State of the repository when this checklist was refreshed (snapshot, commit `a99699c`):** S0-05 is merged into `main` (PR #6, merge commit `f8bb094`,
final implementation `2c11d93`, merge authorised by the Engineering Owner). Merge is not acceptance: the S0-05 Architecture
Acceptance and closure are **pending** (see section 7), and ADR-025 and A1 to A4 are **PROPOSED**. S0-06 is not started.

**Documents covered**

| #   | Document                                                               | Current status                                                                               | Where                                                                       |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1   | ADR-025 — PostgreSQL Persistence Architecture and Migration Governance | ACCEPTED                                                                                     | [ADR-025](ADR-025-postgresql-persistence-architecture.md), sections 1 to 17 |
| 2   | Amendment A1 — Persistence dependency policy for S0-05                 | ACCEPTED                                                                                     | same file, "Proposed Amendment A1"                                          |
| 3   | Amendment A2 — Dedicated composition entry point (revises A1 Rule 3)   | ACCEPTED                                                                                     | same file, "Proposed Amendment A2"                                          |
| 4   | Amendment A3 — Test-only entrypoints                                   | ACCEPTED                                                                                     | same file, "Proposed Amendment A3"                                          |
| 5   | Amendment A4 — Compiled runtime packaging                              | ACCEPTED                                                                                     | same file, "Proposed Amendment A4"                                          |
| 6   | S0-05 Domain Specification                                             | APPROVED WITH CHANGES (Owner, [final approval v1.0](../specs/S0-05-final-owner-approval.md)) | [specification](../specs/S0-05-investigation-aggregate-foundation.md)       |
| 7   | S0-05 Architecture Acceptance record                                   | DRAFT, pending Owner sign-off                                                                | [acceptance record](../specs/S0-05-architecture-acceptance.md)              |
| 8   | S0-05 Closure record                                                   | DRAFT, closure pending                                                                       | [closure record](../specs/S0-05-closure-record.md)                          |
| 9   | Amendment A5 — Investigation-owned audit persistence (S0-06)           | ACCEPTED                                                                                     | same file, "Proposed Amendment A5"                                          |
| 10  | ADR-026 — Evidence Context Persistence Dependencies                    | ACCEPTED                                                                                     | [ADR-026](ADR-026-evidence-persistence-dependencies.md)                     |

ADR-024 is outside this checklist (also PROPOSED). Supporting documents: the
[gap analysis](../specs/S0-05-gap-analysis.md), the
[Owner Decision Register](../specs/S0-05-owner-decision-register.md), the
[proposed persistence policy](../specs/S0-05-proposed-persistence-policy.md) and the
[FailureObservation removal plan](../specs/S0-05-failureobservation-removal-plan.md).

**Effective order and workflow** (the workflow, with its phases, is defined once, in "Approval workflow" at the end of this checklist; the [decision package](ADR-025-decision-package.md) section 1.1 gives the reasons): each record is approved separately and
takes effect only from its own recorded approval. Only two dependencies are binding: ADR-025 may be accepted first, with
**Decision 5 recorded as still CONDITIONAL until A2 is ACCEPTED**; and **A2 takes effect only after A1 is ACCEPTED**, because it
revises A1 Rule 3. A3 and A4 are independent. Suggested reading order: 1, 2, 3, 4, 5. The specification (6) is already approved.

**Governance questions for the Owner (decide before approving)**

- [x] Are accepted amendments folded into the ADR-025 text, or kept as named amendments? **Answered by the final approval,
      section 6:** preserve them as independently traceable records and document the effective policy of each approved one.
- [x] Does approving ADR-025 leave the amendments PROPOSED until each is approved separately? **Answered by the final approval,
      section 6:** yes; approval of ADR-025 does not approve A1 to A4, and domain approval does not imply ADR approval.

**Evidence baseline (fresh clone of `2c11d93`, merged as `f8bb094`):** `check:structure`, `check:architecture` (17 packages,
78 files, 10 public type surfaces, 0 notes; 33 valid and 133 invalid fixtures; 30 type-surface tests), `lint`, `format:check`,
`typecheck`, `build` exit 0; `pnpm test` 261 root plus 60, 31, 38 and 1 per workspace; `pnpm db:test` against PostgreSQL 16.14:
database 53, API 43, compiled runtime 4; migration checksum of `0001` (`c9add3b0…`) equals `main`, `0002` is `b4914ddb…`. No CI
exists yet (S0-10), so all results are local. **OPEN-1: RESOLVED — OWNER CONFIRMED (2026-11-17)**, release state of `0002` (no non-personal database environment applied it; acceptance record section 8).

---

## 1. ADR-025 — PostgreSQL Persistence Architecture and Migration Governance

Commits: `4dddcbc`, `8b4a2b0` (Decision 5 text), `9f792cd` (index). Related: ADR-024.

| Decision (section)                                    | What approval would make binding                                                  | Evidence                                                                                                                                                                                 | Owner confirms |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1. Drizzle ORM and PostgreSQL (3)                     | Drizzle as the one query layer; SQL files authoritative                           | Spike on real PostgreSQL in `docs/architecture/persistence.md` section 1 (Kysely 0.29 is ESM-only, TS1479 with the CommonJS API)                                                         | ☐              |
| 2. SQL migration governance (4)                       | Numbered, checksummed, immutable, ordered, atomic, serialised, exit codes         | Runner with advisory lock; `CHECKSUM_MISMATCH`, `MISSING_FILE`, `OUT_OF_ORDER`; transaction-control scanner and `standard_conforming_strings` pin, with differential and invariant tests | ☐              |
| 3. Ten-schema baseline (5)                            | Nine contexts plus `system`; ownership rules; deferrals listed                    | Migration `0001`; ownership map; Retrieval schema and audit/outbox ownership explicitly deferred                                                                                         | ☐              |
| 4. Infrastructure dependency policy (6)               | Dependency inversion; forbidden dependencies; checker enforcement                 | S0-03 checker rules and fixtures                                                                                                                                                         | ☐              |
| 5. UnitOfWork and TransactionContext (7), conditional | The infrastructure-owned abstraction stays until validated with a real repository | Validated in S0-05 (A2.6): unchanged contracts sufficed, a context-owned `TransactionScope` port was added; **remains conditional**                                                      | ☐              |
| 6. Module-owned repository adapters (8)               | Context-owned adapters under `src/infrastructure/**`                              | Implemented through A1 and A2 for Investigation                                                                                                                                          | ☐              |
| 7. Audit, outbox, atomic persistence (9)              | Atomicity as a requirement; implementation deferred                               | Capability shown with test-only tables; no workflow implemented                                                                                                                          | ☐              |
| 8. Optimistic concurrency and idempotency (10)        | Version predicate; database-enforced uniqueness                                   | Real-PostgreSQL tests including a deterministic stale writer and concurrent idempotent inserts                                                                                           | ☐              |
| 9. drizzle-kit (11)                                   | Deferred                                                                          | Not adopted                                                                                                                                                                              | ☐              |
| 10. Database testing and CI (12)                      | Real PostgreSQL integration tests are mandatory evidence; CI job belongs to S0-10 | Local runs only; **no CI gate yet**                                                                                                                                                      | ☐              |
| 11. Reset safety (13)                                 | Local and test targets only                                                       | Code guard and negative tests, run before any connection                                                                                                                                 | ☐              |
| Security and dependencies (14)                        | 22 existing audit findings are not waived                                         | `pnpm audit --prod`: all in `apps/api` and `apps/web`, none in `@sdris/database`; **separate triage still pending**                                                                      | ☐              |

**Open points to read before approving**

- Decision 5 stays **CONDITIONAL until A2 is ACCEPTED**; the Owner should decide whether a shared transaction contract is ever
  wanted (A2.6 recommends waiting for a second context). If ADR-025 is accepted first, record Decision 5 as still conditional.
- Section 10 says a missing row may be distinguished from a stale version "where required"; today the adapter reports both as a
  conflict. The proposed policy (S0-05 persistence policy, section 6) distinguishes them.
- Section 17 follow-ups: CI (S0-10), Retrieval schema, audit/outbox/inbox/jobs ownership, dependency-vulnerability triage remain open.

**Sign-off**

Decision: ☐ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED ☑ **APPROVED WITH CONDITIONS** (the Owner's wording; no change to the record's text is required)

Changes required: none (no change to the record's text is required).

Conditions and notes recorded by the Owner (non-text):

- Decision 5 remains CONDITIONAL, as written, until A2 becomes effective. This is the Owner's explicit record that ADR-025 takes effect with that condition open; it is satisfied later through A2's effective-policy record, not by editing ADR-025.
- Decision 7 (audit, outbox, atomic persistence) remains deferred; table ownership and workflow are not decided.
- OBL-SEC-1 (the 22 dependency advisories) remains open and is not waived; accepting ADR-025 is not security acceptance.

Owner statement, quoted from the project conversation of 2026-11-17:

> ADR-025 — APPROVED WITH CONDITIONS
> Accept the persistence architecture and migration governance.
> Decision 5 remains CONDITIONAL until A2 becomes effective.
> Decision 7 remains deferred.
> OBL-SEC-1 remains open and is not waived.

Approver (Engineering Owner): Engineering Owner, by explicit instruction in the project conversation (recorded by Claude Code). Date: 2026-11-17. Recorded in (link or commit): this checklist, section 1; commit `docs(adr): record the Owner decision on ADR-025`.

This records the decision only: ADR-025 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept <record>`; its SHA is added by the step 4 commit): `bec73812e1509abc63ca275df282fddc1b4e35a0`

---

## 2. Amendment A1 — Persistence dependency policy for S0-05

Commits: `658bbf1`; fixes `b450740`, `83a5df1`, `986b65e`; rules `6491ca8`.

| Item                                                                                                                          | Evidence                                                                          | Owner confirms |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------- |
| Global Infrastructure (`infrastructure/*`) and Context Infrastructure (`modules/<context>/src/infrastructure/**`) terminology | `module-boundaries.md`                                                            | ☐              |
| Rule 1: Drizzle and `@sdris/database` only from allowlisted Context Infrastructure                                            | Fixtures 23 to 28e, 31 to 32c                                                     | ☐              |
| Rule 2: domain, application and public stay database-independent                                                              | Fixtures 27 to 27g                                                                | ☐              |
| Rule 3: dependencies point inward, full-path (as revised by A2)                                                               | Fixtures 29 to 29g and 51 to 51f; Codex finding on helper barrels confirmed fixed | ☐              |
| Rule 4: Global Infrastructure does not import business modules, no exception mechanism                                        | Invalid fixtures 25b and 30 to 30c                                                | ☐              |
| Rule 5: source path plus one central allowlist, no manifest system                                                            | `dependency-matrix.json` `contextInfrastructure` (Investigation only)             | ☐              |
| Rule 6: cross-context private-import restrictions unchanged                                                                   | Fixtures 32 to 32c, existing S0-03 fixtures                                       | ☐              |
| Rule 7: `@sdris/database` only through its published entrypoint                                                               | Fixtures 31 to 31d                                                                | ☐              |

**Open points:** directory names under `src/` carry architectural meaning (A1.5); intra-module layering beyond Rule 3 is not
covered; the Investigation allowlist entry was reviewed with the S0-05 adapter work, which the Owner's final approval authorised and which is merged; A1 itself remains PROPOSED.

**Sign-off**

Decision: ☑ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED

Changes required: none (no change to the record's text is required).

Owner statement, quoted from the project conversation of 2026-11-17:

> A1 — APPROVED
> Accept the persistence dependency policy and context infrastructure allowlist.

Approver (Engineering Owner): Engineering Owner, by explicit instruction in the project conversation (recorded by Claude Code). Date: 2026-11-17. Recorded in (link or commit): this checklist, section 2; commit `docs(adr): record the Owner decision on A1`.

This records the decision only: A1 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept <record>`; its SHA is added by the step 4 commit): `e4b318b95660bc1e8ebaf0a2a3f092e7c3e9c5c3`

---

## 3. Amendment A2 — Dedicated composition entry point (revises A1 Rule 3)

Commits: `e605988` (rules), `a2d2a1f` (type surfaces), `938e1a8` (opaque handle), `6150498`, `1cd4530`, `841f70b` (ADR text).

| Item                                                                                                                                       | Evidence                                       | Owner confirms |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | -------------- |
| **A2 revises A1 Rule 3**: `src/composition/**` may also import same-context infrastructure                                                 | Fixtures 29f and 29g still fail; V1 to V5 pass | ☐              |
| `src/composition/**` is a separate zone; only composition may import it                                                                    | Fixtures 40 to 40e, 51 to 51f                  | ☐              |
| Exactly one extra entrypoint, `@sdris/<context>/composition` to `src/composition/index.ts`                                                 | Fixtures 48 to 48e                             | ☐              |
| Only listed composition roots may import it (package and path); initial: `apps/api/src/composition/**` for Investigation, no `apps/worker` | Fixtures 44 to 47e; `compositionRoots` policy  | ☐              |
| Composition imports the database contract only as a type, never Drizzle                                                                    | Fixtures 41 to 42b                             | ☐              |
| Composition exposes factories and contracts, not adapters (including local re-exports)                                                     | Fixtures 43 to 43g                             | ☐              |
| Explicit factory return types; public type surface verified with the compiler and a real `.d.ts`                                           | `type-surface.mjs`, 30 tests, mutation checks  | ☐              |
| `PersistenceHandle` is opaque                                                                                                              | Unit tests and the non-opaque detection case   | ☐              |
| Decision 5 evaluation (A2.6) and the recommendation to keep a context-owned `TransactionScope`                                             | `persistence.md` section 8 and ADR-025 A2.6    | ☐              |

**Dependency:** A2 takes effect only after A1 is ACCEPTED (it revises A1 Rule 3); A2's own approval record states how A2.6 satisfies ADR-025 Decision 5's condition; ADR-025's text is not edited. **Open points:** one equivalent mutant (package check implied by the path check); type surfaces verify declared types, not
behaviour; each context currently owns its own `TransactionScope` copy; adapter tests must live under `src/infrastructure/**`.

**Sign-off**

Decision: ☐ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED ☑ **APPROVED WITH CONDITIONS** (the Owner's wording; no change to the record's text is required)

Changes required: none (no change to the record's text is required).

Conditions and notes recorded by the Owner (non-text):

- A2 becomes effective only after A1 is accepted (an ordering condition, enforced by the order of the Phase 3 Status commits).
- A2.6 supplies the evaluation satisfying ADR-025 Decision 5 once A2 becomes effective; per the Approval workflow this is recorded in A2's section of the effective-policy file, and ADR-025 is not edited.

Owner statement, quoted from the project conversation of 2026-11-17:

> A2 — APPROVED WITH CONDITIONS
> Accept the dedicated composition entry point and revision to A1 Rule 3.
> A2 becomes effective only after A1 is accepted.
> A2.6 supplies the evaluation satisfying ADR-025 Decision 5 once A2 becomes effective.

Approver (Engineering Owner): Engineering Owner, by explicit instruction in the project conversation (recorded by Claude Code). Date: 2026-11-17. Recorded in (link or commit): this checklist, section 3; commit `docs(adr): record the Owner decision on A2`.

This records the decision only: A2 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept <record>`; its SHA is added by the step 4 commit): `ac66482e95b958323cd4d46e6bb0141605e63e68`

---

## 4. Amendment A3 — Test-only entrypoints

Commits: `17f3ab6` (policy), `4af1348` (ADR text).

| Item                                                                                                              | Evidence                                                                  | Owner confirms |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------- |
| Central `testOnlyEntrypoints` policy; initially `@sdris/database` `./testing`                                     | `dependency-matrix.json`                                                  | ☐              |
| Only recognised test files (`*.test.*`, `*.spec.*`, `__tests__/`) and listed `approvedPaths` (none)               | Valid fixtures 30 to 30f (accept) and invalid fixtures 60 to 60p (reject) | ☐              |
| Protection covers the entrypoint **and the directory behind it**                                                  | Fixtures 60k, 60l                                                         | ☐              |
| Covers package name, subpath, alias, re-export, dynamic import, require, type-only, relative path, self-reference | Fixtures 60 to 60m                                                        | ☐              |
| No separate testing workspace package                                                                             | Scope statement                                                           | ☐              |

**Open points:** "recognised test file" is a naming convention, so a production file named `*.test.ts` would pass; the helper
still ships in the package's `dist` as a published entrypoint (clarified in the A3 and A4 text: A3 restricts imports, not
physical inclusion).

**Sign-off**

Decision: ☑ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED

Changes required: none (no change to the record's text is required).

Conditions and notes recorded by the Owner (non-text):

- Scope note: the restrictions do not imply runtime isolation or exclusion from compiled dist output.

Owner statement, quoted from the project conversation of 2026-11-17:

> A3 — APPROVED
> Accept the test-only entrypoint restrictions.
> These restrictions do not imply runtime isolation or exclusion from compiled dist output.

Approver (Engineering Owner): Engineering Owner, by explicit instruction in the project conversation (recorded by Claude Code). Date: 2026-11-17. Recorded in (link or commit): this checklist, section 4; commit `docs(adr): record the Owner decision on A3`.

This records the decision only: A3 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept <record>`; its SHA is added by the step 4 commit): `66b24159ed297929e880ec1ec0722909b2052ecc`

---

## 5. Amendment A4 — Compiled runtime packaging

Commits: `02bc8a3`, `7889c29`, `994dc46`, `4af1348` (ADR text).

| Item                                                                                                                                      | Evidence                                                     | Owner confirms |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------- |
| `shared-kernel`, `database`, `investigation` build independently with `tsc` to `dist/`                                                    | `tsconfig.build.json` files; `pnpm build`                    | ☐              |
| Entrypoints are `{ sdris-source, types, default }`; `main`, `types`, `typesVersions` and the entrypoint set unchanged                     | Manifests                                                    | ☐              |
| The checker requires `types` and `default` to be the exact dist mirror, rejects other conditions                                          | Fixtures 40 and 70 to 70i                                    | ☐              |
| Repository tooling resolves source (`tsx --conditions`, `customConditions`, workspace `paths` for type surfaces) and needs no prior build | `pnpm test` and `typecheck` pass from a clone with no `dist` | ☐              |
| Plain-Node smoke test against real PostgreSQL, no tsx                                                                                     | `pnpm test:runtime`, 4 tests, mutation-checked               | ☐              |

**Open points / trade-offs:** each package needs a build before running outside `tsx`; the source condition must be passed
wherever source resolution is wanted; the API itself is still started with `tsx` in development; no bundling or publish
pipeline; the smoke test needs PostgreSQL (not in CI until S0-10).

**Sign-off**

Decision: ☑ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED

Changes required: none (no change to the record's text is required).

Conditions and notes recorded by the Owner (non-text):

- Scope note: production deployment readiness is not implied.

Owner statement, quoted from the project conversation of 2026-11-17:

> A4 — APPROVED
> Accept the compiled runtime packaging policy.
> Production deployment readiness is not implied.

Approver (Engineering Owner): Engineering Owner, by explicit instruction in the project conversation (recorded by Claude Code). Date: 2026-11-17. Recorded in (link or commit): this checklist, section 5; commit `docs(adr): record the Owner decision on A4`.

This records the decision only: A4 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept <record>`; its SHA is added by the step 4 commit): `218bb6157f32f20954804740f0be388cb2c40b24`

---

## 5A. Amendment A5 — Investigation-owned audit persistence (S0-06)

Commits: `7989422` (ADR text, drafted as PROPOSED for S0-06). The amendment text is frozen from the first Status change of its record.

| Item                                                                                                                                                                                  | Evidence                                                                                      | Owner confirms |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------- |
| Ownership: the Investigation context owns its audit writer, port, adapter and audit table; no shared Audit Context, package or cross-context audit table                              | A5 rule 1; [S0-06 specification](../specs/S0-06-authentication-audit-foundation.md) section 4 | ☐              |
| Schema: the audit table lives in PostgreSQL schema `investigation`; columns, actions and details are defined by the approved S0-06 specification                                      | A5 rule 2; specification 4                                                                    | ☐              |
| Committed state changes only: exactly one authoritative record per committed change; no-ops, validation, conflict, authentication or authorization failures and rollbacks create none | A5 rule 3; specification 5                                                                    | ☐              |
| Same transaction through the Investigation-owned `TransactionScope` and the `PersistenceHandle` adapter; a missing or invalid token is an error                                       | A5 rule 4; specification 4.2 and its rollback verifications (S0-06 WP-04, WP-05, NOT_RUN)     | ☐              |
| Fail closed once audit is mandatory                                                                                                                                                   | A5 rule 5; specification 6                                                                    | ☐              |
| Append-only at the database level; role separation and tamper-evidence stay production obligations (OBL-AUD-1)                                                                        | A5 rule 6; specification 4.7                                                                  | ☐              |
| No change to the A1 or A2 allowlists; everything listed under "Remains deferred" stays deferred; Decision 7 text unchanged                                                            | A5 rule 7 and its deferral list                                                               | ☐              |

**Open points / trade-offs:** fail-closed audit makes the audit table a hard availability dependency; the append-only guard binds application defects, not a privileged database role; production role separation, DDL restriction, tamper-evidence, retention and the Security Log retention disposition stay open obligations; all S0-06 runtime evidence is NOT_RUN.

**Sign-off**

Decision: ☑ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED

Changes required: none (no change to the record's text is required).

Conditions and notes recorded by the Owner (non-text):

- C13 remains mandatory: no alternative to A5 exists.
- A5 does not expand beyond the approved Investigation audit scope and keeps every existing deferral.
- A5 is not effective before its Status commit; approval of A5 does not authorize S0-06 implementation, and implementation authorization remains CLOSED.

Owner statement, quoted from the project conversation of 2026-11-24 (instruction "SDRIS S0-06 — Formal Engineering Owner Approval and ADR Acceptance"; reviewed HEAD `a83406987d336fd6767ca00dcd432198572acedb`):

> D5 — APPROVED: Audit Ownership and ADR-025 A5
> Approve Investigation-owned audit persistence in the investigation PostgreSQL schema.
> Approve the reviewed ADR-025 Amendment A5 through the existing ADR lifecycle.
> C13 remains mandatory.

Approver (Engineering Owner): Engineering Owner, by explicit instruction in the project conversation (recorded by Claude Code). Date: 2026-11-24. Recorded in (link or commit): this checklist, section 5A; commit `docs(adr): record the Owner decision on A5`. The S0-06 decisions D1 to D9 are recorded in the [S0-06 decision register](../specs/S0-06-owner-decision-register.md), section 6.1.

This records the decision only: A5 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept <record>`; its SHA is added by the step 4 commit): `ee82f5f284827d20c9dd14326c99ca4eeee09de7`

**Historical ratification of the A5 lifecycle execution (ADR governance G-2, decision GD-3).** Added by a later commit; the
statements above are unchanged and remain the record of what happened when.

_What happened, stated without softening._ The four lifecycle commits below were **executed by Claude Code**, under the Owner's
written instruction of 2026-11-24 ("SDRIS S0-06 — Formal Engineering Owner Approval and ADR Acceptance"), **while ADR governance G-2 was
not in force**. At that time the README said "Only the Engineering Owner changes `PROPOSED` to `ACCEPTED`" and A5's Approval bullet
said "Claude Code does not perform these steps". The commits carry the Owner's configured Git identity and a Claude co-author
trailer; Git identity is not evidence of who executed them. **They are not described here as having been compliant when executed.**
The procedural deviation is part of the record.

| Commit    | Operation                                                                | Executed by                                     |
| --------- | ------------------------------------------------------------------------ | ----------------------------------------------- |
| `83da8a3` | A5 decision recorded in this checklist (section 5A)                      | Claude Code, on the Owner's written instruction |
| `c3132f3` | A5 effective-policy section appended                                     | Claude Code, on the Owner's written instruction |
| `ee82f5f` | A5 Status transition (`PROPOSED` to `ACCEPTED`) and its checklist mirror | Claude Code, on the Owner's written instruction |
| `1a23a0c` | Status commit SHA backfill (step 4)                                      | Claude Code, on the Owner's written instruction |

**Owner decision (quoted from the Owner's written instruction of 2026-11-24, "SDRIS — G-2 Governance Adoption and A5 Historical
Ratification"):**

> GD-3 — A5 Historical Ratification: APPROVED PATH A. The Engineering Owner expressly ratifies the execution procedure of the
> following four commits, subject to a valid governance and ratification mechanism: 83da8a3 — A5 approval checklist. c3132f3 — A5
> effective policy. ee82f5f — A5 Status transition. 1a23a0c — A5 Status SHA backfill. Original reviewed HEAD:
> a83406987d336fd6767ca00dcd432198572acedb. The substantive approval of D1–D9 and A5 remains unchanged. This ratification applies
> only to the four named commits and their execution procedure. It does not extend to any other historical operation. Preserve the
> original commit identities if valid ratification is available.

**Record of the ratification:**

- _Original substantive approval:_ Engineering Owner, 2026-11-24, against reviewed HEAD `a83406987d336fd6767ca00dcd432198572acedb` (unchanged; not
  re-dated). _Ratification and G-2 decision date:_ 2026-11-24, later in the same conversation; neither is back-dated.
- _Scope:_ the **execution procedure of the four named commits only**. It does not extend to any other operation, changes no A5
  rule, and does not authorize implementation, merge or any expansion of A5's scope.
- _Governance basis:_ a separate, explicit and bounded Owner decision of the kind G2-10 requires, taken by the authority over both
  the README conventions and the A5 record, after ADR governance G-2 was adopted by commit `26d06f5` ("docs(adr): record G-2
  delegated execution governance decision"; the adoption basis and its stated limit are in Phase 0 - ADR governance G-2). G-2 itself
  does not legitimize these commits; this decision does. Commit identities are preserved, with no revert and no re-execution.
- _Historical execution actor:_ Claude Code. _Execution agent recording this ratification:_ Claude Code (Claude Sonnet 5.5), under
  the GD-4 authorization, execution-start HEAD `e7e6c820b602b63e199c027819fc2d66a3528fa6`. Decision authority: Engineering Owner.
- _Content checks made by the executing agent (not independent verification):_ `ee82f5f` changed only the A5 Status line and this
  checklist's row 9 mirror; the A5 text differs from the draft `7989422` only on that Status line; `1a23a0c` records the full SHA of
  `ee82f5f`; the effective-policy A5 section restates the seven A5 Rules without adding a rule; Decision 7 and A1 to A4 are
  unchanged against `ae7dc51`.
- _Independent verification status:_ **PENDING.** One consolidated independent verification of the G-2 adoption and this
  ratification is required before documentation integration resumes.
  **Completed later: see the independent verification record in "Phase 0 - ADR governance G-2".**

---

## 5B. ADR-026 — Evidence Context Persistence Dependencies (MVP v1)

Commits: `4de3250dba2a49c202ea5a3a31b6da3bc436d204` (ADR text, drafted as PROPOSED). The ADR-026 sections 1 to 4 are frozen from the first Status change of its record. This section records ADR-026 in the existing checklist mechanism; it concerns no other record, and the sections above are unchanged.

| Item                                                                                                                                                                              | Evidence                                          | Owner confirms |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------- |
| Evidence owns Evidence persistence; the `evidence` schema is read and written only by `modules/evidence/src/infrastructure/**` behind an application-layer port                   | ADR-026 section 2, items 1 and 2                  | ☑              |
| Only Evidence Context Infrastructure may use `@sdris/database` and `drizzle-orm`; domain, application and public code stay persistence-free                                       | ADR-026 section 2, item 2; section 3              | ☑              |
| `@sdris/evidence/composition` is importable only by `@sdris/api`, only from `apps/api/src/evidence/**`; it exposes factories and contracts, never the adapter or driver types     | ADR-026 section 2, item 3; section 3              | ☑              |
| The API never issues SQL against `evidence.*` tables                                                                                                                              | ADR-026 section 2, item 4                         | ☑              |
| No module-to-module edge, no shared utility package, no checker change; `case_id` stays a plain reference with no cross-context foreign key; Investigation ownership is unchanged | ADR-026 section 2, items 5 and 6                  | ☑              |
| No cross-module or production-security exception, no object-storage decision, no authentication or audit design                                                                   | ADR-026 section 2, item 7; section 4, last bullet | ☑              |

**Open points / trade-offs:** MVP raw log bytes live in PostgreSQL (`bytea`) with immutability triggers; object storage, production authentication of the import API, audit of finding decisions and retention stay open decisions; OBL-AUD-1 and OBL-SEC-1 are unaffected and remain open.

**Sign-off**

Decision: ☑ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED

Changes required: none (the Owner approved the text without substantive changes).

Conditions and notes recorded by the Owner (non-text):

- The approval is not a blanket authorization to change architecture rules.
- It authorizes exactly the two dependency-matrix additions of ADR-026 section 3, executed after the Status commit.
- It does not override a tool-enforced permission restriction: if the editing environment denies a write, execution stops.

Owner statement, quoted from the project conversation of 2026-12-06 (instruction "SDRIS MVP v1 — Engineering Owner ADR-026 Acceptance and G-2 Delegated Execution Authorization"):

> ADR-026: Evidence Context Persistence Dependencies — ACCEPTED. Decision authority: SDRIS Engineering Owner. Authorized executor: Claude Code. Execution mode: Owner-authorized delegated execution under ADR governance G-2. Decision date: December 6, 2026. The Engineering Owner has reviewed the complete ADR-026 text supplied in the project conversation and approves it without substantive changes. The approved decision authorizes the exact Evidence infrastructure and composition dependencies specified in ADR-026 section 3. This is not blanket authorization to change architecture rules.

Approver (Engineering Owner): Engineering Owner, by explicit written instruction in the project conversation (recorded by Claude Code). Date: 2026-12-06. Recorded in (link or commit): this checklist, section 5B; commit `docs(adr): record the Owner decision on ADR-026`.

**Delegated execution record (ADR governance G-2, principle G2-06):**

- _Decision authority:_ SDRIS Engineering Owner. _Executing actor:_ Claude Code (Claude Sonnet 5.5), execution mode: Owner-authorized delegated execution under G-2. _Authorization reference:_ the Owner instruction of 2026-12-06 quoted above. Git author identity is not evidence of Owner approval.
- _Reviewed content:_ commit `4de3250dba2a49c202ea5a3a31b6da3bc436d204`, ADR-026 file blob `2a6696d52703d89674b2622e0bad285381afbfaa`. _Execution-start HEAD:_ `4de3250dba2a49c202ea5a3a31b6da3bc436d204` (branch `feat/mvp-v1-manual-log-ingestion`). _Upstream `main` baseline:_ `be6613a2deb683c0f7c2ec5cb208da707aed57ef`, which is the branch's merge base; the branch is not merged into `main`.
- _Permitted operations (closed list):_ record this decision; create the ADR-026 effective-policy record; change the ADR-026 Status line and its mirrors; record the Status commit SHA; add the two dependency-matrix entries of ADR-026 section 3. _Exclusions:_ any other ADR or matrix change, checker changes, push or merge, workflow or settings changes, production use.
- _Baseline checks made by the executing agent before any change (not independent verification):_ `4de3250` resolves to the full SHA above; HEAD equals it; the ADR-026 file in the working tree is identical to its content at `4de3250`; its Status was PROPOSED; no ADR-026 text existed in the approval checklist or the effective-policy file; the working tree held no tracked changes; `git merge-base HEAD origin/main` equals the `main` baseline. The executing agent compared the file with the ADR text the Owner had selected in the editor (sections 1 to 5) by reading, and found no difference; this comparison is not independent.
- _Independent verification status:_ **PENDING.** One consolidated independent verification of this governance transaction is required (G2-07). The executing agent's own checks are not independent verification. The result will be recorded here when it exists; nothing is recorded as verified before then.

This records the decision only: ADR-026 stays PROPOSED until its Status commit (Approval workflow, Phase 3). No effective-policy record exists yet.

Status commit (subject `docs(adr): accept ADR-026`; its SHA is added by the step 4 commit): `d3c259882a7dd29f6aee7ba9fbd8e0b0d21d61bc`

**Independent verification record, ADR-026 (G2-07), appended after the transaction.** The earlier "PENDING" and "stays PROPOSED / no effective-policy record exists yet" statements above are dated snapshots written by step 1 and are not edited.

- _Verifier:_ a separate Claude Code agent instance with no part in executing the transaction, working read-only from the repository artifacts, instructed by the executing agent at the Owner's request ("obtain the independent G-2 verification"). It is independent of the executing context but is **not** the Engineering Owner and **not** the Codex reviewer; the Owner may require a further review.
- _Range verified:_ `4de3250dba2a49c202ea5a3a31b6da3bc436d204..` the branch HEAD at that time (transaction commits `b75ff00`, `81ae157`, `d3c2598`, `b3663b6`, `da5b5a6`, then three MVP code commits that touch no governance file).
- _Result:_ **PASS WITH FINDINGS.** Ordering, commit scope, unchanged ADR-026 sections 1 to 5, README and checklist mirrors, the recorded Status SHA, the effective-policy content, the exactly-two-entry matrix diff (no checker change, `moduleDependencies` unchanged) and `pnpm check:architecture` all passed.
- _Findings:_ (1) the step 1 text of this section still says ADR-026 "stays PROPOSED" and that no effective-policy record exists (true when written; now superseded by the Status commit); (2) the ADR-026 Date line still reads "(proposal)"; (3) `tests/architecture/boundaries.test.mjs` tests "the committed policy authorises only the Investigation context, and nothing else" and "...exactly apps/api/src/composition/** for Investigation, and no worker" fail because the matrix now also authorizes Evidence; updating them needs a separate Owner disposition and has not been done; (4) the Owner quote recorded in this section was transcribed by the executing agent and cannot be confirmed from repository artifacts alone.

---

## 6. S0-05 Domain Specification

Commit: `0252689`. **The Engineering Owner approved this specification WITH CHANGES** (Q1) in the
[final approval v1.0](../specs/S0-05-final-owner-approval.md), which supersedes every earlier approval draft and addendum.
The specification, the register, the persistence policy and the removal plan are updated to it; the register's
[consistency check](../specs/S0-05-owner-decision-register.md) lists the contradictions found and resolved, and its
traceability table maps each decision to implementation and tests. Domain approval does not approve any ADR (final approval
section 6): the gates below concern the ADRs and the final acceptance.

| Gate before approval                                                                                   | State                                                                                                                                                                                       | Owner confirms |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| All ten questions answered in the register                                                             | done (final approval v1.0)                                                                                                                                                                  | ☑              |
| The answers written into the specification, register, persistence policy and removal plan              | done, contradictions checked                                                                                                                                                                | ☐              |
| Scope confirmed: UUT, TestAttempt, InvestigationCase, CaseTestAttemptLink; FailureObservation deferred | done (Q8)                                                                                                                                                                                   | ☑              |
| Removal plan for FailureObservation approved (Q8)                                                      | done, executed (`4425dca`)                                                                                                                                                                  | ☑              |
| Persistence and identity policy approved (no implicit uniqueness or normalisation)                     | updated to the final approval                                                                                                                                                               | ☐              |
| ~~ADR-025 and A1 to A4 approved first (the specification section 6 depends on A1 and A2)~~             | **Historical condition, superseded by the final approval** (section 6 keeps the ADRs independent; the specification is already APPROVED WITH CHANGES). ADR decisions are tracked separately | n/a            |
| Acceptance criteria 1 to 12 still read correctly after the amendments                                  | open: Owner confirms                                                                                                                                                                        | ☐              |

**Separate tracks (each decided on its own record; none implies another):**

| Track                                     | State                                                                                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| S0-05 specification approval              | **Done** (APPROVED WITH CHANGES, final approval v1.0)                                                      |
| S0-05 architecture acceptance and closure | **Pending Owner** (acceptance record section 12; closure record gates, classification proposed)            |
| ADR-025 and A1 to A4, each individually   | **Independent**, tracked in sections 1 to 5 (snapshot at `a99699c`: PROPOSED; see each Status line)        |
| S0-06 start prerequisites                 | As listed in the [readiness summary](../specs/S0-06-readiness-summary.md), section 5; no earlier exception |

**State of the acceptance criteria:** 1 to 10 are met by the implementation and the merged evidence (criteria 7 and 8 by A4 and
A3); 11 is satisfied (the Codex review of the final head `2c11d93` reported no major issue, comment 6911729542); 12, the
Owner's architecture acceptance, is **pending**. The migration-governance condition of the final approval (section 4) is satisfied for the release state of `0002` by Owner
confirmation: **OPEN-1: RESOLVED — OWNER CONFIRMED (2026-11-17)** (acceptance record section 8).

**Sign-off**

Decision: ☐ APPROVED ☐ APPROVED WITH CHANGES ☐ REJECTED

Changes required: ______________________________________________

Approver (Engineering Owner): ______________ Date: __________ Recorded in: ______________

_Note: the Owner's decision on the specification is already recorded in the final approval v1.0, and the specification's own Status line was set in `814e8d3`. This block stays blank unless the Owner wants a separate sign-off here; the new workflow below applies to ADR-025 and A1 to A4 only._

---

## 7. S0-05 Architecture Acceptance and closure

Records: [acceptance record](../specs/S0-05-architecture-acceptance.md) and [closure record](../specs/S0-05-closure-record.md),
both DRAFT. Status ladder: IMPLEMENTATION MERGED (yes); TECHNICAL ACCEPTANCE RECOMMENDED (yes);
ARCHITECTURE ACCEPTANCE PENDING OWNER SIGN-OFF; CLOSURE PENDING.

**Proposed classification only — not yet confirmed by the Owner.** Proposed closure gates: G1 sign-off of the acceptance record;
G2 disposition of the four MINOR findings; G3 OPEN-1, which is **satisfied by the Owner's environment confirmation of 2026-11-17** (decision S0-05-OPEN-1; no waiver used; a
general acceptance sign-off would not have satisfied it); G4 this checklist refreshed. The ADR decisions above are tracked separately and are
proposed as **not** closure gates.

**Sign-off** (Engineering Owner only; not completed by this draft)

Architecture acceptance: ☐ ACCEPTED ☐ ACCEPTED WITH CONDITIONS ☐ NOT ACCEPTED

Approver (Engineering Owner): ______________ Date: __________ Recorded in: ______________

---

## Outstanding obligations (not approval gates)

| ID        | Obligation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Due                                  | State |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----- |
| OBL-SEC-1 | Security triage of the **22 production dependency advisories** (10 high, 10 moderate, 2 low, 0 critical, `pnpm audit --prod`, 2026-11-17; detail in the [decision package](ADR-025-decision-package.md) section 3.1): determine reachability, review patched versions and compatibility, record remediation or an **explicit Owner risk acceptance**, re-run the audit. No exemption exists, no framework upgrade has been performed, and any major-version upgrade needs separate Owner approval (`CLAUDE.md` section 4). | **Before any production deployment** | open  |

This is **not** an approval gate for ADR-025, A1 to A4, the S0-05 closure or S0-06. **Accepting an ADR is not security acceptance**
(ADR-025 section 14): approving any record in this checklist neither accepts nor waives these advisories.

---

## Approval workflow (authoritative)

Applies to ADR-025 and to each of A1 to A4. Fixed before it starts: the editorial corrections are committed (`07f1068`), and
**no approval is inferred** from anything in this repository. Every commit has one purpose; no commit mixes steps or records or
includes code.

**Order.** The Owner chooses the order of acceptance, subject to two dependencies only: ADR-025 may go first (Decision 5 then
stays CONDITIONAL), and **A2 only after A1 is ACCEPTED**. A3 and A4 are independent.

### Phase 0 - G-1 (resolved)

**G-1 is RESOLVED: the Engineering Owner approved Option A on 2026-11-17.** The ADR and each amendment are independently
governed records within one file; changing an individual amendment's Status line (and its mirrors) is a permitted lifecycle
transition even after ADR-025 is accepted; this does not permit editing previously accepted rules, rationale, constraints or
decision text, and a substantive change needs a new amendment or a superseding ADR. The conventions are recorded in the ADR
README by the commit `docs(adr): record G-1 amendment lifecycle interpretation`. G-1 therefore no longer blocks effective-policy
or Status commits; the prerequisites of Phase 1 and Phase 2 still apply.

### Phase 0 - ADR governance G-2: Owner-authorized delegated execution (adopted)

"ADR governance G-2" (not the S0-06 review gap G-2). **Decision authority:** Engineering Owner. **Recorded:** 2026-11-24, by Claude Code
under the Owner's written authorization below. The ten principles (G2-01 to G2-10) are recorded in the [ADR README](README.md).

**Owner decisions (quoted from the Owner's written instruction of 2026-11-24, "SDRIS — G-2 Governance Adoption and A5 Historical
Ratification", issued against execution-start HEAD `e7e6c820b602b63e199c027819fc2d66a3528fa6`):**

> GD-1 — G-2 Delegated Execution: APPROVED. Adopt ADR governance G-2 — Owner-authorized Delegated Execution. The Engineering Owner
> retains exclusive decision and approval authority. Claude Code may execute mechanical governance operations under explicit,
> bounded and recorded Owner authorization. Delegation transfers execution authority, never decision authority.
>
> GD-2 — Adoption Mechanism and Policy Precedence: APPROVED M1. Adopt G-2 through the existing G-1 governance mechanism: ADR README
> conventions; Approval checklist Phase 0; Recorded Engineering Owner decision and authorization; Existing decision-package
> references where required. Subject to valid adoption under the existing governance framework, G-2 expressly supersedes
> conflicting earlier procedural requirements concerning who may execute ADR lifecycle operations. This supersession is limited to
> execution authority. It does not modify any substantive architecture decision, rule, constraint, rationale or technical
> contract. Preserve historical ADR wording, including A5's original procedural sentence. Do not rely on an informal
> reinterpretation of the original sentence.

GD-3 (the A5 historical ratification) is a separate decision, recorded in section 5A. GD-4 is the execution authorization below.

**Adoption basis (the authority arises from the existing framework and the Owner's decision, not from G-2 itself):**

1. _Decision authority._ Governance changes are reserved to the Engineering Owner: [AGENTS.md](../../AGENTS.md) sections 2 and 15,
   CLAUDE.md section 1 ("not authorized to independently change fundamental SDRIS architecture or domain governance rules"), and
   the README rule that only the Owner decides ADR acceptance. The decision is the Owner's explicit written decision above.
2. _Mechanism._ M1 is the mechanism by which G-1 was adopted (an Owner decision recorded in the README conventions, a Phase 0
   entry here and the decision package, [decision package](ADR-025-decision-package.md) sections 10.3 and 11).
3. _Recording by an agent._ No document excludes an agent from recording an Owner governance decision in the README or this
   checklist. The A5 sentence "Claude Code does not perform these steps" concerns A5's approval, effective-policy and Status
   steps, and the G-1 decision was recorded by an agent-made commit on the same pattern. Claude Code records this decision only
   because the Owner explicitly instructed it to (CLAUDE.md section 1 is therefore respected).
4. _Limited supersession._ The decision does not edit A5 or any accepted ADR text (README: "Do not edit an accepted ADR in place");
   it states who may **execute**, prospectively, and leaves every architectural rule untouched. **Stated limit:** no repository
   document defines precedence between an Owner governance decision recorded in the README and a frozen amendment's procedural
   sentence; this decision is the Owner's resolution of that point, made as the authority over both, and it is submitted to the
   consolidated independent verification below instead of being treated as self-evident.
5. _Prospective only._ Adoption validates no earlier operation (G2-10); see section 5A for the separate ratification.

**Execution authorization (GD-4 in the Owner's words: "Claude Code is authorized to: 1. Adopt G-2 through M1. 2. Record the approved
A5 historical ratification through Path A. 3. Complete the three previously identified editorial corrections. 4. Synchronize directly
affected governance and traceability references. 5. Create the required docs-only commits. 6. Run existing verification checks. 7. Prepare one consolidated independent Codex verification handoff."), recorded in the G2-03 format:**

| Field                                       | Value                                                                                                                                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner decision and statement                | GD-1 to GD-4, quoted above and in section 5A                                                                                                                                                                                           |
| Target record or task                       | ADR governance G-2 adoption; A5 historical ratification (section 5A); three editorial corrections                                                                                                                                      |
| Authorized executor                         | Claude Code (Claude Sonnet 5.5)                                                                                                                                                                                                        |
| Permitted operations                        | The seven operations listed in GD-4; docs-only commits staged by explicit path                                                                                                                                                         |
| Reviewed content SHA / execution-start HEAD | `a83406987d336fd6767ca00dcd432198572acedb` / `e7e6c820b602b63e199c027819fc2d66a3528fa6`                                                                                                                                                |
| Exclusions                                  | Merge, squash, rebase, force push, fetch, push and PR during this phase, architecture contract changes, implementation, deployment, edits to A5 or any accepted ADR text, edits to AGENTS.md or CLAUDE.md, the suspended Owner runbook |
| Completion and verification                 | Documentation commits only; existing checks run; one consolidated independent verification (Codex) before documentation integration resumes                                                                                            |

**Execution attribution (G2-06).** Decision authority: Engineering Owner. Execution agent: Claude Code. Execution mode:
Owner-authorized delegation. Reviewed baseline and execution baseline: as above. **Independent verification status: PENDING** (the
executing agent's own checks are not independent verification).

**Independent verification record (added after the verification; the PENDING statements above describe the state when this
decision and the ratification were recorded).** Reviewer: Codex. Disposition: **READY TO RESUME DOCUMENTATION INTEGRATION**. Verified
HEAD: `fca6038adaf64a99cca887da79d2516d5279463f`. Scope: the consolidated governance verification of the G-2 adoption (commit `26d06f5`), the A5 historical ratification
(`59397ea`) and the editorial synchronization (`fca6038`), as requested in the verification prompt. Conclusions reported by the reviewer:
(1) M1 validly adopts G-2 under the existing governance framework; (2) G-2 validly establishes a prospective procedural supersession
limited to execution authority; (3) Path A validly ratifies the execution of the four named A5 lifecycle commits (`83da8a3`, `c3132f3`,
`ee82f5f`, `1a23a0c`); (4) decision authority and execution attribution are accurate; (5) the approved technical contracts and the
original commit identities are intact; (6) the three commits stay within the Owner-authorized scope; (7) documentation integration may
resume, with no additional ADR and no personal Owner re-execution required for this transaction. Results reported by the reviewer:
workspace structure PASS; 261 bootstrap and architecture tests passed, 0 failed; tracked Markdown formatting PASS; Git diff checks
against both baselines PASS; the only broader formatting warning is the untracked reference report; implementation and runtime
verification NOT_RUN. This record was supplied to the executing agent in the Owner's instruction and is recorded here as reported; no
reviewer signature, timestamp or report location is stated, and none is invented. **The reviewer did not review the commit that
records this verification result.** Implementation authorization remains CLOSED and S0-06 NOT STARTED.

### Phase 1 - record the Owner's decisions (all five, before any Status commit)

For each record R, one commit `docs(adr): record the Owner decision on <R>`, touching only R's sign-off block in this checklist,
filled from an **explicit, quoted Owner statement** (decision, conditions, approver, date, where recorded). The implementation
engineer never fills it unprompted. What happens next depends on the decision:

| Decision recorded     | Consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| APPROVED              | R continues to Phase 3                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| APPROVED WITH CHANGES | The required changes are made in `docs/adr/`**before the first Status commit** (Phase 2), in a commit `docs(adr): apply the Owner's required changes to <R>`, and the Owner confirms in writing, in R's sign-off block, that they are satisfied. A condition that is not a text change must be satisfied before Phase 3, **or the Owner explicitly records that R takes effect with the condition open**, and R's effective-policy entry then states the open condition |
| REJECTED              | R stops: no effective-policy entry, no Status commit. The README has no REJECTED status value, so R stays PROPOSED unless the Owner separately decides how to mark it. Records that depend on R are re-opened (A2 depends on A1; ADR-025 Decisions 4 to 6 depend on A1 and A2) and cannot proceed                                                                                                                                                                       |

Because the ADR-025 file is frozen after its first Status commit, **all five decisions are recorded, and every required text
change applied, before the first Status commit.**

### Phase 2 - one-off preparation, before the first Status commit

1. The required changes of any APPROVED WITH CHANGES record, if any (see above).
2. **Snapshot wording (done in the governance-consistency commit):** the ADR-025 header line that listed the amendments as
   PROPOSED and the opening sentence of this checklist no longer state a status; they point to each record's own Status line, so
   no summary statement has to be maintained after a Status change (exact wording in decision package section 10.4).

### Phase 3 - for each accepted record R, in the Owner's order

| Step | Commit subject                                                | Touches only                                                                                                                                                                                                               |
| ---- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2    | `docs(adr): add the effective policy of <R>`                  | `docs/adr/ADR-025-effective-policy.md`: created by the first such commit, afterwards **append-only** (a new section per record, earlier sections never edited)                                                             |
| 3    | `docs(adr): accept <R>`                                       | **R's Status line** and the mirrors of that same value: the ADR README index row (ADR-025 only) and R's "Current status" cell in this checklist. Nothing else                                                              |
| 4    | `docs(adr): record the status commit of <R> in the checklist` | Only R's sign-off field "Status commit" (the SHA of step 3 cannot be known inside step 3). Always its own commit, made right after step 3 (rule 7 fixes the A1 and A2 sequence), never merged into another record's step 1 |

**Rules.**

1. **The effective-policy file is a traceability summary, not an ADR.** It has no Status of its own: each section takes effect
   only with the Status commit of the record it summarises ("in force from the Status commit of R; not in force before it"), so
   sections of different records legitimately have different effective dates. Its header states the document type, Decision
   Owner, Scope and Related documents. It says what is in force and under which conditions (for A2: after A1) and adds
   traceability, **never a new rule**. If it ever disagrees with the ADR text, the ADR text prevails.
2. **Accepted decision text is not edited.** After the first Status commit the ADR-025 file changes only by the Status line (and
   mirrors) of the record being accepted. A1 to A4 text is frozen from `07f1068` (plus any Phase 2 required changes). A change of
   substance afterwards needs a new ADR or a superseding revision, never an edit.
3. **Status mirrors are limited to step 3.** Apart from each record's own Status line and the two designated mirrors (the ADR
   README index row and the record's "Current status" cell in this checklist's table), every statement about a status is a
   **dated snapshot**: the acceptance record, the closure record, the readiness summary, the decision package and this
   checklist's prose included. Each record's Status line is authoritative, and status commits do not update snapshots.
4. **Decision 5.** Its historical wording stays CONDITIONAL in ADR-025 for good. A2.6 provides the evaluation. The condition is
   satisfied when A2 is in force, through A2's section of the effective-policy file. ADR-025 is never rewritten.
5. **Security.** Approving a record is not security acceptance; see OBL-SEC-1 above.
6. **S0-06 does not start** until the Engineering Owner has signed off the S0-05 acceptance and closed S0-05; there is no
   earlier exception. No merge or push is authorised by this checklist.
7. **A1–A2 controlled governance batch** (approved by the Engineering Owner). The A1 and A2 transitions are performed as exactly
   four commits, in this fixed order:
   1. the A1 Status transition commit (`docs(adr): accept A1`);
   2. the A1 Status commit SHA backfill commit (step 4 for A1);
   3. the A2 Status transition commit (`docs(adr): accept A2`);
   4. the A2 Status commit SHA backfill commit (step 4 for A2).

   These four commits constitute one controlled governance batch. **The A1 SHA backfill is the only permitted intervening commit
   between the A1 and A2 Status transitions.** No unrelated commits, deployments, releases or architectural changes may occur
   during the batch. A1 and A2 remain independently governed records, and each becomes effective only upon its own Status
   transition commit. The architecture checker already enforces the A2-expanded Rule 3; the temporary discrepancy between A1's
   effective policy and the checker's behaviour is acknowledged and is **not authorisation to activate A2 early**. If any step
   fails, stop and report the issue; do not skip, reorder or automatically repair the sequence. This rule does not change the
   approval dependencies of ADR-025, A3 or A4. The effective-policy commits of A1 and A2 (step 2) are already made and are not part
   of the batch.

8. **Execution of the mechanical steps (ADR governance G-2).** The Owner decides; the Phase 1 recording and the Phase 3 steps are
   executed either by the Owner personally or, prospectively, by an agent under a recorded Owner authorization in the G2-03 format
   (see "Phase 0 - ADR governance G-2" and the [ADR README](README.md)). An agent never decides, and the independent verification of
   G2-07 applies to each material bounded governance transaction. This rule changes no order or content of the steps above.
