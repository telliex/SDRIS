# S0-07 — Owner Decision Register

**Status: SCOPE APPROVED (2026-11-29). IMPLEMENTATION NOT AUTHORIZED.** This register separates what the Engineering Owner approved from what is still proposed. Specification: [S0-07-api-contract-packaging.md](S0-07-api-contract-packaging.md).

- **Candidate execution baseline:** `5942bb7e0f9a64430949663fd1104b585f79e29e` (PR #16 merge), verified equal to remote `main` before this record. It is a **candidate**, not an approved execution baseline.
- **Proposed roles (for the separate execution decision):** Implementation Executor Claude Code; Independent Reviewer Codex; Final Acceptance Authority the Engineering Owner (G-2).
- **Related:** [S0-06 acceptance record](S0-06-acceptance-record.md), [S0-06 register](S0-06-owner-decision-register.md). The Sprint 0 Blueprint is **not** in the repository; no Blueprint requirement is assumed.
- **Excluded historical PR #15** stays unmerged, unmodified and unclosed.

## 1. Owner decision (quoted)

**Engineering Owner, 2026-11-29, "SDRIS S0-07 — Engineering Owner Scope Approval" (the parts that grant approval, verbatim):**

> I approve the S0-07 Scope Package with the following clarifications.
>
> S0-07 is **TypeScript API Contract Packaging**, Option 1.
>
> Approve proposed decisions P1 through P12, subject to the constraints below.
>
> No HTTP API implementation is approved.
>
> The last rule is a **future serialization policy**, not a claim that a mapper or serializer exists. S0-07 must not claim runtime validation, runtime serialization or wire conformance.
>
> The specification must define an explicit public error-details allowlist and prohibit exposure of: ActorHandle or issuer capabilities; credentials or tokens; internal authorization state; stack traces; arbitrary internal error objects; internal security or infrastructure diagnostics.
>
> Any change to existing service error behavior requires separate authorization.
>
> Approve adding the existing `@sdris/contracts` Workspace Dependency to `apps/api`, including only its necessary lockfile changes. No third-party dependency additions or unrelated upgrades are authorized.
>
> **This approval authorizes specification and decision-record preparation only. It does not yet authorize implementation, branch creation, commits for implementation code, PR merge or S0-07 closure.**

## 2. Approved decisions

| #   | Decision                                                               | Status       | Owner clarification or constraint                                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | S0-07 is TypeScript contracts only (Option 1)                          | **APPROVED** | no HTTP API implementation                                                                                                                                                                                           |
| P2  | Wire types live in `packages/contracts`                                | **APPROVED** | "Public exchange contracts owned by `packages/contracts`"                                                                                                                                                            |
| P3  | All seven Investigation operations are included                        | **APPROVED** | named request and response types for each                                                                                                                                                                            |
| P4  | Drift tests live in `apps/api` and use only public entrypoints         | **APPROVED** | "Application-level contract drift tests"; the dependency direction is not changed                                                                                                                                    |
| P5  | The error-code catalogue is type-only (no runtime constant)            | **APPROVED** | "A type-level catalogue of the 15 existing Investigation error codes"                                                                                                                                                |
| P6  | Request context and correlation are transport metadata, not DTO fields | **APPROVED** |                                                                                                                                                                                                                      |
| P7  | A transport-independent success/error envelope mirrors `Result`        | **APPROVED** | "Transport-independent success and error envelopes"                                                                                                                                                                  |
| P8  | Both `concurrency_conflict` detail variants are preserved              | **APPROVED** |                                                                                                                                                                                                                      |
| P9  | `apps/api` gains the `@sdris/contracts` workspace dependency           | **APPROVED** | only the necessary lockfile change; no third-party dependency                                                                                                                                                        |
| P10 | Initial versioning policy                                              | **APPROVED** | unstable `0.x`; no HTTP endpoint version; wire format not generally available; existing error-code strings stay stable; breaking changes need Owner approval; additive changes still pass compatibility verification |
| P11 | One work package after a docs-only specification step                  | **APPROVED** | this record is that step; implementation needs its own authorization                                                                                                                                                 |
| P12 | Codex reviews the final head; the Owner accepts separately             | **APPROVED** |                                                                                                                                                                                                                      |

Serialization conventions (decision D1 to D3 of the scope package), **APPROVED**: UUIDv7 string identifiers; ISO UTC timestamp strings; integer versions in the accepted range; absent optional properties omitted, never `null`; an absent read result is `ok(null)` in the exchange contract. Per the Owner, the `ok(null)` rule is a future serialization policy and no mapper or serializer exists.

## 3. Items defined in the specification and still to be confirmed

| Item                                                                                                                                                      | Where                    | Status                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| The exact public error-details allowlist for the 15 codes                                                                                                 | specification 6.2        | **DEFINED as required by the Owner; the exact content is for the Owner to review with the specification** |
| Existing behaviours visible to consumers (the echo of the caller's string in `invalid_test_stage` and `invalid_link_role`, the named required permission) | specification 6.3        | **documented, unchanged**; any change needs separate authorization                                        |
| Whether the contracts entrypoint becomes a checked public type surface                                                                                    | specification 10, step 5 | to be confirmed against the checker **without changing it**                                               |
| Execution baseline, roles and implementation authorization                                                                                                | specification 12         | **PROPOSED, not recorded**                                                                                |

**Branch disposition (Engineering Owner, 2026-11-29, quoted):** 「接受已建立的文件分支：`docs/s0-07-scope-specification`。其建立超出先前「不得建立 Branch」的字面授權範圍，現予以一次性確認。…本次確認不構成未來 Branch Creation 的通用授權。」 The docs-only PR of this branch is authorized for review only; merge, implementation and the execution baseline are not.

## 4. Exclusions (not approved)

HTTP controllers; `main.ts` wiring; OpenAPI or JSON Schema generation; runtime input validation; runtime serialization or mapping; real authentication; credential provisioning; identity issuer or resolver changes; migrations; production deployment; production audit activation; architecture checker rule changes; closing any obligation or follow-up; moving identity capabilities into `packages/contracts`.

## 5. Authorization state

| Item                                    | State                                |
| --------------------------------------- | ------------------------------------ |
| S0-07 scope                             | **APPROVED**                         |
| S0-07 specification and decision record | prepared and recorded by this change |
| S0-07 implementation                    | **NOT AUTHORIZED**                   |
| S0-07 execution baseline                | **NOT APPROVED** (candidate only)    |
| S0-07 acceptance or closure             | **NOT RECORDED**                     |

## 6. Obligations preserved (none closed)

OBL-AUD-1 **OPEN**; OBL-SEC-1 **OPEN**; Production Security Log retention **OUTSTANDING**; FU-1, FU-2 and FU-4 **TRACKED**; F2 **not implemented**; CI **assigned to S0-10**. The untested operational procedures, the F1 credential limitation and the absence of HTTP and process-startup evidence from S0-06 are unchanged.

## 7. Execution Baseline Approval and Implementation Authorization (recorded 2026-11-30, before implementation)

This section is appended. It supplements and **does not overwrite** the earlier decisions above; the statements "IMPLEMENTATION NOT AUTHORIZED" and "execution baseline NOT APPROVED" in the header and in section 5 are the state at the date of the scope approval and are superseded **only** for what this section authorizes.

**Owner decision (Engineering Owner, quoted verbatim): "SDRIS S0-07 — Engineering Owner Authorization Confirmation"**

> I, as SDRIS Engineering Owner, explicitly confirm and authorize the implementation of **S0-07 API Contract Packaging**, according to the approved S0-07 Specification, Owner Decision Register, and Section 12 proposed execution terms.
>
> This is an explicit Engineering Owner implementation authorization, not a planning proposal.
>
> ## 1. Approved Baseline and Roles
>
> Repository: `telliex/SDRIS`
>
> Approved Execution Baseline: `41cffaebc6338390bff446364ca8e3ea37dc9190`
>
> - Implementation Executor: Claude Code
> - Independent Reviewer: Codex
> - Final Acceptance Authority: Engineering Owner
> - Authorized Feature Branch: `feat/s0-07-api-contracts`
>
> Verify that `origin/main` matches the exact baseline before proceeding. Stop if it has drifted.
>
> ## 2. Record Owner Decisions Before Implementation
>
> Record this authorization verbatim in: `docs/specs/S0-07-owner-decision-register.md`
>
> Also record the previously approved decisions:
>
> 1. Section 6.2 Error Details Allowlist is approved as the current TypeScript Exchange Contract.
> 2. This approval does not permit exposing raw runtime error objects over HTTP or other external transports.
> 3. Runtime error sanitization, input-size limits and permission-disclosure policy remain deferred to future separately authorized API work.
> 4. Unknown error codes and details are not automatically approved producer fields. Consumers must tolerate unknown codes safely.
> 5. `@sdris/contracts` must be included in the existing Public Type Surface Verification where technically compatible.
> 6. Architecture Checker Rules and the dependency matrix must remain unchanged.
> 7. If the existing verification mechanism cannot support the required public type-surface check, stop and report the limitation.
>
> Do not overwrite any previously merged Owner decisions.
>
> ## 3. Authorized Implementation
>
> Implement the approved **Option 1 — TypeScript API Contract Packaging**.
>
> Deliver:
>
> - Named public Request/Response Types for all seven Investigation operations.
> - TypeScript contracts under `packages/contracts`.
> - Type-only catalogue of the 15 existing Investigation Error Codes.
> - Both documented `concurrency_conflict` Details variants.
> - Transport-independent success/error envelope.
> - Documented serialization conventions and unstable `0.x` compatibility policy.
> - Application-level Contract Drift Tests.
> - Public Export Surface Verification.
> - The necessary `@sdris/contracts` workspace dependency and corresponding lockfile changes.
> - Contract documentation and draft Acceptance Record.
>
> The existing Investigation Application and Domain Contracts remain authoritative and unchanged.
>
> ## 4. Authorized Git Operations
>
> You are authorized to:
>
> 1. Create `feat/s0-07-api-contracts` from the exact approved baseline.
> 2. Record this authorization before implementing code.
> 3. Implement the approved changes.
> 4. Stage only explicit authorized paths.
> 5. Create normal commits.
> 6. Push the feature branch.
> 7. Create a PR targeting `main`.
> 8. Request Codex Independent Review.
>
> Do not merge the PR.
>
> Do not rebase, force-push, rewrite shared history, or touch the untracked Codex Reference Report.
>
> Do not modify, close or merge historical PR #15.
>
> ## 5. Verification
>
> Run the full applicable D9 verification at the final tested SHA, including:
>
> - Structure and Architecture Checks.
> - Typecheck, ESLint and tracked-file formatting.
> - Clean build.
> - Unit and regression tests.
> - Real PostgreSQL integration tests.
> - Compiled-runtime tests.
> - Contract Drift and Public Type Surface tests.
> - Negative/mutation checks for error-code drift, field-type drift, optionality drift and forbidden-field exposure.
> - Frozen-lockfile fresh-clone verification.
> - Dependency-matrix and migration invariants.
>
> Provide exact test commands, counts, results, SHA and limitations.
>
> TypeScript Types do not constitute runtime validation or wire-conformance evidence.
>
> ## 6. Explicit Exclusions
>
> No HTTP Controllers, `main.ts` wiring, OpenAPI, JSON Schema, runtime validators, runtime serializers or mappers, real authentication, identity issuer/resolver changes, third-party dependencies, migrations, architecture checker changes, dependency-matrix changes, production deployment or audit activation.
>
> Do not modify existing Investigation production behavior.
>
> Preserve all open obligations: OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1/2/4, F2, CI (S0-10), and all S0-06 operational limitations.
>
> ## 7. Stop Conditions and Completion Report
>
> If an authorization boundary, architecture requirement or verification prerequisite cannot be satisfied, stop and report the blocker. Do not expand scope without Owner approval.
>
> Otherwise, complete the authorized implementation, tests and PR preparation, then report: **S0-07 IMPLEMENTATION READY FOR INDEPENDENT REVIEW**
>
> Include baseline, implementation SHA, PR URL, changed-file inventory, contract inventory, D9/mutation/fresh-clone evidence and outstanding limitations.
>
> **No merge, production deployment, S0-07 Final Acceptance or Closure is authorized.** Stop after reporting.

| Field                                        | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution baseline                           | `41cffaebc6338390bff446364ca8e3ea37dc9190` (PR #17 merge), verified equal to remote `main` before this record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Executor, reviewer, final authority          | Claude Code, Codex, the Engineering Owner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Branch                                       | `feat/s0-07-api-contracts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Decisions recorded (items 1 to 7 above)      | **APPROVED**: the specification 6.2 allowlist is the current TypeScript exchange contract; no raw runtime error objects over HTTP or another external transport; runtime sanitization, input-size limits and permission-disclosure policy deferred to future separately authorized API work; unknown codes and details are not producer fields and consumers must tolerate unknown codes; `@sdris/contracts` joins the existing public type surface verification where technically compatible; the checker rules and the dependency matrix stay unchanged; an unsupported verification mechanism is a stop-and-report condition |
| S0-07 implementation                         | **AUTHORIZED** on the terms above, for S0-07 only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Merge, deployment, final acceptance, closure | **NOT AUTHORIZED**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Obligations, unchanged                       | OBL-AUD-1 and OBL-SEC-1 OPEN; Production Security Log retention OUTSTANDING; FU-1, FU-2 and FU-4 TRACKED; F2 not implemented; CI assigned to S0-10; S0-06 operational limitations unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 8. Formal acceptance and conditional merge authorization (recorded 2026-11-30)

This section is appended and does not overwrite earlier decisions. It supersedes only the line "Merge, deployment, final acceptance, closure: NOT AUTHORIZED" of section 7, and only for the acceptance and the merge conditions below.

**Owner decision (Engineering Owner, quoted in the parts that grant acceptance and merge):**

> 我以 SDRIS Engineering Owner 身分，正式接受 S0-07 API Contract Packaging 的實作成果與驗證證據，核准範圍僅限已核准的 **Option 1 — TypeScript Exchange Contracts**。
>
> I accept the documented D9, PostgreSQL, fresh-clone and mutation-test evidence, including the 31 detected mutations, subject to the limitations recorded below.
>
> Codex independently re-reviewed PR #18 at `2fc849e` and reported no new findings and no unresolved findings. The Engineering Owner accepts the P2 remediation and the resulting verification evidence.
>
> After the acceptance documentation has been completed, Claude Code may merge PR #18 only if: remote `main` still equals the approved baseline; the accepted implementation SHA remains an ancestor of the final PR HEAD; all subsequent changes are documentation-only; there are no new unresolved review findings; the PR is mergeable and the reviewed implementation remains unchanged; all recorded acceptance and scope constraints remain satisfied. Use a normal Merge Commit with an explicit expected HEAD check. Do not squash, rebase, force-push or bypass repository protections.

| Field                                 | Value                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted                              | S0-07 Option 1 at the baseline `41cffaebc6338390bff446364ca8e3ea37dc9190`, tested implementation `a628de8f855d000e26350e2e932442f37d243ad5`, reviewed head `2fc849e128f2677e0878443fc283b76194fbe453` (PR #18)                                                                                                            |
| Independent review disposition        | Codex: two P2 findings at `c200a04` (bidirectional type compatibility; error-details value types and optionality), remediated at `a628de8`; re-review at `2fc849e` with no new and no unresolved findings. Executor Claude Code; final acceptance authority the Engineering Owner                                         |
| Accepted limitations                  | types are not runtime validation or wire-conformance evidence; no production serializer, mapper or HTTP binding; the repository `concurrency_conflict` variant is type-level only; `@sdris/contracts` is pinned by a dedicated type surface test, not the checker's own list; no CI (S0-10); the S0-06 limitations remain |
| Merge                                 | **AUTHORIZED, conditional**, on the six conditions above with an explicit expected head; not squash, rebase, force-push or protection bypass                                                                                                                                                                              |
| S0-07                                 | **ACCEPTED WITH CONDITIONS; CLOSED effective on the successful merge of PR #18 and its verification.** Not production readiness; no deployment, production authentication or audit activation; S0-08 is not started                                                                                                       |
| PR #15 and the untracked Codex report | untouched                                                                                                                                                                                                                                                                                                                 |
| Obligations                           | **OBL-AUD-1 OPEN; OBL-SEC-1 OPEN**; Production Security Log retention **OUTSTANDING**; FU-1, FU-2 and FU-4 **TRACKED**; F2 not implemented; CI assigned to S0-10. None is closed by this acceptance                                                                                                                       |
