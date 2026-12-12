# AI-01R-F5 Remediation Report

All classifications below use only the evidence listed in this report. Independent acceptance is reserved for the Engineering Owner.

## 1. Starting point

- Starting HEAD: `e8ac57cf085b1ba627dadd285a590afbbfcf3875` (branch `feat/mvp-v1-1-ai-analysis`). It matched the expected HEAD.
- Frozen main baseline: `48d53e2454fff2e35798d2f16f57f4f757af5b65` (verified, untouched).
- Authorization: five findings (F5-01 to F5-05). **Nothing was committed, pushed, merged or opened as a PR**, as required.
- `LIVE_INFERENCE: NOT_RUN`. The real OpenAI endpoint was never contacted. All network tests use a loopback server and synthetic data.
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED.**

## 2. Working-tree preflight

- `git status` at the start: only `?? .pnpm-store/` (pre-existing, untracked, left alone). No tracked changes.
- Read: `AGENTS.md` (the only one; there are no nested instructions), `CLAUDE.md`, the F3 and F4 reports, the Diagnostics sources and tests, and the Evidence SEL parser (`modules/evidence/src/domain/parsers/sel.ts`) and excerpt builder (`excerpt.ts`).
- Evidence limitation: the formal F4 Codex report was not available locally, as in earlier tasks. The finding descriptions in the authorization were the checklist, and each was reproduced with synthetic inputs before any change.

## 3. Files changed

| File                                                                         | Why                                                                              |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `modules/diagnostics/src/domain/screening.ts`                                | F5-01: fragmented-prefix rules.                                                  |
| `modules/diagnostics/src/domain/validation.ts`                               | F5-02: source rows, SEL row identity and ordinals are not quantity sources.      |
| `modules/diagnostics/src/domain/snapshot-validation.ts`                      | F5-03: the validated snapshot is an owned, deeply frozen copy.                   |
| `modules/diagnostics/src/application/run-analysis.ts`                        | F5-03: the run request is captured once.                                         |
| `modules/diagnostics/src/infrastructure/openai/responses-provider.ts`        | F5-04: `outputSchema` is read once.                                              |
| `modules/diagnostics/src/domain/cost.ts`                                     | F5-05: supported bounds at the ledger boundary and a rounded-value finite check. |
| `modules/diagnostics/src/domain/revisions.ts`, `revisions.spec.ts`           | Validation rules `/6` to `/7` (see section 8).                                   |
| `modules/diagnostics/src/infrastructure/openai/f4-remediation.spec.ts`       | One test precondition changed (section 6).                                       |
| `modules/diagnostics/src/infrastructure/openai/f5-remediation.spec.ts` (new) | 22 regression tests.                                                             |
| `docs/reviews/AI-01R-F5-remediation-report.md` (new)                         | This report.                                                                     |

Nothing in Evidence, apps, migrations, the dependency matrix or the root supervisor was touched.

## 4. Root cause and exact correction for each finding

### F5-01 / N1 (P1): token fragmented right after its short prefix

- **Root cause:** the contiguous token rules need the token characters right after the prefix (`sk-` plus 10 characters). The whitespace-removed ("joined") view deliberately excludes `sk-`, `AIza` and `eyJ` because their short prefixes match ordinary words after whitespace removal. So `sk-` followed by a newline and the rest of the token matched nothing.
- **Correction:** two narrow rules in `screening.ts`, not blanket whitespace removal:
  - `sk-` and `AIza`: whitespace is allowed only between the prefix and the token and between chunks. Each chunk must be 4 or more token characters, at most 4 chunks are joined, at least 20 token characters must follow, and a digit must appear within 60 characters.
  - `eyJ`: whitespace followed by a chunk of 8 or more token characters.
- Existing normalization, encoding, fragmented-name and bounded-decoding protections are unchanged. The same screening function guards the final request, model output and the public manifest.
- **A false positive found on the way:** my first version matched `sk-12 was replaced during the swap`. I tightened it to the chunk rule above and added that text as a positive control.

### F5-02 / N5 (P1): SEL record id and row ordinals grounding a measurement

