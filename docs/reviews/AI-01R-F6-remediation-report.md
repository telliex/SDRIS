# AI-01R-F6 Remediation Report

Classifications use only the evidence below. Independent acceptance is reserved for the Engineering Owner.

## 1. Starting point and evidence limitation

- Initial HEAD: `94bf81e0cb483aed3111a0a04b23cc8d0ea77c3f` (branch `feat/mvp-v1-1-ai-analysis`), as expected. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65`, untouched.
- The first F6 message was truncated mid-section 4. The continuation (sections 4 to 11) supplied the rest and is the authority used here.
- **Missing review artifact:** the formal Codex F5 review is not in the repository. The finding descriptions in the two authorization messages were the checklist, and each defect was reproduced with synthetic data before any change (`f6-before.txt` in the session scratchpad).
- `LIVE_INFERENCE: NOT_RUN`. No real OpenAI call was made. **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED.**

## 2. Before and after

| Finding | Before (HEAD `94bf81e`)                                                                                                                                                                                                                    | After                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| N1      | `sk-ABCDEFGH IJKLMNOPQRST`, `sk-\nABCDEFGHIJKL MNOPQRSTUV`, `sk-ABCDEFGH\nIJKLMNOP\nQRSTUVWX`, `sk-AbCdEfG hIjKlMnOpQrS` and `AIzaSyABCDEFG HIJKLMNOP QRSTUV` all `COMPLETED` with 1 provider call. The contiguous form was blocked.       | All BLOCKED, 0 provider calls, no manifest, no fingerprint, no content in the record or the public projection.                       |
| N5-A    | An UNPARSED_SECTION SEL row `12 \| 2026-01-02 \| 10:00:00 \| Memory #0x01 \| … \| Deasserted` let `Measured memory value 2026.` be VALID.                                                                                                  | REJECTED (`FABRICATED_MEASUREMENT`).                                                                                                 |
| N5-B    | A non-SEL row `L8: 45 \| Memory read errors \| corrected` had its leading `45` stripped (claim rejected as fabricated). A legitimate SEL `Reading 90 > Threshold 85 degrees C` could not ground the 90 (`UNIT_NOT_SUPPORTED_BY_EVIDENCE`). | The leading cell is evidence again. `Reading 90 degrees C` is VALID, and the 85 as a reading is REJECTED (`QUANTITY_ROLE_MISMATCH`). |
| N11     | A getter returning 2 then 1000 was read twice. The stored price was 1000, and 1M input tokens cost 1000 USD instead of 2.                                                                                                                  | One read per property. 1M input tokens cost 2 USD.                                                                                   |
| P3      | A keyed run with a cyclic undeclared extension threw `RangeError: Maximum call stack size exceeded`.                                                                                                                                       | COMPLETED, keyed and unkeyed.                                                                                                        |

## 3. Root cause and correction

### N1: fragmented all-letter tokens

- **Root cause:** the F5 fragment rule demanded a digit inside the first 60 characters. Contiguous tokens (`sk-[A-Za-z0-9_-]{10,}`) have no such requirement, so contiguous and fragmented detection used different alphabets.
- **Correction (`screening.ts`):** the fragment rule now uses the same alphabet as the contiguous rule and needs no digit.
  - Prefix-aware: `\b(?:sk-|AIza)`, so `disk-`, `task-` and `risk-` never start a match.
  - A first chunk directly after the prefix must hold an upper-case letter, a digit, `_` or `-`, or be a lowercase run of 8 or more letters.
  - After whitespace the first chunk must contain one of those characters, or be a lowercase run of 12 or more letters. So `sk-\nstyle prefix` is prose.
  - Continuation chunks are 4 or more token characters, at most 4 more.
  - A new optional `accept` predicate on a rule checks the matched span itself: at least 16 token characters after the prefix. Following prose no longer counts toward the 16.
- **A defect in my own F5 rule, found and fixed:** the F5 lookahead counted any following words, so `label sk-ABCD is short and stable` would have been blocked. That text is now a positive control, and it fails on the old code.
- Normalization, bounded decoding and `UNRESOLVED_ENCODING` fail-closed are unchanged. The same screening function guards the request, the output and the public manifest.

### N5: SEL structure and legitimate numeric evidence

- **Evidence parser read, not changed:** `sel.ts` defines a row as `id | date | time | sensor | event | direction`, with a hex id of 1 to 8 digits and the date and time shapes mirrored in `validation.ts`. The sensor number is part of the sensor field. `excerptOf` quotes each line as `L<n>: …`.
- **Root cause:**
  - Failure A: recognition depended on `attributes.origin === 'SEL'`, and an UNPARSED_SECTION has no origin.
  - Failure B: F5 removed `#0x…` from the whole row (the event as well) and stripped any leading `<digits> |` from every origin.
