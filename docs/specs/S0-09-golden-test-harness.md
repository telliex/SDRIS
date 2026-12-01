# S0-09 — Golden Test Harness Specification

**Status: SPECIFICATION PROPOSED FOR INDEPENDENT REVIEW. IMPLEMENTATION NOT AUTHORIZED.** This document specifies a test-only harness that executes the 46 accepted S0-08 scenarios against the real Investigation Service on real PostgreSQL and compares four layers of result. It authorizes no code, no test execution, no merge and no closure. Decisions: [S0-09-owner-decision-register.md](S0-09-owner-decision-register.md).

- **Specification baseline:** `e20a4a135ce3432a9e64f1a55c7df0b656044de3` (PR #20 merge: S0-08 implementation and specification on `main`).
- **Sources:** `CLAUDE.md` and `README.md` list "S0-09 Golden Test Harness" without a definition. **The Sprint 0 Blueprint is not in the repository; nothing here is claimed as Blueprint-approved.**
- **Excluded:** historical PR #15 stays unmerged, unmodified and unclosed. The untracked Codex reference report is untouched.

## 1. Purpose and boundary

S0-08 delivered data, builders and structural checks: a scenario declares an input and an expected _outcome class_ and executes nothing. S0-09 supplies what S0-08 deliberately left out: execution, golden expectations, comparison, PostgreSQL orchestration and committed-audit assertions.

The harness verifies the behavior of the **existing** service. It changes none of it. This specification does not claim the harness proves any diagnostic golden invariant listed in `CLAUDE.md` section 8; those belong to later functionality.

**Non-goals:** production authentication, HTTP, runtime validators, a product DTO mapper or serializer, new migrations or schema, CI (S0-10), any change to S0-05 to S0-08 behavior, new packages or third-party dependencies.

## 2. Inputs that must not change

S0-07 contracts, S0-08 fixture data and scenarios (`@sdris/testing`), the Investigation Service and its composition, identity composition, migrations and schema, existing regression tests, the architecture checker rules and the dependency matrix. The harness may only add files (section 16).

## 3. Harness architecture and test-only dependency boundaries

Location (decision D1): `apps/api/src/composition/golden/`. This is the only location that can import `@sdris/investigation/composition` without changing the matrix or checker.

Per scenario the harness: (1) obtains a fresh migrated database handle from its entry file; (2) builds the module with `createInvestigationModule` (`source: 'test'`, scripted `newId`, scripted `now`, the synthetic identity resolver, a collecting security-log sink); (3) seeds the scenario's given entities by test-local SQL; (4) runs the scenario operation through the service; (5) captures result, committed audit rows and persisted state; (6) compares L1 to L4 against the typed expectation; (7) drops the database in `finally`. `composeInvestigation` cannot be used for id-injecting scenarios because it fixes `source: 'api'` and the random id source.

### 3.1 Database test-only boundary

- `@sdris/database/testing` is a test-only entrypoint with an empty `approvedPaths`. It may be imported **only** from files the checker recognises as test files (`*.test.ts`, `*.spec.ts`, `__tests__/`).
- Therefore only the `*.integration.test.ts` entry files create and drop databases. Every `*.fixtures.ts` helper **receives existing database handles (connection, observer, isolated-database handle) as parameters** and never creates a database.
- The architecture checker rules and the dependency matrix are not modified. A design that needs such a change is a Stop Gate (G6).

### 3.2 Production isolation

Helpers are named `*.fixtures.ts`; tests `*.spec.ts` and `*.integration.test.ts`. `apps/api/tsconfig.build.json` already excludes all three patterns, and `@sdris/testing` stays a devDependency of `apps/api` only. No production file imports the harness. The existing `@sdris/testing` surface test is unchanged. No new package or third-party dependency is introduced.

## 4. Database creation, setup and cleanup lifecycle

1. An entry file creates a fresh isolated database (`sdris_test_<hex>`, disposable local target) and applies migrations 0001 to 0003.
2. It opens the service connection and a separate observer connection and passes both to the helpers.
3. **Setup seeding** (decision D3): test-local SQL inserts the exact S0-08 entity states, timestamps included, in dependency order (UUT, attempt, case, links). No production SQL seed, schema change or persistent business row is authorized. LA-11 additionally sets the case version to `2147483647` by test-local SQL.
4. The **setup baseline** is captured: every audit row present after seeding (normally none, because SQL seeding does not write audit rows) is recorded and excluded from the scenario's Audit Delta.
5. The scenario operation runs through the service.
6. Observation is read through the observer connection.
7. In `finally`, connections close and the database is dropped. A cleanup failure is reported as its own diagnostic and never masks a scenario failure.

`investigation.audit_record` is append-only (update, delete and truncate are blocked by triggers), so cleanup is always `DROP DATABASE`; no deletion or truncation is attempted (decision D8).

## 5. Typed Golden Expectation schema

Expectations are typed TypeScript literals (decision D7). There is no JSON snapshot loader, no auto-updated snapshot and no acceptance of actual service output as expected truth. Every expectation change requires deliberate review. Expected values are authored independently from, and never derived from, actual runtime results.

```ts
interface GoldenExpectation {
  id: string; // equals the S0-08 scenario id
  setup: readonly SeedRef[]; // S0-08 EntityRef values, plus 'case_version_max' for LA-11
  ids: readonly string[]; // scripted newId values, in declared consumption order
  clock: readonly string[]; // scripted now() values; extra readings are a failure
  steps: readonly ExpectedStep[]; // one step; two for RU-07, RA-08, OC-04; LA-12 uses `race`
  persisted: ExpectedState; // L4
}
type ExpectedStep = {
  outcome: 'success' | { error: InvestigationErrorCode }; // L1
  result?: ProjectedResult | { absent: true }; // L2
  audit: readonly ExpectedAuditRow[]; // L3, the Audit Delta of this step
  securityEvents?: number; // informational, not part of L1 to L4
};
interface ExpectedAuditRow {
  action: string;
  subject: { entityType: string; id: string };
  caseId: string | null;
  actor: string;
  actorKind: string;
  source: 'test';
  correlationId: string;
  occurredAt: string;
  details: unknown;
}
interface ExpectedState {
  uutCount: number;
  attemptCount: number;
  caseCount: number;
  linkCount: number;
  caseVersions: Readonly<Record<string, number>>;
  links: readonly ExpectedLink[];
  auditTotal: number;
}
```

A DB-free drift test asserts the catalogue covers exactly the 46 ids of `buildScenarios()` and that each entry's outcome class and audit categories equal the S0-08 declarations. All 46 appear in the catalogue even if LA-12 is blocked at G5.

## 6. RequestContext and service request adaptation

A test-local adapter (not a product mapper) translates an S0-08 scenario to a service call:

- **Context:** the principal key goes to the synthetic issuer (`fixture-engineer`, `fixture-reader`, `fixture-automation`); principal `none` presents no handle. A `valid` correlation is a fixed per-scenario UUID; `invalid` is the free-text label the context rejects.
- **Requests:** S0-07 DTO fields (`WireId`, `uut: {entityType, id}`) map to the service's branded ids and references.
- **`invalid_by_type` (LA-07a, LA-07b):** the omitted or non-number `expectedVersion` passes through an explicit `unknown` cast confined to the adapter.
- The S0-07 limitation is preserved: types are not runtime validation, and the harness adds none for production.

## 7. Deterministic id and clock scripting

`newId` and `now` are scripted per scenario from the expectation's `ids` and `clock`. The scripts are independent of actual output. An id or clock reading beyond the script, or fewer readings than scripted, fails the scenario with a diagnostic naming the call index.

### G1 — Characterization first

- **All id and clock consumption counts are observed, non-contractual behavior.** The table below is a _source-reading hypothesis_ about the service at the baseline, not a contract.
- **Runtime characterization must precede finalizing any expectation that depends on these counts.** The characterization entry file (section 15) records actual consumption per operation and outcome.
- **If runtime behavior differs from the hypothesis, stop and report the exact divergence.** Expected values and service behavior are not changed silently.

| Operation / path                                                                                                      | `newId`                                      | `now()`                                                               |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------- |
| registerUut                                                                                                           | 2 (UUT, audit), also on `uut_already_exists` | 1, before the add, so also on a duplicate                             |
| registerTestAttempt                                                                                                   | 2, also on `attempt_already_exists`          | 1, only after the UUT is found                                        |
| openCase                                                                                                              | 2, also on `case_already_exists`             | 1, only after the UUT is found                                        |
| linkAttempt, new link                                                                                                 | 1 (audit)                                    | 1                                                                     |
| linkAttempt, found case and attempt, any later outcome (idempotent, conflict, mismatch, invalid or exhausted version) | 0 (new-link path only)                       | 1 (evaluated as an argument before role, same-UUT and version checks) |
| linkAttempt, `case_not_found` or `attempt_not_found`                                                                  | 0                                            | 0                                                                     |
| Access denial (`unauthenticated`, `invalid_request_context`, `permission_denied`)                                     | 0                                            | 1 (security-event timestamp)                                          |
| `invalid_test_stage`, `invalid_link_role`                                                                             | 0                                            | 0                                                                     |
| Reads, success                                                                                                        | 0                                            | 0                                                                     |

## 8. Result projection and normalization

- In-process absent reads answer `undefined`; the S0-07 exchange policy says `null`. The projector represents absence explicitly as `{ absent: true }`. The `undefined` to `null` step is asserted as a separate, documented test-local step; no product mapper is created.
- Timestamps compare as their canonical string form.
- Successful reads are compared to the approved S0-08 entity DTO fixtures (decision D4): exact ids, timestamps, versions, optional-field presence or absence, and links.
- **Ordering rule:** links are ordered by `linkedAt` ascending, then attempt id. Audit rows are ordered by `occurred_at`, then id. Expected values are authored in the same order, and each rule is unit-tested, including that an order-sensitive list that is swapped fails.
- Order-agnostic results exist only for the LA-12 pair (section 11).
- The projector and normalizer are test-local, are not a product mapper, serializer or runtime validator, and weaken nothing.

## 9. L1 to L4 comparison rules

| Layer  | Compares                                                                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L1** | Outcome class (success or error) and the exact error code.                                                                                                                |
| **L2** | The normalized projected result: ids, versions, `created` flags, optional fields, links and error `details` (for example `expectedVersion` and `actualVersion`).          |
| **L3** | The complete committed **Audit Delta** of the step: every approved committed field (action, subject, case, actor, actor kind, source, correlation, occurred-at, details). |
| **L4** | Final persisted state read through a separate observer connection: entity counts, case versions and the link set; plus the total audit count.                             |

Rules: comparison is exact. A mismatch is reported with the scenario id, layer, a field-level diff and the audit rows. **A comparison is never weakened to accommodate a mismatch**; a divergence between a declared S0-08 outcome and runtime behavior is reported to the Owner (G3). Expected values are independent from the actual result.

## 10. Audit Delta and persisted-state verification

- **Setup audit rows are kept separate from the Scenario Audit Delta.** The baseline (section 4) is subtracted by identity; the Delta of a step is the rows added by that step. A rejected step must leave a Delta of zero rows.
- For two-step scenarios (RU-07, RA-08, OC-04) each step has its own Delta; the first call's committed row is expected, and the colliding second call writes none. The S0-08 `audit: []` of these scenarios refers to the colliding call.
- `source` is `test`; correlation ids are the fixed per-scenario UUIDs; actors are the fixture principal ids.
- **Security-event counts are informational only.** The count of events delivered to the injected security-log sink may be recorded per access scenario using existing test infrastructure without production change. It is not part of L1 to L4, and it **does not close OBL-SEC-1 or Production Security Log retention.** Audit verification checks committed rows only and does not close OBL-AUD-1.

## 11. LA-12 concurrency design

LA-12 is a repository-level concurrency conflict on real PostgreSQL (not the service-level version conflict of LA-04 and LA-05).

- Both writers start from the same seeded case at version 1 (`expectedVersion: 1`, attempts A1 and A2).
- A third connection holds `SELECT … FOR UPDATE` on the case row. Both service calls are launched; the harness polls `pg_stat_activity` (bounded) until both are blocked, then releases the lock. This reuses the existing row-lock technique; no existing test is edited.
- **Order-agnostic comparison:** exactly one success and one `investigation.concurrency_conflict` with `details.expectedVersion = 1`, regardless of completion order; the final case is at version 2 with exactly one new link; exactly one `attempt_linked` row (versionBefore 1, versionAfter 2) in the Delta.
- **Timeouts and cleanup:** every wait is bounded. On timeout the harness releases the lock, terminates backends belonging to its own database only, drops the database and prints the polling state and relevant `pg_stat_activity` rows.

### G5 — LA-12 concurrency gate

- LA-12 requires **20 consecutive successful isolated feasibility runs**.
- Each run must enforce the intended lock barrier and produce the required one-success/one-conflict result and the expected final persisted and audit state.
- **Any timeout, unexpected outcome or cleanup failure is a gate failure requiring an Owner report.**
- **The harness may not silently omit LA-12.** If reliable execution cannot be established within the approved architecture, stop and report.

## 12. Replay and shuffled-order validation

Because every scenario has its own database, execution order cannot affect results. Replay executes a scenario twice in separate databases and requires byte-equal normalized output across L1 to L4. A shuffled run uses a recorded seeded permutation and must also be equal. These runs are added only if G4 permits.

### G4 — Replay cost gate

- The two-minute figure sometimes mentioned for the full replay is **indicative, not an approved execution budget.**
- Database creation cost and the total 46-scenario execution cost must be **measured** before complete replay and shuffle verification is authorized.
- **The Owner must explicitly decide whether the measured cost is acceptable.**

## 13. Mutation detection and negative controls

All run without altering production code (decision D10). DB-free controls live in the unit spec and operate on the comparator and projector with fabricated actual values:

| Control                                                                                                                                 | Must be detected as                        |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Incorrect error code                                                                                                                    | L1 failure                                 |
| Incorrect version, `created` flag, id, timestamp, link or other result field                                                            | L2 failure                                 |
| Missing, extra, reordered or altered audit row (each field)                                                                             | L3 failure                                 |
| Incorrect counts, versions or links in the final state                                                                                  | L4 failure                                 |
| Broken comparison logic (always passes, ignores a layer, case-folds)                                                                    | the control for that layer fails           |
| Order-sensitive versus order-agnostic handling (a swapped LA-12 pair passes; a swapped link list fails)                                 | order-rule control                         |
| Catalogue drift (a missing or extra scenario id)                                                                                        | coverage failure                           |
| **Deviating executor wrapper**: wraps the real executor and intentionally returns a wrong result, drops an audit row or reorders output | the scenario run through the wrapper fails |

The wrapper deviates at the harness level only; the service is never edited.

## 14. Performance, timeouts and failure diagnostics

Proposed bounds (to be confirmed by measurement under G4): a per-scenario timeout and a short barrier timeout for LA-12. Suites run serially (`--test-concurrency=1`). A failure prints the scenario id, layer, expected versus actual diff, the Audit Delta, the id and clock script with the observed consumption, and cleanup status. No secret, credential or database URL is printed.

## 15. Stop Gates

| Gate   | Condition                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **G1** | Characterization must precede dependent expectations; a divergence from the section 7 hypothesis is reported, never silently absorbed.                       |
| **G2** | Test-only import boundary (section 3.1): a helper that needs `@sdris/database/testing`, or any checker or matrix change, is a stop.                          |
| **G3** | A scenario whose runtime outcome diverges from its S0-08 declaration is reported to the Owner; neither the scenario nor the service is repaired silently.    |
| **G4** | Replay cost gate (section 12).                                                                                                                               |
| **G5** | LA-12 concurrency gate (section 11).                                                                                                                         |
| **G6** | Any need to change production code, S0-07 contracts, S0-08 data, existing tests, schema, migrations, checker, matrix or dependencies is a stop and a report. |

## 16. Proposed implementation file inventory (planning only; not authorized)

Under `apps/api/src/composition/golden/`:

| File                                          | Purpose                                                        |
| --------------------------------------------- | -------------------------------------------------------------- |
| `golden-expectation-types.fixtures.ts`        | The schema of section 5.                                       |
| `golden-expectations.fixtures.ts`             | The 46 typed expectations.                                     |
| `golden-seed.fixtures.ts`                     | SQL seeding from the S0-08 entity fixtures (receives handles). |
| `golden-adapter.fixtures.ts`                  | Request and context adapter and DTO projector inputs.          |
| `golden-executor.fixtures.ts`                 | Module build, id and clock scripting, one-scenario execution.  |
| `golden-projection.fixtures.ts`               | Projection and normalization.                                  |
| `golden-compare.fixtures.ts`                  | L1 to L4 comparison and diagnostics.                           |
| `golden-race.fixtures.ts`                     | LA-12 row-lock pair.                                           |
| `golden-harness.spec.ts`                      | DB-free unit and negative-control tests.                       |
| `golden-characterization.integration.test.ts` | Id and clock characterization (runs first, G1).                |
| `golden-scenarios.integration.test.ts`        | The 46 scenarios.                                              |
| `golden-replay.integration.test.ts`           | Replay and shuffle (only if G4 permits).                       |

Documentation at implementation time: a harness guide (`docs/fixtures/S0-09-golden-harness-guide.md`) and an acceptance evidence draft (`docs/specs/S0-09-acceptance-evidence-draft.md`). No other file is touched; no manifest or lockfile change is expected. No new package or third-party dependency is approved.

## 17. Scenario execution matrix (all 46)

Tiers: **D** one service call in a fresh database; **C** D plus a scripted colliding id; **V** D plus test-local SQL setting the version; **R** row-lock concurrency. "Seed" lists the S0-08 `givenEntities`; parent rows required by foreign keys are added by the seeding helper. "Script" values are the G1 hypothesis (section 7). The "Delta" column is the expected committed Audit Delta of the step under test.

| ID     | Operation           | Declared outcome                                 | Seed                       | Tier | Script (ids / clock) for the step      | L2 expectation                                            | Delta                       | Note                                           |
| ------ | ------------------- | ------------------------------------------------ | -------------------------- | ---- | -------------------------------------- | --------------------------------------------------------- | --------------------------- | ---------------------------------------------- |
| RU-01  | registerUut         | success                                          | none                       | D    | [UUT, audit] / [t]                     | UUT DTO with the supplied fields                          | 1 `uut_registered`          |                                                |
| RU-02  | registerUut         | success                                          | none                       | D    | [UUT, audit] / [t]                     | UUT DTO, optional fields omitted                          | 1 `uut_registered`          |                                                |
| RU-03  | registerUut         | success                                          | none                       | D    | [UUT, audit] / [t]                     | empty serial preserved                                    | 1 `uut_registered`          |                                                |
| RU-04  | registerUut         | permission_denied                                | none                       | D    | [] / [t]                               | error                                                     | 0                           | reader; 1 security event (informational)       |
| RU-05  | registerUut         | unauthenticated                                  | none                       | D    | [] / [t]                               | error                                                     | 0                           | no handle                                      |
| RU-06  | registerUut         | invalid_request_context                          | none                       | D    | [] / [t]                               | error                                                     | 0                           | free-text correlation                          |
| RU-07  | registerUut         | uut_already_exists                               | none (own first call)      | C    | step 2: [same UUT id, audit] / [t]     | error                                                     | step 2: 0 (step 1: 1)       | S0-08 `audit: []` refers to the colliding call |
| GU-01  | getUut              | success                                          | `uut.A`                    | D    | [] / []                                | equals the `uut.A` fixture                                | 0                           | read                                           |
| GU-02  | getUut              | success (absent)                                 | none                       | D    | [] / []                                | `{absent}`                                                | 0                           | `undefined` in process, `null` on exchange     |
| GU-03  | getUut              | success                                          | `uut.A`                    | D    | [] / []                                | equals the `uut.A` fixture                                | 0                           | reader                                         |
| GU-04  | getUut              | unauthenticated                                  | none                       | D    | [] / [t]                               | error                                                     | 0                           | no handle                                      |
| GA-01  | getTestAttempt      | success                                          | `attempt.A1`               | D    | [] / []                                | equals the `attempt.A1` fixture                           | 0                           | parent UUT implied                             |
| GA-02  | getTestAttempt      | success (absent)                                 | none                       | D    | [] / []                                | `{absent}`                                                | 0                           |                                                |
| GC-01  | getCase             | success                                          | `case.A`                   | D    | [] / []                                | equals the `case.A` fixture, no links                     | 0                           | parent UUT implied                             |
| GC-02  | getCase             | success (absent)                                 | none                       | D    | [] / []                                | `{absent}`                                                | 0                           |                                                |
| GC-03  | getCase             | success                                          | `case.A.linked`            | D    | [] / []                                | equals the `case.A.linked` fixture, v3, two ordered links | 0                           | reader                                         |
| RA-01  | registerTestAttempt | success                                          | `uut.A`                    | D    | [attempt, audit] / [t]                 | attempt DTO                                               | 1 `test_attempt_registered` |                                                |
| RA-02  | registerTestAttempt | success                                          | `uut.A`                    | D    | [attempt, audit] / [t]                 | stage SAT with an external reference                      | 1 `test_attempt_registered` |                                                |
| RA-03  | registerTestAttempt | success                                          | `uut.A`                    | D    | [attempt, audit] / [t]                 | attempt DTO                                               | 1 `test_attempt_registered` | automation principal                           |
| RA-04  | registerTestAttempt | invalid_test_stage                               | `uut.A`                    | D    | [] / []                                | error                                                     | 0                           | `FCT`                                          |
| RA-05  | registerTestAttempt | invalid_test_stage                               | `uut.A`                    | D    | [] / []                                | error                                                     | 0                           | `ist` (case-sensitive)                         |
| RA-06  | registerTestAttempt | uut_not_found                                    | none                       | D    | [] / []                                | error                                                     | 0                           |                                                |
| RA-07  | registerTestAttempt | permission_denied                                | `uut.A`                    | D    | [] / [t]                               | error                                                     | 0                           | reader                                         |
| RA-08  | registerTestAttempt | attempt_already_exists                           | `uut.A`                    | C    | step 2: [same attempt id, audit] / [t] | error                                                     | step 2: 0 (step 1: 1)       | colliding second call                          |
| OC-01  | openCase            | success                                          | `uut.A`                    | D    | [case, audit] / [t]                    | case v1, no links                                         | 1 `case_opened`             |                                                |
| OC-02  | openCase            | uut_not_found                                    | none                       | D    | [] / []                                | error                                                     | 0                           |                                                |
| OC-03  | openCase            | permission_denied                                | `uut.A`                    | D    | [] / [t]                               | error                                                     | 0                           | automation lacks case open                     |
| OC-04  | openCase            | case_already_exists                              | `uut.A`                    | C    | step 2: [same case id, audit] / [t]    | error                                                     | step 2: 0 (step 1: 1)       | colliding second call                          |
| LA-01  | linkAttempt         | success                                          | `case.A`, `attempt.A1`     | D    | [audit] / [t = fixture `linkedAt`]     | v2, `created: true`                                       | 1 `attempt_linked` (1→2)    |                                                |
| LA-02  | linkAttempt         | success                                          | `case.A.after_A1`, A1, A2  | D    | [audit] / [t]                          | v3, `created: true`                                       | 1 `attempt_linked` (2→3)    |                                                |
| LA-03  | linkAttempt         | success (`created: false`)                       | `case.A.linked`            | D    | [] / [t]                               | v3 unchanged, `created: false`                            | 0                           | idempotent                                     |
| LA-04  | linkAttempt         | concurrency_conflict (service)                   | `case.A`, A1               | D    | [] / [t]                               | error details carry `expectedVersion` and `actualVersion` | 0                           |                                                |
| LA-05  | linkAttempt         | concurrency_conflict (service)                   | `case.A.linked`            | D    | [] / [t]                               | conflict beats idempotency                                | 0                           | stale version on an identical link             |
| LA-06  | linkAttempt         | invalid_link_role                                | `case.A`, A1               | D    | [] / []                                | error                                                     | 0                           |                                                |
| LA-07a | linkAttempt         | invalid_expected_version                         | `case.A`, A1               | D    | [] / [t]                               | reason `not_a_number`                                     | 0                           | `invalid_by_type`: omitted                     |
| LA-07b | linkAttempt         | invalid_expected_version                         | `case.A`, A1               | D    | [] / [t]                               | reason `not_a_number`                                     | 0                           | `invalid_by_type`: the string `'1'`            |
| LA-07c | linkAttempt         | invalid_expected_version                         | `case.A`, A1               | D    | [] / [t]                               | reason `not_a_safe_integer`                               | 0                           | 1.5                                            |
| LA-07d | linkAttempt         | invalid_expected_version                         | `case.A`, A1               | D    | [] / [t]                               | reason `out_of_range`                                     | 0                           | 0                                              |
| LA-07e | linkAttempt         | invalid_expected_version                         | `case.A`, A1               | D    | [] / [t]                               | reason `out_of_range`                                     | 0                           | 2147483648                                     |
| LA-08  | linkAttempt         | case_not_found                                   | `attempt.A1`               | D    | [] / []                                | error                                                     | 0                           |                                                |
| LA-09  | linkAttempt         | attempt_not_found                                | `case.A`                   | D    | [] / []                                | error                                                     | 0                           |                                                |
| LA-10  | linkAttempt         | uut_mismatch                                     | `case.A`, `attempt.B1`     | D    | [] / [t]                               | error                                                     | 0                           |                                                |
| LA-11  | linkAttempt         | version_exhausted                                | `case.A`, A1 + version max | V    | [] / [t]                               | details at the maximum version                            | 0                           | test-local SQL sets version 2147483647         |
| LA-12  | linkAttempt         | one success, one repository concurrency_conflict | `case.A`, A1, A2           | R    | see section 11                         | pair compared order-agnostically; final v2, one new link  | 1 `attempt_linked` (1→2)    | subject to G5                                  |
| LA-13  | linkAttempt         | permission_denied                                | `case.A`, A1               | D    | [] / [t]                               | error                                                     | 0                           | reader                                         |
| LA-14  | linkAttempt         | unauthenticated                                  | `case.A`, A1               | D    | [] / [t]                               | error                                                     | 0                           | no handle                                      |

Scenario count: RU 7, GU 4, GA 2, GC 3, RA 8, OC 4, LA 18 (LA-01..06, LA-07a..e, LA-08..14) = 46. Tier counts: 41 D, 3 C, 1 V, 1 R.

The scripts and the per-case L2 details above are hypotheses to be confirmed by characterization (G1); the declared outcome classes are those accepted in S0-08.

## 18. Risks

- Id and clock consumption is non-contractual and may drift (G1).
- The in-process `undefined` versus exchange `null` boundary must stay a test-local step.
- Seeded rows and service-created rows must agree on timestamps; exact seeding and the clock script address this.
- The LA-12 race depends on real PostgreSQL locking (G5).
- Database creation cost for 46 scenarios, and for replay, is unmeasured (G4).
- The harness must not become a product mapper, serializer or runtime validator.
- Security-event counts are informational and close no logging obligation.

## 19. Acceptance criteria (for the later implementation; none is met by this specification)

1. All 46 scenarios are in the typed catalogue, drift-checked against `buildScenarios()`.
2. All 46 execute against the real service on isolated PostgreSQL with L1 to L4 compared; LA-12 is compared order-agnostically and passes G5, or a G5 failure is reported.
3. Declared S0-08 outcome classes equal the executed ones, or each divergence is reported to the Owner (G3).
4. Successful reads equal the S0-08 entity fixtures.
5. Setup audit rows are separate from the Audit Delta; all approved committed fields are compared.
6. Characterization (G1) precedes the dependent expectations, and its results are recorded.
7. Every database is dropped, with no leftover `sdris_test_*` database after the run.
8. Replay and shuffle pass if the Owner accepts the measured cost (G4).
9. All section 13 negative controls pass, including the deviating executor wrapper.
10. No change to production code, S0-07 contracts, S0-08 data, existing tests, schema, migrations, checker, matrix, scripts or dependencies; the `@sdris/testing` surface test is unchanged.
11. The repository verification sequence and a frozen-lockfile fresh clone pass, including `db:test`, with exact counts reported.
12. No claim of S0-09, Sprint 0, golden-invariant or CI completion.

## 20. Preserved obligations and limitations

Open: OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1, FU-2, FU-4, F2 and CI (S0-10). The S0-06, S0-07 and S0-08 limitations are unchanged (types are not runtime validation; there is no HTTP, production authentication or deployment). The Sprint 0 Blueprint remains unavailable. PR #15 is untouched. This specification claims no S0-09 implementation and no Sprint 0 completion.
