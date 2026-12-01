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

## 6. Specification review remediation (recorded 2026-11-30)

This section is appended and does not overwrite or change any approved decision (F1 to F12) above.

**Owner decision (Engineering Owner, quoted verbatim): "SDRIS S0-08 — Engineering Owner Authorization for Specification Review Remediation"**

> I, as SDRIS Engineering Owner, authorize focused documentation remediation of the four Codex findings on PR #19.
>
> This authorization is limited to correcting the already approved S0-08 Specification Package. It does not authorize implementation, merge or changes to the approved F1–F12 decisions.
>
> ## 2. Required Remediation
>
> **P2-1 — LA-04 Scenario Reachability**
>
> Update LA-04 so its prerequisites and `Given` entities explicitly include the referenced existing same-UUT Attempt.
>
> Confirm the Case Version, request's `expectedVersion`, Attempt reference and expected `concurrency_conflict` outcome are mutually consistent.
>
> Review LA-05 and other conflict scenarios for the same prerequisite omission.
>
> **P2-2 — Preserve F8 Existing-Test Boundary**
>
> Remove the proposal to modify `tests/architecture/type-surface.test.mjs`.
>
> Specify a new independent test file that reuses the approved `analyzeEntrypoint` mechanism without modifying an existing regression test, the checker or the dependency matrix.
>
> Update the implementation file-scope and acceptance criteria consistently.
>
> **P2-3 — Synthetic Marker Policy**
>
> Limit mandatory synthetic markers to appropriate human-readable free-text fields.
>
> Explicitly permit documented empty-string cases, UUIDv7 identifiers, ISO UTC timestamps, closed vocabulary literals, principal keys, error codes and structural references.
>
> Retain prohibitions on real customer data, credentials, tokens, production infrastructure identifiers and identity capabilities.
>
> Ensure the safety-scan rules are implementable without rejecting approved fixtures.
>
> **P3-1 — openCase ID Consumption**
>
> Update the observed ID Consumption Table to state that an authorization rejection consumes no Case ID or Audit ID.
>
> Retain the distinction between documented observed implementation behavior and a public contract.
>
> ## 3. Authorized Changes
>
> Only these existing documents may be edited: `docs/specs/S0-08-synthetic-fixtures.md`, `docs/specs/S0-08-owner-decision-register.md`. Record this remediation authorization and findings disposition in the register without overwriting existing Owner decisions.
>
> ## 5. Independent Re-review
>
> Request Codex Independent Re-review at the final PR HEAD. Ask Codex to verify all four corrections and identify any new contradictions. Report the exact reviewed SHA and the disposition of each original Finding. Do not mark a Finding resolved solely because its text was changed; retain the review history and evidence.
>
> ## 6. Strict Exclusions
>
> No fixture implementation, test implementation, package changes, lockfile changes, architecture checker modifications, migration, database operations, production behavior changes, deployment, PR merge or S0-08 closure. Do not touch PR #15 or the untracked Codex reference report. Preserve all open obligations and S0-06/S0-07 limitations.
>
> Final Specification Acceptance and Merge require separate Engineering Owner authorization.

**Findings disposition.** The original Codex review of PR #19 head `42b49ab2d748ceeb9dbb6b62607dbf504a542c1c` stays on the PR as history (inline comments 4749152555, 4749152559, 4749152562, 4749152567). A finding is **not** marked resolved by this table: the specification text was corrected, and the status below stays `CORRECTED IN TEXT, INDEPENDENT RE-REVIEW PENDING` until Codex re-reviews the corrected head.