- **Evidence field semantics (read, not changed):** an ipmitool row is `id | date | time | sensor | event | direction`, where `id` is hex, and the sensor number is "not a component identity" (`sel.ts`). `excerptOf` quotes each line as `L<number>: <text>`.
- **Root cause (two parts):**
  1. The manifest sanitiser collapses newlines, so a multi-line excerpt becomes `L1: … L2: …` on one line. My F3 ordinal stripping only handled the start of the text, so the second and later rows kept their ids.
  2. Only the first `L777:` prefix was removed, so the row's own `777 |` id remained a number.
- **Correction (`validation.ts`, `measurementSource`):**
  - Rows are split on the `L<n>:` markers, and each row's ordinal prefix is stripped.
  - For `origin === 'SEL'`, a row that has the SEL shape (at least 5 fields, a hex id, a date-shaped second field) keeps only the sensor name, event and direction, with `#0x..` sensor numbers removed. Id, date and time are dropped.
  - For every origin, a remaining leading `<digits> |` is a row id and is dropped.
  - The reported example (777) is not hardcoded. Tests use several ids (777, 41, 2048, 12, 5001, 5002, 5003).
- This is a read-only structural recognition inside Diagnostics. It does not import Evidence internals and does not change Evidence contracts or parser behavior.

### F5-03 / N10 (P1): caller-owned snapshot mutated to another batch

- **Root cause:** `validateEvidenceSnapshot` validated the caller's own object and returned the same object. Anything that mutated it after validation (during `newAnalysisId`, a provider call, or a getter) changed the batch used for the record, while the reservation key had been set from the old value, so cleanup compared the new value and left the reservation stranded.
- **Correction:**
  - `validateEvidenceSnapshot` now copies the input once with `structuredClone` (each property is read exactly once), validates the copy, deeply freezes it and returns it. Non-data values (functions, proxies) are refused with the fixed code `NOT_PLAIN_DATA`.
  - `run()` first captures the request once into a frozen copy (`syntheticDataDeclared`, `idempotencyKey`, `signal`, `analysisId`, and the intent field by field).
  - One owned snapshot and one owned request are then used for admission, reservation, manifest, dispatch, outcome tracking, record construction, cache association and cleanup.
- Synchronous re-entry protections (key reserved before provider code) and UNKNOWN semantics are unchanged and their tests still pass.

### F5-04 / N8 (P2): outputSchema accessor producing a mixed contract

- **Root cause:** the adapter read `request.outputSchema` twice, once for `.name` and once for `.schema`. An accessor returning different objects therefore sent one object's name with another's schema.
- **Correction:** `outputSchema` is read once, then its `name` and `schema` once each, both from that same object. The schema is then copied as inert plain data (existing `plainJson`), so later caller mutation cannot change the wire request. `store: false`, configuration capture and receiver consistency are unchanged.

### F5-05 / N11 (P2): public CostLedger overflow during display rounding

- **Root cause:** the exported `CostLedger` only checked "finite and non-negative". The price and budget bounds lived in the runner. A finite subtotal near 1e306 passed every check, but `display()` multiplies by 1e9, which overflowed to `Infinity`. `JSON.stringify` then turned it into `null` while `complete` stayed true.
- **Correction (`cost.ts`):**
  - Supported bounds are enforced in the constructor with a `RangeError`: price 0 to 1000 USD per million tokens, budget 0 to 1000 USD, estimated input tokens up to 1e9, and an integer output-token allowance up to 1e7. (`COST_LIMITS`.)
  - Usage above `MAX_REPORTED_TOKENS` (1e12) is already unknown (F4).
  - Within these bounds the largest single cost is 1e9 USD, so sums and rounding stay finite.
  - `cost()` also checks the rounded values for finiteness, as defence in depth.
- Unrounded preflight comparison and `estimatedExposureUsd` as an estimate (not a billing ceiling) are unchanged.

## 5. Regression tests and RED/GREEN evidence

New file `f5-remediation.spec.ts`, 22 tests. Evidence files are in the session scratchpad (`.../scratchpad/f5/`).

