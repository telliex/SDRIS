# S0-09 Golden Test Harness: Guide

This guide explains how the S0-09 Golden Test Harness works and how to run, extend and diagnose it. It describes the implemented harness, the accepted specification is [S0-09-golden-test-harness.md](../specs/S0-09-golden-test-harness.md) and the Owner decisions are in [S0-09-owner-decision-register.md](../specs/S0-09-owner-decision-register.md). Evidence is in [S0-09-acceptance-evidence-draft.md](../specs/S0-09-acceptance-evidence-draft.md). **The harness is test-only: no production code imports it, and it verifies the behavior of the existing Investigation Service without changing it.**

Nothing in this guide claims S0-09 final acceptance. Whether the harness is accepted is an Engineering Owner decision.

## 1. What it does

It executes the 46 S0-08 synthetic scenarios against the **real Investigation Service on real PostgreSQL**, each in its own freshly created and migrated disposable database, and compares what happened with independently authored expectations on four layers:

| Layer      | Compares                                                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L1**     | Outcome class and exact error code.                                                                                                                                                                                                                                              |
| **L2**     | The normalized result (ids, versions, `created`, optional fields, links) or, for an error, its `details`.                                                                                                                                                                        |
| **L3**     | The complete committed Audit Delta: **all 14 columns** of every row of the step (`audit_id`, `action`, `actor_type`, `actor_id`, `actor_kind`, `subject_type`, `subject_id`, `case_id`, `occurred_at`, `correlation_id`, `causation_id`, `source`, `schema_version`, `details`). |
| **L4**     | The final persisted state: entity counts, case versions, links (in rule order) and the audit total.                                                                                                                                                                              |
| **SCRIPT** | The exact scripted ids and clock readings the run consumed. An extra or missing reading is a failure.                                                                                                                                                                            |

A comparison never throws on a difference and never weakens itself: it returns every difference with its layer, path, expected and observed values.

## 2. Source files

All under `apps/api/src/composition/golden/`. Helpers are `*.fixtures.ts`, the unit spec is `*.spec.ts` and the entries that need PostgreSQL are `*.integration.test.ts`.

| File                                          | Responsibility                                                                                                                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `golden-expectation-types.fixtures.ts`        | Types: the audit row (14 columns as 12 properties), expected and observed steps, persisted state, the LA-12 branches, comparison results.                                                                                                     |
| `golden-expectations.fixtures.ts`             | **The Golden Expectations**: typed TypeScript literals for all 46 scenarios (45 ordinary, and LA-12 as two complete winner branches), plus the per-scenario correlation ids.                                                                  |
| `golden-projection.fixtures.ts`               | Normalization and projection: plain JSON data, `Result` to outcome and payload, the explicit 14-column audit select list, audit and link ordering rules.                                                                                      |
| `golden-compare.fixtures.ts`                  | The L1 to L4 comparison, the script check, the LA-12 winner-branch comparison, the catalogue drift control and the setup drift control.                                                                                                       |
| `golden-executor.fixtures.ts`                 | Builds the real Investigation module over an existing database handle with scripted ids and clock, an independent issuer clock and a security-event collector. Creates no database.                                                           |
| `golden-adapter.fixtures.ts`                  | Test-local request and context adaptation (S0-07 request shapes to service calls). It adds no validation; `expectedVersion` passes through exactly as given.                                                                                  |
| `golden-seed.fixtures.ts`                     | Test-only SQL seeding of the exact S0-08 entity states (with foreign-key closure) and the test-only case-version update used by LA-11.                                                                                                        |
| `golden-observer.fixtures.ts`                 | The read side: the 14-column audit rows, the Audit Delta (by identity, not by count) and the persisted state, read through a separate observer connection.                                                                                    |
| `golden-race.fixtures.ts`                     | The LA-12 mechanism: a row lock held on a third connection, the identified lock barrier, bounded waits, an always-ending holder transaction, the targeted termination of writer sessions after a timeout, and the writer-pool error recorder. |
| `golden-harness.spec.ts`                      | The database-free unit tests: comparison, projection, drift controls, the authored expectations, the winner branches, the seeded shuffle and the D10 control table.                                                                           |
| `golden-scenarios.integration.test.ts`        | The shared scenario runner and the **46-scenario Golden entry**, plus two environment-gated entries (the LA-12 characterization and the G5 feasibility entry).                                                                                |
| `golden-characterization.integration.test.ts` | G1: observes id and clock consumption of the service per operation and path, and compares it with the specification's hypothesis.                                                                                                             |
| `golden-replay.integration.test.ts`           | Deterministic **replay** and recorded, **seeded shuffle**.                                                                                                                                                                                    |
| `golden-deviation.integration.test.ts`        | The **D10** negative controls with a deviating executor.                                                                                                                                                                                      |
| `golden-race-timeout.integration.test.ts`     | The race helper's **results-timeout path** on real PostgreSQL: a deterministic timeout, targeted termination, recorded pool errors and cleanup (WP-G3-F1).                                                                                    |