| Finding                                                       | Where                                  | Correction in `S0-08-synthetic-fixtures.md`                                                                                                                                                                                                                                                                                                                                                         | Status                               |
| ------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| P2-1 LA-04 cannot reach the conflict without an attempt       | section 5, LA-04                       | LA-04 now gives `case.A` (version 1) and `attempt.A1` (an existing attempt of the same UUT, not yet linked) and a request that names `attempt.A1` with expected version 7; LA-05 and the other `linkAttempt` rows (LA-02, LA-03, LA-12) and the rows that need `uut.A` (GC-03, RA-08, OC-04) list their implied entities; section 7 rule 4 adds a reachability closure rule and rule 7 refers to it | CORRECTED IN TEXT; re-review pending |
| P2-2 a new test in an existing regression file contradicts F8 | sections 9 and 11, criteria 6 and 8    | the surface verification is a new independent file `tests/architecture/testing-surface.test.mjs` that imports the existing `analyzeEntrypoint`; no existing test file, the checker or the matrix is touched; the file scope and the acceptance criteria say so                                                                                                                                      | CORRECTED IN TEXT; re-review pending |
| P2-3 the synthetic-marker rule rejects approved fixtures      | section 9 and the new 9.1, criterion 5 | markers are required only on the non-empty free-text fields (`serialNumber`, `hostname`, `externalExecutionReference`); the documented empty serial and every structural literal are permitted and validated by their own form; every string must be classified; the prohibitions stay                                                                                                              | CORRECTED IN TEXT; re-review pending |
| P3-1 `openCase` consumption omits access rejections           | section 4.6                            | the `openCase` row now states that an authentication, correlation or permission rejection consumes no case or audit id, and says OC-03 consumes nothing although its UUT exists; the table remains observed behavior, not a contract                                                                                                                                                                | CORRECTED IN TEXT; re-review pending |

The scenario reachability of every row was rechecked against `investigation-service.ts` (the read order of case, attempt and UUT before the version comparison) and the existing tests, as in specification section 6.

## 7. Second specification review remediation (recorded 2026-11-30)

This section is appended and does not overwrite any approved decision (F1 to F12) or the findings history of section 6.

**Owner decision (Engineering Owner, quoted verbatim): "SDRIS S0-08 — Owner Authorization for Second Focused Specification Remediation"**

> I, as SDRIS Engineering Owner, authorize a second focused documentation remediation on PR #19, limited to the new Codex P2 finding concerning the Section 9.1 synthetic-data safety classification.
>
> ## 2. Authorized Correction
>
> Correct the Section 9.1 safety classification so all 46 approved scenarios are representable.
>
> Use field-aware validation rather than a blanket global string whitelist.
>
> Explicitly classify:
>
> 1. Synthetic-marked free-text fields.
> 2. Valid UUIDv7 identifiers and ISO UTC timestamps.
> 3. Closed structural vocabularies and reference identifiers.
> 4. Scenario metadata, including operation names, scenario classes, correlation states and request discriminants.
> 5. Intentional negative-input literals tied to named scenarios, including RA-04, RA-05, LA-06 and LA-07b.
> 6. Prose descriptions, subject to prohibited-content checks.
>
> Intentional negative inputs may only appear in explicitly declared invalid scenarios and must correspond to their approved expected error outcome.
>
> Do not permit arbitrary values in ordinary valid scenarios.
>
> Keep the existing prohibitions on real customer records, credentials, tokens, production infrastructure identifiers and identity capabilities.
>
> ## 3. Acceptance and Mutation Requirements
>
> Clarify that:
>
> - Every approved scenario must be accepted by its field-specific safety and structural policy.
> - Invalid values must remain rejected outside their documented negative scenario context.
> - Unknown string fields must not silently bypass validation.
> - The safety scan is test-local and does not constitute production runtime validation.
>
> Add a proposed mutation check showing that an invalid stage such as `FCT` introduced into a valid success scenario is detected.
>
> Also include negative checks for an unclassified metadata string and a prohibited free-text value.
>
> No implementation or execution of these tests is authorized at this stage.
>
> ## 4. Authorized File Scope
>
> Only: `docs/specs/S0-08-synthetic-fixtures.md`, `docs/specs/S0-08-owner-decision-register.md`. Record this authorization verbatim and preserve F1–F12 and the previous findings history.
>
> ## 6. Strict Exclusions
>
> No fixture implementation, test code, manifests, lockfile changes, checker modifications, database work, merge, deployment or S0-08 closure. Do not touch PR #15 or the untracked Codex report. Preserve all existing obligations and S0-06/S0-07 limitations.
>
> Specification acceptance and merge require separate Owner authorization.