- **Correction (`validation.ts`):**
  - Only the Evidence marker `L<n>:` is removed as an ordinal.
  - A row is a SEL row when its structure matches (at least 5 fields, hex id, date shape, time shape, sensor and event present), in any item and whatever the origin. Its id, date, time and the `#0x…` in the sensor field only are dropped. The event and direction are kept whole.
  - For the ipmitool form `Reading X > Threshold Y unit`, the unit is repeated after the reading in the scanning view only. Both numbers keep their distinct reading and threshold roles.
  - Every other row, including a non-SEL pipe-delimited line, is kept as written.
- The original evidence text, `lines` and the manifest are unchanged. Only the grounding view differs.

### N11: pricing read twice

- **Root cause:** the public `CostLedger` constructor validated `pricing.inputUsdPerMTok` and then read it again to store it.
- **Correction (`cost.ts`):** each of `inputUsdPerMTok`, `outputUsdPerMTok` and `label` is read once into a local. Validation and storage use those primitives, and a new frozen object is built from them. A non-object pricing is refused. A label must be a non-empty string of at most 64 characters and must pass sensitive-content screening (it is published in records). All earlier finite, range and rounded-value checks remain.

### P3: cyclic undeclared extension

- **Root cause:** `structuredClone` copied the cyclic extension, validation ignored unknown keys, and `canonicalJson` of the whole snapshot recursed forever for keyed runs.
- **Correction (`snapshot-validation.ts`):** a validated snapshot is now projected into the declared EvidenceSnapshot contract, field by field, at every level (snapshot, log, finding, test result, unparsed section) before it is frozen and returned. Undeclared members, cyclic or not, are dropped. Only the projection is hashed, screened, put in a manifest or serialised. The projection was chosen over rejection because it preserves the declared snapshot identity (two snapshots with the same declared content have the same identity) and rejects nothing legitimate.

## 4. Tests and RED/GREEN evidence

- New file `f6-remediation.spec.ts`: 19 tests.
- **RED:** the final spec was run in a detached worktree at `94bf81e` with unmodified source: **11 failed, 8 passed.** Failing tests per finding: N1 tests 1, 2, 3; N5 tests 4, 6, 8; N11 tests 12, 13; P3 tests 16, 17, 19. The 8 that pass on the old code are positive controls and guards (for example the cumulative-cost tests and the multi-row ordinal guard).
- **GREEN:** the diagnostics suite is 295 of 295 (276 existing + 19 new).
- The RED run proves the tests fail for the reported behavior. It does not prove the tests are exhaustive.

### Existing test changed (deliberate, not a weakening)

`f5-remediation.spec.ts` had one test, `a leading numeric row id is not a measurement for any log origin, not only SEL`. It encoded the F5 behavior of stripping a leading `<digits> |` from every origin, which the Owner has ruled overbroad (Failure B). It is replaced by `N5 (superseded by the F6 decision) …`, which asserts the opposite for non-SEL lines (the cell is not rejected as fabricated) and keeps the original intent for SEL-shaped rows (the id, date and time still cannot ground a value, whatever the origin). No other test was changed, removed, skipped or given a longer timeout.

## 5. Verification

| Command                                                                                                          | Exit    | Result                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                                                 | 0       | PASS                                                                                                                                              |
| `pnpm format:check`                                                                                              | 0       | PASS                                                                                                                                              |
| `pnpm lint`                                                                                                      | 0       | PASS                                                                                                                                              |
| `pnpm typecheck`                                                                                                 | 0       | PASS                                                                                                                                              |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json`                                              | 0       | PASS                                                                                                                                              |
| `pnpm check:architecture`                                                                                        | 0       | PASS, 226 files                                                                                                                                   |
| `pnpm check:structure`                                                                                           | 0       | PASS                                                                                                                                              |
| `git diff --check`                                                                                               | 0       | clean                                                                                                                                             |
| Diagnostics suite `pnpm exec tsx --conditions=sdris-source --test "src/**/*.spec.ts"` (in `modules/diagnostics`) | 0       | 295 of 295                                                                                                                                        |
| **`pnpm test`** (exact root command)                                                                             | **0**   | **399 root tests pass, then 60 shared-kernel, 32 database, 295 diagnostics, 235 investigation, 69 evidence, 368 api: 1,458 in total, 0 failures** |
| `pnpm db:test`, API smoke test, live inference                                                                   | not run | not authorized                                                                                                                                    |

The root gate started `2026-12-12T20:00:43Z` and ended `20:02:33Z`: 110 s elapsed (root node-test duration 78 s), on a 10-CPU machine with a load average of 7.3 at the start and 5.8 at the end. The previous independent review's 1,439 tests is historical context only.

## 6. Mutation evidence

One edit at a time, the whole diagnostics suite, then restore. 22 distinct mutations across N1, N5, N11 and P3.

- **19 killed.** Three of them were first reported as survivors or an unmatched anchor and were killed only after I added tests: the SEL id shape check, the SEL date shape check (it needs a row with a valid time but no date) and the minimum chunk size.
- **3 equivalent survivors, documented, not killed:**
  1. `N5 sensor number kept`: the number scanner never parses `#0x01` as a value, so keeping or stripping it changes nothing observable.
  2. `N5 event data also stripped of #0x`: same reason (the F5 over-stripping of the event field has no effect that a claim can observe, though the event is now kept whole by design).
  3. `P3 projection shares a nested array`: the projected snapshot is deeply frozen, so sharing the array with the structured clone is harmless.