## 3. Architecture restrictions (G2)

The harness follows the architecture checker and the dependency matrix **unchanged**:

- `@sdris/database/testing` (it creates and drops databases) may be imported only from test files (`*.test.ts`, `*.spec.ts`). **A `*.fixtures.ts` helper receives existing database handles and never creates a database.**
- `@sdris/testing` (the S0-08 data) is likewise importable only by test files. A helper therefore receives S0-08 data as a parameter (for example the entity fixtures for seeding), and the few S0-08 literal types it needs are mirrored locally. The spec asserts at compile time that each mirror equals its S0-08 source, so a mirror cannot drift silently.
- The helpers and tests are excluded from the production build (`apps/api/tsconfig.build.json` excludes `*.fixtures.ts`, `*.spec.ts` and `*.test.ts`), and `pnpm build` produces no golden file in `apps/api/dist`.
- The Investigation module is built with `createInvestigationModule` directly (source `test`, scripted ids and clock), because `composeInvestigation` fixes the production source and id generator.

### The shared runner and the import guard

`golden-scenarios.integration.test.ts` is both a test entry and the source of the scenario runner that the replay and D10 entries reuse. So that importing it from another test file registers nothing, it registers its tests **only when it is the entry point** (`require.main === module`). The replay and D10 entries use the same guard. Consequences:

- Running a file alone runs exactly that file's tests. Running them together (as `pnpm db:test` does, each file in its own process) registers each test once.
- A new entry that wants the runner should import it the same way and guard its own registration. Do not copy the runner.

## 4. The database lifecycle

Per scenario: create a fresh isolated database (`sdris_test_<hex>`, a disposable local target), apply migrations 0001 to 0003, open a separate observer connection, seed the setup with SQL, run the real service, read the observation through the observer, compare, and drop the database in `finally`.

- `investigation.audit_record` is append-only (updates, deletes and truncate are blocked by triggers), so **cleanup is always `DROP DATABASE`**, never a table clean.
- A cleanup failure is recorded separately and never hides a scenario failure. Each entry ends with a check that every database it created was dropped and no longer exists on the server.
- Connection settings come from `DATABASE_URL` or a local default for the disposable local PostgreSQL. Never put credentials in a document, a test or a commit, and never commit `.env.local`.

## 5. Authoring and changing Golden Expectations

- An expectation is **written by hand** from the accepted specifications, the S0-08 declaration and the source of the error constructors. It is **never** copied from a run, never generated, and never updated automatically. There is no snapshot loader.
- Ids and timestamps are literals, so a change of the S0-08 builders cannot silently move an expectation.
- Each expectation states the scripted ids and clock readings the service is expected to consume. These are observed, **non-contractual** behavior (see the characterization): if the service changes how many it consumes, the comparison fails and a person decides.
- Every change of an expectation needs deliberate review. If a run disagrees with an expectation, that is a finding to report (G3), not something to repair by editing the expectation.

### Drift controls

- **Catalogue drift** (`catalogueDrift`): the expectation ids are exactly the 46 S0-08 ids (no missing, extra or duplicate); each ordinary scenario has a non-empty `steps` array (two steps for the id-collision scenarios, one otherwise); the last step equals the declared outcome and audit categories; a collision scenario's first call succeeds and commits its operation's row; LA-12 has exactly two branches and no steps.
- **Setup drift** (`setupDrift`): the authored `setup` equals the S0-08 `givenEntities` (no missing, extra or duplicate reference). The only extra allowed is the explicitly authorized marker `case_version_max`, and only for the scenario that `requires` `version_at_maximum` (LA-11). Foreign-key parents added by the seeding helper are closure performed by the helper and are not authored.

## 6. Scripted ids and clock

The service's `newId` and `now` are replaced by scripted sources. The expectation's script lists the values in consumption order. A reading beyond the script is recorded (the executor runs in `extend` mode so the comparison reports it) and the comparison fails.

Observed consumption (G1, source reading confirmed by running; **not a contract**):