**Finding and review history**

| Event                                                                                                     | Record                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex re-review of head `d90c0ee916fd583fa77e12aa2d08a32f0a1b4401` (the head after the first remediation) | one new inline finding, a **P2** (comment 4749197457): the exhaustive string whitelist of 9.1 still rejected the required negative inputs (`FCT`, `ist`, `ROOT_CAUSE`, the string `'1'`) and had no class for scenario metadata and discriminants. The four findings of section 6 were not raised again on that head; this is recorded as an observation, not as a resolution |
| Correction (this change)                                                                                  | 9.1 is rewritten as field-aware validation: a field-class table, a registry of the intentional negative literals bound to named scenarios, class and expected error, the rule that an undeclared path fails the scan, the unchanged prohibitions, the acceptance criterion 5 and the proposed negative checks                                                                 |
| Status                                                                                                    | **CORRECTED IN TEXT; INDEPENDENT RE-REVIEW PENDING.** The four earlier findings keep their section 6 status until Codex has re-reviewed the corrected head; no finding is marked resolved by the author                                                                                                                                                                       |

The scenario catalogue (46 scenarios), F1 to F12 and the file scope are unchanged.

## 8. Safety policy correction (recorded 2026-11-30)

This section is appended and does not overwrite any approved decision (F1 to F12) or the findings history of sections 6 and 7.

**Owner decision (Engineering Owner, quoted verbatim): "SDRIS S0-08 — Engineering Owner Authorization for Focused Safety Policy Correction"**

> I, as SDRIS Engineering Owner, authorize a narrowly scoped documentation correction to the new Codex P2 finding on PR #19.
>
> This is not implementation authorization or merge authorization.
>
> ## 2. Required Correction
>
> Correct Section 9.1 so that valid request field values are classified by their field-specific rules **independently of the enclosing Scenario Class**.
>
> In particular:
>
> - Valid `stage` values such as `IST` and `SAT` are permitted in all Scenario Classes where that field is applicable.
> - Valid `role` values such as `INITIAL_FAILURE` and `RETEST` are permitted in all applicable Scenario Classes.
> - Valid integer `expectedVersion` values are permitted in all applicable Scenario Classes.
> - The same principle applies to other ordinary typed request fields.
>
> Do not interpret `class: 'conflict'`, `class: 'missing_entity'` or another non-valid Scenario Class as meaning every request field must contain an invalid value.
>
> ## 3. Preserve Negative-input Exceptions
>
> Keep the narrowly scoped negative-literal registry.
>
> Intentional invalid inputs are permitted only when all of the following agree:
>
> 1. Named Scenario ID.
> 2. Exact field path.
> 3. Declared Scenario Class.
> 4. Expected Error Code.
> 5. Registered invalid value or absence condition.
>
> Preserve the documented negative-input cases, including RA-04, RA-05, LA-06 and LA-07a–e.
>
> An invalid value must remain rejected when moved into an unrelated scenario.
>
> Do not weaken the F11 invalid-by-type boundary.
>
> ## 4. Exhaustive Specification Consistency Check
>
> Before committing, create a read-only classification matrix from all 46 declared scenarios. For every scenario, check: scenario metadata; every request field and value; normal typed values; intentional invalid inputs; optional and absent fields; referenced entities; expected outcome; relevant prerequisite.
>
> Confirm each field is covered by an explicit, applicable classification rule.
>
> Report any scenario that cannot satisfy the revised rules rather than silently adding a broad exception.
>
> The specification must state that the eventual S0-08 tests will exercise this complete matrix.
>
> Also propose negative mutations for: a valid stage placed in a non-valid scenario, which must remain accepted by the field policy; an invalid stage placed in an unrelated scenario, which must be rejected; an unclassified request field, which must be rejected; an incorrect negative-input Scenario ID or Expected Error Code, which must be rejected.
>
> No code or tests may be implemented under this authorization.
>
> ## 5. Documentation and Review
>
> Record this authorization and finding disposition in the Owner Decision Register without overwriting F1–F12 or previous review history. [...] No merge, implementation, deployment or closure is authorized.
>
> If the correction requires expanding the approved scope or changing F1–F12, stop and report the blocker.