- **RED:** the final 22-test spec was copied into a detached worktree at the starting commit `e8ac57c` and run there with unmodified source. **15 failed and 7 passed.**
- **GREEN:** on the modified tree the full diagnostics suite runs 276 tests, 276 pass (the 254 existing tests plus these 22).
- A first RED run of an earlier 18-test version gave 11 failures. Four tests were added afterwards (non-SEL origin, SEL-origin non-row, request capture, owned snapshot), and the final run above covers all 22.

| Finding   | RED on `e8ac57c` (failing tests) | Actual failure mode                                                                                                          | Positive controls (pass on both) |
| --------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| F5-01 N1  | tests 1, 2                       | the fragmented token was `COMPLETED`, not `BLOCKED`, and was dispatched                                                      | test 3                           |
| F5-02 N5  | tests 4, 5, 6, 7                 | the SEL id (and ids on later rows and non-SEL origins) grounded `Measured memory value N` as `VALID`                         | tests 8, 9                       |
| F5-03 N10 | tests 10, 11, 12, 13, 21, 22     | record `batchId` was the mutated batch B (`…424242`), or the withheld record appeared; the request fields changed the record | test 14                          |
| F5-04 N8  | test 15                          | `outputSchema` was read 2 times, not 1                                                                                       | test 16                          |
| F5-05 N11 | tests 17, 18                     | `Missing expected exception (RangeError)`: the ledger accepted 1e300 prices                                                  | tests 19, 20                     |

Notes on honesty:

- The reviewer's exact SEL example was reproduced in test 4 with a different id value and the `L<id>:` prefix. The original text of the F4 review was not available, so I cannot confirm the reviewer's literal row text. Test 4 uses the shape the authorization describes.
- The reviewer's N11 overflow case was reproduced at the `CostLedger` level. The overflow itself is exercised through a huge price, which is now refused at construction. At the largest supported bounds, accounting is finite (test 18).
- Tests 8 (SEL-origin non-row) and 14 (capacity) pass on the old code. They are regression guards, not defect reproductions.

## 6. Existing tests changed

- `f4-remediation.spec.ts`: one test (`largest credible usage … stays finite`) built a `CostLedger` with a budget of `1e18`. That is now outside the supported range, so its precondition was changed to `1_000`. The assertions were not weakened.
- `revisions.spec.ts`: the pinned validation revision name `/6` became `/7`.
- No test was removed, skipped or given a longer timeout.

## 7. Cross-boundary integrity assessment

- **Admission, reservation and cleanup** all use the owned snapshot's `batchId`. Mutating the original after the call returns, or during provider code, no longer affects the record, manifest, reservation or UNKNOWN table (tests 10, 11, 12).
- **Success, failure, cancellation and UNKNOWN** paths were each exercised with a mid-flight mutation to batch B (test 11). The UNKNOWN outcome stays attached to A and is not attached to B.
- **Nested data:** a mutation of a nested excerpt and of `batchId` made inside `newAnalysisId`, which runs after validation, does not reach the record (test 12). A snapshot with a getter that changes on the second read is validated and consumed as one copy (test 13).
- **Capacity invariants** (active plus unresolved UNKNOWN at most 200, stored plus in-flight keyed results at most 1000, one active per batch, no dispatch on refused admission): the F3/F4 tests that check them still pass, and test 14 re-checks the 200-batch bound with owned snapshots.
- **N2 (identifiers and failure records), N9 (unknown outcomes) and N12 (public provenance):** all F3 and F4 regression tests for them pass unchanged.
- Remaining caller-owned reference: `RunRequest.signal` is an object whose identity is the point (it must stay live). It is captured once; its later abort is intentionally honored.

## 8. Contract and revision impact

| Contract         | Before                  | Now                         | Reason                                                                                                                                                                                                                       |
| ---------------- | ----------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Validation rules | `sdris-ai-validation/6` | **`sdris-ai-validation/7`** | A record that was VALID can now be REJECTED: a SEL id, date, time, sensor number or parser row ordinal no longer grounds a measurement. Repository policy bumps the revision when the validation behavior behind it changes. |
| Analysis record  | `/6`                    | unchanged                   | No field was added, removed or renamed.                                                                                                                                                                                      |
| Input manifest   | `/5`                    | unchanged                   | The manifest content does not change.                                                                                                                                                                                        |
| Prompt           | `/4`                    | unchanged (digest pinned)   |                                                                                                                                                                                                                              |
| Output schema    | `/2`                    | unchanged (digest pinned)   |                                                                                                                                                                                                                              |

