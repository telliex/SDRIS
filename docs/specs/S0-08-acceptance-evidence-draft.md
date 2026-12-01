# S0-08 — Acceptance evidence (DRAFT, not an acceptance record)

**Status: DRAFT evidence for independent review. S0-08 is not accepted, closed or merged by this document.** Acceptance, merge and closure need separate Engineering Owner authorization.

- **Execution baseline:** `563e931333ae89864f9abfd0c541713ab19879ec` (merge of PR #19, which carries the approved specification).
- **Branch:** `feat/s0-08-synthetic-fixtures`. The implementation commits are listed in the pull request.
- **Reviewed HEAD (original):** `9c88f025c54927b99b063d59236b1fe83fc0b477`. **Remediated HEAD:** the head of PR #20 after the remediation commit `c12cfab` and this document update (section 8). Sections 2 to 4 describe the original implementation; section 8 records what the remediation changed and re-verified.
- **Scope implemented:** `packages/testing` fixtures, three new spec files in `apps/api`, one new architecture test file, manifests, the lockfile and documentation. Nothing else changed (inventory below).

## 1. Architecture gate

| Check                                                                                                                         | Result                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:architecture` with the checker, matrix and scripts unchanged, and a spec in `apps/api` importing `@sdris/testing` | PASS (17 packages)                                                                                                                 |
| `@sdris/testing` depends only on `@sdris/contracts` and `@sdris/shared-kernel`; `apps/api` lists it as a `devDependency` only | PASS (asserted by the surface test)                                                                                                |
| Production build                                                                                                              | `apps/api/dist` and every other `dist` contain no reference to `@sdris/testing`; the built entrypoint requests no `testing` module |

**Approved deviation from the listed file scope.** `packages/testing` cannot typecheck in a fresh clone when it imports `@sdris/shared-kernel` (the kernel `Timestamp` and `EntityId` types of specification 4.2), because the kernel's `exports` map points its `types` to an unbuilt `dist`. The Engineering Owner approved adding `packages/testing/tsconfig.json` with `compilerOptions.customConditions: ["sdris-source"]` only, mirroring `modules/investigation/tsconfig.json`. No checker, matrix or script was changed.

## 2. Coverage

| Item                                                                   | Result                                                                                                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entity fixture types                                                   | 4 (UutDto, TestAttemptDto, InvestigationCaseDto, CaseTestAttemptLinkDto): 11 top-level fixtures and 3 nested link elements                                          |
| Scenarios                                                              | 46, in catalogue order, unique ids, every `givenEntities` reference resolved                                                                                        |
| DTO field-path audit against `packages/contracts/src/investigation.ts` | 0 missing required paths, 0 paths outside the DTO; leaf occurrences UutDto 9, TestAttemptDto 16, InvestigationCaseDto 33, CaseTestAttemptLinkDto 12 = **70**        |
| Safety scan: unclassified fields                                       | **0** in the 46 scenarios and in the 70 entity leaves                                                                                                               |
| Classified occurrences, counted by the implemented scan                | entity fixtures **70**; scenarios **536**; total **606**                                                                                                            |
| Registered negative-input values                                       | 7 literals (RA-04, RA-05, LA-06, LA-07b to e) and 1 registered absence (LA-07a), each accepted only when scenario id, field path, class, error code and value agree |
| Tagged scenarios                                                       | `id_collision` RU-07, RA-08, OC-04; `version_at_maximum` LA-11; `concurrent_race` LA-12. None is executed                                                           |
| Invalid-by-type scenarios                                              | LA-07a and LA-07b only (F11)                                                                                                                                        |
| Error codes exercised                                                  | all 15 published `InvestigationErrorCode` values                                                                                                                    |

The occurrence counts of section 9.2 of the specification (452 scenario occurrences, 522 in total) came from a scratch estimate with a different counting convention. The implemented scan also counts each scenario `id` and `description` (92 occurrences), counts `outcome.kind` on error outcomes as well, and counts `inputKind` only where it is present. The two numbers are not comparable and there is no contradiction: both report zero unclassified fields. The figures above are the measured ones.

## 3. Verification (actual results)

Local working tree, then a fresh clone of the branch with `pnpm install --frozen-lockfile` and the commands in CI order (typecheck before build, so no `dist` exists at typecheck time).

| Command                                        | Result                                                                                                                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:structure`                         | PASS (local and fresh clone)                                                                                                                                                 |
| `pnpm check:architecture`                      | PASS (local and fresh clone)                                                                                                                                                 |
| `pnpm typecheck`                               | PASS (local and fresh clone, before any build)                                                                                                                               |
| `pnpm lint`                                    | PASS (local and fresh clone)                                                                                                                                                 |
| `pnpm format:check`                            | PASS in the fresh clone. In the Engineering Owner's working tree it reports only the untracked Codex reference report, which is not modified                                 |
| `pnpm build`                                   | PASS (local and fresh clone)                                                                                                                                                 |
| `pnpm test`                                    | PASS: 282 of 282 at the root (baseline 272 + the 10 new surface tests); `apps/api` 191 (baseline 131 + 60 new); `modules/investigation` 235 and `shared-kernel` 60 unchanged |
| `pnpm db:test` (local synthetic PostgreSQL 16) | PASS: 53, 91, 80 and 5 tests, no failure or skip (local and fresh clone)                                                                                                     |
| Existing test files                            | none modified: the change inventory below contains only new test files                                                                                                       |

New tests: `fixtures-structure.spec.ts` 27, `fixtures-safety.spec.ts` 23, `fixtures-drift.spec.ts` 10, `testing-surface.test.mjs` 10.

## 4. Mutation checks

Each mutation was applied to the real package source, the typecheck and the new tests (or the surface test) were run, and the source was restored and compared byte for byte; the column names the first failing check in run order, other checks may fail as well. **All 23 were detected; none was missed.** The specs also assert detection of the same families on in-memory copies of the data, as unit-level mutation checks.

| #   | Mutation                                                     | Detected by                            |
| --- | ------------------------------------------------------------ | -------------------------------------- |
| 1   | break a reference (attempt A1 to UUT B)                      | integrity test                         |
| 2   | duplicate an id                                              | integrity test                         |
| 3   | non-increasing timestamp                                     | integrity test                         |
| 4   | forbidden identity key (`actor`) in a fixture                | typecheck (TS2353)                     |
| 5   | real-looking host name (`prod-db-01`)                        | safety scan                            |
| 6   | unmarked serial number                                       | safety scan                            |
| 7   | drop a `requires` tag (RU-07)                                | safety spec (matrix-count test)        |
| 8   | invalid-by-type escape in an ordinary scenario (LA-01)       | safety scan                            |
| 9   | drift an audit category                                      | typecheck (type-level drift assertion) |
| 10  | drift a principal key                                        | typecheck                              |
| 11  | mismatch an outcome code (RU-04)                             | permission-consistency test            |
| 12  | invalid UUIDv7 in a nested reference                         | safety scan                            |
| 13  | unsupported `uut.entityType` literal                         | safety scan                            |
| 14  | unclassified nested field in a case link                     | typecheck (TS2353)                     |
| 15  | broken nested reference inside an InvestigationCase link     | safety scan                            |
| 16  | standalone link with an unknown case                         | safety scan                            |
| 17  | standalone link with an invalid `attemptId`                  | safety scan                            |
| 18  | negative literal in another scenario (`ROOT_CAUSE` in LA-01) | safety scan                            |
| 19  | invalid stage `FCT` in a valid scenario                      | safety scan                            |
| 20  | unclassified request field                                   | safety scan                            |
| 21  | add an export                                                | surface test                           |
| 22  | drop an export                                               | surface test                           |
| 23  | forbidden identity export name                               | surface test                           |

The drift checks that are type-level (audit categories, principal keys, error-code table, operation names) fail `pnpm typecheck`, not only the test run; this is deliberate and is listed as such.

## 5. Change inventory

`apps/api/package.json` (one devDependency link), `pnpm-lock.yaml` (workspace importer entries only), `packages/testing/package.json`, `packages/testing/tsconfig.json`, `packages/testing/src/{index,types,ids,time,entities,scenarios}.ts`, `apps/api/src/fixtures/{fixtures-structure,fixtures-safety,fixtures-drift}.spec.ts`, `tests/architecture/testing-surface.test.mjs`, and the two documents under `docs/`. No third-party dependency was added. No module, infrastructure, migration, seed, script, checker or matrix file changed.

## 6. Implementation notes and limitations

- **Scenario ids are fixed ids.** A request holds the registry's UUIDv7 string; the symbolic name is recovered through `ENTITY_IDS`. `case.A`, `case.A.after_A1` and `case.A.linked` share one case id (they are states of one case); a link has no id of its own and is not in the id map.
- **LA-12** carries the repository variant `concurrency_conflict` with one `attempt_linked` category and an ordered pair of requests; the description states that one of the pair succeeds. The specification's outcome shape has only two kinds, so no third kind was added.
- **The default id sequence** of `createSequentialIdSource()` counts in the namespace `0190a5b1-0000-7000-8000-f…`; the digit `f` is not an entity kind, so it never collides with an entity id. Specification 4.2 did not define a default format.
- **The identity table is read, not copied.** The drift spec imports the existing identity fixture table of `apps/api`, which the checker allows for test files.
- **Not claimed:** no scenario was executed or replayed; no golden output, snapshot or comparison exists; there is no PostgreSQL scenario orchestration, SQL seed, JSON loader, HTTP endpoint, runtime validator or serializer. The S0-07 types are not runtime validation. The structural checks do not prove runtime scenario behavior.
- **Positional id consumption** (specification 4.6) is observed behavior and may change.

## 7. Open obligations (none closed)

OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1, FU-2, FU-4, F2 and CI (S0-10) stay open. The S0-06 and S0-07 limitations stay in force. PR #15 is untouched.

## 8. Remediation of Codex finding 4749787534 (corrected; independent re-review pending)

**Finding.** In `packages/testing/src/scenarios.ts` the success outcome was one module-level object reused by all 18 successful scenarios and by every call of `buildScenarios()`. Mutating the outcome of one scenario changed every other success and every later build, which contradicts the determinism and no-shared-state rule of specification 7 (1, 8).

**Fix.** `success` is now a function that returns a new object on each call, so every scenario owns its outcome. Scenario ids, requests, outcome classes, error codes, audit categories, prerequisites and the public surface are unchanged. The error outcomes were already created per scenario.

**New tests** (in `fixtures-structure.spec.ts`, nine in the new suite `S0-08 mutation isolation`; no existing test was edited or weakened): no object or array reachable from any scenario is shared with another scenario of the same build; none is shared between two builds, for the scenarios and for the entity fixtures; none is shared between the entity fixtures of one build; successful and error outcomes are distinct objects; mutating a success, an error outcome, a request, an audit list, a given list or a nested link affects no other scenario, fixture or fresh build and restores cleanly; repeated builds are deeply equal and the 46 outcomes (18 successes and the 28 error codes checked by id) are unchanged. With only the fix reverted, 7 tests fail (the original defect is detected); with the fix, all pass.

**Shared-reference audit (read-only).** Request objects, audit arrays, given-entity arrays, nested `uut` references and the ordered pair of LA-12 are created inside the builders on every call and are not shared (verified by the identity walk above). Entity fixtures and their nested links are created per call; the same link appears as separate objects in `link.A1` and in the case fixtures. **One remaining observation outside the authorized files:** the module-level exports `ENTITY_IDS`, `ENTITY_REFS` and `MISSING_ENTITY_REFS` in `entities.ts` are shared objects that are only read-only by their TypeScript types; a consumer that casts them could mutate them for every importer. They hold strings only and no builder returns them as nested data. They were not changed because `entities.ts` is outside this authorization; freezing them would be a candidate for a separate scope decision.

**Re-verification** (actual results, recorded in the pull request for the remediated HEAD): the 23 mutation checks of section 4 were run again and all 23 were detected, with the source restored byte for byte. The D9 sequence, the fresh clone with a frozen lockfile and the production-output inspection were run again on the remediated HEAD; counts are in the pull request report.

**Status:** corrected pending independent re-review. It is not independently resolved.

**Later record (added with section 9):** the Codex re-review of the remediated commit `3ed73cac7f0cdf0d4e0fdfef9c3c6e37f2bc48be` reported no major issues. The wording above is kept as written at the time of that commit.

## 9. Registry runtime immutability hardening (separate authorization; independent re-review pending)

**Observation.** The read-only audit of section 8 found that `ENTITY_IDS`, `ENTITY_REFS` and `MISSING_ENTITY_REFS` in `packages/testing/src/entities.ts` were read-only by TypeScript type only, so a consumer that cast them could mutate them for every importer.

**Change.** The three exports are wrapped in `Object.freeze()` (shallow; they hold strings only, so no deep-freeze utility was added). Names, values, types, counts and ordering are unchanged and no export was added. Reviewed commits: original `9c88f025c54927b99b063d59236b1fe83fc0b477`; outcome-isolation remediation `3ed73cac7f0cdf0d4e0fdfef9c3c6e37f2bc48be` (clean Codex re-review); this hardening is a later commit on the same branch and is not covered by the review of `3ed73ca`.

**New tests** (suite `S0-08 registry runtime immutability` in `fixtures-structure.spec.ts`, six tests; no existing test was edited): the three registries are frozen; assignment, addition, deletion, redefinition, `push`, `pop`, `reverse`, `splice` and `length` changes on them do not change their contents; names, counts, order and values are preserved; `entityId`, `isEntityRef` and `isFixtureEntityRef` behave as before after the attempts; later `buildEntityFixtures()` and `buildScenarios()` calls are unchanged and still pass the integrity, scenario-structure and intended-reference checks (46 scenarios, 11 entity fixtures); no registry object is reachable from any built value. Each attempt runs in a guard that restores the registry contents if it was ever mutable, so a failing assertion cannot corrupt later tests. With only the freeze reverted, 3 of the 6 tests fail (frozen, mutation, predicates) and the later-build test still passes because of that guard.

**Re-verification:** the counts from the pull request report for the new head replace those of section 3 for the current head; the 23 mutation checks of section 4 were run again.

**Status:** hardened pending independent re-review. No production behavior, public contract or F1 to F12 decision changed.