**Finding and review history**

| Event                                                           | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex review of head `38b6a8dec99fc8aa0dba2734fe1ce00307c2930d` | one new inline **P2** (comment 4749224474): the three request field classes for stage, role and `expectedVersion` applied only to valid scenarios, leaving ordinary request values of non-valid scenario classes (RA-06 `IST`, LA-04 `INITIAL_FAILURE` and `7`) unclassified, so criterion 5 could not pass with the 46 scenarios. The earlier findings were not raised again on that head; recorded as an observation, not as a resolution                                                                                                                                                                                                                             |
| Correction (this change)                                        | 9.1 classifies ordinary stage, role, `expectedVersion` and the other typed request values by field rule, in every scenario class; the negative registry now requires the five-way agreement (scenario id, exact field path, class, expected error code, registered value or absence); a new 9.2 gives the classification matrix of the 46 scenarios, the statement that the eventual tests exercise it, and the proposed negative checks; criterion 5 and the verification plan are updated                                                                                                                                                                             |
| Matrix result reported, not hidden                              | with the 9.1 rules applied to the section 5 text of `38b6a8d`, **16 scenarios could not be classified completely (19 fields)**: request fields left implicit for LA-06 to LA-10 and LA-12 to LA-14, and symbolic references missing for `case.A` with link A1 (LA-02) and for the collision entities of RU-07, RA-08 and OC-04. These were corrected by writing out every request field, adding the registry state `case.A.after_A1`, defining the `id_collision`, `version_at_maximum` and `concurrent_race` prerequisites (6.1) and making the LA-12 request an ordered pair, **not** by a broad exception. As corrected, the 46 scenarios have 0 unclassified fields |
| Status                                                          | **CORRECTED IN TEXT; INDEPENDENT RE-REVIEW PENDING.** The earlier findings keep their status; no finding is marked resolved by the author                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

The 46-scenario catalogue (ids, operations, principals, outcomes, audit categories and prerequisites), F1 to F12 and the file scope are unchanged; only the explicitness of the request and given columns and the registry state were added.

## 9. Nested entity reference classification remediation (recorded 2026-11-30)

This section is appended and does not overwrite any approved decision (F1 to F12) or the findings history of sections 6 to 8.

**Owner decision (Engineering Owner, quoted verbatim): "SDRIS S0-08 — Engineering Owner Authorization for Nested Entity Reference Classification Remediation"**