Behavior changes a consumer should know about (no published shape changes):

- `new CostLedger(...)` now throws `RangeError` outside the supported bounds listed above, where it previously accepted any finite value. The public `CostLedger` and `costOf` exports are otherwise unchanged. `COST_LIMITS` is exported from `domain/cost.ts` but not from the public entrypoint.
- `validateEvidenceSnapshot` returns a frozen copy, not the caller's object, and a non-data value raises `NOT_PLAIN_DATA`.

No broader contract or architecture decision was needed, and nothing was stopped for Owner review.

## 9. Verification

Commands were run from `/Users/lucas/Desktop/SDRIS` unless noted. The repository `package.json` defines: `test` = `node --test tests/bootstrap/*.test.mjs tests/architecture/*.test.mjs && pnpm -r --if-present test`; `typecheck`; `lint`; `format:check`; `check:architecture`; `check:structure`.

| Command                                                                                                                      | Exit    | Result                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm exec tsx --conditions=sdris-source --test src/infrastructure/openai/f5-remediation.spec.ts` (in `modules/diagnostics`) | 0       | 22 tests, 22 pass                                                                                                                                                             |
| `pnpm exec tsx --conditions=sdris-source --test "src/**/*.spec.ts"` (in `modules/diagnostics`)                               | 0       | 276 tests, 276 pass                                                                                                                                                           |
| `pnpm typecheck`                                                                                                             | 0       | workspace typecheck passes                                                                                                                                                    |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json`                                                          | 0       | diagnostics build configuration passes                                                                                                                                        |
| `pnpm lint`                                                                                                                  | 0       | pass                                                                                                                                                                          |
| `pnpm format:check`                                                                                                          | 0       | all files formatted                                                                                                                                                           |
| `pnpm check:architecture`                                                                                                    | 0       | 17 packages, 225 files                                                                                                                                                        |
| `pnpm check:structure`                                                                                                       | 0       | pass                                                                                                                                                                          |
| `git diff --check`                                                                                                           | 0       | no whitespace errors                                                                                                                                                          |
| `pnpm install --frozen-lockfile`                                                                                             | 0       | lockfile unchanged                                                                                                                                                            |
| **`pnpm test`** (exact root command)                                                                                         | **0**   | **399 root tests, 399 pass**, then the workspaces: 60 shared-kernel, 32 database, 276 diagnostics, 235 investigation, 69 evidence, 368 api, all with 0 failures. Total 1,439. |
| `pnpm db:test`, smoke test, live inference                                                                                   | not run | not part of this authorization                                                                                                                                                |

The F4 independent review's 1,417 was historical context only. This run's counts are the ones above.

## 10. Root `pnpm test` investigation

- **First (and only) F5 run of the exact command: PASS, exit 0.** It started `2026-12-12T17:31:26Z` and ended `17:33:08Z`: 102 s elapsed, root node-test duration 73 s. The machine had 10 CPUs and a load average of 9.5 at the start and 5.1 at the end.
- Because it passed, no isolated rerun or second root rerun was needed, and the root supervisor was not touched.
- **Context from the previous task (F4):** the same command failed there. A root test-stage supervisor test timed out (a 900 s wait) and the architecture file took 17 minutes, on a machine under heavy load. I attributed that to the environment at the time without proof. F5 does not change the supervisor or any file it uses, and the F5 run passed in 102 s, which is consistent with a load problem but is not proof of it. I make no claim about the cause beyond that.

## 11. Mutation checks

One edit at a time, the whole diagnostics suite, then restore.

- Run 1: 15 mutations, 12 killed, 3 survivors, 1 anchor not matched. After adding tests (a short-token control, a SEL-origin non-row line, a frozen-snapshot unit test) and tightening the screening rule, the affected mutations were re-run.
- Final state, 22 distinct mutations: **20 killed, 2 survivors**.
- **Survivors (both equivalent):**
  1. `N11 rounded values not checked`: the rounded-finite check in `cost()` is unreachable inside the constructor bounds, and a ledger cannot be built outside them.
  2. `N5 sensor numbers kept`: the number scanner never parses `#0x01` as a value, so stripping it changes nothing observable.
