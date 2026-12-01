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
| `case.A.after_A1`                                | for A, version 2, with `link.A1` only (the state between the two links)         |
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
  readonly request: RequestOf<Op>; // an S0-07 request type, ids fixed; for `concurrent_race` an ordered pair of the same request type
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

| Id    | Principal              | Given                                                                 | Request                                                      | Outcome                   | Audit            | Requires       |
| ----- | ---------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------- | ---------------- | -------------- |
| RU-01 | E                      | none                                                                  | `serialNumber: 'SYNTH-SN-0001'`, `hostname: 'synth-host-01'` | success                   | `uut_registered` |                |
| RU-02 | E                      | none                                                                  | `{}` (no fields)                                             | success                   | `uut_registered` |                |
| RU-03 | E                      | none                                                                  | `serialNumber: ''` (the documented empty value)              | success                   | `uut_registered` |                |
| RU-04 | R                      | none                                                                  | `{}` (no fields)                                             | `permission_denied`       | none             |                |
| RU-05 | none                   | none                                                                  | `{}` (no fields)                                             | `unauthenticated`         | none             |                |
| RU-06 | E, invalid correlation | none                                                                  | `{}` (no fields)                                             | `invalid_request_context` | none             |                |
| RU-07 | E                      | none (the colliding entity is the scenario's own first call; see 6.1) | `{}` (no fields), called a second time with a reused id      | `uut_already_exists`      | none             | `id_collision` |

### getUut, getTestAttempt, getCase

| Id    | Principal | Given                                                        | Request                                          | Outcome           | Audit |
| ----- | --------- | ------------------------------------------------------------ | ------------------------------------------------ | ----------------- | ----- |
| GU-01 | E         | `uut.A`                                                      | `id: uut.A`                                      | success           | none  |
| GU-02 | E         | none                                                         | `id: missing.uut`                                | success (absent)  | none  |
| GU-03 | R         | `uut.A`                                                      | `id: uut.A`                                      | success           | none  |
| GU-04 | none      | none                                                         | `id: uut.A`                                      | `unauthenticated` | none  |
| GA-01 | E         | `attempt.A1`                                                 | `id: attempt.A1`                                 | success           | none  |
| GA-02 | E         | none                                                         | `id: missing.attempt`                            | success (absent)  | none  |
| GC-01 | E         | `case.A`                                                     | `id: case.A`                                     | success           | none  |
| GC-02 | E         | none                                                         | `id: missing.case`                               | success (absent)  | none  |
| GC-03 | R         | `case.A.linked` with its `uut.A`, `attempt.A1`, `attempt.A2` | `id: case.A` (read in the state `case.A.linked`) | success           | none  |

### registerTestAttempt

| Id    | Principal | Given                                                                     | Request                                                                                   | Outcome                  | Audit                     | Requires       |
| ----- | --------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------ | ------------------------- | -------------- |
| RA-01 | E         | `uut.A`                                                                   | `uutId: uut.A`, `stage: 'IST'`                                                            | success                  | `test_attempt_registered` |                |
| RA-02 | E         | `uut.A`                                                                   | `uutId: uut.A`, `stage: 'SAT'`, `externalExecutionReference: 'SYNTH-RUN-0002'`            | success                  | `test_attempt_registered` |                |
| RA-03 | A         | `uut.A`                                                                   | `uutId: uut.A`, `stage: 'IST'`                                                            | success                  | `test_attempt_registered` |                |
| RA-04 | E         | `uut.A`                                                                   | `uutId: uut.A`, `stage: 'FCT'` (registered negative literal)                              | `invalid_test_stage`     | none                      |                |
| RA-05 | E         | `uut.A`                                                                   | `uutId: uut.A`, `stage: 'ist'` (registered negative literal; the match is case-sensitive) | `invalid_test_stage`     | none                      |                |
| RA-06 | E         | none                                                                      | `uutId: missing.uut`, `stage: 'IST'`                                                      | `uut_not_found`          | none                      |                |
| RA-07 | R         | `uut.A`                                                                   | `uutId: uut.A`, `stage: 'IST'`                                                            | `permission_denied`      | none                      |                |
| RA-08 | E         | `uut.A` (the colliding attempt is the scenario's own first call; see 6.1) | `uutId: uut.A`, `stage: 'IST'`, called a second time with a reused id                     | `attempt_already_exists` | none                      | `id_collision` |

### openCase

| Id    | Principal | Given                                                                  | Request                                                                        | Outcome               | Audit         | Requires       |
| ----- | --------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------- | ------------- | -------------- |
| OC-01 | E         | `uut.A`                                                                | `uut: { entityType: 'UUT', id: uut.A }`                                        | success               | `case_opened` |                |
| OC-02 | E         | none                                                                   | `uut: { entityType: 'UUT', id: missing.uut }`                                  | `uut_not_found`       | none          |                |
| OC-03 | A         | `uut.A`                                                                | `uut: { entityType: 'UUT', id: uut.A }`                                        | `permission_denied`   | none          |                |
| OC-04 | E         | `uut.A` (the colliding case is the scenario's own first call; see 6.1) | `uut: { entityType: 'UUT', id: uut.A }`, called a second time with a reused id | `case_already_exists` | none          | `id_collision` |

### linkAttempt

| Id     | Principal | Given                                                                                         | Request                                                                                                                                                                                                                                 | Outcome                                                            | Audit                | Requires             |
| ------ | --------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------- | -------------------- |
| LA-01  | E         | `case.A`, `attempt.A1`                                                                        | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`                                                                                                                                              | success                                                            | `attempt_linked`     |                      |
| LA-02  | E         | `case.A.after_A1` (version 2), `attempt.A1`, `attempt.A2`                                     | `caseId: case.A`, `attemptId: attempt.A2`, `role: 'RETEST'`, `expectedVersion: 2`                                                                                                                                                       | success                                                            | `attempt_linked`     |                      |
| LA-03  | E         | `case.A.linked` (version 3) with `attempt.A1`, `attempt.A2`                                   | `caseId: case.A`, `attemptId: attempt.A2`, `role: 'RETEST'`, `expectedVersion: 3` (the identical link)                                                                                                                                  | success (`created: false`)                                         | none                 |                      |
| LA-04  | E         | `case.A` (version 1) and `attempt.A1` (an existing attempt of the same UUT A, not yet linked) | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 7`                                                                                                                                              | `concurrency_conflict` (service variant)                           | none                 |                      |
| LA-05  | E         | `case.A.linked` (version 3) with `attempt.A1`, `attempt.A2`                                   | `caseId: case.A`, `attemptId: attempt.A2`, `role: 'RETEST'`, `expectedVersion: 1` (the identical link, stale version)                                                                                                                   | `concurrency_conflict` (version takes precedence over idempotency) | none                 |                      |
| LA-06  | E         | `case.A`, `attempt.A1`                                                                        | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'ROOT_CAUSE'`, `expectedVersion: 1` (registered negative literal)                                                                                                                     | `invalid_link_role`                                                | none                 |                      |
| LA-07a | E         | `case.A`, `attempt.A1`                                                                        | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion` omitted (**invalid by type**)                                                                                                                   | `invalid_expected_version`                                         | none                 |                      |
| LA-07b | E         | same                                                                                          | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: '1'` (**invalid by type**)                                                                                                                      | `invalid_expected_version`                                         | none                 |                      |
| LA-07c | E         | same                                                                                          | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1.5` (registered negative literal)                                                                                                              | `invalid_expected_version`                                         | none                 |                      |
| LA-07d | E         | same                                                                                          | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 0` (registered negative literal)                                                                                                                | `invalid_expected_version`                                         | none                 |                      |
| LA-07e | E         | same                                                                                          | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 2147483648` (registered negative literal)                                                                                                       | `invalid_expected_version`                                         | none                 |                      |
| LA-08  | E         | `attempt.A1`                                                                                  | `caseId: missing.case`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`                                                                                                                                        | `case_not_found`                                                   | none                 |                      |
| LA-09  | E         | `case.A`                                                                                      | `caseId: case.A`, `attemptId: missing.attempt`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`                                                                                                                                         | `attempt_not_found`                                                | none                 |                      |
| LA-10  | E         | `case.A`, `attempt.B1`                                                                        | `caseId: case.A`, `attemptId: attempt.B1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`                                                                                                                                              | `uut_mismatch` (class `cross_uut`)                                 | none                 |                      |
| LA-11  | E         | `case.A` set to version 2147483647, `attempt.A1`                                              | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 2147483647` (the case version is set to 2147483647 first; see 6.1)                                                                              | `version_exhausted`                                                | none                 | `version_at_maximum` |
| LA-12  | E         | `case.A` (version 1), `attempt.A1`, `attempt.A2`                                              | **an ordered pair** of requests: (`caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`) and (`caseId: case.A`, `attemptId: attempt.A2`, `role: 'RETEST'`, `expectedVersion: 1`), run concurrently | one success and one `concurrency_conflict` (repository variant)    | one `attempt_linked` | `concurrent_race`    |
| LA-13  | R         | `case.A`, `attempt.A1`                                                                        | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`                                                                                                                                              | `permission_denied`                                                | none                 |                      |
| LA-14  | none      | `case.A`, `attempt.A1`                                                                        | `caseId: case.A`, `attemptId: attempt.A1`, `role: 'INITIAL_FAILURE'`, `expectedVersion: 1`                                                                                                                                              | `unauthenticated`                                                  | none                 |                      |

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

### 6.1 Meaning of the prerequisite tags (declared, not executed)

- `id_collision`: no colliding entity exists in the fixture registry. The scenario's first call creates the entity and a second call of the same command reuses its id through a scripted id source (the observed consumption order is in 4.6). RU-07, RA-08 and OC-04 therefore list only the entities the command needs (`uut.A` where a UUT must exist) and no `*.collision` reference.
- `version_at_maximum`: the case named in `givenEntities` is brought to version 2147483647 by a test-only setup step before the call (LA-11).
- `concurrent_race`: the `request` of LA-12 is an ordered pair, executed concurrently with the technique of the existing race tests.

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
- **Mutation checks (all executed and recorded at implementation):** break a reference; duplicate an id; make a timestamp non-increasing; introduce a forbidden key and a real-looking value; add and drop an export (in the new surface test); drift an audit category and a principal key; mismatch an outcome code; drop a `requires` tag; use the invalid-by-type escape in an ordinary scenario; apply the proposed negative checks of 9.2, including a valid stage placed in a non-valid scenario (accepted), an invalid stage in an unrelated scenario (rejected), an unclassified request field, a negative literal under a wrong scenario id or expected error code, an unclassified metadata string and a prohibited free-text value.
- **Regression:** the full D9 verification locally and in a frozen-lockfile fresh clone, with every existing test unchanged (F8).

### 9.1 Synthetic-marker and safety-scan policy (field-aware)

The scan is **field-aware**, not a global string whitelist. It walks every string, number and absent-field condition of the entity fixtures and of every scenario together with its **field path**, and accepts a leaf only if its path has a declared class below and the value satisfies that class. **A path with no declared class fails the scan**, so an unknown field cannot bypass it.

**Principle: ordinary typed request values are classified by their own field-specific rule, independently of the enclosing `class` of the scenario.** A scenario of class `conflict`, `missing_entity`, `access`, `duplicate`, `cross_uut` or `exhaustion` is not required to contain an invalid value, and nothing about its class widens or narrows what a field accepts. Only the registry below admits an invalid value.

**Field classes**

| Field path                                                                                                                                                                                                                                                                                                                                                                                                | Class                      | Accepted values                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entity `serialNumber`, `hostname`, `externalExecutionReference`; the same fields inside `request`                                                                                                                                                                                                                                                                                                         | synthetic-marked free text | non-empty values start with `SYNTH-` (serial and reference) or `synth-` (host name); the empty string only for `uut.C.serialNumber` and scenario RU-03                                                                                      |
| entity `id`; `caseId` and `attemptId` of a standalone CaseTestAttemptLink (`link.A1`, `link.A2`); `links[*].caseId`, `links[*].attemptId` of the links nested in an InvestigationCase; entity-side `uut.id` of a TestAttempt, an InvestigationCase and a CaseTestAttemptLink, and `links[*].uut.id` inside a case; `request.id`, `request.uutId`, `request.caseId`, `request.attemptId`, `request.uut.id` | identifier / reference     | a fixture UUIDv7 in the fixture namespace that resolves to the intended entity of the registry (or to a declared `missing.*` id in scenario data); the referenced UUT, case and attempt must be the intended ones (section 7, rules 4 to 5) |
| any timestamp (`createdAt`, `registeredAt`, `openedAt`, and `linkedAt` of a standalone or a nested link)                                                                                                                                                                                                                                                                                                  | timestamp                  | the ISO UTC pattern                                                                                                                                                                                                                         |
| `uut.entityType`, `links[*].uut.entityType`, `request.uut.entityType`                                                                                                                                                                                                                                                                                                                                     | structural literal         | `UUT`                                                                                                                                                                                                                                       |
| entity `stage` and `request.stage`, **in every scenario class**                                                                                                                                                                                                                                                                                                                                           | closed vocabulary          | `IST`, `SAT`                                                                                                                                                                                                                                |
| entity `role` (standalone link) and `links[*].role` (nested link), and `request.role`, **in every scenario class**                                                                                                                                                                                                                                                                                        | closed vocabulary          | `INITIAL_FAILURE`, `RETEST`, `SUPPORTING`, `CONTEXT`                                                                                                                                                                                        |
| `request.expectedVersion`, **in every scenario class**                                                                                                                                                                                                                                                                                                                                                    | integer                    | an integer from 1 to 2147483647 (so `7`, `3`, `1` and `2147483647` of LA-04, LA-03, LA-05 and LA-11 are ordinary)                                                                                                                           |
| entity `version`, `created`                                                                                                                                                                                                                                                                                                                                                                               | number, boolean            | an integer from 1 to 2147483647; a boolean                                                                                                                                                                                                  |
| scenario `id`                                                                                                                                                                                                                                                                                                                                                                                             | scenario metadata          | the catalogue id pattern (two letters, a dash, two digits, an optional letter), unique                                                                                                                                                      |
| scenario `operation`                                                                                                                                                                                                                                                                                                                                                                                      | scenario metadata          | the seven operation names                                                                                                                                                                                                                   |
| scenario `class`                                                                                                                                                                                                                                                                                                                                                                                          | scenario metadata          | `valid`, `invalid_input`, `access`, `missing_entity`, `duplicate`, `conflict`, `cross_uut`, `exhaustion`                                                                                                                                    |
| scenario `principal`                                                                                                                                                                                                                                                                                                                                                                                      | scenario metadata          | `fixture-engineer`, `fixture-reader`, `fixture-automation` or `none`                                                                                                                                                                        |
| scenario `correlation`                                                                                                                                                                                                                                                                                                                                                                                    | scenario metadata          | `valid` or `invalid`                                                                                                                                                                                                                        |
| scenario `inputKind`                                                                                                                                                                                                                                                                                                                                                                                      | request discriminant       | absent, or `invalid_by_type` and only for LA-07a and LA-07b                                                                                                                                                                                 |
| scenario `givenEntities[]`                                                                                                                                                                                                                                                                                                                                                                                | structural reference       | a symbolic reference of the entity registry (4.3)                                                                                                                                                                                           |
| scenario `outcome.kind`, `outcome.code`                                                                                                                                                                                                                                                                                                                                                                   | closed set                 | `success` or `error`; one of the 15 `InvestigationErrorCode` values                                                                                                                                                                         |
| scenario `audit[]`                                                                                                                                                                                                                                                                                                                                                                                        | closed set                 | the four audit action categories                                                                                                                                                                                                            |
| scenario `requires`                                                                                                                                                                                                                                                                                                                                                                                       | closed set                 | `id_collision`, `version_at_maximum`, `concurrent_race`                                                                                                                                                                                     |
| scenario `description`                                                                                                                                                                                                                                                                                                                                                                                    | prose                      | free text, subject to the prohibited-content checks only                                                                                                                                                                                    |
| scenario `request` of a `concurrent_race` scenario                                                                                                                                                                                                                                                                                                                                                        | ordered pair               | two elements of the operation's request type, each classified by the rows above                                                                                                                                                             |

**Containers.** The only object and array containers a fixture may hold are the declared ones: `uut` (the reference object of a TestAttempt, an InvestigationCase and a CaseTestAttemptLink, and `request.uut`), `links` (the array of CaseTestAttemptLink objects of an InvestigationCase, which may be empty), the `request` object of a scenario and, for `concurrent_race`, its ordered pair, and the `outcome` object. There is no blanket exception for other nested objects, arrays or strings: a leaf under an undeclared container, and any nested field that is not listed above, fails the scan. Identifier rules are **path-specific, never a wildcard**: an identifier-shaped field at a path that is not listed (for example a nested `parentId`) is unclassified, whatever its value.

**Intentional negative-input literals** are accepted **only** when all five of the following agree: (1) the named scenario id, (2) the exact field path, (3) the declared scenario class, (4) the expected error code, (5) the registered value or absence condition.

| Scenario | Field path                | Registered value                                | Class           | Expected error code                      |
| -------- | ------------------------- | ----------------------------------------------- | --------------- | ---------------------------------------- |
| RA-04    | `request.stage`           | `FCT`                                           | `invalid_input` | `investigation.invalid_test_stage`       |
| RA-05    | `request.stage`           | `ist`                                           | `invalid_input` | `investigation.invalid_test_stage`       |
| LA-06    | `request.role`            | `ROOT_CAUSE`                                    | `invalid_input` | `investigation.invalid_link_role`        |
| LA-07a   | `request.expectedVersion` | absent (`inputKind: invalid_by_type`)           | `invalid_input` | `investigation.invalid_expected_version` |
| LA-07b   | `request.expectedVersion` | the string `'1'` (`inputKind: invalid_by_type`) | `invalid_input` | `investigation.invalid_expected_version` |
| LA-07c   | `request.expectedVersion` | `1.5`                                           | `invalid_input` | `investigation.invalid_expected_version` |
| LA-07d   | `request.expectedVersion` | `0`                                             | `invalid_input` | `investigation.invalid_expected_version` |
| LA-07e   | `request.expectedVersion` | `2147483648`                                    | `invalid_input` | `investigation.invalid_expected_version` |

An invalid value is rejected when it appears in any other scenario, field, class or outcome, including an otherwise valid scenario and an unrelated invalid scenario. F11 is not weakened: the invalid-by-type kind stays limited to LA-07a and LA-07b.

**Prohibited everywhere (every string):** real customer data, real server serial numbers, credentials and tokens, production hostnames or infrastructure identifiers, `@` addresses, URLs, IP addresses, credential-like text, and identity capabilities (the forbidden keys `actor`, `handle`, `credential`, `token`, `permissions`, `secret`, `password`).

The scan is test-local code. It shows that the fixtures conform to this policy; it does not show that a value is not real, which is why the marker is required on the free-text fields. It is not production runtime validation and does not claim wire conformance.

### 9.2 Classification matrix over all 46 scenarios

The eventual S0-08 tests **will exercise the complete matrix**: for every one of the 46 scenarios, every metadata field, every request field and value (normal typed values, registered negative inputs, optional and absent fields), every referenced entity, the expected outcome and the prerequisite are classified by an explicit, applicable rule of 9.1, and a field without a rule fails.

A read-only analysis of the 46 scenarios of section 5, run for this correction in a scratch script outside the repository (not a repository test, and it is not presented as one), gave:

- **As the section 5 text stood at `38b6a8d`, with the rules of 9.1:** 16 scenarios could not be classified completely (19 fields), none because of the ordinary-value rule. Request fields were left implicit for LA-06 (`expectedVersion`), LA-07a to e, LA-08, LA-09, LA-10 (`role` and `expectedVersion`) and for LA-12, LA-13 and LA-14 (prose only); `case.A` with link A1 (LA-02) and the collision entities of RU-07, RA-08 and OC-04 had no symbolic reference in the registry.
- **Corrections made here instead of a broad exception:** every request field is now written out in section 5 (and LA-12's request is an ordered pair); the registry gains `case.A.after_A1`; the collision prerequisite is defined as the scenario's own first call (6.1), so no `*.collision` entity is needed.
- **As corrected:** 0 unclassified fields in 46 scenarios. Field-class counts: scenario metadata 184, closed sets 61 (outcome, audit, requires), request discriminants 46, symbolic references 53, identifiers in requests 55, structural references 4, synthetic-marked free text 3 plus 1 documented empty value, closed-vocabulary values 24, integers in range 14, registered negative literals 7 (LA-07a is an absence, so seven literals and one absence for the eight registry rows).

**Entity fixtures (added for Codex finding 4749282044).** The matrix also walks **every leaf path of the four required entity fixture types**, including each nested object and each array element: UutDto (`uut.A`, `uut.B`, `uut.C`), TestAttemptDto (`attempt.A1`, `attempt.A2`, `attempt.B1`), InvestigationCaseDto (`case.A`, `case.A.after_A1`, `case.A.linked`, with their nested `links[*]` elements) and CaseTestAttemptLinkDto (`link.A1`, `link.A2`). Every `uut` reference is `{ entityType: 'UUT', id }` in the S0-07 shape, so `uut.entityType` and `uut.id` are classified at each of those places, and `links[*].uut.entityType` and `links[*].uut.id` inside a case.

A read-only, specification-level analysis (a scratch script outside the repository, not a repository test, and no test was executed) gave:

- **With the 9.1 rules of `28e6f10`:** 11 of 70 entity leaf occurrences could not be classified, all of them `uut.id`: TestAttempt `attempt.A1`, `attempt.A2`, `attempt.B1`; InvestigationCase `case.A`, `case.A.after_A1`, `case.A.linked`; the nested `links[0].uut.id` of `case.A.after_A1` and `links[0..1].uut.id` of `case.A.linked`; and CaseTestAttemptLinkDto `link.A1`, `link.A2`. This is the finding.
- **With the corrected rules of `4ddcb74` (Codex finding 4749498658):** that text still listed only the nested `links[*].caseId` and `links[*].attemptId`, so the **standalone** `caseId` and `attemptId` of `link.A1` and `link.A2` (four occurrences, 66 of 70 classified) were unclassified. The earlier statement of 0 of 70 came from a scratch rule set that was more lenient than the written 9.1 and is withdrawn.
- **With the rules of this change:** 0 unclassified, 0 value violations, 0 required DTO paths missing, 0 fixture paths that are not DTO fields, of 70 entity leaf occurrences, checked path by path against the S0-07 DTO source and not by count. **Counts, kept separate:** 46 scenarios checked (452 classified field occurrences); 11 top-level entity fixtures checked (3 UUT, 3 TestAttempt, 3 InvestigationCase, 2 CaseTestAttemptLink) and 3 nested link elements inside the case fixtures, with 70 classified leaf occurrences (UutDto 9, TestAttemptDto 16, InvestigationCaseDto 33, CaseTestAttemptLinkDto 12; identifiers 30, timestamps 14, structural literals 11, closed-vocabulary values 8, marked free text 4 including the documented empty serial, integers 3); **522 classified field occurrences in total**. The totals equal the earlier figures because the earlier scratch rule set had counted the four standalone fields; what changed is that the written rule now covers them.
- **Reference integrity checked in the same analysis:** every nested `uut.id` resolves to the intended UUT (the attempts and the case of A point to `uut.A`, `attempt.B1` to `uut.B`); every nested link carries its containing case's id and a `uut` equal to the case's; every link's attempt exists and belongs to the same UUT; **each standalone link (`link.A1`, `link.A2`) has a `caseId` equal to `case.A`, an `attemptId` of an existing attempt of the same UUT, a `uut` equal to that attempt's, and equals the corresponding nested link of `case.A.linked`**; identifiers are valid UUIDv7 in the fixture namespace and unique; timestamps are valid and ordered along the chain. No entity shape failed the policy, so nothing was broadened.
- Identity capabilities and prohibited real-world data stay excluded, the documented empty serial stays permitted (`uut.C`), and the negative-input restrictions are unchanged.

**Field-path audit of the four S0-07 DTO shapes.** The paths below are taken from the `packages/contracts/src/investigation.ts` definitions (`UutDto`, `TestAttemptDto`, `CaseTestAttemptLinkDto`, `InvestigationCaseDto`, with `UutRefDto` and `links: readonly CaseTestAttemptLinkDto[]` expanded), then compared with the leaf paths actually present in every fixture. Optional paths (`serialNumber`, `hostname`, `externalExecutionReference`) may be absent and are then not leaves; absent in `uut.B` (serial, host name), `uut.C` (host name), `attempt.A1` and `attempt.B1` (execution reference). `case.A` has an empty `links` array and so no `links[*]` leaves. "Ref" marks a reference whose target and UUT agreement is checked by the integrity rules (section 7).

| DTO / path                                     | Fixtures (leaf occurrences)                                 | Value category        | 9.1 rule                   | Accepted | Ref |
| ---------------------------------------------- | ----------------------------------------------------------- | --------------------- | -------------------------- | -------- | --- |
| UutDto `id`                                    | `uut.A`, `uut.B`, `uut.C` (3)                               | UUIDv7                | identifier                 | yes      | no  |
| UutDto `serialNumber`                          | `uut.A`, `uut.C` (2; `uut.C` is the documented empty value) | marked text / empty   | synthetic-marked free text | yes      | no  |
| UutDto `hostname`                              | `uut.A` (1)                                                 | marked text           | synthetic-marked free text | yes      | no  |
| UutDto `createdAt`                             | `uut.A`, `uut.B`, `uut.C` (3)                               | ISO UTC               | timestamp                  | yes      | no  |
| TestAttemptDto `id`                            | `attempt.A1`, `attempt.A2`, `attempt.B1` (3)                | UUIDv7                | identifier                 | yes      | no  |
| TestAttemptDto `uut.entityType`                | the three attempts (3)                                      | `UUT`                 | structural literal         | yes      | no  |
| TestAttemptDto `uut.id`                        | the three attempts (3)                                      | UUIDv7                | identifier                 | yes      | yes |
| TestAttemptDto `stage`                         | the three attempts (3)                                      | `IST` / `SAT`         | closed vocabulary          | yes      | no  |
| TestAttemptDto `externalExecutionReference`    | `attempt.A2` (1)                                            | marked text           | synthetic-marked free text | yes      | no  |
| TestAttemptDto `registeredAt`                  | the three attempts (3)                                      | ISO UTC               | timestamp                  | yes      | no  |
| InvestigationCaseDto `id`                      | `case.A`, `case.A.after_A1`, `case.A.linked` (3)            | UUIDv7                | identifier                 | yes      | no  |
| InvestigationCaseDto `uut.entityType`          | the three cases (3)                                         | `UUT`                 | structural literal         | yes      | no  |
| InvestigationCaseDto `uut.id`                  | the three cases (3)                                         | UUIDv7                | identifier                 | yes      | yes |
| InvestigationCaseDto `openedAt`                | the three cases (3)                                         | ISO UTC               | timestamp                  | yes      | no  |
| InvestigationCaseDto `version`                 | the three cases (3: 1, 2, 3)                                | integer 1..2147483647 | integer                    | yes      | no  |
| InvestigationCaseDto `links[*].caseId`         | `case.A.after_A1` (1), `case.A.linked` (2)                  | UUIDv7                | identifier                 | yes      | yes |
| InvestigationCaseDto `links[*].attemptId`      | `case.A.after_A1` (1), `case.A.linked` (2)                  | UUIDv7                | identifier                 | yes      | yes |
| InvestigationCaseDto `links[*].uut.entityType` | `case.A.after_A1` (1), `case.A.linked` (2)                  | `UUT`                 | structural literal         | yes      | no  |
| InvestigationCaseDto `links[*].uut.id`         | `case.A.after_A1` (1), `case.A.linked` (2)                  | UUIDv7                | identifier                 | yes      | yes |
| InvestigationCaseDto `links[*].role`           | `case.A.after_A1` (1), `case.A.linked` (2)                  | link role             | closed vocabulary          | yes      | no  |
| InvestigationCaseDto `links[*].linkedAt`       | `case.A.after_A1` (1), `case.A.linked` (2)                  | ISO UTC               | timestamp                  | yes      | no  |
| CaseTestAttemptLinkDto `caseId`                | `link.A1`, `link.A2` (2)                                    | UUIDv7                | identifier (**added**)     | yes      | yes |
| CaseTestAttemptLinkDto `attemptId`             | `link.A1`, `link.A2` (2)                                    | UUIDv7                | identifier (**added**)     | yes      | yes |
| CaseTestAttemptLinkDto `uut.entityType`        | `link.A1`, `link.A2` (2)                                    | `UUT`                 | structural literal         | yes      | no  |
| CaseTestAttemptLinkDto `uut.id`                | `link.A1`, `link.A2` (2)                                    | UUIDv7                | identifier                 | yes      | yes |
| CaseTestAttemptLinkDto `role`                  | `link.A1`, `link.A2` (2)                                    | link role             | closed vocabulary          | yes      | no  |
| CaseTestAttemptLinkDto `linkedAt`              | `link.A1`, `link.A2` (2)                                    | ISO UTC               | timestamp                  | yes      | no  |

The 27 path rows total 70 leaf occurrences (UutDto 9, TestAttemptDto 16, InvestigationCaseDto 33, CaseTestAttemptLinkDto 12). Under the literal text of `4ddcb74` exactly two rows were unclassified: standalone `caseId` and `attemptId` (2 occurrences each). The comparison found no DTO path without a rule and no rule-less fixture path.

**Proposed entity-fixture mutation checks (future tests; not implemented or executed here):** (g) removing the classification of entity-side `uut.id` is detected as unclassified leaves; (h) an invalid value in a nested UUIDv7 field (for example `attempt.A1.uut.id`) is rejected; (i) a `uut.entityType` other than `UUT` is rejected; (j) an added unclassified nested field (for example `links[0].notes`) is rejected; (k) a broken nested reference (a link whose `caseId` differs from its case, or whose attempt belongs to another UUT) is rejected by the integrity rule. **Standalone link checks (added for Codex finding 4749498658):** (l) removing the classification of standalone `caseId` is detected as unclassified leaves in `link.A1` and `link.A2`; (m) removing the classification of standalone `attemptId` is detected likewise; (n) replacing either identifier with an invalid UUIDv7 (not a UUIDv7, or a wrong version nibble) is rejected; (o) an unclassified nested or standalone identifier-shaped field (for example `links[0].parentId` or `link.A1.reportId`) is rejected, because identifier rules are path-specific; (p) breaking integrity between a standalone link and its case or attempt (a `caseId` of no case fixture, an `attemptId` of no attempt or of an attempt of another UUT, a `uut` differing from the attempt's, or a link that differs from the matching nested link of `case.A.linked`) is rejected by the integrity rule. A scratch run of these ten behaved as stated; the documented empty serial of `uut.C` stayed accepted and a non-empty serial without the marker was rejected.

**Proposed negative checks (not implemented or executed here):** (a) a valid stage such as `SAT` placed in a non-valid scenario such as RA-06 is **accepted** by the field policy, and a valid role or version in a `conflict` scenario such as LA-04 is accepted; (b) an invalid stage such as `FCT` placed in a valid success scenario (RA-01), in an unrelated invalid scenario (RA-05) or in a `missing_entity` scenario (RA-06) is **rejected**; (c) a registered negative literal moved into another scenario or field (for example `ROOT_CAUSE` in LA-01), or under a wrong scenario id, a wrong class or a wrong expected error code, is rejected; (d) an unclassified request field or metadata string (a new field, or a `class` outside the set) is rejected; (e) `inputKind: invalid_by_type` on any scenario other than LA-07a and LA-07b is rejected; (f) a prohibited free-text value is rejected: a non-empty serial without the marker, the empty serial outside RU-03, a `prod-` style host name, an `@` address or a credential-like description. The same analysis script showed that each of these behaves as stated when applied to the corrected matrix.

## 10. Proposed acceptance criteria

1. Fixtures for the four entities and the catalogue of section 5, with prerequisites and outcome classes, exist and are typed by the S0-07 contracts; the invalid-by-type kind is used only for LA-07a and LA-07b.
2. Determinism holds as in section 7 (1, 2, 3, 8).
3. Referential integrity holds (section 7: 4 to 7).
4. Drift checks hold for audit categories, principal keys, outcome codes and permission consistency.
5. The field-aware safety scan of 9.1 exercises the complete classification matrix of 9.2 (the 46 scenarios **and every leaf path of the four entity fixture types**, including nested `uut` references, the `links[*]` elements and the standalone link identifiers `caseId` and `attemptId`, checked path by path against the S0-07 DTO shapes): it accepts all 46 approved scenarios (ordinary stage, role and version values in every scenario class, the documented empty serial, and the registered negative literals under their five-way agreement), rejects the same invalid values outside their registered context, fails on an unclassified field, and no identity capability is reachable; it is test-local and not production runtime validation.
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