> I, as SDRIS Engineering Owner, authorize a narrowly scoped, documentation-only remediation of Codex P2 finding **4749282044** on PR #19.
>
> This authorization supersedes the previous remediation instruction targeting `38b6a8d`. That previous work is complete and must not be repeated.
>
> ## 2. Required Correction — Nested UUT References
>
> Correct Section 9.1 of `S0-08-synthetic-fixtures.md` so the field-aware safety policy explicitly classifies nested UUT references within the required entity fixtures.
>
> Include: TestAttempt entity: `uut.entityType` and `uut.id`. InvestigationCase entity: `uut.entityType` and `uut.id`. CaseTestAttemptLink entity: `uut.entityType` and `uut.id`. Nested links within InvestigationCase: `links[*].uut.entityType` and `links[*].uut.id`. All other existing nested entity reference fields required by the four approved S0-07 DTO shapes.
>
> Treat nested `uut.id` as a valid UUIDv7 identifier/reference field. Treat nested `uut.entityType` as the approved structural literal `'UUT'`.
>
> Do not introduce a blanket exception for arbitrary nested objects or arbitrary strings.
>
> Unknown or unclassified field paths must still fail the safety scan.
>
> ## 3. Extend the Exhaustive Classification Matrix
>
> Section 9.2 must cover both: 1. All 46 approved Scenario Definitions and their request/metadata fields. 2. All four required Entity Fixture Types, including every nested object and array element.
>
> Walk every leaf path in the entity fixtures, including nested UUT references inside case links. Verify: no unclassified leaf fields remain; every reference points to the intended synthetic entity; UUIDv7 and timestamp formats remain valid; the documented empty serial remains permitted; existing negative-input restrictions are unchanged; structural literals remain checked against their approved values; identity capabilities and prohibited real-world data remain excluded.
>
> Distinguish clearly between the number of scenarios checked, entity fixtures checked, and total classified field occurrences.
>
> Do not claim actual test execution. This is a specification-level classification assessment only.
>
> If any entity shape cannot satisfy the policy, report the exact field path and reason instead of silently broadening the policy.
>
> ## 4. Proposed Negative and Mutation Tests
>
> Document future mutation checks for: removing the classification for entity-side `uut.id`; replacing a nested UUIDv7 identifier with an invalid value; replacing `uut.entityType: 'UUT'` with an unsupported literal; adding an unclassified nested field; breaking a nested reference inside an InvestigationCase link. These are proposed future test checks only. No code or tests may be implemented.
>
> ## 5. Strict File Scope
>
> Only these two files may be modified: `docs/specs/S0-08-synthetic-fixtures.md`, `docs/specs/S0-08-owner-decision-register.md`. Record this authorization verbatim in the Owner Decision Register, along with the new P2 finding and its remediation status.
>
> ## 6. Verification and Independent Re-review
>
> [...] Request Codex Independent Re-review against the final pushed HEAD, specifically covering finding 4749282044 and any new classification contradiction. Do not mark the finding independently resolved before the review result is available.
>
> ## 7. Exclusions and Preserved Obligations
>
> This authorization does not permit: implementation of fixtures or tests; changes to public contracts; changes to existing Investigation or Identity behavior; SQL business-row seeds; PR merge; deployment; S0-08 Final Acceptance or Closure; starting S0-09. Preserve PR #15 and the untracked Codex reference report. All existing obligations remain open.

**Finding and review history**

| Event                                                           | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex review of head `28e6f10484a780c0d9a2bddb35444976bc8f6125` | one new inline **P2** (comment 4749282044): section 9.1 did not classify the entity-side nested `uut.id` of the TestAttempt, InvestigationCase and CaseTestAttemptLink fixtures (nor `links[*].uut.id`), so the scan could not pass the required entity fixtures and the 9.2 report of zero unclassified fields was wrong for them. The earlier findings were not raised again on that head; recorded as an observation, not as a resolution                                                             |
| Correction (this change)                                        | 9.1 classifies entity-side `uut.id` and `links[*].uut.id` as identifier/reference fields (intended entity required) and `uut.entityType` and `links[*].uut.entityType` as the structural literal `UUT`; it declares the permitted containers and states that there is no blanket exception for other nested objects or strings; 9.2 now walks the four entity fixture types and reports scenarios, entity fixtures and total occurrences separately, the proposed entity mutation checks and criterion 5 |
| Result reported, not hidden                                     | with the rules of `28e6f10`, 11 of 70 entity leaf occurrences were unclassified (all `uut.id`); with the correction 0 of 70, and 0 of 452 scenario occurrences: **46 scenarios, 11 top-level entity fixtures plus 3 nested link elements, 522 classified field occurrences in total**. No entity shape needed a broadened policy. This is a specification-level assessment by a scratch script outside the repository; no repository test exists or was executed                                         |
| Status                                                          | **CORRECTED IN TEXT; INDEPENDENT RE-REVIEW PENDING.** No finding is marked resolved by the author                                                                                                                                                                                                                                                                                                                                                                                                        |

