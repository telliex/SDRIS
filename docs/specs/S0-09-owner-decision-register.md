# S0-09 — Owner Decision Register

**Status: SPECIFICATION PROPOSED FOR INDEPENDENT REVIEW. IMPLEMENTATION NOT AUTHORIZED.** This register records the Engineering Owner decisions for S0-09 Golden Test Harness. Specification: [S0-09-golden-test-harness.md](S0-09-golden-test-harness.md).

- **Specification baseline:** `e20a4a135ce3432a9e64f1a55c7df0b656044de3` (PR #20 merge), verified equal to remote `main` before this record. It is a documentation baseline, not an implementation execution baseline.
- **Sources:** `CLAUDE.md` and `README.md` list "S0-09 Golden Test Harness" without a definition. **The Sprint 0 Blueprint is not in the repository; nothing here is claimed as Blueprint-approved.**
- **Excluded historical PR #15** stays unmerged, unmodified and unclosed. The untracked Codex reference report is untouched.

## 1. Decisions D1 to D10

Approved in the Owner's scope approval (readiness assessment review) and confirmed, without expansion, by the authorization quoted in section 2.

| #   | Decision                | Disposition                                                                                                                                                                                                                            | Specification section |
| --- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| D1  | Harness location        | Approved: `apps/api/src/composition/golden/`. No change to architecture checker rules or the dependency matrix.                                                                                                                        | 3, 16                 |
| D2  | Execution strategy      | Approved: the real Investigation Service with isolated PostgreSQL databases. Mock repositories must not replace integration-level Golden Verification.                                                                                 | 3                     |
| D3  | Setup seeding           | Approved with restrictions: hybrid. Test-local SQL seeds exact S0-08 entity states in disposable databases; the service runs the verified operation. No production SQL seeds, schema or migration change, or persistent business rows. | 4                     |
| D4  | Fixture equality        | Approved: successful reads equal the S0-08 entity DTO fixtures (ids, timestamps, versions, optional fields, links); ordering and projection rules explicit.                                                                            | 8                     |
| D5  | LA-12 concurrency       | Conditionally approved: real PostgreSQL concurrency and the row-lock technique; order-agnostic pair; one success and one repository conflict; bounded timeouts; report rather than silently drop. Gate G5.                             | 11                    |
| D6  | Audit verification      | Approved with boundary: complete committed audit rows; setup rows separate from the Scenario Audit Delta; security-event counts informational only; no obligation closed.                                                              | 10                    |
| D7  | Golden representation   | Approved: independently reviewed typed TypeScript expectations; no JSON loaders, auto-updated snapshots or acceptance of actual output as truth.                                                                                       | 5                     |
| D8  | Isolation               | Approved with measurement: a fresh migrated database per scenario, cleanup in `finally`, no deletion or truncation of the append-only audit table. Gate G4.                                                                            | 4, 12                 |
| D9  | Coverage target         | Conditionally approved: all 46 scenarios in the catalogue; LA-12 subject to G5; divergences and blockers reported; the target is not lowered silently.                                                                                 | 5, 17                 |
| D10 | Mutation and acceptance | Approved: negative controls for error codes, versions and result fields, audit rows, final state, comparison logic, order handling and a deviating executor wrapper; no production change.                                             | 13, 19                |

## 2. Authorization (Engineering Owner), verbatim

> # SDRIS S0-09 — Engineering Owner Specification Approval and Docs-only PR Authorization
>
> I, as SDRIS Engineering Owner, have reviewed the S0-09 Golden Test Harness Specification Package.
>
> I approve the proposed specification design and authorize preparation of a documentation-only Specification PR, subject to the constraints below.
>
> This is **SPECIFICATION APPROVAL AND DOCS-ONLY PR AUTHORIZATION**.
>
> It is not implementation authorization, test execution authorization, merge authorization, final acceptance or S0-09 closure.
>
> ## 1. Exact Planning Baseline
>
> Repository: `telliex/SDRIS`
>
> Approved S0-09 Specification Baseline:
>
> `e20a4a135ce3432a9e64f1a55c7df0b656044de3`
>
> Verify remote `main` equals this SHA and PR #20 is MERGED.
>
> If the baseline differs, stop and report.
>
> ## 2. Approved Owner Decisions
>
> Confirm D1–D10 as recorded in the S0-09 Specification Package.
>
> In particular:
>
> - D1: Harness under `apps/api/src/composition/golden/`.
> - D2: Real Investigation Service and PostgreSQL.
> - D3: Hybrid test-only SQL seeding.
> - D4: Exact S0-08 fixture equality for reads.
> - D5: Conditional LA-12 concurrency.
> - D6: Full committed Audit Delta verification, with security-event counts informational only.
> - D7: Independently authored typed TypeScript Golden Expectations.
> - D8: Fresh isolated database per scenario.
> - D9: Target all 46 scenarios, with LA-12 subject to G5.
> - D10: Harness-level mutations and deviating executor negative controls.
>
> No decision is expanded beyond its approved scope.
>
> ## 3. Two Approved Documents
>
> Create only:
>
> - `docs/specs/S0-09-golden-test-harness.md`
> - `docs/specs/S0-09-owner-decision-register.md`
>
> The first document contains the complete proposed architecture, scenario execution design, Golden Expectation schema, comparison layers, database lifecycle, risks, Stop Gates and acceptance criteria.
>
> The second contains the Owner decisions D1–D10, this authorization verbatim, preserved limitations and open obligations.
>
> Do not create implementation files or acceptance evidence drafts at this stage.
>
> ## 4. Required Specification Clarifications
>
> Before committing, ensure the Specification explicitly states:
>
> **G1 — Characterization First**
>
> - All ID and Clock consumption counts are observed, non-contractual behavior.
> - Runtime characterization must precede finalizing any expectations that depend on these counts.
> - If runtime behavior differs from the documented source-reading hypothesis, stop and report the exact divergence.
> - Do not silently change expected values or service behavior.
>
> **G4 — Replay Cost Gate**
>
> - The proposed two-minute threshold is indicative, not an approved execution budget.
> - Database creation and total 46-scenario execution cost must be measured before authorizing complete replay and shuffle verification.
> - The Owner must explicitly decide whether measured cost is acceptable.
>
> **G5 — LA-12 Concurrency Gate**
>
> - Require 20 consecutive successful isolated feasibility runs.
> - Each run must enforce the intended lock barrier and produce the required one-success/one-conflict result and final persisted state.
> - Any timeout, unexpected outcome or cleanup failure is a gate failure requiring an Owner report.
> - The harness may not silently omit LA-12.
>
> **Database Test-only Boundary**
>
> - `@sdris/database/testing` may be imported only from allowed test-entry files.
> - `*.fixtures.ts` helpers must receive existing database handles rather than creating databases.
> - Do not modify Architecture Checker Rules or the dependency matrix.
>
> **Audit and Security Boundary**
>
> - Keep Setup Audit Rows separate from Scenario Audit Delta.
> - Compare all approved committed audit fields.
> - Security-event counts are informational and do not close OBL-SEC-1 or Production Security Log retention.
>
> ## 5. Preserve the Approved Harness Design
>
> The proposed implementation inventory remains planning-only:
>
> - Typed Golden Expectations for all 46 scenarios.
> - Test-only request adapter and DTO projector.
> - SQL fixture seeding helpers.
> - Scenario executor and comparator.
> - LA-12 race helper.
> - Characterization, scenario, replay and unit test entry files.
> - Harness guide and acceptance evidence.
>
> Do not implement any of these files now.
>
> No new package or third-party dependency is approved.
>
> No modification of existing tests, S0-07 contracts, S0-08 fixtures, production modules, schema, migrations, checker, matrix or scripts.
>
> ## 6. Documentation Verification
>
> Before opening the PR:
>
> 1. Confirm the baseline.
> 2. Verify D1–D10 match the approved decisions.
> 3. Ensure all 46 scenarios appear in the Specification.
> 4. Verify the four L1–L4 comparison layers are explicit.
> 5. Confirm G1–G6 Stop Gates are stated.
> 6. Run Prettier against the two documents.
> 7. Run `git diff --check`.
> 8. Confirm exactly the two authorized files changed.
>
> Record verification results.
>
> No database test or Golden Harness execution is authorized.
>
> ## 7. Branch and PR
>
> Create a new documentation branch from the exact baseline:
>
> `docs/s0-09-golden-harness-specification`
>
> Commit only the two authorized files.
>
> Push normally and open a PR targeting `main`.
>
> Request Codex independent documentation review against the exact pushed HEAD.
>
> Ask Codex to focus on:
>
> - D1–D10 fidelity.
> - Consistency with S0-07 and S0-08 boundaries.
> - Complete 46-scenario coverage.
> - Characterization and Stop Gate logic.
> - Test-only import restrictions.
> - Golden Expectations independence.
> - Audit Delta and security boundaries.
> - LA-12 concurrency feasibility requirements.
> - Proposed file scope and absence of implementation changes.
>
> Do not merge the PR.
>
> ## 8. Preserved Obligations
>
> Keep open:
>
> - OBL-AUD-1.
> - OBL-SEC-1.
> - Production Security Log retention.
> - FU-1, FU-2 and FU-4.
> - F2.
> - CI assigned to S0-10.
>
> Do not modify or close PR #15.
>
> The Sprint 0 Blueprint remains unavailable.
>
> No S0-09 implementation, deployment, Golden Harness execution or Sprint 0 completion may be claimed.
>
> ## 9. Required Completion Report
>
> Return:
>
> **S0-09 SPECIFICATION PR READY FOR INDEPENDENT REVIEW**
>
> Include:
>
> - Verified baseline SHA.
> - Branch name.
> - Exact PR HEAD.
> - PR URL.
> - Changed-file inventory.
> - D1–D10 disposition.
> - G1–G6 Stop Gate summary.
> - Documentation verification results.
> - Codex review status.
> - Preserved obligations.
>
> If the approved boundaries cannot be satisfied, return:
>
> **S0-09 SPECIFICATION PREPARATION BLOCKED**
>
> Stop after reporting.
>
> No implementation or merge authorization is granted.

## 3. Clarifications recorded in the specification

- **G1** characterization first; id and clock counts are observed, non-contractual (specification 7).
- **G4** the two-minute figure is indicative, not an approved budget; cost is measured and the Owner decides (specification 12).
- **G5** 20 consecutive successful isolated feasibility runs; any timeout, unexpected outcome or cleanup failure is a gate failure; LA-12 is never silently omitted (specification 11).
- **Database test-only boundary** `@sdris/database/testing` only from test-entry files; `*.fixtures.ts` helpers receive handles; no checker or matrix change (specification 3.1).
- **Audit and security boundary** setup rows separate from the Delta; all approved committed fields compared; security-event counts informational (specification 10).
- **Stop Gates** G1 to G6 are stated in specification 15.

## 4. Preserved limitations and open obligations

- The S0-06, S0-07 and S0-08 limitations are unchanged: types are not runtime validation; there is no HTTP, production authentication or deployment; the S0-08 fixtures declare outcome classes and execute nothing.
- **Open:** OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1, FU-2, FU-4, F2 and CI (S0-10).
- The Sprint 0 Blueprint remains unavailable. PR #15 is untouched.
- No S0-09 implementation, harness execution, deployment or Sprint 0 completion is claimed.
