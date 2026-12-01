# S0-08 — Owner Decision Register

**Status: SPECIFICATION APPROVED (2026-11-30). IMPLEMENTATION NOT AUTHORIZED.** This register records what the Engineering Owner approved for S0-08 Synthetic Fixtures and keeps approved decisions apart from anything still proposed. Specification: [S0-08-synthetic-fixtures.md](S0-08-synthetic-fixtures.md).

- **Documentation baseline:** `1d3faf2182cb97741a3d28bd18edd0ed137f4776` (PR #18 merge), verified equal to remote `main` before this record. It is a **documentation baseline only**, not an implementation execution baseline.
- **Proposed roles (for a separate execution decision):** Implementation Executor Claude Code; Independent Reviewer Codex; Final Acceptance Authority the Engineering Owner (G-2).
- **Sources:** `CLAUDE.md` and `README.md` list "S0-08 Synthetic Fixtures" without a definition; `AGENTS.md` names `fixtures/*` as synthetic and golden test data. **The Sprint 0 Blueprint is not in the repository; nothing here is claimed as Blueprint-approved.**
- **Excluded historical PR #15** stays unmerged, unmodified and unclosed. The untracked Codex reference report is untouched.

## 1. Owner decisions (quoted)

### 1.1 Scope approval (Engineering Owner, 2026-11-30), the decisions F1 to F9, verbatim

> I, as SDRIS Engineering Owner, approve the S0-08 Scope Package for **Option 1 — Typed Deterministic Synthetic Fixtures**, subject to the constraints below.
>
> This is a Scope Approval and Specification Preparation Authorization only. It is not Implementation Authorization.
>
> ## 1. Scope Decisions
>
> Approve proposed decisions F1 through F9.
>
> In particular:
>
> - F1: TypeScript fixtures in `packages/testing`.
> - F2: Four Investigation entities and seven operation scenario categories, with expected outcome classes only.
> - F3: Workspace dependencies only; no third-party packages.
> - F4: Fixture verification tests may live in `apps/api`, using its existing test tooling.
> - F5: No SQL Business-row Seeds.
> - F6: Audit Action Category Literals may be mirrored in the testing package and checked against the authoritative public audit type.
> - F7: Principal Keys may be mirrored as literals and checked against the private identity fixtures in `apps/api`.
> - F8: Existing regression test files must remain unchanged.
> - F9: Scenarios requiring collision, maximum-version or concurrency setup must be tagged with explicit prerequisites and not executed in S0-08.

### 1.2 Specification approval and docs-only PR authorization (Engineering Owner, 2026-11-30), verbatim

> # SDRIS S0-08 — Engineering Owner Specification Approval & Docs-only PR Authorization
>
> I, as SDRIS Engineering Owner, approve the S0-08 Specification Package for **Option 1 — Typed Deterministic Synthetic Fixtures**, subject to the clarifications below.
>
> This approval authorizes documentation and specification work only. It does not authorize implementation.
>
> ## 1. Approved Baseline
>
> Repository: `telliex/SDRIS`
>
> Approved documentation baseline: `1d3faf2182cb97741a3d28bd18edd0ed137f4776`
>
> Verify that `origin/main` matches this exact SHA before proceeding.
>
> If `main` has advanced, stop and report the discrepancy.
>
> ## 2. Approved Owner Decisions
>
> Approve F1–F9 as recorded in the S0-08 Specification Package.
>
> Also approve the following new decisions:
>
> **F10 — Test-only Workspace Dependency**
>
> `@sdris/testing` may be used as a `devDependency` of `apps/api`.
>
> The production build must not import or bundle the testing package.
>
> No new third-party dependency is authorized.
>
> **F11 — Explicit Invalid-by-type Scenario Representation**
>
> S0-08 may represent inputs that intentionally violate a TypeScript Request Contract, including omitted or string-valued `expectedVersion`.
>
> However:
>
> - Valid scenarios must remain fully typed against S0-07 contracts.
> - Invalid-by-type cases must be explicitly discriminated.
> - The escape must be narrowly scoped to documented invalid cases.
> - General `unknown` or unchecked casts must not weaken the ordinary Scenario Catalogue.
> - This representation is test data only, not production runtime validation.
>
> **F12 — Positional Deterministic ID Sources**
>
> Approve per-scenario, sequence-based deterministic ID sources.
>
> - No module-global mutable counters.
> - No system-clock or random dependency.
> - Each test or scenario context receives a fresh sequence source.
> - Document the current Service and Audit ID Consumption behavior.
> - Treat the consumption table as observed implementation behavior, not a permanent public contract.
> - Do not change production service methods to accommodate synthetic IDs.
>
> ## 3. Approved Scope
>
> S0-08 includes:
>
> 1. Typed fixtures for UUT, TestAttempt, InvestigationCase and CaseTestAttemptLink.
> 2. Named scenarios for all seven Investigation operations.
> 3. Expected success or error-code outcome classes.
> 4. Deterministic UUIDv7 IDs and ISO UTC timestamps.
> 5. Symbolic references and referential-integrity checks.
> 6. Principal keys only, without identity capabilities.
> 7. Expected audit action categories, where supported by existing behavior.
> 8. Determinism, drift, safety and public type-surface verification.
>
> The corrected RU-07 `uut_already_exists` scenario is approved as a declared scenario requiring `id_collision`.
>
> The previous OC-05 mapping is not approved.
>
> ## 4. Scenario and S0-09 Boundary
>
> Scenarios requiring ID collision, maximum version or a concurrent race must retain explicit prerequisites.
>
> Scenario declarations and structural verification must not be represented as completed runtime behavior verification.
>
> No scenario execution, PostgreSQL orchestration, golden comparison, replay or full audit verification belongs to S0-08.
>
> Those activities remain outside scope and require separate authorization.
>
> ## 5. Architecture and Security
>
> Preserve: Existing Investigation Application and Domain Contracts; Existing S0-06 identity and audit boundaries; S0-07 Public Exchange Contracts; Architecture Checker Rules; Dependency Matrix; All existing regression tests.
>
> Do not introduce credentials, ActorHandle, issuer capabilities, permission lists or real customer data into public fixtures.
>
> No SQL Business-row Seeds, JSON Loader, Production Code, HTTP, Serializer, Migration or third-party dependency is authorized.
>
> ## 8. Strict Exclusions
>
> Do not: Implement fixtures or tests. Modify any production or existing test code. Modify manifests or lockfiles. Change Architecture Checker Rules or Dependency Matrix. Execute SQL business-row seeds. Merge the documentation PR. Start S0-08 Implementation. Deploy. Close existing obligations.
>
> Preserve PR #15 and the untracked Codex reference report.
>
> ## 9. Open Obligations
>
> All remain unchanged: OBL-AUD-1. OBL-SEC-1. Production Security Log retention. FU-1, FU-2 and FU-4. F2. CI assigned to S0-10.
>
> The existing S0-06 and S0-07 limitations remain in force.
>
> No merge or implementation authorization is granted.

## 2. Decision table

| #   | Decision                                                                                                                                                 | Status       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| F1  | Typed deterministic fixtures: TypeScript in `packages/testing` (Option 1)                                                                                | **APPROVED** |
| F2  | Four Investigation entities and seven operation scenario categories, with expected outcome classes only                                                  | **APPROVED** |
| F3  | Workspace dependencies only; no third-party packages                                                                                                     | **APPROVED** |
| F4  | Fixture verification tests may live in `apps/api`, using its existing test tooling                                                                       | **APPROVED** |
| F5  | No SQL business-row seeds                                                                                                                                | **APPROVED** |
| F6  | Audit action category literals may be mirrored in the testing package and checked against the authoritative public audit type                            | **APPROVED** |
| F7  | Principal keys may be mirrored as literals and checked against the private identity fixtures in `apps/api`                                               | **APPROVED** |
| F8  | Existing regression test files remain unchanged                                                                                                          | **APPROVED** |
| F9  | Collision, maximum-version and concurrency scenarios are tagged with explicit prerequisites and are not executed in S0-08                                | **APPROVED** |
| F10 | `@sdris/testing` may be a `devDependency` of `apps/api`; the production build must not import or bundle it; no third-party dependency                    | **APPROVED** |
| F11 | Inputs that intentionally violate a request contract (omitted or string `expectedVersion`) are explicitly discriminated, narrowly scoped, test data only | **APPROVED** |
| F12 | Per-scenario sequence-based deterministic id sources; no global counters, clock or randomness; the consumption table is observed behavior                | **APPROVED** |

Also approved: the corrected scenario RU-07 (`uut_already_exists`, requires `id_collision`). **Not approved:** the earlier OC-05 mapping.

## 3. Authorization state

| Item                                    | State                                          |
| --------------------------------------- | ---------------------------------------------- |
| S0-08 scope and specification           | **APPROVED**; recorded by this change          |
| S0-08 implementation                    | **NOT AUTHORIZED**                             |
| S0-08 implementation execution baseline | **NOT APPROVED** (documentation baseline only) |
| Merge of the documentation PR           | **NOT AUTHORIZED**                             |
| S0-08 acceptance or closure             | **NOT RECORDED**                               |

## 4. Exclusions (not approved)

Implementation of fixtures or tests; any production or existing-test change; manifest or lockfile changes; checker or dependency-matrix changes; SQL business-row seeds; a JSON loader or generator; HTTP, serializers, migrations, real authentication; scenario execution, PostgreSQL orchestration, golden comparison, replay and full audit verification (S0-09, separately authorized); deployment.

## 5. Obligations preserved (none closed)

OBL-AUD-1 **OPEN**; OBL-SEC-1 **OPEN**; Production Security Log retention **OUTSTANDING**; FU-1, FU-2 and FU-4 **TRACKED**; F2 not implemented; CI assigned to S0-10. The S0-06 and S0-07 limitations remain in force: types are not runtime validation, no production serializer, mapper or HTTP binding exists, and there is no process-startup claim.