- I do not claim these mutations or tests prove security or semantic correctness.

## 7. Contract and revision impact

| Contract         | Before                  | Now                         | Reason                                                                                                                                                                                       |
| ---------------- | ----------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Validation rules | `sdris-ai-validation/7` | **`sdris-ai-validation/8`** | Grounding changes in both directions: SEL rows are recognized by structure (stricter, including unparsed sections), and numeric cells of non-SEL lines are evidence again (more permissive). |
| Analysis record  | `/6`                    | unchanged                   | No field changed.                                                                                                                                                                            |
| Input manifest   | `/5`                    | unchanged                   | The manifest content of a conforming snapshot is unchanged.                                                                                                                                  |
| Prompt           | `/4`                    | unchanged (digest pinned)   |                                                                                                                                                                                              |
| Output schema    | `/2`                    | unchanged (digest pinned)   |                                                                                                                                                                                              |

Behavior changes a future consumer should know about (no published shape changed):

- `validateEvidenceSnapshot` now returns a projection that contains only declared fields. An undeclared member the caller supplied is dropped and never raises an error.
- `CostLedger` now rejects a missing pricing object, and a label that is empty, longer than 64 characters, not a string or credential-shaped, with a `RangeError`.
- `RULES` in the screening module have an optional `accept` predicate. It is internal and not exported.

## 8. Remaining limitations

- **Screening is pattern based and is not DLP.**
  - The fragment rule covers `sk-` and `AIza` (and `eyJ` from F5). A fragment shorter than 4 characters, a lowercase-only run shorter than 8 or 12 characters, or a token split into more than 5 chunks is not detected.
  - Contrived prose such as `sk-hynix-A model number replaced` (an upper-case first chunk, four chunks of 4 or more characters, at least 16 characters) can still be blocked, which fails closed.
- **Measurement grounding is lexical.** SEL structure is mirrored from the parser's documented row shape, not shared with it. If Evidence changes the row grammar, this mirror must follow. A pipe-delimited line that is not SEL-shaped is kept entirely, so a metadata-like leading cell in such a line is not distinguished from a reading, except that role words (for example `total`, `threshold`) still apply through the existing role check.
- The reading/threshold unit repetition handles the ipmitool form `Reading X op Threshold Y unit` only. Other phrasings keep their unit where written, and a claim that needs the repeated unit is rejected rather than guessed.
- N4 and N6 remain advisory semantic limitations. All state is in memory, and restart-safe tracking remains an AI-02 obligation.
- The ledger label is screened by pattern, with the same limits as all screening.

## 9. New or changed trust boundaries

- The owned snapshot is now a declared-field projection. This is a narrower boundary than "any object that validates", and it is what is hashed, screened, put in a manifest and cached.
- The public `CostLedger` does not trust the caller's pricing object beyond one read.
- A SEL row is recognized by the Diagnostics-side mirror of the Evidence row shape. No Evidence internals are imported, and Evidence is unchanged.
- No new public export. N7 simulated-only provenance, `liveInference: false`, `store: false`, no raw artifact hash in public projections, UNKNOWN semantics, one active analysis per batch and bounded in-memory capacity are unchanged, and their F3 to F5 tests pass.

## 10. Classification

| Finding                              | Status                                       |
| ------------------------------------ | -------------------------------------------- |
| N1                                   | FIXED                                        |
| N5                                   | FIXED                                        |
| N11                                  | FIXED                                        |
| P3                                   | FIXED                                        |
| N2, N8, N9, N10, N12, N7 (preserved) | FIXED (regression tests for each still pass) |

"FIXED" here means the reproduced defect is gone and the listed tests pass. It is not a claim of full security or semantic correctness, and acceptance remains with the Engineering Owner.

## 11. Recommendation for the independent Codex F6 review

- Re-run all four reproductions, and try other all-letter token shapes: chunk sizes near 4, lowercase-only runs near 8 and 12, and prefixes in other families.
- Try SEL rows with unusual field counts, hex ids with letters, and the same row in findings, test results and unparsed sections.
- Try event text with other threshold phrasings.
- Try a pricing proxy with traps, and `CostLedger` with each bound.
- Try undeclared extensions at every level, including getters and prototype-polluting keys, and confirm the canonical identity is unchanged.
- Re-run the exact root `pnpm test` on a quiet machine.
