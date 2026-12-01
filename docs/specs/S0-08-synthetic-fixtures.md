# S0-08 — Synthetic Fixtures: Scope Specification

**Status: SPECIFICATION APPROVED by the Engineering Owner (2026-11-30). IMPLEMENTATION NOT AUTHORIZED.** This document specifies the approved scope and a proposed implementation; it creates no fixture and no code. Decisions are recorded in [S0-08-owner-decision-register.md](S0-08-owner-decision-register.md) (F1 to F12, quoted there).

- **Documentation baseline:** `1d3faf2182cb97741a3d28bd18edd0ed137f4776` (PR #18 merge), verified equal to remote `main` before writing. It is **not** an implementation execution baseline.
- **Proposed roles (for a separate execution decision):** Claude Code (executor), Codex (independent reviewer), Engineering Owner (final acceptance).
- **Sources:** `CLAUDE.md` and `README.md` list "S0-08 Synthetic Fixtures" without a definition; `AGENTS.md` names `fixtures/*` as synthetic and golden test data and requires deterministic synthetic fixtures. **The Sprint 0 Blueprint is not in the repository and nothing here is claimed as Blueprint-approved.**
- **Preserved, unchanged:** the accepted S0-05, S0-06 and S0-07 contracts and tests, the architecture checker rules and the dependency matrix. PR #15 stays unmerged and untouched.

## 1. Purpose

Establish reusable, deterministic, contract-aligned **synthetic test data** in `packages/testing`: entity fixtures, named scenario inputs with expected outcome classes, deterministic identifiers and timestamps, symbolic references, and the structural checks that keep them consistent. S0-08 defines data; it does not execute it.

## 2. Scope

**In scope**

1. Typed fixtures for UUT, TestAttempt, InvestigationCase and CaseTestAttemptLink.
2. Named scenarios for the seven Investigation operations, each with an expected outcome class: success, or one existing error code.
3. Deterministic UUIDv7 identifiers and ISO UTC timestamps, per-scenario sequence-based id sources, symbolic references.
4. Principal keys only (no identity capability).
5. Expected audit action categories, only where existing behavior supports them.
6. Determinism, referential-integrity, drift, safety and public type-surface verification.

**Out of scope (not approved)**

SQL business-row seeds; JSON fixtures, a loader or a generation framework; production code; HTTP, authentication, serializers, mappers; migrations; any manifest or lockfile change beyond those named in section 9; checker or dependency-matrix changes; changes to existing tests; and everything that belongs to S0-09 (section 8): scenario execution, replay, PostgreSQL orchestration, golden expected outputs, actual-versus-expected comparison, full audit-record assertions and golden invariant verification.

## 3. Constraints

- `packages/testing` imports only `@sdris/contracts` and `@sdris/shared-kernel` (the checker's existing `testing` layer rule). It does not import `@sdris/investigation`, the identity module or `@sdris/database`.
- Public fixtures never contain a credential, token, `ActorHandle`, resolver, issuer capability, permission list, internal authorization state or real data. A scenario names a principal only by key.
- Valid scenarios are fully typed against the S0-07 contracts, which are TypeScript types and **not runtime validation**. Every runtime check in this work is test-local code, and no document or test may claim runtime validation or wire conformance.
- **A declared scenario is not verified runtime behavior.** The expected outcome of a scenario is a proposal grounded in the current service contract and has not been executed by S0-08.
- Production service methods are not changed to accommodate synthetic ids.

## 4. Fixture model

### 4.1 Package layout (proposed)

`packages/testing/src/`: `index.ts` (the pinned public entrypoint), `types.ts`, `ids.ts`, `time.ts`, `entities.ts`, `scenarios.ts`.

### 4.2 Deterministic identifiers and timestamps

- `syntheticId(kind, ordinal)` is a **pure function** returning a lowercase UUIDv7 string: `0190a5b1-0000-7000-8000-` followed by one hexadecimal digit for the kind (UUT `1`, TestAttempt `2`, InvestigationCase `3`) and the ordinal as 11 hexadecimal digits. The namespace `0190a5b1` is disjoint from the private identity fixture namespace `0190a5b0`. Ordinals from `0x900` upward name entities that must not exist (`missing.*`).
- `syntheticTimestamp(n)` returns an ISO UTC string: `2026-01-01T00:00:00.000Z` plus `n` seconds. A clock helper returns kernel `Timestamp` values for future injection.
- **No** `Date`, `Math.random`, environment read, I/O or module-global mutable counter anywhere in the package.
- `createSequentialIdSource(script?)` returns a **new** function on every call (a closure over its own counter) with the signature the service expects for `newId`; each test or scenario context creates its own, so state is reset by construction (F12). The id sequence is positional: see 4.5.

### 4.3 Entity fixtures (S0-07 contract shapes)

Timestamps strictly increase along every chain: uut `t1..t3` < attempts `t10..t12` < case `t20` < links `t30..t31`.

| Ref                                              | Content                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| `uut.A`                                          | serial `SYNTH-SN-0001`, host `synth-host-01`                                    |
| `uut.B`                                          | no optional properties (omitted, never null)                                    |
| `uut.C`                                          | `serialNumber: ''` (empty differs from absent)                                  |
| `attempt.A1`, `attempt.A2`                       | for A: stage IST; stage SAT with reference `SYNTH-RUN-0002`                     |
| `attempt.B1`                                     | for B: IST (the cross-UUT counterpart)                                          |
| `case.A`                                         | for A, version 1, no links                                                      |
| `case.A.linked`                                  | links `link.A1` (A1, `INITIAL_FAILURE`) and `link.A2` (A2, `RETEST`), version 3 |
| `link.A1`, `link.A2`                             | the two links                                                                   |
| `missing.uut`, `missing.attempt`, `missing.case` | ids of entities that do not exist                                               |

Principal keys (test-data references only): `fixture-engineer`, `fixture-reader`, `fixture-automation`. Their permissions stay private to the identity fixtures in `apps/api`.

### 4.4 Scenario shape

```ts
interface Scenario<Op> {
  readonly id: string; // for example 'RU-01'
  readonly operation: Op;
  readonly class: ScenarioClass; // valid | invalid_input | access | missing_entity | duplicate | conflict | cross_uut | exhaustion
  readonly description: string;
  readonly principal: PrincipalKey | 'none'; // 'none' = no handle presented
  readonly correlation: 'valid' | 'invalid'; // 'invalid' = a free-text label
  readonly givenEntities: readonly EntityRef[];
  readonly request: RequestOf<Op>; // an S0-07 request type, ids fixed
  readonly outcome: { kind: 'success' } | { kind: 'error'; code: InvestigationErrorCode };
  readonly audit: readonly AuditActionCategory[]; // committed actions expected; [] otherwise
  readonly requires?: 'id_collision' | 'version_at_maximum' | 'concurrent_race';
}
```

An absent read is a success (`ok(undefined)` in process, `ok(null)` in the exchange policy); no separate outcome kind is needed.

### 4.5 Invalid-by-type inputs (F11)

Valid scenarios use the S0-07 request types without any cast. The only inputs that cannot be expressed in them are the two `expectedVersion` cases LA-07a (omitted) and LA-07b (the string `'1'`). They are a **separate, discriminated scenario kind** (`inputKind: 'invalid_by_type'`) with a dedicated request type that loosens only `expectedVersion` (`unknown`, optional) for `linkAttempt`. No other field, operation or ordinary scenario may use it. The numeric invalid values (`1.5`, `0`, `2147483648`) are type-valid numbers and stay in the ordinary catalogue. This is test data, not production validation.

### 4.6 Observed id consumption of the service (not a public contract)

Read from `modules/investigation/src/application/investigation-service.ts` at the baseline. The injected `newId` receives no kind at runtime, so scripted sequences are **positional**; the table is observed behavior and may change.

| Operation             | Ids consumed by `newId`, in order                                                                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registerUut`         | none if rejected before the transaction (access); otherwise the UUT id, then the audit id (the audit id is consumed even if the add then fails with `uut_already_exists`)                                                                                                         |
| `registerTestAttempt` | none for access or stage errors, or when the UUT is missing; otherwise the attempt id, then the audit id                                                                                                                                                                          |
| `openCase`            | none if the call is rejected before the transaction (authentication, correlation or permission, so OC-03 consumes nothing even though its UUT exists) or if the UUT is missing; otherwise the case id, then the audit id                                                          |
| `linkAttempt`         | none for access, role, not-found, `uut_mismatch`, `invalid_expected_version`, conflict or duplicate outcomes and for `version_exhausted`; on the new-link path one audit id, built before the save (so it is consumed even if the repository then answers `concurrency_conflict`) |
| reads                 | none                                                                                                                                                                                                                                                                              |

## 5. Scenario catalogue

Principals: E = `fixture-engineer`, R = `fixture-reader`, A = `fixture-automation`, none = no handle. "Given" lists symbolic state. Audit is the expected committed action category list.

### registerUut

| Id    | Principal              | Given                                      | Request                                      | Outcome                   | Audit            | Requires       |
| ----- | ---------------------- | ------------------------------------------ | -------------------------------------------- | ------------------------- | ---------------- | -------------- |
| RU-01 | E                      | none                                       | serial `SYNTH-SN-0001`, host `synth-host-01` | success                   | `uut_registered` |                |
| RU-02 | E                      | none                                       | `{}`                                         | success                   | `uut_registered` |                |
| RU-03 | E                      | none                                       | `serialNumber: ''`                           | success                   | `uut_registered` |                |
| RU-04 | R                      | none                                       | `{}`                                         | `permission_denied`       | none             |                |
| RU-05 | none                   | none                                       | `{}`                                         | `unauthenticated`         | none             |                |
| RU-06 | E, invalid correlation | none                                       | `{}`                                         | `invalid_request_context` | none             |                |
| RU-07 | E                      | a UUT with the colliding id already stored | `{}`                                         | `uut_already_exists`      | none             | `id_collision` |

### getUut, getTestAttempt, getCase

| Id    | Principal | Given                                                        | Request           | Outcome           | Audit |
| ----- | --------- | ------------------------------------------------------------ | ----------------- | ----------------- | ----- |
| GU-01 | E         | `uut.A`                                                      | `uut.A`           | success           | none  |
| GU-02 | E         | none                                                         | `missing.uut`     | success (absent)  | none  |
| GU-03 | R         | `uut.A`                                                      | `uut.A`           | success           | none  |
| GU-04 | none      | none                                                         | `uut.A`           | `unauthenticated` | none  |
| GA-01 | E         | `attempt.A1`                                                 | `attempt.A1`      | success           | none  |
| GA-02 | E         | none                                                         | `missing.attempt` | success (absent)  | none  |
| GC-01 | E         | `case.A`                                                     | `case.A`          | success           | none  |
| GC-02 | E         | none                                                         | `missing.case`    | success (absent)  | none  |
| GC-03 | R         | `case.A.linked` with its `uut.A`, `attempt.A1`, `attempt.A2` | `case.A`          | success           | none  |

### registerTestAttempt

| Id    | Principal | Given                                                       | Request                                   | Outcome                  | Audit                     | Requires       |
| ----- | --------- | ----------------------------------------------------------- | ----------------------------------------- | ------------------------ | ------------------------- | -------------- |
| RA-01 | E         | `uut.A`                                                     | A, stage `IST`                            | success                  | `test_attempt_registered` |                |
| RA-02 | E         | `uut.A`                                                     | A, `SAT`, reference `SYNTH-RUN-0002`      | success                  | `test_attempt_registered` |                |
| RA-03 | A         | `uut.A`                                                     | A, `IST`                                  | success                  | `test_attempt_registered` |                |
| RA-04 | E         | `uut.A`                                                     | stage `FCT`                               | `invalid_test_stage`     | none                      |                |
| RA-05 | E         | `uut.A`                                                     | stage `ist` (the match is case-sensitive) | `invalid_test_stage`     | none                      |                |
| RA-06 | E         | none                                                        | `missing.uut`, `IST`                      | `uut_not_found`          | none                      |                |
| RA-07 | R         | `uut.A`                                                     | A, `IST`                                  | `permission_denied`      | none                      |                |
| RA-08 | E         | `uut.A` and an attempt with the colliding id already stored | A, `IST`                                  | `attempt_already_exists` | none                      | `id_collision` |

### openCase

| Id    | Principal | Given                                                   | Request           | Outcome               | Audit         | Requires       |
| ----- | --------- | ------------------------------------------------------- | ----------------- | --------------------- | ------------- | -------------- |
| OC-01 | E         | `uut.A`                                                 | UUT ref A         | success               | `case_opened` |                |
| OC-02 | E         | none                                                    | ref `missing.uut` | `uut_not_found`       | none          |                |
| OC-03 | A         | `uut.A`                                                 | ref A             | `permission_denied`   | none          |                |
| OC-04 | E         | `uut.A` and a case with the colliding id already stored | ref A             | `case_already_exists` | none          | `id_collision` |

### linkAttempt

| Id     | Principal | Given                                                                                         | Request                                               | Outcome                                                            | Audit                | Requires             |
| ------ | --------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ | -------------------- | -------------------- |
| LA-01  | E         | `case.A`, `attempt.A1`                                                                        | `INITIAL_FAILURE`, expected 1                         | success                                                            | `attempt_linked`     |                      |
| LA-02  | E         | `case.A` with link A1 (version 2), `attempt.A1`, `attempt.A2`                                 | `RETEST`, expected 2                                  | success                                                            | `attempt_linked`     |                      |
| LA-03  | E         | `case.A.linked` (version 3) with `attempt.A1`, `attempt.A2`                                   | the identical link `A2` `RETEST`, expected 3          | success (`created: false`)                                         | none                 |                      |
| LA-04  | E         | `case.A` (version 1) and `attempt.A1` (an existing attempt of the same UUT A, not yet linked) | link `attempt.A1`, `INITIAL_FAILURE`, expected 7      | `concurrency_conflict` (service variant)                           | none                 |                      |
| LA-05  | E         | `case.A.linked` (version 3) with `attempt.A1`, `attempt.A2`                                   | the identical link, expected 1 (stale)                | `concurrency_conflict` (version takes precedence over idempotency) | none                 |                      |
| LA-06  | E         | `case.A`, `attempt.A1`                                                                        | role `ROOT_CAUSE`                                     | `invalid_link_role`                                                | none                 |                      |
| LA-07a | E         | `case.A`, `attempt.A1`                                                                        | `expectedVersion` omitted (**invalid by type**)       | `invalid_expected_version`                                         | none                 |                      |
| LA-07b | E         | same                                                                                          | `expectedVersion: '1'` (**invalid by type**)          | `invalid_expected_version`                                         | none                 |                      |
| LA-07c | E         | same                                                                                          | `1.5`                                                 | `invalid_expected_version`                                         | none                 |                      |
| LA-07d | E         | same                                                                                          | `0`                                                   | `invalid_expected_version`                                         | none                 |                      |
| LA-07e | E         | same                                                                                          | `2147483648`                                          | `invalid_expected_version`                                         | none                 |                      |
| LA-08  | E         | `attempt.A1`                                                                                  | `missing.case`                                        | `case_not_found`                                                   | none                 |                      |
| LA-09  | E         | `case.A`                                                                                      | `missing.attempt`                                     | `attempt_not_found`                                                | none                 |                      |
| LA-10  | E         | `case.A`, `attempt.B1`                                                                        | link B1 to a case of A                                | `uut_mismatch` (class `cross_uut`)                                 | none                 |                      |
| LA-11  | E         | `case.A` set to version 2147483647, `attempt.A1`                                              | a new link, expected 2147483647                       | `version_exhausted`                                                | none                 | `version_at_maximum` |
| LA-12  | E         | `case.A` (version 1), `attempt.A1`, `attempt.A2`                                              | two concurrent new links at the same expected version | one success and one `concurrency_conflict` (repository variant)    | one `attempt_linked` | `concurrent_race`    |
| LA-13  | R         | `case.A`, `attempt.A1`                                                                        | valid link                                            | `permission_denied`                                                | none                 |                      |
| LA-14  | none      | `case.A`, `attempt.A1`                                                                        | valid link                                            | `unauthenticated`                                                  | none                 |                      |

**Corrections kept from the review:** RU-07 (not OC-05) carries the duplicate UUT id; OC-05 is not part of this catalogue.

## 6. Scenario prerequisites and reachability

Each scenario-to-outcome mapping was checked against the service source and the existing tests; **no scenario contradicts current behavior.**

| Mapping                                   | Reachable under its stated prerequisite                                                                          | Evidence in the repository                                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| access outcomes                           | before any transaction; the guard order is authentication, correlation, permission                               | `access-control.ts`; `investigation-service.spec.ts`                                                                     |
| stage, role, `expectedVersion`, not-found | role and stage before the transaction; `expectedVersion` only after the case, the attempt and the same-UUT check | the malformed-`expectedVersion` integration test (`investigation-links.integration.test.ts`)                             |
| `uut_mismatch`                            | after existence                                                                                                  | the cross-UUT whole-stack test                                                                                           |
| LA-03, LA-04, LA-05                       | the duplicate needs the expected version to equal the current one; the conflicts need a different one            | the precedence and idempotency tests                                                                                     |
| `*_already_exists`                        | needs `id_collision`: the injected id source returns a stored id again                                           | existing tests use a fixed-id generator (`investigation-links.integration.test.ts`, `investigation.integration.test.ts`) |
| `version_exhausted`                       | needs `version_at_maximum`: a test-only SQL update to the case version                                           | the existing exhaustion tests                                                                                            |
| repository `concurrency_conflict`         | needs `concurrent_race`: a row-lock technique                                                                    | the existing repository-shape race test                                                                                  |

Setup, execution, replay and behavior assertions for the tagged scenarios belong to S0-09 or a separately authorized task. S0-08 does not claim to have run any of them.

## 7. Determinism and referential-integrity contract

1. Building the fixtures twice yields deeply equal results; nothing depends on the system clock, randomness, the environment, an external service or shared mutable state.
2. Every identifier is a valid lowercase UUIDv7 and unique across all fixtures; the `missing.*` ids resolve to nothing.
3. Timestamps are ISO UTC strings and strictly increase along each chain (4.3).
4. Every `givenEntities` reference resolves; every attempt, case and link names an existing UUT; a success link joins entities of one UUT. **Reachability closure for `linkAttempt` scenarios:** `givenEntities` must contain the case and every attempt that the request names, unless the declared outcome is the not-found code for exactly that entity, and each named attempt must belong to the case's UUT unless the declared outcome is `uut_mismatch`. A case with links implies its attempts and UUT; the tables list them explicitly. The service reads the case, then the attempt, then checks the UUT, and only then compares versions, so a conflict scenario without its attempt would answer `attempt_not_found`.
5. Cross-UUT scenarios are explicitly classified `cross_uut` and are never counted as valid.
6. A scenario's outcome agrees with its principal's permission for the operation (checked in `apps/api` against the private identity fixtures).
7. Every `requires` tag matches the outcome that needs it; scenarios without a tag need no setup beyond their `givenEntities` (as closed by rule 4).
8. Sequence sources are created per scenario or test context and are never module-global.

## 8. S0-08 and S0-09 boundary

| S0-08 (this specification)                         | S0-09 (not authorized here)                                     |
| -------------------------------------------------- | --------------------------------------------------------------- |
| fixture data and deterministic builders            | scenario execution and replay                                   |
| scenario inputs, prerequisites and outcome classes | PostgreSQL orchestration                                        |
| structural, drift, determinism and safety checks   | golden expected outputs and snapshots                           |
| expected audit action categories                   | actual-versus-expected comparison, full audit-record assertions |
|                                                    | golden invariant verification and orchestration                 |

Nothing in S0-08 may be described as a golden test or as completed runtime behavior verification.

## 9. Architecture, drift and safety verification plan

- **Dependency direction:** `pnpm check:architecture` passes with the checker and matrix unchanged. Whether `apps/api` test files may import `@sdris/testing` without a new matrix entry should follow from the existing rule that test files of apps and modules may import `testing`; **this has not been run and is the first implementation check.** If the checker rejects it, implementation stops and reports.
- **Workspace links only:** `packages/testing/package.json` gains `@sdris/contracts` and `@sdris/shared-kernel` as workspace dependencies; `apps/api/package.json` gains `@sdris/testing` as a **devDependency** (F10); the lockfile changes by those importer entries only. No third-party package is added. The production build must not import or bundle `@sdris/testing`, verified by a command on the built output, not assumed.
- **Public type surface:** a **new, independent test file** `tests/architecture/testing-surface.test.mjs` imports the existing `createSurfaceProgram` and `analyzeEntrypoint` from `scripts/architecture/type-surface.mjs` (and `workspaceSourcePaths`, `loadWorkspace` as the existing surface test does) to pin the exact exports of `@sdris/testing` and assert that no identity, module or persistence type is reachable. It does not modify the existing `type-surface.test.mjs` or any other existing regression test (F8), the checker, or the checker's own surface list. The existing test runner picks it up through its current `tests/architecture/*.test.mjs` pattern, so no script changes.
- **Drift checks (new spec files in `apps/api`, F4):** audit category literals against the public `InvestigationAuditAction` (F6); principal keys against the identity fixtures and outcome-versus-permission consistency (F7); outcome codes against `InvestigationErrorCode`.
- **Determinism, integrity and safety tests:** sections 7 and 3. The safety scan follows the marker policy of 9.1.
- **Mutation checks (all executed and recorded at implementation):** break a reference; duplicate an id; make a timestamp non-increasing; introduce a forbidden key and a real-looking value; add and drop an export (in the new surface test); drift an audit category and a principal key; mismatch an outcome code; drop a `requires` tag; use the invalid-by-type escape in an ordinary scenario; place `FCT` in a valid success scenario, a registered negative literal in the wrong scenario or with the wrong outcome, an unclassified metadata string, and a prohibited free-text value (the checks of 9.1).
- **Regression:** the full D9 verification locally and in a frozen-lockfile fresh clone, with every existing test unchanged (F8).

### 9.1 Synthetic-marker and safety-scan policy (field-aware)

The scan is **field-aware**, not a global string whitelist. It walks every string and number leaf of the entity fixtures and of every scenario together with its **field path**, and it accepts a leaf only if its path has a declared class below and the value satisfies that class. **A path with no declared class fails the scan**, so an unknown string field cannot bypass validation. All 46 approved scenarios of section 5 must be accepted by it, and the prohibited-content checks apply to every string, including negative literals and descriptions.

**Field classes**

| Field path                                                                                        | Class                      | Accepted values                                                                                                                                        |
| ------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| entity `serialNumber`, `hostname`, `externalExecutionReference`; the same fields inside `request` | synthetic-marked free text | non-empty values start with `SYNTH-` (serial and reference) or `synth-` (host name); the empty string only for `uut.C.serialNumber` and scenario RU-03 |
| any `id`, `uutId`, `caseId`, `attemptId`, `uut.id`, link `caseId` and `attemptId`; `missing.*`    | identifier                 | a lowercase UUIDv7 in the fixture namespace that resolves to a fixture entity or to a declared `missing.*` id                                          |
| any timestamp (`createdAt`, `registeredAt`, `openedAt`, `linkedAt`)                               | timestamp                  | the ISO UTC pattern                                                                                                                                    |
| `uut.entityType`                                                                                  | structural literal         | `UUT`                                                                                                                                                  |
| entity `stage`                                                                                    | closed vocabulary          | `IST`, `SAT`                                                                                                                                           |
| entity `role`                                                                                     | closed vocabulary          | `INITIAL_FAILURE`, `RETEST`, `SUPPORTING`, `CONTEXT`                                                                                                   |
| entity `version`, `created`                                                                       | number, boolean            | an integer from 1 to 2147483647; a boolean                                                                                                             |
| scenario `id`                                                                                     | scenario metadata          | the pattern of the catalogue ids (two letters, a dash, two digits, an optional letter) and unique                                                      |
| scenario `operation`                                                                              | scenario metadata          | the seven operation names                                                                                                                              |
| scenario `class`                                                                                  | scenario metadata          | `valid`, `invalid_input`, `access`, `missing_entity`, `duplicate`, `conflict`, `cross_uut`, `exhaustion`                                               |
| scenario `principal`                                                                              | scenario metadata          | `fixture-engineer`, `fixture-reader`, `fixture-automation` or `none`                                                                                   |
| scenario `correlation`                                                                            | scenario metadata          | `valid` or `invalid`                                                                                                                                   |
| scenario `inputKind`                                                                              | request discriminant       | absent, or `invalid_by_type` and only for LA-07a and LA-07b                                                                                            |
| scenario `givenEntities[]`                                                                        | structural reference       | a symbolic reference of the entity registry (`uut.A`, `case.A.linked`, `missing.case`, and so on)                                                      |
| scenario `outcome.kind`, `outcome.code`                                                           | closed set                 | `success` or `error`; one of the 15 `InvestigationErrorCode` values                                                                                    |
| scenario `audit[]`                                                                                | closed set                 | the four audit action categories                                                                                                                       |
| scenario `requires`                                                                               | closed set                 | `id_collision`, `version_at_maximum`, `concurrent_race`                                                                                                |
| scenario `description`                                                                            | prose                      | free text, subject to the prohibited-content checks only                                                                                               |
| `request.stage` in a **valid** scenario                                                           | closed vocabulary          | `IST`, `SAT`                                                                                                                                           |
| `request.role` in a **valid** scenario                                                            | closed vocabulary          | the four roles                                                                                                                                         |
| `request.expectedVersion` in a **valid** scenario                                                 | integer                    | an integer from 1 to 2147483647                                                                                                                        |

**Intentional negative-input literals** are not classes of their own. They are accepted only through this registry of named scenarios, and only when the scenario is declared invalid and its expected outcome is the matching error code:

| Scenario | Field                     | Literal          | Required scenario class and outcome                                                               |
| -------- | ------------------------- | ---------------- | ------------------------------------------------------------------------------------------------- |
| RA-04    | `request.stage`           | `FCT`            | `invalid_input`, error `investigation.invalid_test_stage`                                         |
| RA-05    | `request.stage`           | `ist`            | `invalid_input`, error `investigation.invalid_test_stage`                                         |
| LA-06    | `request.role`            | `ROOT_CAUSE`     | `invalid_input`, error `investigation.invalid_link_role`                                          |
| LA-07a   | `request.expectedVersion` | omitted          | `invalid_input` with `inputKind: invalid_by_type`, error `investigation.invalid_expected_version` |
| LA-07b   | `request.expectedVersion` | the string `'1'` | `invalid_input` with `inputKind: invalid_by_type`, error `investigation.invalid_expected_version` |
| LA-07c   | `request.expectedVersion` | `1.5`            | `invalid_input`, error `investigation.invalid_expected_version`                                   |
| LA-07d   | `request.expectedVersion` | `0`              | `invalid_input`, error `investigation.invalid_expected_version`                                   |
| LA-07e   | `request.expectedVersion` | `2147483648`     | `invalid_input`, error `investigation.invalid_expected_version`                                   |

LA-04 (`expectedVersion` 7) is a valid integer in a `conflict` scenario and needs no registry entry. A negative literal is rejected anywhere else: in an ordinary valid scenario, in another scenario id, in another field, or with a different expected outcome. Ordinary valid scenarios accept no arbitrary value in any field.

**Prohibited everywhere (every string):** real customer data, real server serial numbers, credentials and tokens, production hostnames or infrastructure identifiers, `@` addresses, URLs, IP addresses, credential-like text, and identity capabilities (the forbidden keys `actor`, `handle`, `credential`, `token`, `permissions`, `secret`, `password`).

The scan is test-local code. It shows that the fixtures conform to this policy; it does not show that a value is not real, which is why the marker is required on the free-text fields. It is not production runtime validation and does not claim wire conformance.

**Negative checks the verification must include** (proposed here; nothing is implemented or executed at this stage): (a) an invalid stage such as `FCT` placed in a valid success scenario such as RA-01 is detected; (b) a registered negative literal in the wrong scenario, in the wrong field or with a different expected outcome is detected (for example `ROOT_CAUSE` in LA-01, or RA-04 declared as a success); (c) `inputKind: invalid_by_type` on any scenario other than LA-07a and LA-07b is detected; (d) an unclassified metadata string (a new field, or a `class` value outside the set) is detected; (e) a prohibited free-text value is detected: a non-empty serial without the marker, a `prod-` style host name, an `@` address or a credential-like description.

## 10. Proposed acceptance criteria

1. Fixtures for the four entities and the catalogue of section 5, with prerequisites and outcome classes, exist and are typed by the S0-07 contracts; the invalid-by-type kind is used only for LA-07a and LA-07b.
2. Determinism holds as in section 7 (1, 2, 3, 8).
3. Referential integrity holds (section 7: 4 to 7).
4. Drift checks hold for audit categories, principal keys, outcome codes and permission consistency.
5. The field-aware safety scan of 9.1 accepts all 46 approved scenarios (including the documented empty serial and the registered negative-input literals), rejects the same values outside their named scenario context, fails on an unclassified field, and no identity capability is reachable; it is test-local and not production runtime validation.
6. The `@sdris/testing` export surface is pinned by the new independent file `tests/architecture/testing-surface.test.mjs`; no existing test file, the checker rules or the matrix is changed; the production build does not reference `@sdris/testing`.
7. Manifests and the lockfile change only by the workspace links of section 9; no third-party dependency is added.
8. Existing tests are unmodified (including `tests/architecture/type-surface.test.mjs`) and still pass.
9. The full D9 verification passes locally and in a fresh clone; every mutation check is detected.
10. No scenario is executed, no golden snapshot, replay or comparison exists, and no S0-09, HTTP, serializer, SQL-seed or runtime-validation claim is made.

## 11. Implementation file scope and test plan (proposed; not authorized)

- `packages/testing/package.json`; `packages/testing/src/{index,types,ids,time,entities,scenarios}.ts`.
- `apps/api/package.json` (a `devDependencies` workspace link); `pnpm-lock.yaml`.
- New `apps/api/src/fixtures/*.spec.ts`: determinism, integrity, drift, safety.
- One **new** file `tests/architecture/testing-surface.test.mjs` (no existing test file is edited).
- Documentation: an S0-08 acceptance record draft and a short fixture guide.

Not touched: modules, infrastructure, migrations and seeds, scripts, the checker, the matrix, existing tests, `main.ts`.

Order: record the authorization; confirm the checker accepts a test-file import of `@sdris/testing`; write the drift and integrity tests first; add types, ids and time; entities; scenarios; the surface test; documentation; D9, mutation checks and a fresh clone; PR and independent review.

## 12. Risks and limitations

| Risk or limitation                                                                | Handling                                                                          |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Mirrored literals (audit categories, principal keys) can drift from their sources | drift tests in `apps/api`                                                         |
| Fixtures mistaken for golden answers                                              | outcome classes only; the S0-09 boundary is stated in the code documentation      |
| The invalid-by-type escape weakens typing for two cases                           | discriminated kind, restricted by a test                                          |
| Positional id consumption is observed behavior and may change                     | documented as non-contractual; a future execution must re-check it                |
| Compile-time shapes can mask wrong runtime values                                 | integrity and safety checks are test-local runtime checks, not product validation |
| The checker's treatment of `@sdris/testing` imports is unconfirmed                | first implementation step; stop and report on failure                             |

Carried-over limitations: the S0-07 types are not runtime validation; the repository variant of `concurrency_conflict` is type-level only; no HTTP exists; no process-startup claim; no CI.

## 13. Open obligations (none closed)

OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1, FU-2, FU-4, F2 and CI (S0-10) stay open. PR #15 is a historical reference, neither merged, modified nor closed.

## 14. Proposed execution baseline and authorization (NOT recorded)

For a separate Owner decision: baseline `1d3faf2182cb97741a3d28bd18edd0ed137f4776`, or the new `main` once this documentation PR is merged (recommended); executor Claude Code, reviewer Codex, final authority the Engineering Owner; branch `feat/s0-08-synthetic-fixtures`; explicit-path staging; the verification of section 9; normal push and PR; no merge, deployment or closure of any obligation; a genuine contradiction with an accepted contract is reported, not repaired.