- The two defence-in-depth guards stay in the code. They have no reachable failing test.

## 12. Remaining limitations and unresolved findings

- Screening is pattern based, not DLP. The new fragmented-prefix rule covers `sk-`, `AIza` and `eyJ`. It requires a digit and 4-character chunks, so a lowercase-only fragmented key with no digit, or one split into pieces shorter than 4 characters, is not detected. Contrived prose such as `sk- replaced during swapping 2024` could be a false positive.
- Measurement grounding stays lexical. The SEL structure is recognized, not parsed by Evidence. A SEL-like row with a different field order is treated as ordinary text (its leading `<digits> |` is still stripped). A small unitless number that is not grounded is flagged with a warning, not an error, by the existing rule.
- Typed `occurrenceCount` still grounds a count claim by design.
- The ledger bounds (1000 USD per million tokens, 1000 USD budget) match the runner's own limits. A different supported range is an Owner decision.
- `RunRequest.signal` is deliberately not copied.
- All state stays in memory (restart-safe tracking is an AI-02 obligation). N4 and N6 remain advisory limitations, out of scope.
- **Additional observation, not fixed (outside the authorized scope):** the sanitiser collapses newlines in manifest text, which is why row markers are the only row boundaries Diagnostics can see. A parser that emitted a different row marker would need the grounding rule updated.

## 13. Final diff summary and git status

```
 modules/diagnostics/src/application/run-analysis.ts                    |  26 +++++-
 modules/diagnostics/src/domain/cost.ts                                 |  48 +++++---
 modules/diagnostics/src/domain/revisions.spec.ts                       |   2 +-
 modules/diagnostics/src/domain/revisions.ts                            |   7 +-
 modules/diagnostics/src/domain/screening.ts                            |  12 ++
 modules/diagnostics/src/domain/snapshot-validation.ts                  |  19 +++-
 modules/diagnostics/src/domain/validation.ts                           |  46 +++++--
 modules/diagnostics/src/infrastructure/openai/f4-remediation.spec.ts   |   2 +-
 modules/diagnostics/src/infrastructure/openai/responses-provider.ts    |   9 +-
 9 files changed, 140 insertions(+), 31 deletions(-)
```

Untracked: `modules/diagnostics/src/infrastructure/openai/f5-remediation.spec.ts`, `docs/reviews/AI-01R-F5-remediation-report.md`, and the pre-existing `.pnpm-store/`. HEAD is unchanged at `e8ac57c`. Nothing is staged or committed.

## 14. Independent Codex re-review checklist

- [ ] Re-run the reported `sk-` fragment, then try other short prefixes and other chunk sizes, with and without a digit.
- [ ] Try SEL rows with other field orders, hex ids that contain letters, rows without a date, and origins other than `SEL`.
- [ ] Mutate the snapshot during every injectable code path (clock, id generator, signal listeners, provider) and check the record, the manifest, the reservation and the UNKNOWN table.
- [ ] Try request-object mutation (intent, key, signal) during a run.
- [ ] Try `outputSchema` as a Proxy, a getter pair and a frozen object, and confirm the wire body.
- [ ] Call `CostLedger` directly at each bound, and with `NaN`, `Infinity`, floats and negatives.
- [ ] Confirm no F3 or F4 regression (N2, N9, N12) and re-run the exact root `pnpm test` on a quiet machine.
- [ ] Review the `validation/7` bump and the new `RangeError` behavior of `CostLedger`.

## Classification

| Finding   | Status                           |
| --------- | -------------------------------- |
| F5-01 N1  | FIXED_PENDING_INDEPENDENT_REVIEW |
| F5-02 N5  | FIXED_PENDING_INDEPENDENT_REVIEW |
| F5-03 N10 | FIXED_PENDING_INDEPENDENT_REVIEW |
| F5-04 N8  | FIXED_PENDING_INDEPENDENT_REVIEW |
| F5-05 N11 | FIXED_PENDING_INDEPENDENT_REVIEW |

AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. `LIVE_INFERENCE: NOT_RUN`.
