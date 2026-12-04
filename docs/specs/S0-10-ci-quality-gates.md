# S0-10 — CI Quality Gates Specification

**Status: SPECIFICATION PROPOSED FOR INDEPENDENT REVIEW. IMPLEMENTATION NOT AUTHORIZED.** This document specifies the GitHub Actions quality gates for SDRIS. It translates the accepted S0-10-P1 discovery and the Engineering Owner policy decisions D-CI-01 to D-CI-11 into explicit, testable requirements. It creates no workflow, changes no repository setting and runs nothing. Decisions and open questions are in [S0-10-owner-decision-register.md](S0-10-owner-decision-register.md).

- **Specification baseline:** `b53527b204e71700296566bfcd5f48394800242b` (`main`, the merge of S0-09 PR #22), verified equal to remote `main` before authoring. It is a documentation baseline, not an implementation execution baseline.
- **Sources:** `CLAUDE.md` and `README.md` list "S0-10 CI Gates" without a definition. [ADR-025](../adr/ADR-025-postgresql-persistence-architecture.md) section 12 defines the database CI job. [module-boundaries.md](../architecture/module-boundaries.md) says `pnpm check:architecture` is ready to be a required job. The S0-09 [specification](S0-09-golden-test-harness.md), [decision register](S0-09-owner-decision-register.md), [harness guide](../fixtures/S0-09-golden-harness-guide.md) and [acceptance evidence](S0-09-acceptance-evidence-draft.md) define what the Golden entries are.
- **The Sprint 0 Blueprint is not in the repository; nothing here is claimed as Blueprint-approved** (decision D-CI-11). [ADR-024](../adr/ADR-024-sprint-0-execution.md) is a seven-line PROPOSED stub, not the Blueprint. No requirement is derived from it.
- **Revision P2-R2:** this revision corrects two independent-review findings on PR #23 at `5cd7345`: the unexpected-skip gap of the discovery contract (Codex finding 4765532612, section 7) and the pending-run cancellation of the `main` concurrency policy (Codex finding 4765532620, section 4.4). No other decision, option or open question was changed, and Q-01 to Q-09 and Q-11 are untouched.
- **Revision P2-R3:** the two M-3 child titles of section 7.2 were replaced by the complete existing titles, matched by exact full-title equality (Codex finding 4765640220).
- **Revision P2-R4:** the Engineering Owner's dispositions of Q-01 to Q-11 are recorded in the decision register (section 2.1) and the provisions that mentioned an open question are reconciled with them (sections 4.4, 4.5, 6.3, 8.1, 8.2, 9.2, 11, 15 and 16). No requirement, contract rule or design is changed. Provisional and deferred dispositions are not verified, and the Sprint 0 Blueprint remains unavailable (X-01, Q-11 accepted with the dependency open).
- **Excluded:** historical PR #15 stays unmerged, unmodified and unclosed. The untracked Codex reference report is untouched.

## Reading guide: how each statement is classified

Every requirement carries one tag, so that behavior that exists is never confused with behavior that is only proposed.

| Tag   | Meaning                                                                                    |
| ----- | ------------------------------------------------------------------------------------------ |
| **E** | Existing repository behavior, read from `main` or observed in the S0-09 evidence.          |
| **D** | Engineering Owner policy decision (D-CI-01 to D-CI-11). A proposed baseline for this spec. |
| **P** | Proposed implementation detail, awaiting review.                                           |
| **A** | Unverified assumption. Each is listed in section 15 with how it is to be verified.         |
| **X** | External or missing dependency (for example the Blueprint).                                |

## 1. Purpose, boundary and non-goals

S0-10 adds the first automated gates to a repository that has none **[E]**: `.github/workflows/` holds only `.gitkeep`, no workflow has ever run, and `main` has no branch protection or ruleset. Every verification result in S0-05 to S0-09 is a local result **[E]**. S0-10 makes the existing commands run on GitHub for every pull request and every push to `main`, and defines the single check that governance can require.

S0-10 **does not change what is verified**. It runs the existing commands. It adds no test, changes no production, contract, fixture, schema, dependency, script, checker, matrix or helper behavior, and does not alter the database safety guard.

**Non-goals:** deployment, release automation, dependency-vulnerability triage (D-CI-09), Node 24 support (D-CI-01), a pre-migrated database template, any change to the Golden Harness, and closure of any open obligation (section 14).

## 2. Inputs that must not change

The S0-07 contracts, the S0-08 fixtures, the Golden Harness and its expectations, the Investigation Service, migrations and schema, `assertDisposableLocalTarget` and the other safety guards, the architecture checker and `dependency-matrix.json`, every package script and the lockfile. A CI design that needs any of them to change is a stop gate (section 12), not a decision for the implementer.

## 3. The commands CI runs (existing behavior)

All commands exist today **[E]**. Versions are the repository's: pnpm 9.15.9 (`packageManager`), `engines.node` `>=22 <25` with `engine-strict=true`.

| Command                   | Meaning                                                                                                                                                                                                                    | Last measured locally (fresh clone) |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `pnpm check:structure`    | workspace layout                                                                                                                                                                                                           | under 1 s                           |
| `pnpm check:architecture` | boundary rules (17 packages, 144 files at `aeb1e87`)                                                                                                                                                                       | 1 s                                 |
| `pnpm typecheck`          | `pnpm -r --if-present typecheck`; passes with no `dist`                                                                                                                                                                    | 7 s                                 |
| `pnpm lint`               | ESLint                                                                                                                                                                                                                     | 2 s                                 |
| `pnpm format:check`       | `prettier --check .`                                                                                                                                                                                                       | 4 s                                 |
| `pnpm build`              | `pnpm -r --if-present build`, including `next build` for `apps/web`                                                                                                                                                        | 11 s                                |
| `pnpm test`               | root bootstrap and architecture tests, then every package's database-free tests: 963 tests at `aeb1e87`                                                                                                                    | 77 s                                |
| `pnpm db:test`            | four serial stages: database integration (53), investigation integration (91), api integration (151, including the Golden entries), runtime tests (5): 300 tests at `aeb1e87`, with two intentionally gated suites skipped | 53 s                                |

Counts and times are evidence of what was observed, not requirements (section 7 explains why).

## 4. Workflow files, triggers and the permission model

### 4.1 Workflow files **[P]**

| File                              | Purpose                                                        | Required for merge |
| --------------------------------- | -------------------------------------------------------------- | ------------------ |
| `.github/workflows/ci.yml`        | jobs `static`, `unit`, `db-tests`, `ci-gate` (sections 5 to 7) | `ci-gate` only     |
| `.github/workflows/golden-g5.yml` | the separate G5 feasibility workflow (section 8)               | no, never          |

### 4.2 Triggers **[D: D-CI-03]**

`ci.yml` runs on `pull_request` targeting `main`, on `push` to `main`, and on `workflow_dispatch`. `golden-g5.yml` runs on `workflow_dispatch` and on a weekly `schedule` only. It has no `pull_request` or `push` trigger.

**No path filters. [D, from the S0-10-P2 authorization]** `ci.yml` has no `paths` or `paths-ignore` on any trigger, and no job-level `if` that depends on changed files. A required check that is skipped by a filter never reports and would block merging, or worse would be bypassed. A documentation-only pull request therefore runs the full gates. This is a deliberate cost, and the cost is small (section 10).

### 4.3 Permission model **[P]**

- Workflow-level `permissions: contents: read`, and nothing broader in `ci.yml`. The repository default for the workflow token is already read-only **[E]**.
- No secrets are used. The database credentials are the synthetic constants already in the repository (`sdris_local`) **[E]**. No `pull_request_target`, no `workflow_run` chaining, no self-hosted runner. A fork's pull request therefore runs with a read-only token and no secret **[A]**.
- `actions/checkout` with `persist-credentials: false` and the default shallow fetch.
- Every third-party action is pinned to a full commit SHA, resolved and verified at implementation time (this specification names no SHA, because none was verified). Each pin carries a comment naming its release. The repository does not yet require SHA pinning **[E]**, so this is a convention to follow, not a platform guarantee.
- `NEXT_TELEMETRY_DISABLED=1` in the workflow environment. `pnpm build` runs `next build`, whose network behavior in CI is unverified **[A]**.

### 4.4 Concurrency and cancellation **[P; corrected in P2-R2 for Codex finding 4765532620]**

**The defect that was corrected.** GitHub keeps at most one running and one pending run per concurrency group, and a newer arrival replaces an older pending run. `cancel-in-progress: false` protects only the run that is already executing, not the pending one. A single group shared by every push to `main` therefore cannot guarantee that every commit on `main` gets a completed `ci-gate`: with a run executing and a second pending, a third push cancels the second. The earlier statement that a run on `main` is never cancelled by a later one did not hold for a shared group.

**Policy.** Accepted by the Engineering Owner as policy (Q-10): superseded pull-request runs may be cancelled, and every `main` push and manual-dispatch run has a unique group. The expression below is unverified until package A (A-15). Two kinds of group are used:

| Event                                    | Group                                   | `cancel-in-progress` | Effect                                                                                                           |
| ---------------------------------------- | --------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `pull_request`                           | `<workflow>-pr-<pull request number>`   | `true`               | Stable per workflow and pull request. A new commit cancels the superseded run, whether it is running or pending. |
| `push` to `main` and `workflow_dispatch` | `<workflow>-run-<run_id>-<run_attempt>` | `false`              | Unique to each run. No other run can share the group, so none can cancel or replace it, running or pending.      |

**Concrete expression:**

```yaml
concurrency:
  group: >-
    ${{ github.event_name == 'pull_request'
    && format('{0}-pr-{1}', github.workflow, github.event.pull_request.number)
    || format('{0}-run-{1}-{2}', github.workflow, github.run_id, github.run_attempt) }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

**Event-context safety review** (by reading; the expression has not been executed, A-15):

- `github.event.pull_request.number` exists only on pull-request events. It is read only on the branch guarded by `github.event_name == 'pull_request' &&`. The `a && b || c` form is safe here because `b` is a non-empty string, which is truthy, so the `||` branch is taken only when the event is not a pull request.
- The pull-request number is an integer assigned by GitHub, so it carries no attacker-controlled text. It is used only in a group name and never in a shell command.
- `github.head_ref` and `github.ref` are deliberately not used for pull requests. A head branch name is chosen by the contributor and can be the same for different forks, so it could make unrelated pull requests cancel one another.
- `github.run_id` is unique per workflow run, and `run_attempt` distinguishes a re-run of the same run. A manual dispatch has its own run id, so it can neither cancel nor be replaced by a pull-request run or a `main` run.
- Group names are repository-wide across workflows. The `github.workflow` prefix keeps `ci.yml` and `golden-g5.yml` apart. `golden-g5.yml` has no pull-request trigger, so it uses only the unique-run form, and its scheduled and manual runs never replace one another.

**Consequences.** Runs on `main` are not serialized: each push to `main` gets its own complete run, and concurrent runs use their own jobs and service containers. A superseded pull-request run ends `cancelled`, never green, which matters little because its commit is no longer the head. A cancelled run produces no passing `ci-gate` (section 5.5). Cancellation is handled by the aggregate and is not hidden.

**Verification required in package A (not executed under P2-R2).** (1) Two successive commits to the same pull request: the first run ends cancelled and the second completes. (2) Successive runs that use the non-pull-request form (manual dispatches on a temporary branch, started in quick succession): all complete, and none is cancelled or replaced. (3) A manual dispatch started while a pull-request run is executing: neither cancels the other. (4) A `ci-gate` with a cancelled dependency, and one with a skipped dependency, is not successful. Limitation: decision D-CI-10 forbids a deliberately broken commit on `main`, so separate pushes to `main` cannot be exercised on purpose. Control (2) exercises the same expression branch, and the first real merges to `main` give direct observation. A deliberate push-to-`main` control would need a separate Owner decision.

### 4.5 Runner, Node and pnpm **[D: D-CI-01]**

- `ubuntu-latest`, not a job container (section 6 explains why a container breaks the safety guard).
- Node 22 is required. Node 24 is deferred, and **no Node 24 job is part of S0-10**. The Owner accepted a floating patch version within the 22 line (Q-01), with the resolved Node version recorded in each CI run. Local verification used 22.23.0 **[E]**.
- pnpm is installed from the `packageManager` field, not from a second version string in the workflow. The pnpm version must not be written twice.
- Each job records `node -v`, `pnpm -v` and the runner image into its evidence (section 10).

## 5. Job design

### 5.1 Common job preamble **[P]**

**Jobs do not share a working directory, `node_modules`, a build output or any state.** Each job below begins with the same independent steps:

1. `actions/checkout` (pinned).
2. pnpm setup from `packageManager`, then Node 22 setup with the pnpm store cached by lockfile hash (the cache holds the package store only, never `node_modules` or `dist`).
3. `pnpm install --frozen-lockfile`. If the lockfile would change, the install fails, and the job fails. There is no fallback to a non-frozen install and no `--no-frozen-lockfile`.
4. Record `node -v` and `pnpm -v`.

Each job sets `timeout-minutes` (section 10) and uses `shell: bash`, so that `-eo pipefail` applies (section 10.2).

### 5.2 `static` job **[D: D-CI-04 jobs; P: details]**

Exact order, each a separate step so that the failing gate is visible:

1. `pnpm check:structure`
2. `pnpm check:architecture`
3. `pnpm typecheck`
4. `pnpm lint`
5. `pnpm format:check`
6. `pnpm build`

**Typecheck precedes build** in this job and in every sequence that needs both. Steps run in order and the job stops at the first failing step (default fail-fast). A failing earlier step is never followed by `build`. `format:check` runs on a clean checkout, where the untracked local reports that make it fail on a developer machine do not exist **[E]**: it passed in both fresh clones.

### 5.3 `unit` job **[P]**

1. The common preamble.
2. `pnpm test`.

`unit` depends on nothing and nothing depends on it except `ci-gate`. **It has no `needs: static`, and it does not build.** Evidence for independence: the root tests and the package tests resolve source through `--conditions=sdris-source`, and `tests/bootstrap` does not reference `dist` **[E, by reading]**. Both fresh clones, however, ran `pnpm build` before `pnpm test`, so the exact independence has **never been executed** **[A-02]**. The first real run is the verification. If `unit` fails only because a build output is missing, that is a stop gate (section 12) and an Owner decision about ordering, not a silent addition of a build step.

### 5.4 `db-tests` job **[D: D-CI-02; P: details]**

Defined in section 6. In short: the common preamble, an isolated PostgreSQL 16 service, the Docker pre-pull, the complete `pnpm db:test`, then discovery, cleanup and diagnostic steps that run even when the tests fail.

### 5.5 `ci-gate` aggregate job **[D: D-CI-04]**

- `name: ci-gate` (the check name that governance requires, so it must not change casually).
- `needs: [static, unit, db-tests]` and `if: ${{ always() }}`, so that it runs, and reports, when a dependency failed.
- It checks **every** dependency result explicitly and fails unless each is exactly `success`:

  ```
  for each of static, unit, db-tests:
      if needs.<job>.result != "success"  ->  fail, printing the job and its result
  ```

  A result of `failure`, `cancelled` or `skipped` all fail the gate. In particular a skipped `db-tests` (for example because its condition or service was skipped) must never produce a passing `ci-gate`.

- It has no checkout, installs nothing and uses no secret. Its timeout is short.
- The aggregate is the **only** check proposed as required. Adding a job later requires adding it to `needs` and to this specification, so a new gate cannot be silently left out.

### 5.6 Job outputs and evidence

Jobs produce **artifacts** (section 10), not `outputs` consumed by other jobs, because jobs must not depend on each other's state. The aggregate reads only `needs.*.result`.

## 6. PostgreSQL integration requirements (ADR-025 section 12)

ADR-025 section 12 says S0-10 "must add a database-backed CI job that: starts an isolated PostgreSQL service; applies migrations; runs database integration tests; fails the PR check if persistence invariants fail" **[E]**. It also says `pnpm db:test` is "not silently skipped when PostgreSQL is unavailable" **[E]**. The acceptance requirements below translate those into verifiable form.

### 6.1 Requirements

| #    | Requirement                                                                                                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB-1 | The job starts an isolated PostgreSQL **16** service container (D-CI-02). The service exists only for the job and is discarded after it.                                                                                                       |
| DB-2 | Readiness is confirmed before any test: the service health check uses `pg_isready`, and a step must additionally prove a real connection with a trivial query. A job that proceeds without proof of readiness is non-conforming.               |
| DB-3 | Only synthetic disposable targets exist. The service uses the synthetic `sdris_local` role, password and database that the repository already uses. No production credential, remote host or real data is configured anywhere in the workflow. |
| DB-4 | The existing migration and test processes run unmodified. The tests apply migrations themselves, once per disposable database, so the workflow adds no separate migrate step.                                                                  |
| DB-5 | The complete `pnpm db:test` runs. It is never replaced by a selection, a filter or a shorter command in the required path.                                                                                                                     |
| DB-6 | A failing persistence test fails the step, the job and `ci-gate`. No `continue-on-error` and no retry wrapper is permitted on `db:test`.                                                                                                       |
| DB-7 | Database isolation and cleanup evidence is preserved (section 10): the list of databases before and after, and a failure if any `sdris_test_%` database remains after the tests.                                                               |
| DB-8 | The test stages run serially, as the repository scripts do (`--test-concurrency=1`). CI must not run stages of `db:test` in parallel against one service.                                                                                      |

### 6.2 How the existing safety guard applies

`assertDisposableLocalTarget` accepts only a host of `localhost`, `127.0.0.1` or `::1`, a database name matching `sdris_(local|test)(_[a-z0-9]+)*`, a `postgres`/`postgresql` protocol, no `host`/`hostaddr`/`service` parameter, and `NODE_ENV` other than `production` **[E]**.

- **The job must run on the runner host, not in a job container, and the service port must be mapped to the runner's loopback address** (`localhost:5432`). From inside a job container the service would be addressed by its service name, which the guard refuses. The guard must **not** be loosened to make CI work.
- The code's built-in default URL is `postgresql://sdris_local:sdris_local@localhost:5432/sdris_local` **[E]**. With the service configured to those synthetic values, **no `DATABASE_URL` and no secret is needed**. If the workflow sets `DATABASE_URL`, it must equal that value.
- `createIsolatedDatabase` creates `sdris_test_<hex>` databases through the maintenance database `postgres`, so the service user needs `CREATEDB`. The official image's `POSTGRES_USER` is a superuser, which has it **[E, by reading; A-05 until a real run]**.
- `NODE_ENV` must not be `production` in this job.

### 6.3 Docker and nested containers (a finding)

The restore-isolation integration test (`restore-isolation.integration.test.ts`, in `db:test`) runs `docker run` for a **second**, separate PostgreSQL container on a random loopback port, using the **literal image `postgres:16`**, and **fails rather than skips when the Docker CLI is absent** **[E]**. Consequences:

- The `db-tests` job needs a working Docker CLI and daemon. GitHub-hosted Ubuntu runners are expected to provide them **[A-04]**.
- The job pulls an image in addition to the service container. Image-pull time and registry rate limits are a risk to the job's reliability **[A-06]**.
- **Pinning conflict (decision D-CI-02):** the service can be pinned by digest in the workflow, but the test's own image name `postgres:16` is fixed in test code, and test code may not change under S0-10. The proposed workflow-only mitigation: pre-pull the same pinned digest as the service and tag it locally as `postgres:16` before the tests, so that the test's `docker run postgres:16` uses the pinned image **[P, A-03]**. The Owner's disposition (Q-02, **provisional**): this approach is preferred for evaluation in package B. If it does not work on the runner, the failure is reported for a separate Owner decision, and a floating `postgres:16` is not used silently.

### 6.4 The pinned image **[D: D-CI-02]**

PostgreSQL major version 16, with a **verified, pinned digest** when implemented. The locally observed image is PostgreSQL 16.14 (Debian 16.14-1.pgdg13+1) **[E]**. Its local repository digest was `postgres@sha256:fe03a7605299a34ddf5e4f285dff78c3d7190a576b3c6b46f2fcff69f4bffd54` (arm64, created 2026-06-24). That value is an observation of a local machine, not a verified CI pin: the implementation must resolve and record the multi-architecture digest that the runner actually pulls, and must verify that the workflow's `services` image reference accepts a digest **[A-03]**. The digest, its resolution date and the way to update it are recorded in the implementation evidence, and updating it is a reviewed change.

### 6.5 Time and resource limits

Section 10 gives the proposed timeouts. The tests set their own bounded waits (the Golden race and barrier waits are bounded **[E]**), and CI must not extend them.

## 7. Test discovery contract (machine-checkable)

### 7.1 Why a contract is needed **[E]**

The Golden entries share a scenario runner and register their tests only when run as the entry file (`require.main === module`). If that stopped being true, for example through a changed test isolation mode, an ESM package, or a loader change, an entry would **silently register no tests**, and the run would stay green with fewer tests. Measured counts are therefore not enough, and a hard total is brittle. Instead, CI checks **named markers** and **every skip and TODO record**, and **records** the actual counts as evidence (decision from the S0-10-P2 authorization). A parent suite's `ok` never proves that its children ran: a suite with a skipped child still reports an ordinary `ok` (section 7.2).

### 7.2 The TAP structure the checker parses **[E, observed locally; hosted runner unverified, A-07]**

Observed in the `aeb1e87` fresh-clone `pnpm db:test` log (a non-TTY run on Node 22.23.0), and reproduced for the skip cases in a scratch directory outside the repository:

- **Four streams.** `pnpm db:test` runs four stages, and the log holds exactly four TAP streams. Each begins with a `TAP version 13` line and ends with a summary block whose lines are `# tests`, `# suites`, `# pass`, `# fail`, `# cancelled`, `# skipped`, `# todo` and `# duration_ms`. The pnpm banner lines between streams are not TAP.
- **Records and headers.** Every test or suite is announced by a `# Subtest: <title>` line and closed by a result record `ok N - <title>` or `not ok N - <title>` at the **same indentation**. Nesting adds four spaces per level.
- **Children come before the parent's result.** The nested headers and records appear between the parent's `# Subtest:` line and the parent's own result record. A parent's result is therefore known only after its children, and a record is attributed to a parent by indentation and position, never by title.
- **A directive is on the record that carries it.** A skipped record ends with ` # SKIP <reason>` and a TODO record with ` # TODO <reason>`.
- **A whole-suite skip has no children.** A suite skipped as a whole prints its header and a single `ok N - <title> # SKIP <reason>` record. Its children are never printed.
- **A skipped or TODO child does not mark the parent.** In the scratch reproduction a suite with one skipped child printed an ordinary top-level `ok` with no directive, and printed `# SKIP` only on the indented child record. A suite with a TODO child behaved the same way with `# TODO`.
- **Each scope has a plan line** `1..N` after its children, and each record is followed by a YAML block with a `type` of `test` or `suite`.

The top-level markers, and the nested records each requires, are:

| Marker | Exact top-level title                                                                          | Required nested records (each exactly once, each `ok` and without a directive)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M-1    | `S0-09 golden scenarios, Tier D, C and V (WP-C1 to WP-D) (real PostgreSQL, one database each)` | `selects exactly the authorized scenarios, each declared by S0-08 and none the race`; one record for each of the **46** scenario ids, whose title starts `<ID>: `; and `every database this run created is gone`. The 46 is the S0-08 catalogue size that the entry itself asserts, not an incidental total.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| M-2    | `S0-09 WP-F2 replay and seeded shuffle (real PostgreSQL, one database per scenario per pass)`  | Records whose titles begin `the catalogue is the 46 S0-08 scenarios`, `original pass`, `replay pass`, `shuffled pass` and `every database of the three passes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| M-3    | `S0-09 WP-G1 D10 deviating-executor negative controls (real PostgreSQL)`                       | `has the controls it claims: unique, on catalogued scenarios, in several distinct error classes`; exactly **9** records whose title ends `is rejected for exactly the stated reason, and the normal executor passes`; `a deviation that changes nothing is not rejected: the controls do not fail by construction`; and `every database of the controls is gone`. Nine is the D10 control count of S0-09. **The two full titles above and `every database of the controls is gone` are matched by exact, full-title equality**, not by prefix or substring: a record that only begins with, or contains, one of these titles does not satisfy it. Only the nine control records are matched by suffix, and the M-2 records by the stated prefixes. |
| M-4    | `S0-09 WP-G3-F1 LA-12 race helper: the results-timeout path (real PostgreSQL)`                 | `a deterministic results timeout is a reported failure that ends only the writers, crashes nothing and cleans up`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| M-5    | `S0-09 WP-A G1: id and clock consumption characterization (real PostgreSQL)`                   | `observes every path and reports each divergence from the source-reading hypothesis`, `keeps the issuer clock separate from the service clock`, `a strict script refuses a reading beyond the script`, `seeds the exact S0-08 entity states and leaves no audit row` and `every database this run created is gone`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| M-6    | `S0-09 WP-E1 LA-12 concurrency characterization (one bounded attempt)`                         | **None.** A single top-level record `ok` with `# SKIP`, and no children.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| M-7    | `S0-09 WP-E2 G5 feasibility: 20 consecutive isolated LA-12 runs`                               | **None.** A single top-level record `ok` with `# SKIP`, and no children.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Exact-title rule for M-3.** The discovery contract fails when either full title is missing, when either is duplicated, when only a title that merely begins with or contains it appears (for example an abbreviated title), when a required child is skipped or marked TODO (rule 6), or when the nine control records are missing or incomplete. Test names are not changed to suit the specification. A suite title is unique within the repository's integration tests. Nested records beyond those listed are allowed (they are recorded in the evidence), but every one of them is subject to the same rules below.

### 7.3 Rules the checker enforces

**Parsing (the checker builds a tree, it does not count lines).**

1. Split the log at `TAP version 13`. Exactly **four** streams are required, and each must end with a complete summary block. Anything else fails.
2. A record line is recognized by a pattern of this form: leading spaces, then `ok` or `not ok`, a number, `-`, and the title with an optional trailing directive. A line containing `# SKIP` or `# TODO` (any letter case) is a record **with a directive**, wherever it appears, so a title cannot hide one. The indentation must be a multiple of four spaces. An unparseable indentation fails.
3. Depth is the indentation divided by four. A `# Subtest:` header at depth `d` opens a scope. The next result record at depth `d` closes it and must carry the same title, and the records at depth `d + 1` between the two are its children. A header without its result record (truncated output), a result record without a header, or a title mismatch fails.
4. **A parent's `ok` is never evidence that its children ran.** Execution of a required entry is established only from its own child records (rule 8), and a directive on a child never changes how its parent is reported.

**Rules** (all must hold; a failure names the rule and the record):

5. **Presence and uniqueness.** Exactly one depth-0 record exists for each of M-1 to M-7 across the four streams. A missing record fails. A duplicate fails (for example a runner imported without its guard).
6. **No other skip or TODO record.** Every record at **any** depth that carries a `# SKIP` or `# TODO` directive fails, with exactly one exception: the depth-0 records of M-6 and M-7. This covers a skipped persistence suite outside M-1 to M-7 (for example the restore-isolation suite), a skipped nested child of any suite, a TODO anywhere, and a gated suite that appears at depth 1 or carries children.
7. **No failure.** No `not ok` record at any depth.
8. **M-1 to M-5 executed and passed.** Each of the five depth-0 records is `ok` and carries no directive, its scope has children, each required nested record of section 7.2 exists exactly once, every child at every depth is `ok` without a directive, and the scope's plan line `1..N` equals its number of direct children. Present, but not run, is a failure.
9. **M-6 and M-7 stay gated.** Each is the permitted skip of rule 6 and has no children. The ordinary log contains no `G5 run ` line and no `G5 completed` line. A gated entry that **runs** is a failure, because a gating variable leaked into the job.
10. **The stage summaries** (section 7.3.1).
11. **Record, do not assert, the totals.** The per-stream `# tests` and `# pass` counts and the number of top-level suites are written to the evidence (section 10). At `aeb1e87` they were database 53, investigation 91, api 151 and runtime 5, with the api stream holding 13 top-level suites. A change in a count is not by itself a failure. A change in a marker or a record is.

**A log is accepted only if the record-level rules 5 to 9 and the summary rule 10 both hold.** Neither replaces the other, and aggregate counts never establish that a required test ran.

#### 7.3.1 Stage summaries

Each of the four streams must report **`# fail 0`, `# cancelled 0`, `# skipped 0` and `# todo 0`**. The semantics, observed on Node 22.23.0, are why a summary alone is not enough:

- A **whole-suite skip does not raise** the skipped counter: all four stages of the `aeb1e87` fresh-clone log read `# skipped 0` although M-6 and M-7 are skipped as whole suites, and a scratch suite skipped as a whole reported `# skipped 0` and `# tests 0`.
- A **skipped nested child raises** it: a scratch suite with one skipped child reported `# skipped 1`, with an ordinary `ok` on the parent.
- A **TODO nested child raises `# todo`** (scratch result `# todo 1`) and also leaves the parent `ok`.

So `# skipped 0` and `# todo 0` catch a skipped or TODO child, and they accept the two permitted whole-suite skips. They cannot catch a whole-suite skip outside M-6 and M-7, which only rule 6 catches. Both checks are required. This was observed on one Node version and one file outside the repository. A later Node version could count suite skips, in which case the first real run of package B fails loudly, and that failure is itself the verification (A-07).

### 7.4 Failure behavior

The discovery step runs after `db:test`, **even if `db:test` failed**, and fails the job on any rule violation, with an explicit message naming the rule and the record. It writes its parsed inventory (the tree with each record's depth, status and directive) to a file artifact first, so a failure is diagnosable. An empty, truncated or unparseable log fails. Because `ci-gate` requires `db-tests` to succeed, a discovery failure fails the gate even when every test passed.

### 7.5 Is instrumentation needed? **[assessment; no change authorized]**

Existing output is **sufficient**: every marker above is an existing, unique suite or test title, and the nested titles are stable text. No test code change is required for the contract. Two weaknesses are recorded, with the smallest amendment for each, **neither implemented nor authorized under P2**:

- **W-1:** the contract depends on the default reporter being TAP in a non-TTY Node 22 job, and on the structure of section 7.2 (headers, four-space nesting, directive placement and summary semantics) being the same on the hosted runner as locally **[A-07]**. If the reporter differs on the runner, the checker's first real run fails loudly, which is acceptable. The smallest amendment, if it proves necessary, is for the workflow to select the reporter explicitly through the environment, which does not require a script change.
- **W-2:** M-1 to M-5 depend on the title text of nested tests. A rename of those titles in a future change must update the checker in the same change. That is a maintenance rule for the harness, recorded in the work package for B.

The checker is a new file (section 11, package B). It is not part of the P2 deliverable.

## 8. The independent G5 workflow **[D: D-CI-05; P: details]**

**Existing behavior [E]:** G5 is an environment-gated entry (`SDRIS_GOLDEN_G5_FEASIBILITY=1`) in `golden-scenarios.integration.test.ts`. It runs exactly 20 consecutive isolated LA-12 races, each in its own database, stops at the first failure without retry, and prints one line per run (`G5 run n/20: PASS|FAIL winner=… barrier=…polls/…ms total=…ms dropped=…`) and a final line `G5 completed n/20 runs; winners {"A":x,"B":y}`. The accepted evidence is 20 of 20, winners A 10 and B 10.

### 8.1 Workflow requirements

| #    | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G5-1 | A separate file, `golden-g5.yml`, triggered only by `workflow_dispatch` and a weekly `schedule`. It can never run as a pull-request check and is never in `ci-gate`'s `needs`.                                                                                                                                                                                                                                                               |
| G5-2 | Same isolation as section 6: a PostgreSQL 16 service, synthetic credentials, the host runner, the same safety guard. It needs no Docker beyond the service (the restore test is not part of it).                                                                                                                                                                                                                                             |
| G5-3 | It runs the existing entry with the existing command (`SDRIS_GOLDEN_G5_FEASIBILITY=1`, `tsx --conditions=sdris-source --test --test-concurrency=1 --test-name-pattern "every run satisfies"` against `golden-scenarios.integration.test.ts`, from `apps/api`). No package script is added or changed.                                                                                                                                        |
| G5-4 | **Exactly twenty runs.** Pass requires exit 0, exactly 20 `G5 run n/20: PASS` lines for n = 1 to 20 in sequence, no `FAIL` line, and the `G5 completed 20/20 runs` line.                                                                                                                                                                                                                                                                     |
| G5-5 | **Stop at the first failure, no automatic retry.** The entry already stops. The workflow adds no retry action, no `continue-on-error` on the test step and no re-run on failure.                                                                                                                                                                                                                                                             |
| G5-6 | The winner distribution and every run's line are recorded in a structured evidence file and the job summary, and are uploaded as an artifact.                                                                                                                                                                                                                                                                                                |
| G5-7 | Failure diagnostics are preserved: the full log, the failing run's JSON record (the entry prints it), the PostgreSQL service log, and the list of databases after the run.                                                                                                                                                                                                                                                                   |
| G5-8 | A G5 failure never blocks an unrelated pull request. It is not a required check and nothing else depends on it.                                                                                                                                                                                                                                                                                                                              |
| G5-9 | The schedule is weekly: Monday at 10:17 UTC, cron expression `17 10 * * 1`, defined in UTC and not adjusted for US daylight saving time (Owner question Q-06, **accepted**, recorded in the decision register; this is policy only: no schedule is implemented or active). Workflow-dispatch accepts a ref, so G5 can be run against a branch before a change that touches the race helper is merged. Scheduled runs use the default branch. |

### 8.2 Failure escalation **[P; Q-05]**

1. The job fails and writes the first failing run and its diagnostics to the job summary.
2. The artifact (30 days, D-CI-06) is the evidence for Engineering Owner review.
3. Escalation to the Owner is by the workflow failure notification and, if the Owner approves a narrowly scoped `issues: write` permission for that one job, by opening or updating a single labelled issue that links the run. The Owner decided that the G5 workflow receives no `issues: write` permission initially (Q-05, accepted), so only the notification and the summary exist and no issue is opened automatically. The permission can be revisited if a failure is missed.
4. A single failure is **not** a verdict on the harness. The Owner reviews whether it is an environment fault or a real race regression. A real regression reopens the G5 evidence for S0-09. No retry, expectation change or threshold change is made to turn a failure green.
5. Promotion of G5 to a required check is not proposed. It would need a separate decision, after a run history shows stability.

### 8.3 Scheduled-workflow caveat **[A-08]**

GitHub is expected to disable scheduled workflows in a public repository after a long period without repository activity. The implementation evidence must record whether the schedule is active, and the Owner must know that a quiet repository can silently stop the weekly run.

## 9. GitHub governance

### 9.1 Current state **[E]**

`main` has no branch protection, no ruleset and no required check. The repository is public. The single collaborator is the Owner, with admin rights. Merge commit, squash and rebase are all allowed; auto-merge is off; merged branches are not deleted automatically.

### 9.2 Proposed ruleset on `main` **[D: D-CI-07; P: details]**

| Rule                                             | Proposal                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Require a pull request before merging            | Yes.                                                                                                                                                                                                                                                                                         |
| Required approving reviews                       | **0** initially (D-CI-07), pending the feasibility review below.                                                                                                                                                                                                                             |
| Require status checks                            | `ci-gate` only. Enabled only **after** `ci-gate` has run successfully on real pull requests (D-CI-07, section 9.4), with evidence of at least three consecutive successful runs across different pull requests (Q-07, **provisional**; the final ruleset remains a separate Owner decision). |
| Require branches to be up to date before merging | Proposed yes, so that `ci-gate` ran against the merge base. **Not decided**: the Owner's provisional disposition of Q-07 covers only the three-run evidence.                                                                                                                                 |
| Require conversation resolution                  | Yes. This matches the practice for PR #22, where both Codex threads were resolved before merge.                                                                                                                                                                                              |
| Block force pushes and deletion of `main`        | Yes.                                                                                                                                                                                                                                                                                         |
| Require linear history                           | **No.** The repository's history uses merge commits (PRs #19 to #22).                                                                                                                                                                                                                        |
| Bypass list                                      | Empty. There is no silent status-check bypass. No standing bypass is approved, and **no emergency ruleset-disabling procedure is authorized at this stage** (Q-08, **deferred**).                                                                                                            |
| Restrict merge methods                           | Not proposed. Merge commits remain the practice.                                                                                                                                                                                                                                             |

### 9.3 Feasibility for a single-collaborator repository **[A-09]**

- **Required status check and conversation resolution:** feasible, and independent of the number of collaborators.
- **A required human approval is not feasible as an enforcement mechanism today.** GitHub does not let a pull request's author approve their own pull request, and the only collaborator is the author's account, so one required approval would either block every merge or force the bypass the policy forbids. That is why D-CI-07 sets zero approvals. The independent-review requirement therefore remains a **procedural** control exercised through the Owner's merge authorizations, and the platform does not enforce it. This is a known limitation and must be stated in the acceptance evidence.
- **Auto-merge** is disabled in the repository (`allow_auto_merge: false`), so a merge happens only when the Owner (or the executor under an authorization) performs it, after `ci-gate` is green.
- **Required check selection:** GitHub offers a check for selection only after it has reported on the repository. A check name that has never run cannot be reliably enforced, which is why the ruleset is enabled after real validation and why the name `ci-gate` must remain stable.

### 9.4 Review approval versus the Codex review receipt

These are different things and must not be conflated in any record:

- A **formal GitHub review approval** is a pull request review with state `APPROVED` by a user with the right to approve. The Codex connector's review on PR #22 had state `COMMENTED`, and the pull request's `reviewDecision` was empty. **[E]**
- A **Codex review receipt** is an issue comment from the Codex bot ("Didn't find any major issues", with the reviewed commit). It is independent-review **evidence** that the Engineering Owner may weigh. It is not an approval, is not a status check, and cannot be required by a ruleset.
- The Codex summary comment carries bot-maintained metadata (`has_unresolved_findings`). That flag stayed `true` after both findings were remediated and resolved on PR #22 **[E]**. It is **never** a gate, a required check or a condition of merging.
- Handling of a stale review conclusion: the authoritative signals are `ci-gate` on the exact head, zero unresolved conversations and the Owner's recorded decision. A review conclusion on an older commit does not cover a later head, and the Owner's authorization must name the head.

### 9.5 Enabling the ruleset

The ruleset is **not enabled by this specification**. It is enabled only when (a) `ci-gate` exists and has been validated (package E prerequisites), and (b) the Owner separately approves the exact settings. Applying it is a repository-settings change and requires its own authorization.

## 10. Logs, evidence, artifacts and retention

### 10.1 What is produced **[P]**

| Job                 | Files uploaded (always, including on failure)                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `static`            | one log per gate step; `versions.txt` (Node, pnpm, runner image)                                                                                                                                                                                                               |
| `unit`              | the `pnpm test` log; `versions.txt`                                                                                                                                                                                                                                            |
| `db-tests`          | the `pnpm db:test` log; `discovery.json` (the parsed inventory, section 7); `databases-before.txt` and `databases-after.txt` (database names only); `leftover.txt`; `versions.txt` (Node, pnpm, and the server's `SHOW server_version`); the PostgreSQL service log on failure |
| `golden-g5.yml` job | the log; `g5-evidence.json` (one record per run and the winner distribution); `databases-after.txt`; the service log on failure                                                                                                                                                |

### 10.2 Preserving exit codes when piping **[P]**

Piping a command through `tee` hides its exit status unless handled. Every step that logs through a pipe must use `shell: bash` (so that `set -eo pipefail` is in effect) **and** must assert the first command's status explicitly (`${PIPESTATUS[0]}`), so that `pnpm db:test | tee …` cannot pass when `pnpm db:test` failed. The default shell of a bare `run` step does not enable `pipefail` **[A-10]**, so the shell must be named explicitly. A negative test (section 13) must prove that a failing command stays failing after logging.

### 10.3 Cleanup evidence **[P]**

Before the tests the `db-tests` job records the databases on the service. After the tests (a step with `if: always()`) it records them again and lists every database whose name matches `sdris_test_%`. A remaining `sdris_test_%` database after a run that otherwise passed fails the job: the Golden entries and the other integration entries drop what they create **[E]**, so a survivor is a real isolation defect. The step is read-only (it lists, it does not drop), and the service container is discarded in any case.

### 10.4 Retention and naming **[D: D-CI-06]**

- Artifact name: `s0-10-<job>-<run_id>-<run_attempt>`. Pull-request and `main` CI artifacts are kept **14 days**. G5 artifacts are kept **30 days**. These are the Engineering Owner's initial values. Acceptance evidence that must outlive them is copied into a documentation record (D-CI-08), not left in Actions storage.

### 10.5 Secrets, redaction and visibility **[P]**

- No credential, `.env` file, token, connection string or raw database dump is ever uploaded. Artifacts are selected by explicit file names, never by a broad path pattern. The workflow does not print environment variables or the full `DATABASE_URL`.
- The only credentials are the synthetic `sdris_local` values already public in the repository **[E]**. No secret exists to redact, so redaction here means not echoing the environment.
- The repository is public, so workflow logs are visible to anyone, and artifacts are downloadable by authenticated users **[A-11]**. Test output holds synthetic ids and values only. A public log is acceptable only because no real or proprietary data is ever used in Sprint 0 (`CLAUDE.md` section 13).

## 11. Implementation work packages (none authorized by this specification)

Each package is its own authorization, branch and pull request, and none starts before the Owner decisions it names are recorded.

| Package | Scope                                                     |
| ------- | --------------------------------------------------------- |
| A       | Static and unit CI                                        |
| B       | PostgreSQL database CI, full discovery and cleanup checks |
| C       | Diagnostic artifacts and reporting                        |
| D       | Separate G5 workflow                                      |
| E       | Branch protection and governance                          |
| F       | Final acceptance evidence and documentation               |

### Package A: static and unit CI

- **Exact scope:** `ci.yml` with the `static` and `unit` jobs and a `ci-gate` whose `needs` lists only those two. The common preamble, triggers, permissions, concurrency and artifacts for these jobs.
- **Allowed file inventory:** `.github/workflows/ci.yml` (new). The existing `.github/workflows/.gitkeep` stays unless the Owner decides otherwise.
- **Prerequisites:** this specification accepted; Q-01 and the Q-09 timeouts decided (recorded as accepted: a floating Node 22 patch, and the initial timeouts).
- **Test plan:** a pull request that runs the workflow green on its own head. Negative gate tests (section 13) on isolated temporary branches or draft pull requests: one deliberate failure each for check:structure, check:architecture, typecheck, lint, format:check, build and `pnpm test`, each showing the failing step and a failing `ci-gate`. A cancelled and a skipped dependency must also fail `ci-gate`. The four concurrency controls of section 4.4 (pull-request supersession, non-pull-request runs not replacing one another, a dispatch not cancelling a pull-request run, and the aggregate with a cancelled or skipped dependency), and a check that the concurrency expression of section 4.4 is accepted and evaluates as intended.
- **Stop conditions:** `unit` needs a build (A-02); the concurrency expression is rejected or a non-pull-request run is cancelled or replaced by another run (A-15); a gate needs a script, dependency or checker change; Node 22 install fails under `engine-strict`; a required action cannot be pinned by SHA.
- **Acceptance:** all A-scope gates green on the exact head; each negative test fails as expected; the four concurrency controls pass, so that pull-request runs are superseded and no run on `main` or by manual dispatch is cancelled or replaced by another; `ci-gate` is green only when `static` and `unit` are; the first measured run times are recorded; no file other than the inventory changed.
- **Owner decisions before proceeding:** Q-01, Q-09, Q-10, all recorded as accepted by the Owner. Package A still needs its own separate authorization.

### Package B: PostgreSQL database CI

- **Exact scope:** the `db-tests` job with the service, readiness proof, Docker pre-pull, full `pnpm db:test`, the discovery checker, the cleanup check and the failure diagnostics; `ci-gate` extended to require `db-tests`.
- **Allowed file inventory:** `.github/workflows/ci.yml` (modified); a new discovery checker under `scripts/ci/` (for example `scripts/ci/check-test-discovery.mjs`) and its tests placed in a directory already covered by an existing test glob so that no package script changes. Whether new files under `scripts/` and `tests/` are acceptable, and that lint, format and the architecture checker already cover them, is Q-03 (accepted in principle: creating the files needs a separate authorization) and A-12.
- **Prerequisites:** package A accepted and green; the Q-02, Q-03 and Q-04 dispositions recorded (Q-02 and Q-04 provisional, Q-03 accepted in principle) and their conditions met; the digest resolved and verified (section 6.4).
- **Test plan:** the checker has its own database-free tests with sample TAP logs, one fixture per case. **Each invalid fixture must produce a failing checker result, and the valid fixture a passing one.** The required fixtures are: (1) an unexpected skipped persistence suite (a depth-0 `# SKIP` outside M-6 and M-7); (2) a nested skipped G1 characterization test, with its parent still `ok`; (3) an unexpected `# TODO`; (4) a missing required entry; (5) a duplicated required entry; (6) a required entry (M-1 to M-5) skipped as a whole; (7) a gated entry (M-6 or M-7) that runs instead of skipping; (8) a valid log containing exactly the two permitted gated skips. The exact-title matrix for M-3 adds: a valid captured D10 subtree with both full titles (it must pass); a fixture with the first required title abbreviated; a fixture with the second required title abbreviated; a fixture with one required child missing; a fixture in which an extra, similarly named child replaces a required child; and a fixture with a required child skipped. Each of these invalid fixtures must fail, and a fixture in which fewer than nine control records exist, or a required full title is duplicated, must fail as well. The checker's tests also cover a stage summary with `# skipped` or `# todo` above zero while every record looks clean, a `not ok`, a header without its result record, an unparseable indentation, a gated record with children, a wrong number of streams, and an empty log. The valid fixture is taken from a real captured `db:test` log, not hand-written. A real run of the job. Negative tests on temporary branches: an entry removed from discovery, a gated variable set, a persistence test made to fail, a leftover database created, each showing a failing job and a failing `ci-gate`.
- **Stop conditions:** the safety guard refuses the CI target; Docker is unavailable or the restore test cannot run; the pinned image cannot be used by the service or the restore test; the default reporter is not TAP or its structure differs from section 7.2; a stage summary counts skips differently from section 7.3.1; any test count or marker differs from the `aeb1e87` evidence for a reason other than a decided change; any change to the guard, a helper or a script would be needed.
- **Acceptance:** `db-tests` green on the exact head with the discovery inventory matching section 7 exactly, with every skip and TODO record other than the two permitted depth-0 gated records rejected and every stage reporting `# fail 0`, `# cancelled 0`, `# skipped 0` and `# todo 0`; the four stages and their counts recorded; no leftover database; the negative tests fail as specified; `ci-gate` requires `db-tests` and fails when it is skipped.
- **Owner decisions before proceeding:** Q-02 (provisional: report a failure of the retag approach for a separate decision), Q-03 (accepted in principle) and Q-04 (provisional: a rate-limit failure is investigated, and no credential or mirror is preauthorized).

### Package C: diagnostic artifacts and reporting

- **Exact scope:** the artifact set of section 10, the job summaries, naming and retention (14 days), the exit-code preservation proof.
- **Allowed file inventory:** `.github/workflows/ci.yml` (modified). It may be delivered with package B if the Owner prefers, because B cannot be accepted without diagnostics.
- **Prerequisites:** B (or its diagnostics) in place.
- **Test plan:** a failing run on a temporary branch that uploads its artifacts; a check that `tee` does not mask failures; a check that no artifact contains an environment file or a connection string.
- **Stop conditions:** an artifact would contain a credential, an environment value or a dump; a retention value cannot be set as specified.
- **Acceptance:** every file in section 10.1 is produced on success and on failure; retention is 14 days; names follow section 10.4.
- **Owner decisions before proceeding:** none beyond D-CI-06.

### Package D: separate G5 workflow

- **Exact scope:** `golden-g5.yml` as in section 8.
- **Allowed file inventory:** `.github/workflows/golden-g5.yml` (new), and optionally a small evidence-summary script under `scripts/ci/` if Q-03 permits.
- **Prerequisites:** B accepted (the PostgreSQL service and cleanup design are reused); Q-05 decided (accepted: no `issues: write`) and Q-06 decided (**accepted**: Monday 10:17 UTC, `17 10 * * 1`; see the decision register and section 8.1, G5-9).
- **Test plan:** one manual dispatch that must show 20 of 20 and record the winner distribution; verification that the workflow has no pull-request trigger and is not in `ci-gate`'s `needs`; a negative test that forces a failure on a temporary branch and shows the stop-at-first-failure behavior and the preserved diagnostics.
- **Stop conditions:** the entry would need a code change; G5 does not reach 20 of 20 on the runner (report, do not retry or tune); the schedule cannot be confirmed active (A-08).
- **Acceptance:** section 8.1 satisfied; the first G5 run's evidence recorded; the failure escalation path demonstrated or its limitation recorded.
- **Owner decisions before proceeding:** Q-05 (accepted) and Q-06 (accepted: the schedule policy only). Still outstanding, and not decided by this specification: (1) package D implementation needs its own separate authorization; (2) the schedule is not yet implemented or activated, and the A-08 verification that scheduled runs stay active is still pending.

### Package E: branch protection and governance

- **Exact scope:** the ruleset of section 9.2, applied to `main`, with the evidence of what was applied.
- **Allowed file inventory:** none in the repository. This is a settings change, performed only with a separate Owner authorization naming the exact settings. The evidence is recorded in a document under package F.
- **Prerequisites:** A, B and C accepted; `ci-gate` has run green on real pull requests (Q-07, provisional, requires at least three consecutive successful runs across different pull requests); the Owner's separate approval of the exact settings.
- **Test plan:** after enabling, a pull request with a failing `ci-gate` cannot be merged, and one with an unresolved conversation cannot be merged; a pull request with a passing gate can; a direct push to `main` is refused; no bypass exists.
- **Stop conditions:** GitHub cannot enforce a rule as specified; the rule would block the Owner's own required merge with no allowed path; a required check name does not match the reporting check.
- **Acceptance:** the settings equal section 9.2, verified by reading them back, and each of the enforcement checks above succeeded.
- **Owner decisions before proceeding:** Q-07 (provisional) and Q-08 (deferred, so still required), and the separate approval of the exact settings.

### Package F: final acceptance evidence and documentation

- **Exact scope:** the S0-10 acceptance evidence, kept separate from S0-09's historical record (D-CI-08), and the follow-up corrections of documents that say "no CI" (see below).
- **Allowed file inventory:** `docs/specs/S0-10-acceptance-evidence-draft.md` (new), and, only if authorized, edits to documents that state there is no CI: the "CI" section of `docs/architecture/module-boundaries.md` and the "no CI yet" notes in `docs/architecture/persistence.md`. Historical acceptance records (S0-05 to S0-09) are **not** rewritten.
- **Prerequisites:** A to E accepted.
- **Test plan:** link and consistency validation; every measured value in the evidence is traceable to a workflow run.
- **Stop conditions:** the evidence would need a claim that was not measured.
- **Acceptance:** the evidence records the head, the runs, the measurements, the negative tests, the ruleset and the limitations, and claims no Sprint 0 closure.
- **Owner decisions before proceeding:** which "no CI" documents may be edited.

## 12. Stop gates

The implementation stops, and asks for a narrow Owner decision, if:

1. A required Blueprint or ADR-025 obligation cannot be interpreted without inventing a requirement.
2. The CI design needs a production, S0-07, S0-08, schema or **database safety-guard** change.
3. An existing package script cannot be used without modification. (At this specification, none needs one: `pnpm test`, `pnpm db:test` and the static commands are used as they are, and the G5 entry is run with the documented direct command.)
4. A proposed required test can be silently skipped: any marker in section 7, any other test or suite in the `db:test` output, or a job in `ci-gate`'s `needs`. The discovery checker is required to reject every skip and TODO record outside M-6 and M-7 (section 7.3).
5. GitHub governance cannot enforce the policy as specified (section 9.3).
6. A decision would need an unauthorized change.

**Result of this specification:** no stop gate is triggered. The gaps, risks and assumptions that must be resolved or accepted are recorded in section 15. The two with the most impact are the pinned-image conflict with the restore test (section 6.3) and the unexecuted independence of `unit` from the build (section 5.3).

## 13. Verifying the gates themselves (decision D-CI-10)

A gate that has never failed has not been shown to work. Each negative test is run on an **isolated temporary branch or a draft pull request**, never as a deliberately broken commit on `main`, and is closed and its branch removed afterwards. Creating those branches and pull requests needs the authorization of the package that uses them. The checks are: each static gate failing alone; `pnpm test` failing; a persistence test failing; an entry missing from discovery; an unexpectedly skipped suite and a skipped nested test; an unexpected TODO; a duplicated entry; a gated entry enabled; a leftover database; a failing command piped through `tee`; a `ci-gate` with a cancelled dependency; a `ci-gate` with a skipped dependency; the four concurrency controls of section 4.4; and a G5 failure.

## 14. Preservation of gates G1 to G6 and of the open obligations

### 14.1 Golden gates

S0-10 runs the Golden entries and does not change them.

| Gate | Preservation                                                                                                                                                                                               |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1   | The characterization entry (M-5) runs in `db-tests`. Id and clock behavior is observed, not contractual, and is not turned into a CI contract.                                                             |
| G2   | The architecture checker and matrix are unchanged and run in `static`. The test-only import rules are enforced by the checker, now on every pull request.                                                  |
| G3   | The 46-scenario entry (M-1) runs in `db-tests`. Declared-versus-executed divergence is a failure and is never fixed by editing an expectation.                                                             |
| G4   | Replay and Seeded Shuffle (M-2) run in `db-tests` with the recorded seed and the LA-12 winner independence unchanged.                                                                                      |
| G5   | The historical 20 of 20 evidence stands. G5 runs only in the separate workflow (section 8) and is never made a required check by this specification. Any new G5 result is new evidence, not a replacement. |
| G6   | S0-10 changes only workflow, CI script and documentation files named in section 11. Any other change is a stop gate.                                                                                       |

### 14.2 Open obligations (none is closed or advanced by this specification)

| Obligation                        | Relation to S0-10                                                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| CI integration                    | **In scope.** Implemented only by the work packages, and only accepted on their evidence.                                                 |
| OBL-AUD-1                         | Separate production workstream. CI can run the existing audit tests but does not address privilege separation or tamper-evidence.         |
| OBL-SEC-1                         | Separate production-deploy obligation. Not a CI gate. Security-event counts stay informational.                                           |
| Production Security Log retention | Separate future workstream.                                                                                                               |
| FU-1, FU-2, FU-4                  | Tracked, unscheduled follow-ups (bound concurrency-test retries, concurrency scheduling, the extra persistence query). Independent of CI. |
| F2                                | Not implemented (database-enforced audit presence). Separate workstream.                                                                  |
| Dependency-vulnerability triage   | Remains open (D-CI-09). Not a required S0-10 gate. A later audit step, if wanted, is its own decision.                                    |

CI results are not independent evidence for any of these.

## 15. Assumptions, gaps and dependencies

| ID   | Item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Class | How it is verified                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X-01 | The Sprint 0 Blueprint is not in the repository. No requirement was taken from it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | X     | Q-11 accepted: the reviewed specification may serve as the implementation baseline. X-01 stays open until the Blueprint is available.                               |
| A-01 | Pull requests from forks run with a read-only token and no secret under the proposed triggers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | A     | Read the Actions policy settings and observe a run.                                                                                                                 |
| A-02 | `unit` does not need a build.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | A     | First run of package A. A failure is a stop gate.                                                                                                                   |
| A-03 | A service image reference may carry a digest, and a locally tagged pre-pulled digest satisfies the restore test's `postgres:16`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | A     | First run of package B.                                                                                                                                             |
| A-04 | The hosted runner has a working Docker CLI and daemon.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | A     | First run of package B. Absence fails the restore test (it fails, it does not skip).                                                                                |
| A-05 | The service user has `CREATEDB` and the safety guard accepts the mapped service address.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | A     | First run of package B.                                                                                                                                             |
| A-06 | The registry does not rate-limit the image pulls (the service and the restore test).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | A     | Observed across several runs. Q-04 (provisional): standard runner access first; a rate-limit failure is investigated, and no credential or mirror is preauthorized. |
| A-07 | The default reporter is TAP in the non-TTY hosted job, with the structure of section 7.2 and the skip and TODO counter semantics of section 7.3.1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | A     | First run of package B. Otherwise W-1.                                                                                                                              |
| A-08 | The weekly schedule stays active in a quiet public repository.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | A     | Recorded in the package D evidence.                                                                                                                                 |
| A-09 | A single collaborator cannot satisfy a required human approval.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | A     | Read the repository's rule behavior before package E.                                                                                                               |
| A-10 | A bare `run` step does not enable `pipefail`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | A     | The exit-code negative test of package C.                                                                                                                           |
| A-11 | Public logs are visible to anyone, and artifacts to authenticated users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | A     | Read the platform's behavior for public repositories.                                                                                                               |
| A-12 | New CI scripts and tests under `scripts/` and `tests/` pass lint, format and the architecture checker without checker or matrix changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | A     | Package B. If not, a stop gate.                                                                                                                                     |
| A-13 | Timeouts and expected durations: hosted runners were assumed to be slower than the Apple M4 reference. This is an assumption and nothing was measured on a hosted runner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | A     | The first measured runs. A job that uses more than 60% of its timeout triggers a review.                                                                            |
| A-14 | `next build` has no CI network dependency that fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | A     | First run of package A.                                                                                                                                             |
| A-15 | The concurrency expression of section 4.4 (the conditional form in `group`, and an expression in `cancel-in-progress`) is accepted and evaluates as intended on every event, and its pull-request grouping and non-pull-request uniqueness behave as described. It was reviewed by reading, not executed.                                                                                                                                                                                                                                                                                                                                                                                    | A     | Package A (the four controls of section 4.4). Otherwise a stop gate.                                                                                                |
| E-01 | The restore-isolation test requires Docker and a literal `postgres:16` image (section 6.3). This is existing behavior, not an assumption.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | E     | Read from the test.                                                                                                                                                 |
| E-02 | Observed `# skipped` and `# todo` semantics (section 7.3.1). In the `aeb1e87` fresh-clone `db:test` log all four stage summaries read `# skipped 0` although two suites are skipped as whole suites, so a whole-suite skip does not raise the counter. In scratch reproductions outside the repository on Node 22.23.0, a suite with one skipped child reported `# skipped 1` and a suite with one TODO child reported `# todo 1`, each with an ordinary `ok` on the parent. A nested child's skip is raised in the counter and a whole-suite skip is not, so record-level skip validation and the stage-summary check are both required. One Node version, not a hosted-runner observation. | E     | Observed.                                                                                                                                                           |

### Timeouts and expected cost **[P, A-13]**

Local fresh-clone figures are in section 3. They are not hosted-runner measurements. The initial `timeout-minutes` accepted by the Owner as initial limits (Q-09) are `static` 10, `unit` 15, `db-tests` 20, `ci-gate` 5 and the G5 job 15. They are initial budgets, not measured hosted-runner guarantees (A-13), and a job's timeout is reviewed when its observed duration exceeds 60% of its limit (a cold install and the image pulls add to the local figures). The 15-minute `pnpm db:test` step limit is a proposal that the Q-09 disposition does not include. The repository is public, so no Actions-minute budget is assumed to constrain these jobs **[A]**.

## 16. Open questions and the next step

The Owner's dispositions of Q-01 to Q-11 are in the [decision register](S0-10-owner-decision-register.md), section 2.1. **Accepted:** Q-01, Q-03 (in principle), Q-05, Q-06 (the weekly schedule policy only: Monday 10:17 UTC, `17 10 * * 1`), Q-09 (as initial limits), Q-10 (as policy) and Q-11 (with the Blueprint dependency open). **Provisional:** Q-02, Q-04 and Q-07. **Deferred:** Q-08, needed before package E. The decisions package A needs (Q-01, Q-09 and Q-10) are recorded, but no package is authorized by this specification. Package B depends on provisional dispositions that its first runs must test, and on Q-03's separate file authorization.

**Open obligations preserved:** OBL-AUD-1, OBL-SEC-1, Production Security Log retention, FU-1, FU-2, FU-4, F2 and the S0-10 CI implementation. The Sprint 0 Blueprint remains unavailable. This specification does not declare S0-10 or Sprint 0 complete.