The 46-scenario catalogue, F1 to F12 and the file scope are unchanged.

## 10. Standalone link classification remediation (recorded 2026-11-30)

This section is appended and does not overwrite any approved decision (F1 to F12) or the findings history of sections 6 to 9.

**Owner decision (Engineering Owner, quoted verbatim): "SDRIS S0-08 — Engineering Owner Authorization for Standalone Link Classification Remediation"**

> I, as SDRIS Engineering Owner, authorize a focused documentation-only remediation of Codex P2 finding **4749498658** on PR #19.
>
> This authorization targets the reviewed HEAD `4ddcb743c6b05d46f75e38278e6cb73d420e8c98`. Previous remediation instructions have already been executed and must not be repeated.
>
> ## 1. Baseline and Boundary
>
> Repository: `telliex/SDRIS`
>
> PR: https://github.com/telliex/SDRIS/pull/19
>
> Approved documentation baseline:
>
> `1d3faf2182cb97741a3d28bd18edd0ed137f4776`
>
> Reviewed HEAD:
>
> `4ddcb743c6b05d46f75e38278e6cb73d420e8c98`
>
> Branch: `docs/s0-08-scope-specification`
>
> Verify the exact baseline and PR HEAD before making changes. Stop if they have moved unexpectedly.
>
> ## 2. Required Correction
>
> Update Section 9.1 to classify standalone `CaseTestAttemptLinkDto` fields:
>
> - `caseId`
> - `attemptId`
>
> These are UUIDv7 identifier/reference fields, including when they appear on standalone `link.A1` and `link.A2` fixtures.
>
> Retain the existing rules for nested `links[*].caseId`, `links[*].attemptId`, `uut.id`, `links[*].uut.id`, and the structural `'UUT'` literal.
>
> Do not introduce an unrestricted wildcard that accepts arbitrary identifiers or nested fields.
>
> ## 3. Complete Field-path Coverage Audit
>
> Before committing, enumerate the full set of actual leaf paths for all four approved entity DTO shapes:
>
> - `UutDto`
> - `TestAttemptDto`
> - `InvestigationCaseDto`
> - `CaseTestAttemptLinkDto`
>
> Include standalone fixtures, nested references, array elements, optional and absent fields.
>
> For every observed leaf path, record:
>
> 1. Fixture type and concrete fixture name.
> 2. Full field path.
> 3. Expected value category.
> 4. Applicable Section 9.1 classification rule.
> 5. Whether the field is accepted.
> 6. Whether the field is a reference requiring integrity checks.
>
> Compare this inventory directly with the approved S0-07 public DTO definitions, not solely with the previous hand-written matrix.
>
> An explicit full-path audit is required. Merely checking the total occurrence count is insufficient.
>
> Recalculate the Section 9.2 totals. The expected correction is that the four previously unclassified standalone `caseId` / `attemptId` occurrences become classified; however, do not assume zero remaining issues without checking every path.
>
> Also retain the full 46-scenario classification verification.
>
> If any additional unclassified path appears, report it before committing rather than expanding the approved scope or silently broadening the safety policy.
>
> ## 4. Negative Checks to Document
>
> Add proposed future mutation checks for:
>
> - Removing standalone `caseId` classification.
> - Removing standalone `attemptId` classification.
> - Replacing either identifier with an invalid UUIDv7.
> - Introducing an unclassified nested identifier.
> - Breaking referential integrity between a standalone link and its referenced case or attempt.
>
> No test code may be implemented in this documentation phase.
>
> ## 5. Authorized Files
>
> Only:
>
> - `docs/specs/S0-08-synthetic-fixtures.md`
> - `docs/specs/S0-08-owner-decision-register.md`
>
> Record this authorization verbatim and preserve F1–F12, previous Owner decisions and Codex findings history.
>
> No source code, tests, manifests, lockfiles, scripts, migrations, checker or matrix changes are authorized.
>
> ## 6. Verification and Review
>
> Verify:
>
> - All 46 scenario classifications.
> - All four DTO fixture types and their nested structures.
> - Exact field-path coverage and updated counts.
> - No unclassified fields or broad exceptions.
> - Existing scope, acceptance criteria and exclusions.
> - Prettier and `git diff --check`.
> - Only the two authorized paths changed.
>
> Commit and push normally to PR #19 without force-push, rebase or history rewriting.
>
> Request Codex Independent Re-review of the final HEAD, asking for a complete field-path review of the four DTO shapes, not only the two corrected fields.
>
> Do not claim that specification-level checks constitute executed repository tests.
>
> ## 7. Exclusions
>
> No implementation, merge, production action, S0-08 acceptance, S0-08 closure or S0-09 work is authorized.
>
> Preserve PR #15, the untracked Codex reference report, all open obligations and existing S0-06/S0-07 limitations.
>
> ## 8. Required Report
>
> Return:
>
> **S0-08 STANDALONE LINK CLASSIFICATION REMEDIATION READY FOR INDEPENDENT RE-REVIEW**
>
> Include:
>
> - Final HEAD SHA.
> - Exact changed-file inventory.
> - Complete DTO Field-path Audit.
> - Recalculated matrix counts.
> - Remaining unclassified path count.
> - Verification evidence.
> - Codex re-review status.
>
> Stop after reporting. Final Specification Acceptance and Merge require separate Owner authorization.