| Path                                                                          | ids               | clock                       |
| ----------------------------------------------------------------------------- | ----------------- | --------------------------- |
| registerUut, registerTestAttempt, openCase (also on a duplicate id)           | 2 (entity, audit) | 1                           |
| linkAttempt, new link                                                         | 1 (audit)         | 1                           |
| linkAttempt after the case and attempt are found, any other outcome           | 0                 | 1                           |
| linkAttempt, case or attempt not found; invalid link role; invalid test stage | 0                 | 0                           |
| Access refusal (unauthenticated, invalid context, permission denied)          | 0                 | 1 (the security-event time) |
| Reads                                                                         | 0                 | 0                           |

The synthetic issuer has its **own** clock (a constant), so issuing and resolving a handle never consumes the service's scripted clock.

## 7. LA-12, the concurrency scenario, and the G5 gate

LA-12 is a repository-level concurrency conflict on real PostgreSQL.

1. One fresh database, the exact S0-08 entities.
2. A third connection begins a transaction and takes `SELECT … FOR UPDATE` on the case row.
3. Two writers start. Each is **its own Investigation module instance** with its own connection pool, its own PostgreSQL `application_name` (`golden-race-a`, `golden-race-b`), its own scripted audit id and clock reading, and its own correlation id. Writer A links attempt A1 as `INITIAL_FAILURE`, writer B links A2 as `RETEST`, both with `expectedVersion` 1.
4. The harness polls `pg_stat_activity` until a **waiting session of each named writer** is observed. Two unrelated waiting sessions cannot satisfy the barrier. There are no sleeps standing in for contention.
5. Only then is the holder transaction rolled back. Each wait is bounded. On a timeout the lock is released and the run is a failure. After a results timeout, only the busy writer sessions of that database are ended: the backends seen waiting at the barrier, or a writer `application_name` within that database. The observer, seeding and holder sessions, idle sessions and other databases are never touched. The writer pools record the `error` events that terminated clients raise, so these events cannot end the process. A recorded pool error, a cleanup error or a terminated backend makes the race fail, and the timeout stays the reported reason.
6. Exactly one writer links (the case moves to version 2); the other answers `investigation.concurrency_conflict` with details `{ expectedVersion: 1 }` only. **Which writer wins is decided by PostgreSQL**, so the expectation has **two complete winner branches**. The winner is identified from the outcomes alone, that one complete branch is compared on L1 to L4 and the script, and a result mixing fields of both branches matches neither and fails. Two runs won by different writers are equivalent and are never compared for equality.

Gated entries (skipped unless an environment variable is set, so ordinary runs never repeat them):

| Entry                  | Variable                               | Purpose                                                                                                                                                              |
| ---------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-E1 characterization | `SDRIS_GOLDEN_RACE_CHARACTERIZATION=1` | One bounded characterization of the race. Not a substitute for G5.                                                                                                   |
| **G5 feasibility**     | `SDRIS_GOLDEN_G5_FEASIBILITY=1`        | Twenty consecutive isolated races; each must match exactly one complete branch. **Stops at the first failure: nothing is retried and the count is never restarted.** |

## 8. Replay and seeded shuffle

`golden-replay.integration.test.ts` runs three complete passes, every scenario in its own fresh database every time: an original pass, a replay in the same order, and a shuffle in a permutation of a recorded numeric seed.

- Every ordinary scenario satisfies its expectation in every pass **and** is **byte-equal** (normalized, sorted keys, `null` kept, absent dropped) across the passes, compared **by scenario id**.
- LA-12 is a real race in each pass and must match one complete branch each time.
- The default seed is `20261201`; set `SDRIS_GOLDEN_SHUFFLE_SEED` to reproduce another order. The seed and the resulting order are printed. The shuffle is a real Fisher-Yates over a mulberry32 generator; the spec pins its output for known seeds.
- The first failure stops the entry and is reported with its scenario id, layer, expected and observed values, the script consumption and the cleanup status. Nothing is retried or auto-updated.

## 9. D10 deviating-executor controls

`golden-deviation.integration.test.ts` shows that the real database-backed pipeline rejects wrong behavior, not only that the comparator unit tests do. Each control runs one Golden scenario twice: through the normal executor (which must pass) and through a deliberately deviating wrapper, which the unchanged comparison must reject with **exactly** the mismatches written in the control table before the run. The nine controls:

