# S0-09 Golden Test Harness: Acceptance Evidence (DRAFT)

**Status: DRAFT. This is an evidence record for the Engineering Owner's review. It is NOT a final S0-09 acceptance.** An independent Codex review of the implementation head `378159f` (PR #22) found two P2 findings; both were remediated in `07a390f` (section 14). **An independent re-review of the remediated head has not taken place at the time of writing and is not claimed.** The results below are reported by the implementation executor from actual runs. Final acceptance and any merge are Engineering Owner decisions.

- **Specification:** [S0-09-golden-test-harness.md](S0-09-golden-test-harness.md), decisions in [S0-09-owner-decision-register.md](S0-09-owner-decision-register.md). Guide: [../fixtures/S0-09-golden-harness-guide.md](../fixtures/S0-09-golden-harness-guide.md).
- **Specification baseline:** `main` at `76ba37a94d5ac72636676ab2a6c903efc7616fb3` (the merge of the S0-09 specification, PR #21).
- **Implementation branch:** `feat/s0-09-golden-harness`. **Fresh-clone verified head: `c6cde5b2b3202a41e02f2dca1c133592a146eb21`** (sections 3 and 4). This evidence and the guide were added in the documentation-only commit `378159f`. **Remediation head: `07a390f`** (WP-G3-F1, test files only), verified in the development tree (section 14); the fresh-clone run was not repeated for it.
- **The Sprint 0 Blueprint is not in the repository; nothing here is claimed as Blueprint-approved.** Historical PR #15 stays unmerged, unmodified and unclosed; the untracked Codex reference report is untouched.

## 1. What was implemented

A test-only harness under `apps/api/src/composition/golden/` (15 files after WP-G3-F1, no production file changed) that runs the 46 S0-08 scenarios against the real Investigation Service on real PostgreSQL, each in its own fresh migrated database, and compares them with independently authored expectations on L1, L2, L3 (all 14 committed audit columns), L4 and the scripted ids and clock. It adds replay, a recorded seeded shuffle, the LA-12 concurrency scenario with its G5 feasibility entry, and the D10 deviating-executor controls. Commits on top of the baseline, oldest first:

| Commit    | Work package and content                                                     |
| --------- | ---------------------------------------------------------------------------- |
| `57d3826` | WP-A: executor, adapter, seeding, G1 characterization                        |
| `68cb928` | WP-B: comparison core, projection, negative controls                         |
| `3363581` | WP-B-F1: catalogue drift control enforces every S0-08 structure              |
| `6642fa2` | WP-C1: SQL observer, setup drift control, six scenarios                      |
| `e7c4b99` | WP-C2a: fifteen registration, read and refusal scenarios                     |
| `ca5fe5b` | WP-C2b-1: eleven case-read and link-failure scenarios                        |
| `21ad502` | WP-C2b-2: nine link, idempotence, conflict and invalid-version scenarios     |
| `dff9993` | WP-D: three id-collision scenarios and the version-exhaustion scenario       |
| `492c676` | WP-E1: LA-12 race mechanism and one bounded characterization                 |
| `0cc4dfa` | WP-E2: LA-12 as the 46th scenario; identified barrier; gated 20-run G5 entry |
| `a235f8a` | WP-F2: deterministic replay and seeded shuffle                               |
| `c6cde5b` | WP-G1: D10 deviating-executor negative controls                              |
| `378159f` | WP-G2: this evidence draft and the harness guide (documentation only)        |
| `07a390f` | WP-G3-F1: remediation of the two Codex findings (section 14)                 |

## 2. Verification environment

| Item        | Value                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| Machine     | Apple M4, 10 cores, 16 GB                                                                              |
| Node / pnpm | v22.23.0 / 9.15.9 (the repository requires Node `>=22 <25` and pnpm 9.15.9)                            |
| PostgreSQL  | 16.14 (Debian), Docker container `sdris-postgres`, local, `fsync` and `synchronous_commit` on          |
| Data        | synthetic only; disposable `sdris_test_<hex>` databases; no `.env.local`, secrets or company data used |

## 3. Fresh-clone and frozen-lockfile evidence

A new clone of the remote branch in a temporary directory outside the working tree:

| Step                                           | Result                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Checked-out commit                             | `c6cde5b2b3202a41e02f2dca1c133592a146eb21`, exactly the accepted head                             |
| Tracked modifications after checkout / install | none (`git status` empty; the lockfile was not regenerated)                                       |
| `pnpm install --frozen-lockfile`               | exit 0 (about 2 s with a warm package store)                                                      |
| Database configuration                         | no `.env.local` in the clone; the local default disposable target was used; no credential printed |

The verification sequence, in this order, each with its exit code:

| #   | Command                   | Exit | Wall | Result                                                                  |
| --- | ------------------------- | ---- | ---- | ----------------------------------------------------------------------- |
| 1   | `pnpm check:structure`    | 0    | <1 s | PASS (3 apps, 9 modules, 4 shared packages, 1 infrastructure package)   |
| 2   | `pnpm check:architecture` | 0    | 2 s  | PASS (17 packages, 143 files scanned, 10 public type surfaces, 0 notes) |
| 3   | `pnpm typecheck`          | 0    | 6 s  | PASS, **run before the build** (there was no `dist` yet)                |
| 4   | `pnpm lint`               | 0    | 2 s  | PASS                                                                    |
| 5   | `pnpm format:check`       | 0    | 4 s  | PASS                                                                    |
| 6   | `pnpm build`              | 0    | 11 s | PASS; no golden file in `apps/api/dist`                                 |
| 7   | `pnpm test`               | 0    | 78 s | PASS                                                                    |
| 8   | `pnpm db:test`            | 0    | 52 s | PASS                                                                    |

Database-free test counts in step 7: root bootstrap and architecture tests 282, `@sdris/shared-kernel` 60, `@sdris/database` 32, `@sdris/investigation` 235, `@sdris/api` 333 (including the 127-test golden spec); 942 in all, 0 failures.

## 4. Full `pnpm db:test` (fresh clone)

The root script runs four stages, each of which passed with no failure and no cancellation:

| Stage                              | Tests | Suites | Pass | Fail |
| ---------------------------------- | ----- | ------ | ---- | ---- |
| `@sdris/database` integration      | 53    | 9      | 53   | 0    |
| `@sdris/investigation` integration | 91    | 16     | 91   | 0    |
| `@sdris/api` integration           | 150   | 20     | 150  | 0    |
| runtime tests (`tests/runtime`)    | 5     | 0      | 5    | 0    |
| **Total**                          | 299   |        | 299  | 0    |

**Test discovery** (top-level suites seen, so a missing entry would be visible): database package 6 (scanner, migrations, CLI, session-setting drift, persistence handle, persistence capabilities); investigation module 6 (write fence, privilege negatives, restore isolation, unknown outcomes, atomic audit, audit persistence); `@sdris/api` 13, of which the S0-09 entries are:

| Entry                                                       | Tests | Result                                                  |
| ----------------------------------------------------------- | ----- | ------------------------------------------------------- |
| G1 characterization                                         | 5     | PASS                                                    |
| 46-scenario Golden entry (46 scenarios, selection, cleanup) | 48    | PASS (46 of 46 scenarios)                               |
| Replay and seeded shuffle                                   | 5     | PASS                                                    |
| D10 deviating-executor controls                             | 12    | PASS                                                    |
| WP-E1 LA-12 characterization                                | gated | **SKIP** (needs `SDRIS_GOLDEN_RACE_CHARACTERIZATION=1`) |
| G5 20-run feasibility                                       | gated | **SKIP** (needs `SDRIS_GOLDEN_G5_FEASIBILITY=1`)        |

The runtime stage passed its five tests (clean build order, no identity fixtures or credential-like literal in `apps/api/dist`, declaration and source-condition resolution, plain-Node resolution, the compiled composition root driving PostgreSQL).

**Import guard and registration.** The replay and D10 entries import the scenario runner from the scenario entry, which registers its tests only when run directly. Under the real `tsx --test` loader with a glob of all integration files, each Golden entry registered exactly once (for example `RU-01: L1 to L4` once, `original pass` once, the D10 `createdAt` control once) and no test was registered by an import. The two gated entries show as `SKIP`, not as missing.

**Cleanup.** Before and after `pnpm db:test` the server held the same databases (`postgres`, `sdris_local`, `sdris_spike`, `template0`, `template1`) and 0 `sdris_test_%` databases. No unrelated database was altered by the Golden entries.

## 5. Gate dispositions (executor-reported)

| Gate | Disposition                                                                                                                                                                                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1   | Characterization of id and clock consumption matched the specification's hypothesis for all 29 characterized paths and every Golden scenario; the loser's repository details were characterized in WP-E1. No divergence. The behavior is observed and non-contractual. |
| G2   | The architecture checker and dependency matrix are unchanged and pass. Helpers import no test-only entrypoint and create no database; `@sdris/database/testing` and `@sdris/testing` are imported only by test files.                                                  |
| G3   | No declared-versus-executed divergence in any of the 46 scenarios, in the ordinary entry, the replay and the shuffle.                                                                                                                                                  |
| G4   | Decided by the Engineering Owner after the WP-F1 measurement; replay and shuffle implemented and passing (section 8).                                                                                                                                                  |
| G5   | Twenty consecutive isolated LA-12 runs passed, each matching exactly one complete winner branch (section 7). Evidence conditionally accepted by the Owner pending final review; not rerun for this draft.                                                              |
| G6   | The work changed only the authorized test files and these two documents; WP-G3-F1 changed only the five files it authorized and added one test-only timeout entry. No production, contract, S0-08 fixture, schema, dependency, script, checker or matrix change.       |

## 6. The 46 scenarios

- **46 of 46** pass their independently authored expectations on L1, L2, L3 (all 14 audit columns of every committed row), L4 and the scripted ids and clock: 41 Tier D (one call), RU-07, RA-08 and OC-04 (Tier C, two calls with a colliding id), LA-11 (Tier V, the case set to version 2147483647 by test-only SQL) and LA-12 (the race).
- Setup and catalogue drift against the S0-08 declarations report nothing; the catalogue is exactly the 46 ids.
- Integrity: no seeded row and no earlier audit row was changed by any scenario (the case `version` column is excluded from that identity check only because L4 compares it exactly).

## 7. LA-12 and the G5 feasibility evidence

- Two writers, each its own module instance, connection pool and `application_name`, contend for a row lock held on a third connection. The barrier requires a waiting session of **each** named writer; it was reached after 2 polls in 12 to 14 ms in every run. Both winner branches are authored in full.
- **G5, 20 consecutive isolated runs (once, no retry): 20 of 20 passed.** Per run: PASS, barrier 2 polls (12 to 14 ms), total 80 to 239 ms (the first run, a cold start, was 239 ms), database dropped and absent from the server, holder transaction ended, no open transaction, no backend terminated.
- **Winner distribution: A 10, B 10.** Both branches were exercised end to end; the winners alternated irregularly (B A A B A B B A B A A B A A B A B B A B).
- The comparison of each run covered both writers' L1 and L2, the complete 14-column audit row, the final state and the per-writer scripts. All 20 databases were dropped (a further probe database was dropped as well).

## 8. G4: measured and actual cost of replay and shuffle

| Measurement (WP-F1, local, serial) | Value                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| 46-scenario entry                  | 4.09 s and 4.07 s wall (two runs); about 69 ms per ordinary scenario                               |
| Database lifecycle share           | create 17.6 ms, migrate 31.6 ms, observer 5.0 ms, drop 12.3 ms (medians): about 87 % of a scenario |
| LA-12                              | 85 to 89 ms (about 1.2 times an ordinary scenario)                                                 |

| Replay entry (3 passes, 46 databases each, 138 in all) | Development tree | Fresh clone, inside `db:test` |
| ------------------------------------------------------ | ---------------- | ----------------------------- |
| Original pass                                          | 3.71 s           | 3.07 s                        |
| Replay pass                                            | 3.08 s           | 2.94 s                        |
| Shuffled pass (seed `20261201`)                        | 3.08 s           | 2.91 s                        |

The Owner approved G4 on these numbers. Replay and shuffle are cheaper than estimated (about 3.6 s each); the entry as a whole costs more than the two extra passes because it repeats the original pass in its own process. The whole of `pnpm db:test` measured **52 s** in the fresh clone.

- **Replay:** 45 ordinary scenarios byte-equal to the original, compared by scenario id; LA-12 matched one complete branch each pass (winners A, B, A).
- **Shuffle:** seed `20261201`, the printed permutation is reproducible from the seed; the order is a genuine shuffle (no scenario stays in place).

## 9. D10: deviating-executor negative controls

Nine database-backed controls each pass the normal executor first, then run a deliberately deviating wrapper that the unchanged comparison rejects with exactly the mismatches written before the run (one control states a required core instead of an exact set):

| Deviation                                                  | Rejected as                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------- |
| a wrong result field (RU-01)                               | L2 `createdAt` only                                                  |
| a wrong version (LA-01)                                    | L2 `version` only                                                    |
| a dropped write hidden by a perfect-looking result (RU-01) | L3, L4 and SCRIPT (6 mismatches; L1 and L2 see nothing)              |
| an extra write behind a correct first result (RU-01)       | L3 `audit[1]`, L4, SCRIPT (6 mismatches)                             |
| the wrong principal (RU-01)                                | L1 `outcome`, L3 `audit[0]`, L4 `uutCount` and the follow-on details |
| a wrong correlation id on the audit row (RU-01)            | L3 `audit[0].correlationId` only                                     |
| links returned in the wrong order (GC-03)                  | six L2 link paths                                                    |
| the audit row missing from the executor output (RU-01)     | L3 `audit[0]` only                                                   |
| persisted links reordered in the executor output (GC-03)   | six L4 link paths                                                    |

A pass-through deviation is not rejected. As a mutation check (not committed), removing the L3 comparison made 5 controls fail and removing the L4 comparison made 4 fail.

## 10. Database-free negative controls

The golden spec (127 tests at `c6cde5b`; 148 after WP-G3-F1, see section 14) covers: every L1 to L4 and script mismatch; one control per audit column and per `details` key; missing, extra and reordered audit rows; the LA-12 branch selection and ten kinds of mixed-branch result; the catalogue and setup drift controls on the real catalogue; the barrier identification; the seeded shuffle (permutation, reproducibility, pinned reference orders, invalid seeds); the replay comparison (nine kinds of change, by scenario id); and the D10 control table with predictions cross-checked against the comparator. Source-level mutations of the comparator and projector were each detected during development.

## 11. Known limitations and unverified behavior

- **Observed, not contractual:** the ids and clock readings each operation consumes, and the first-call audit category of the id-collision scenarios (S0-08 does not declare it; it follows the specification), are expectations about current behavior.
- **One environment:** every measurement is from one Apple M4 machine and one local PostgreSQL 16.14 container; CI hardware may be much slower, and database creation and migration dominate the cost.
- **Concurrency is feasibility evidence, not a flake-free guarantee:** 20 runs on an idle machine, all 12 to 14 ms to the barrier.
- **Output-layer D10 controls** alter the observation after a normal run; they prove the comparison notices such changes, not that an executor can produce them. There is no database-backed deviating race (the race is covered by database-free mixed-branch controls).
- **SQL NULL versus JSON null** of `details` cannot be told apart by the driver; the table checks make this unambiguous for valid rows.
- **Errors beyond the declared codes:** error payload shapes were authored from the error constructors and confirmed by running; message texts are not compared.
- **Not claimed:** types are not runtime validation (S0-07); there is no HTTP, production authentication or deployment; no real BMC, IPMI, Redfish, SSH or SFCS system was touched.
- **Independent review:** Codex reviewed `378159f` and found two P2 findings (section 14). No independent review of the remediated head `07a390f` is claimed.
- **WP-E1 characterization mode:** the characterization entry (gated, not rerun) calls the race helper without writer names; on a timeout its termination is limited to the sessions seen waiting at the barrier, and its writer pools have no error recorder. Only the named-writer mode used by LA-12 and G5 has the database-backed timeout test.

## 12. Open obligations preserved

OBL-AUD-1 (audit verification here compares committed rows only), OBL-SEC-1 (security-event counts are informational), Production Security Log retention, FU-1, FU-2, FU-4, F2 and CI assigned to S0-10 all remain **open**. The Sprint 0 Blueprint remains unavailable. This draft does not declare S0-09 complete or Sprint 0 complete.

## 13. Notes for the S0-10 CI design

- `pnpm db:test` already discovers every Golden entry; the two gated entries stay opt-in by environment variable.
- The Golden entries need a local disposable PostgreSQL and take roughly 15 to 18 s of the 52 s measured on the reference machine; a slower runner will cost more, and a pre-migrated template database is the obvious (separately approvable) saving.
- A wall-clock budget should be set from a measurement on the real CI hardware.

## 14. Independent review findings and WP-G3-F1 remediation

Codex reviewed PR #22 at head `378159fc59bfd3ab79507c86619860afaf9e7c07` (review 6144707758) and reported two P2 findings. The Engineering Owner classified F1 as MINOR (mandatory for specification fidelity) and F2 as MAJOR (a merge blocker). Both are remediated in `07a390f`. Their review threads stay open until an independent re-review confirms the fixes.

**F1, Codex comment 4764693234: informational security-event counts were fatal.** The comparator returned a security-event count difference as `informational`, but the Golden entry asserted that the list was empty, the replay pass added it to its failures, and the D10 normal-executor control asserted it empty too. That contradicted specification 10. **Correction:** one shared acceptance decision, `judgeRun` in the scenario runner, is now used by all three paths. Comparison mismatches (L1 to L4, SCRIPT), database integrity findings and a version-maximum setup that was not reached fail the run. Informational differences are printed as `informational (not a failure)` and never fail it. The comparator, the projection and the expectations are unchanged. A count difference that varied between passes would still be a byte difference in replay, because the observation is compared whole (G4).

**F2, Codex comment 4764693244: unsafe pool errors on the results-timeout path.** After a results timeout the helper terminated every other session of the database, including idle clients of the holder, seeding and observer pools, and none of these pools had an `error` listener.

- **Reproduced dynamically** before the fix, by running the new timeout test against the original helper with plain pools in an uncommitted temporary file: the test failed with `failureType: 'uncaughtException'` ("terminating connection due to administrator command"), followed by three uncaught "Connection terminated unexpectedly" errors. The original helper terminated 5 backends instead of the 2 writers.
- **Correction (`golden-race.fixtures.ts`):**
  - On a results timeout the helper ends only busy (non-`idle`) sessions of the current database, other than its own, that are writer sessions. A writer session is identified by the backend id seen waiting at the barrier, or by a writer `application_name` within that database.
  - A failure to end them is recorded as `cleanupError` next to the timeout, never instead of it.
  - The writer pools are wrapped in a recorder that keeps every `error` event of the pool and of its checked-out clients for the pool's whole life. Its listeners are removed only after the pool has closed.
  - A race with a recorded pool error, a cleanup error or any terminated backend is not a pass.

**New verification (development tree, at `07a390f`, local PostgreSQL 16.14):**

| Check                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 database-free controls (15 new spec tests)                         | PASS. Count-only difference: informational, no failure, still reported, in the Golden, replay and D10-normal paths. L1, L2, L3, L4 and SCRIPT mismatches and integrity findings still fail. Re-adding `informational` to the failures (not committed) made 6 controls fail.                                                                                                      |
| F2 database-free controls (6 new spec tests)                          | PASS: termination SQL restricted to the database and busy writers, writer identification, recorder behavior, race problems for a timeout, a cleanup error and pool errors.                                                                                                                                                                                                       |
| Timeout-path test (`golden-race-timeout.integration.test.ts`)         | PASS: barrier reached by both named writers, `timedOut = results`, exactly the 2 writer backends terminated (`57P01` for both writers), 2 writer pool errors recorded and no process crash, holder ended and released, no busy session left, observer, holder, blocker and seeding pools without error, target database dropped, a separate database and its session unaffected. |
| 46-scenario Golden entry                                              | 48 of 48 PASS, no informational line                                                                                                                                                                                                                                                                                                                                             |
| Replay and seeded shuffle                                             | 5 of 5 PASS (138 databases; LA-12 winners A, B, A)                                                                                                                                                                                                                                                                                                                               |
| D10 controls                                                          | 12 of 12 PASS                                                                                                                                                                                                                                                                                                                                                                    |
| `check:structure`, `check:architecture`, `typecheck`, `lint`, `build` | exit 0                                                                                                                                                                                                                                                                                                                                                                           |
| Formatting                                                            | Prettier check of every tracked file plus the new file: exit 0. `pnpm format:check` exits 1 only for the untracked Codex reference report, which is preserved untouched.                                                                                                                                                                                                         |
| `pnpm test`                                                           | exit 0, 963 tests, 0 failures (942 previously accepted plus 21 new; `@sdris/api` 354, golden spec 148)                                                                                                                                                                                                                                                                           |
| `pnpm db:test`                                                        | exit 0 in 54 s, 300 tests, 0 failures (database 53, investigation 91, api 151, runtime 5; 299 previously plus the timeout test); the two gated entries SKIP                                                                                                                                                                                                                      |

G5 was not rerun. The change adds two checks to a race record. A cleanup error can arise only after a timeout, and none of the 20 earlier runs timed out. An unrecorded pool error would have ended the process, and none did. The normal path (barrier, release, results) is unchanged, and LA-12 passed again in the Golden entry and in all three replay passes. The WP-E1 characterization was not rerun.
