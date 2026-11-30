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