| Scenario | Deviation                                                       | Rejected as                                         |
| -------- | --------------------------------------------------------------- | --------------------------------------------------- |
| RU-01    | rewrites `createdAt` of the returned result                     | L2 `payload.createdAt` only                         |
| LA-01    | reports version 3 instead of 2                                  | L2 `payload.version` only                           |
| RU-01    | never calls the service, returns a result equal to the expected | L3, L4 and SCRIPT (L1 and L2 cannot see it)         |
| RU-01    | runs the real call twice, returns the first result              | L3 `audit[1]`, L4, SCRIPT                           |
| RU-01    | calls as the reader instead of the engineer                     | at least L1 `outcome`, L3 `audit[0]`, L4 `uutCount` |
| RU-01    | calls with another valid correlation id                         | L3 `audit[0].correlationId` only                    |
| GC-03    | reverses the links of the returned case                         | six L2 link paths                                   |
| RU-01    | drops the committed audit row from the executor output          | L3 `audit[0]` only                                  |
| GC-03    | reverses the persisted links in the executor output             | six L4 link paths                                   |

A deviation that changes nothing is not rejected, so the controls cannot fail by construction. The deviations live only in the D10 entry and in an optional `deviation` parameter of the shared runner that ordinary runs never pass.

## 10. Commands

From the repository root, with the local synthetic PostgreSQL running (`pnpm db:up`):

```bash
pnpm install --frozen-lockfile
pnpm check:structure
pnpm check:architecture
pnpm typecheck          # before build
pnpm lint
pnpm format:check
pnpm build
pnpm test               # database-free: includes the golden spec
pnpm db:test            # all PostgreSQL integration entries, including the Golden ones
```

Single entries (from `apps/api`):

```bash
npx tsx --conditions=sdris-source --test --test-concurrency=1 src/composition/golden/golden-scenarios.integration.test.ts
npx tsx --conditions=sdris-source --test --test-concurrency=1 src/composition/golden/golden-replay.integration.test.ts
npx tsx --conditions=sdris-source --test --test-concurrency=1 src/composition/golden/golden-deviation.integration.test.ts
npx tsx --conditions=sdris-source --test --test-concurrency=1 src/composition/golden/golden-race-timeout.integration.test.ts
SDRIS_GOLDEN_G5_FEASIBILITY=1 npx tsx --conditions=sdris-source --test --test-concurrency=1 --test-name-pattern "every run satisfies" src/composition/golden/golden-scenarios.integration.test.ts
```

Use `--test-name-pattern "RU-07|RA-08"` to run chosen scenarios. Run the database entries serially (`--test-concurrency=1`).

## 11. Diagnosing a failure

- **A scenario fails:** the message gives its id, the layer, the path, and expected versus observed values. A **G3** divergence (declared versus executed outcome) is a finding for the Engineering Owner: do not edit the expectation or the service to make it pass.
- **A SCRIPT mismatch** means the service consumed more or fewer ids or clock readings than scripted. It may be a real behavior change.
- **Integrity findings** ("an earlier audit row changed", "a seeded row changed") mean something that existed before a step was altered; the case `version` column is the one allowed change and L4 compares it exactly.
- **A race failure:** read the barrier evidence (polls, elapsed time, the waiting application names), then the holder flags (`holderTransactionEnded`, `holderReleased`) and whether any transaction stayed "idle in transaction". After a results timeout, `terminatedBackends`, `cleanupError` and `poolErrors` show which writer sessions were ended and what they raised. Only busy writer sessions of that disposable database are ever ended.
- **An `informational (not a failure)` line** reports a security-event count that differs from the authored one. It is informational only (specification 10): it never fails a scenario, the replay or a D10 control, and it does not fulfil OBL-SEC-1. Mismatches and integrity findings are the failures.
- **Leftover databases:** each entry drops what it created. If a run was killed, list `pg_database` for names starting `sdris_test_` and drop only those you know belong to the killed run. There is no broad automatic cleanup, and the developer databases (`sdris_local`, `sdris_spike`) must never be touched.

## 12. Limits of what this proves

- The harness proves that the existing service behaves as the 46 S0-08 scenarios declare **in the characterized environment**. Its id and clock expectations describe observed behavior, which is not a contract.
- Types are not runtime validation (S0-07), there is no HTTP layer and no production authentication, and nothing here exercises a real BMC, IPMI, Redfish, SSH or SFCS system.
- The harness does not close OBL-AUD-1, OBL-SEC-1 or the Production Security Log retention obligation: audit verification compares committed rows only, and security-event counts are informational.
- CI is out of scope (S0-10).