**Finding and review history**

| Event                                                           | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex review of head `4ddcb743c6b05d46f75e38278e6cb73d420e8c98` | one new **P2** (comment 4749498658): section 9.1 classified `links[*].caseId` and `links[*].attemptId` but not the `caseId` and `attemptId` of a **standalone** CaseTestAttemptLinkDto (`link.A1`, `link.A2`), so the scan could not pass those fixtures. Recorded as an observation, not as a resolution                                                                                                                                                                                                                                            |
| Cause, reported openly                                          | the scratch classification used for section 9 reported 0 of 70 because its rule set already contained the standalone identifiers; the written 9.1 did not. That statement is withdrawn in the spec; the earlier section 9 text of this register is preserved unchanged as history                                                                                                                                                                                                                                                                    |
| Correction (this change)                                        | 9.1 lists standalone `caseId` and `attemptId` as path-specific identifier fields and states that identifier rules are never a wildcard; 9.2 now contains a path-by-path audit of the four S0-07 DTO shapes against the DTO source (27 path rows, 70 leaf occurrences), five further proposed mutation checks (l to p) and an extended criterion 5                                                                                                                                                                                                    |
| Audit result                                                    | under the literal `4ddcb74` text: 4 of 70 unclassified (standalone `caseId` and `attemptId` of `link.A1`, `link.A2`), nothing else; with the correction: **0 unclassified, 0 violations, 0 required DTO paths missing, 0 extra paths**; all 46 scenarios re-verified (452 occurrences); totals unchanged at **70 entity occurrences and 522 in total** (46 scenarios, 11 top-level entity fixtures plus 3 nested link elements). This is a specification-level assessment by scratch scripts outside the repository, not an executed repository test |
| Status                                                          | **CORRECTED IN TEXT; INDEPENDENT RE-REVIEW PENDING.** Finding 4749282044 also remains pending independent confirmation. No finding is marked resolved by the author                                                                                                                                                                                                                                                                                                                                                                                  |

The 46-scenario catalogue, F1 to F12 and the file scope are unchanged.
