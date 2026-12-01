# S0-07 — API Contract Packaging: Scope Specification

**Status: SCOPE APPROVED (2026-11-29); implementation authorized and accepted with conditions (2026-11-30, see the register sections 7 and 8; closed effective on the verified merge of PR #18).** This document specifies the approved scope and the proposed implementation; it creates no code. The approval and every decision are recorded in [S0-07-owner-decision-register.md](S0-07-owner-decision-register.md).

- **Candidate execution baseline:** `5942bb7e0f9a64430949663fd1104b585f79e29e` (PR #16 merge), verified equal to remote `main` on the day of writing. It becomes an execution baseline only when the Owner approves it separately.
- **Roles (proposed for the separate execution decision):** Claude Code (executor), Codex (independent reviewer), Engineering Owner (final acceptance).
- **Sources:** `CLAUDE.md` and `README.md` list "S0-07 API Contract Packaging" without a definition. **The Sprint 0 Blueprint is not in the repository and nothing in this document is claimed as Blueprint-approved.** ADR-024 is a proposed stub. The S0-06 specification defers HTTP, DTOs, real authentication and credentials to S0-07 or later; this specification does not take those deferrals up (section 2).
- **Preserved, unchanged:** the accepted S0-05 and S0-06 contracts, all architecture checker rules, and the open obligations (section 11). Excluded historical PR #15 stays unmerged and untouched.

## 1. Purpose

Give the seven existing Investigation operations **public, named, transport-independent exchange contracts**, owned by `packages/contracts` and written as TypeScript types, with a catalogue of the existing error codes, documented serialization conventions, an initial compatibility policy and drift tests that keep the contracts consistent with the module's public types.

The Investigation domain and application contracts (`InvestigationService`, its commands and errors) remain the **authority** for what each operation does. The exchange contracts describe what crosses a boundary; they never redefine behaviour.

## 2. Scope

**In scope**

1. Named request and response types for the seven operations (section 4).
2. A transport-independent success and error envelope (section 6).
3. A type-level catalogue of the 15 existing error codes and an explicit public error-details allowlist (section 6).
4. Documented serialization conventions and an initial `0.x` compatibility policy (sections 5 and 7).
5. Application-level drift tests in `apps/api`, a public export-surface check, and architecture and regression verification (sections 8 and 9).

**Out of scope (not approved)**

HTTP controllers; `main.ts` wiring; OpenAPI or JSON Schema generation; runtime input validation; runtime serialization or mapping code; real authentication and credential provisioning; identity issuer or resolver changes; migrations; production deployment and audit activation; architecture checker rule changes; closing any obligation or follow-up; any third-party dependency or upgrade.

## 3. Constraints that apply to everything below

- **TypeScript types are not runtime validation.** S0-07 must not claim, in code, documents or the acceptance record, that runtime validation, runtime serialization, mapping or wire conformance exists. The serialization rules are a **future policy** for a mapper that does not exist.
- `contracts` depends only on `kernel` and stays persistence-free; the dependency matrix is unchanged; modules do not import identity code and `contracts` does not import modules.
- No type from `apps/api/src/composition/identity/**`, no `ActorHandle`, resolver, issuer, credential, fixture or permission list appears in a contract.
- Any change to existing service error behaviour needs separate authorization. Existing behaviours that are visible to consumers (section 6.3) are documented, not changed.

## 4. Operation inventory

Source types are exact, from `modules/investigation/src/application/investigation-service.ts` and `src/domain`. Every operation also takes a `RequestContext` in-process; **the context and the correlation label are transport metadata and are not fields of any request type** (decision P6).

| Operation             | Permission (existing)             | Existing input                                                       | Existing result                                        | Proposed contract names                                     |
| --------------------- | --------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------- |
| `registerUut`         | `investigation.uut.register`      | `{serialNumber?: string; hostname?: string}`                         | `Result<Uut, InvestigationServiceError>`               | `RegisterUutRequest`, `RegisterUutResponse`                 |
| `getUut`              | `investigation.read`              | `UutId`                                                              | `Result<Uut \| undefined, AccessError>`                | `GetUutRequest`, `GetUutResponse`                           |
| `registerTestAttempt` | `investigation.attempt.register`  | `{uutId: UutId; stage: string; externalExecutionReference?: string}` | `Result<TestAttempt, InvestigationServiceError>`       | `RegisterTestAttemptRequest`, `RegisterTestAttemptResponse` |
| `getTestAttempt`      | `investigation.read`              | `TestAttemptId`                                                      | `Result<TestAttempt \| undefined, AccessError>`        | `GetTestAttemptRequest`, `GetTestAttemptResponse`           |
| `openCase`            | `investigation.case.open`         | `{uut: UutRef}`                                                      | `Result<InvestigationCase, InvestigationServiceError>` | `OpenCaseRequest`, `OpenCaseResponse`                       |
| `getCase`             | `investigation.read`              | `InvestigationCaseId`                                                | `Result<InvestigationCase \| undefined, AccessError>`  | `GetCaseRequest`, `GetCaseResponse`                         |
| `linkAttempt`         | `investigation.case.link_attempt` | `{caseId; attemptId; role: string; expectedVersion: number}`         | `Result<LinkResult, InvestigationServiceError>`        | `LinkAttemptRequest`, `LinkAttemptResponse`                 |

Entity shapes the responses describe (source: `src/domain`):

- `Uut`: `id`, `serialNumber?`, `hostname?`, `createdAt`.
- `TestAttempt`: `id`, `uut` (`UutRef`), `stage` (`IST` or `SAT`), `externalExecutionReference?`, `registeredAt`.
- `InvestigationCase`: `id`, `uut`, `openedAt`, `version`, `links[]`.
- `CaseTestAttemptLink`: `caseId`, `attemptId`, `uut`, `role` (`INITIAL_FAILURE`, `RETEST`, `SUPPORTING`, `CONTEXT`), `linkedAt`.
- `LinkResult`: `version`, `link`, `created`.
- `UutRef`: `{entityType: 'UUT'; id}`.

`stage` and `role` stay free `string` in the **request** types, because the service validates them and answers `invalid_test_stage` and `invalid_link_role`; the **response** types use the closed vocabularies. `expectedVersion` is a `number` in the request type; the service's runtime check (`invalid_expected_version`) is not duplicated.

## 5. Serialization conventions (approved as a future policy)

| Topic                      | Convention                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Entity identifiers         | the existing UUIDv7 string: lowercase canonical form                                                                               |
| Timestamps                 | the existing `Timestamp` string: an ISO UTC instant                                                                                |
| Versions                   | integer JSON numbers within 1 to 2147483647                                                                                        |
| Absent optional properties | **omitted**, never `null` (the domain distinguishes an empty string from an absent value)                                          |
| Absent read result         | `ok(null)` in the exchange contract (the in-process service keeps `ok(undefined)`); absence is a success and never an access error |
| Correlation label          | transport metadata: a lowercase canonical UUID (36 characters), validated by the service; not a DTO field                          |
| Never serialized           | `ActorHandle`, handles, credentials, tokens, claims, permission lists, security-log events, issuer or fixture material             |

These conventions describe what a future mapper must produce. Nothing in S0-07 maps, serializes or validates.

## 6. Error contract

### 6.1 Envelope (transport-independent)

An exchange result is either a success carrying `value`, or a failure carrying one `error`. The failure mirrors the existing `SdrisError`: `code`, `message`, optional `details`, optional `correlationId`. `details` is restricted to the allowlist below. The envelope names no HTTP status or header.

### 6.2 Catalogue and public details allowlist

The type-level catalogue is the 15 existing codes, each prefixed `investigation.`. **Only the listed `details` keys are public; any other key, and any other code, is not part of the contract.**

**Existing behaviour versus proposed public policy.** Two different things are stated here and must not be confused:

- **Existing behaviour (a fact at the baseline):** the listed keys are exactly what the Investigation module returns today. I read every `createError` call under `modules/investigation/src` at `5942bb7` (access control, the service, the domain and the repository adapter); none emits a `details` key outside this table, and the module never sets the optional `correlationId` of `SdrisError`. Nothing in S0-07 changes that behaviour.
- **Proposed public policy (not implemented anywhere):** that these keys are the **only** ones a consumer may rely on, and that any other key or code is outside the contract. No runtime mechanism enforces this; it would be checked only by the type-level drift tests of section 8, which do not exist yet. Where today's behaviour is already questionable for public exposure (section 6.3), the policy documents it and leaves a change to a separate authorization.

| Code                                                                  | Public `details` (exact)                                                                                                                                           | Source              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| `unauthenticated`                                                     | none                                                                                                                                                               | access-control      |
| `invalid_request_context`                                             | `{field: 'context' \| 'correlationId'}`                                                                                                                            | access-control      |
| `permission_denied`                                                   | `{requiredPermission: string}`                                                                                                                                     | access-control      |
| `invalid_link_role`                                                   | `{actual: string}` (see 6.3)                                                                                                                                       | domain              |
| `invalid_test_stage`                                                  | `{actual?: string}` (see 6.3)                                                                                                                                      | domain              |
| `invalid_expected_version`                                            | `{reason: 'not_a_number' \| 'not_a_safe_integer' \| 'out_of_range'; minimum: 1; maximum: 2147483647; actualType: <typeof tag or 'null'>}`, exactly these four keys | FU-3                |
| `uut_mismatch`                                                        | `{expected: string; actual: string}` from the domain; none from the repository                                                                                     | domain, repository  |
| `case_not_found`, `uut_not_found`, `attempt_not_found`                | `{actual: string}` (the id asked for)                                                                                                                              | service             |
| `case_already_exists`, `uut_already_exists`, `attempt_already_exists` | none                                                                                                                                                               | repository          |
| `concurrency_conflict`                                                | **two variants, both preserved:** service `{expectedVersion: number; actualVersion: number}`; repository `{expectedVersion: number}` (no `actualVersion`)          | service, repository |
| `version_exhausted`                                                   | `{actualVersion: 2147483647; maximumVersion: 2147483647}`                                                                                                          | FU-3                |

A consumer must not assume `actualVersion` is present on `concurrency_conflict`, and must tolerate error codes it does not know (section 7).

### 6.3 Exposure rules

- **Prohibited in any error or response:** `ActorHandle` or issuer capabilities; credentials or tokens; internal authorization state (granted permission lists, resolver outcomes, the reason a handle failed); stack traces; arbitrary internal error objects; security-log events and infrastructure or database diagnostics (SQL, constraint names, driver codes).
- **Existing behaviours that consumers can see, documented and not changed:** `invalid_test_stage` and `invalid_link_role` echo the caller's string in `details.actual` (or the `typeof` tag for a non-string); `permission_denied` names the required permission; `unauthenticated` never says which part failed. A change to any of these needs separate authorization.
- The `message` text is for humans and may be reworded; only `code` and the allowlisted `details` are contractual.

## 7. Versioning and compatibility policy (initial)

- The package contract starts as **unstable `0.x`**. No HTTP endpoint version is defined and the wire format is **not** declared generally available.
- Error code strings that exist today are **stable**: they are never changed or removed (existing shared-kernel rule).
- **Additive** changes (a new optional property, a new code) must still pass the drift and compatibility checks, and consumers must tolerate unknown codes and unknown optional properties.
- **Breaking** changes (removing or renaming a property or code, changing a type, making an optional property required, changing a convention of section 5) need Engineering Owner approval.

## 8. Architecture and contract drift verification plan

1. **Error-code drift:** a type-level equality check in an `apps/api` spec between the contract catalogue and the union of codes of `InvestigationServiceError` and `AccessError`; a mismatch fails `pnpm typecheck`.
2. **Shape drift:** bidirectional assignability between each response type and the matching public module type, with identifiers and timestamps widened to `string` and absent optional properties omitted.
3. **Detail drift:** the details allowlist of 6.2 compared with the module's detail types, including both `concurrency_conflict` variants.
4. **Sample test:** real results from `composeInvestigation` in the test environment are checked, with test-local code, against the contract shapes, and a test-local forbidden-key scan fails if a serialized sample contains `actor`, `handle`, `credential`, `token` or `permissions`. This is test evidence only; it is not product validation.
5. **Architecture:** `pnpm check:architecture` passes with an unchanged `dependency-matrix.json`; `contracts` keeps only the kernel dependency and no persistence, framework or identity import; a public export-surface check pins the contracts exports.
6. **Mutation and negative checks** on the committed result: remove a code from the catalogue; change a field type; drop an optional marker; add a forbidden field. Each must fail the targeted check, and every mutation is restored.
7. **Regression:** the full D9 verification (structure, architecture, typecheck, lint, format, clean build, unit, real PostgreSQL, compiled runtime), locally and in a fresh clone, with every existing S0-05 and S0-06 test unchanged and AC-11 applying in full.

Whether the catalogue is also a runtime constant is **not** approved: it stays type-only, so `contracts` needs no build or export-condition change and the compiled-runtime test is unaffected.

## 9. Proposed acceptance criteria

1. Request and response types exist for all seven operations and are exported only through the `@sdris/contracts` entrypoint.
2. The catalogue equals the 15 existing codes and the details allowlist equals section 6.2, both enforced by drift checks.
3. Both `concurrency_conflict` variants are represented.
4. No identity capability, credential, handle or permission list is reachable from any contract type, enforced by the architecture check and the forbidden-key scan.
5. The conventions and the versioning policy are documented in `docs/contracts/`, with the explicit statement that nothing validates, serializes or maps at runtime.
6. `pnpm check:architecture` passes, the dependency matrix is unchanged, and no third-party dependency is added; the lockfile changes only by the workspace link of `@sdris/contracts` into `apps/api`.
7. The export-surface check pins the contracts exports.
8. The full D9 verification passes locally and in a fresh clone; mutation checks are executed and recorded.
9. No claim of HTTP, validation, serialization or conformance appears anywhere; all open obligations are unchanged.

## 10. Focused implementation plan (proposed; not authorized)

One work package, after the Owner approves an execution baseline and authorization.

| Step                        | Files (likely)                                                                                                                                       | Verification                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 1. Record the authorization | `docs/specs/S0-07-owner-decision-register.md`                                                                                                        | git checks                           |
| 2. Drift tests first (red)  | `apps/api/src/composition/contract-drift.spec.ts`                                                                                                    | typecheck fails for the right reason |
| 3. Contract types           | `packages/contracts/src/index.ts` and a few small files (identifiers and conventions, investigation operations, errors and envelope, version marker) | typecheck, drift green               |
| 4. Workspace link           | `apps/api/package.json`, `pnpm-lock.yaml` (workspace link only)                                                                                      | frozen install, architecture check   |
| 5. Export-surface check     | `tests/architecture/type-surface.test.mjs` (only if the checker treats contracts as a public surface; to be confirmed in the implementation)         | `pnpm test`                          |
| 6. Contract document        | `docs/contracts/S0-07-api-contracts.md`; status lines in the plan and register                                                                       | prettier                             |
| 7. Verification             | none (evidence)                                                                                                                                      | D9, mutation checks, fresh clone     |
| 8. Acceptance record draft  | `docs/specs/S0-07-acceptance-record.md`                                                                                                              | review                               |

Not touched: modules, migrations, the identity module, `main.ts`, the checker and the dependency matrix. Risks: the workspace link changes the lockfile, so the fresh clone with `--frozen-lockfile` must be repeated; whether the contracts entrypoint becomes a checked public surface must be confirmed against the checker without changing it; the type-level drift checks are only as strong as the types they compare. Rollback: revert the work package (types, tests and documents only; no runtime behaviour changes).

## 11. Open obligations and exclusions preserved

OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1, FU-2, FU-4, F2 and CI (S0-10) stay open. The untested operational procedures, the F1 credential limitation and the absence of HTTP and process-startup evidence stay as accepted in S0-06. PR #15 is a historical reference and is neither merged, modified nor closed. No production authentication, audit activation or deployment is authorized.

## 12. Proposed G-2 execution baseline and implementation authorization (NOT recorded)

For a separate Owner decision:

1. **Baseline:** `5942bb7e0f9a64430949663fd1104b585f79e29e`, re-verified against `origin/main`, plus the merge of this specification and register if the Owner merges them first (the baseline would then be the new `main`).
2. **Roles:** Claude Code executes, Codex reviews independently, the Owner accepts.
3. **Operations:** create a branch such as `feat/s0-07-api-contracts`; record the authorization in the register before implementation; write only the files of section 10, staging explicit paths; run the D9 verification, mutation checks and a fresh clone; commit; push normally; open a PR; report.
4. **Exclusions:** everything in section 2, merge or auto-merge, closing any obligation, touching PR #15 or the untracked Codex report, squash, rebase or force-push.
5. **Stop rule:** a genuine defect in an existing contract is reported, not repaired.
