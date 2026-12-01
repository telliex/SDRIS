# S0-08 synthetic fixtures: usage guide

`@sdris/testing` (`packages/testing`) holds typed, deterministic **synthetic** test data for the Investigation contracts. It is data and builders only. It does not execute a scenario, compare an output, start a database or validate anything on behalf of production code. Execution, replay, golden outputs and comparison belong to S0-09.

Specification: [S0-08-synthetic-fixtures.md](../specs/S0-08-synthetic-fixtures.md). Decisions F1 to F12: [S0-08-owner-decision-register.md](../specs/S0-08-owner-decision-register.md).

## Who may import it

Only test files. `@sdris/testing` is a `devDependency` of `apps/api`; the architecture checker allows test files of apps and modules to import the `testing` layer and nothing else. The package imports only `@sdris/contracts` (types) and `@sdris/shared-kernel`. The production build excludes spec files and does not reference the package.

## Surface

| Export                                                                                                   | Purpose                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buildEntityFixtures()`                                                                                  | A fresh object of the 11 entity fixtures in the S0-07 DTO shapes: `uut.A/B/C`, `attempt.A1/A2/B1`, `case.A`, `case.A.after_A1`, `case.A.linked`, `link.A1/A2` |
| `buildScenarios()`                                                                                       | A fresh list of the 46 declared scenarios (`RU-01` to `LA-14`)                                                                                                |
| `ENTITY_IDS`, `entityId(ref)`, `ENTITY_REFS`, `MISSING_ENTITY_REFS`, `isEntityRef`, `isFixtureEntityRef` | The symbolic registry: the id each reference stands for. `missing.*` ids name entities that do not exist                                                      |
| `syntheticId(kind, ordinal)`, `syntheticTimestamp(seconds)`                                              | Pure functions: a lowercase UUIDv7 in the namespace `0190a5b1`, and `2026-01-01T00:00:00.000Z` plus seconds                                                   |
| `createSequentialIdSource(script?)`, `createSyntheticClock(start?)`                                      | A **new** closure on every call, compatible with the service's `newId` and a clock for injection                                                              |
| types                                                                                                    | `Scenario`, `OrdinaryScenario`, `InvalidByTypeScenario`, `RaceScenario`, `Operation`, `PrincipalKey`, ...                                                     |

The exact list is pinned by `tests/architecture/testing-surface.test.mjs`.

## Rules for users

- **Build per test.** Builders return new objects; mutate your copy freely. There is no shared mutable state, clock, randomness or global counter.
- **Id sources are positional.** The service passes no kind to `newId`, so a scripted sequence depends on the order of calls. The per-operation consumption in specification 4.6 is observed behavior, not a contract; re-check it before relying on it.
- **A scenario is not a result.** `outcome` and `audit` are the expected outcome class and audit category, declared from the current service contract and not executed by S0-08.
- **Tagged scenarios need setup that S0-08 does not provide.** `id_collision` (RU-07, RA-08, OC-04), `version_at_maximum` (LA-11) and `concurrent_race` (LA-12) name prerequisites; the setup belongs to S0-09 or a separately authorized task.
- **Principals are keys.** `fixture-engineer`, `fixture-reader`, `fixture-automation` or `none`. Permissions and handles stay in the identity fixtures of `apps/api`.
- **Invalid-by-type input is limited to LA-07a and LA-07b** (`inputKind: 'invalid_by_type'`); every other scenario uses the S0-07 request types unchanged.
- **Synthetic only.** Free-text values carry the markers `SYNTH-` or `synth-`. The documented exception is the empty serial number (`uut.C`, RU-03).

## Tests that guard the fixtures

| File                                               | Covers                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `apps/api/src/fixtures/fixtures-structure.spec.ts` | determinism, ids, timestamps, referential integrity, the DTO field-path audit, scenario structure |
| `apps/api/src/fixtures/fixtures-safety.spec.ts`    | the field-aware safety scan, the classification matrix, the negative-input registry               |
| `apps/api/src/fixtures/fixtures-drift.spec.ts`     | audit categories, principal keys, error codes, operations and permission consistency              |
| `tests/architecture/testing-surface.test.mjs`      | the pinned public surface and the absence of identity, module and persistence types               |

These are test-local runtime checks over declared data. They do not claim runtime validation or wire conformance of the S0-07 types.
