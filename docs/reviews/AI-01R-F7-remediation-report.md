# AI-01R-F7 Remediation Report

- Branch: `feat/mvp-v1-1-ai-analysis`; starting HEAD `bac9ead674499e48ba604abf5cdd55b9b8ab9dfa`; frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged).
- Scope: Diagnostics source, tests and this report only. No Evidence parser, API, Web, database, migration or dependency change. No push, PR, merge, amend or rebase.
- Limitation recorded: the formal Codex F6 review is not in the repository; the work follows the descriptions in the F7 authorization.
- AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.

## 1. Findings and results

| Finding                     | Before (reproduced on `bac9ead`)                                                                                                                                                | After                                                                                                                                                                                                | Status                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| N1 fragmented credentials   | `sk-`/`AIza` tokens in even lowercase 4-character or mixed-case 3-character chunks reached the provider                                                                         | Blocked at any even chunk size 1 to 8 (sizes may differ by one, last chunk shorter), 16 or more token characters; `eyJ` fragments also blocked; 0 provider calls, no manifest, no content in records | FIXED (heuristic, see limits) |
| N5-A reading vs threshold   | `85 degrees C was measured` and `The temperature was 85 degrees C` accepted when 85 was only a threshold                                                                        | A value the evidence gives only as THRESHOLD cannot ground an observation or a MEASURED-role claim; roles are read before and after the number                                                       | FIXED                         |
| N5-B malformed SEL metadata | A SEL row with an empty or malformed clock let the year and `#0x..` sensor number ground measurements; digits of a sensor label (`Fan 25`) grounded values in a well-formed row | A row with a hex id and a SEL date in at least four fields is SEL-like; its first four fields (id, date, clock, sensor) are never measurement sources; only event and direction are kept             | FIXED                         |
| Sparse arrays               | Holes in `logs`, `findings`, `limitations`, `testResults`, `unparsed` passed validation and failed later                                                                        | Every declared index is checked: `SPARSE_ARRAY_HOLE` at the exact path, one issue per path, thrown as `SnapshotValidationError` before fingerprinting or dispatch                                    | FIXED                         |
| P3 undeclared extensions    | A getter on an undeclared member ran during `structuredClone`; a very deep extension caused rejection                                                                           | Only declared members are read (each once) before cloning; extensions are never enumerated, invoked or traversed                                                                                     | FIXED                         |

## 2. Method

- RED: 17 new tests first, run against the unmodified source: 8 failed (N1 x3, N5-A x1, N5-B x2, sparse x1, P3 x1). Output kept outside the repository.
- GREEN: Diagnostics suite 317 of 317 (295 earlier + 22 F7), after one correction below.
- Correction found by my own survivor test: a role word in the previous table cell (`ECC limit | Asserted after 17 retries`) gave `17` the THRESHOLD role. The role window now stops at a `|` cell boundary before and after the number.

## 3. Design notes

- N1: a bounded procedural scan (`fragmentedTokens`, at most 40 chunks of an 800-character window) after a case-sensitive, boundary-anchored `sk-`, `AIza` or `eyJ`. A hit needs 4 or more chunks (3 for a whitespace-led `eyJ`), at least 16 token characters (8 for `eyJ`), body chunks of one size (or within one when 5 or more chunks) and a last chunk no longer than the body. Existing rules and the whitespace-removed rules for `gh*_`, `github_pat_`, `xox*` and `AKIA` are unchanged.
- N5-A: `ROLE_AFTER` words (threshold, limit, max, min, expected, target, setpoint, nominal; measured, observed, reading, actual) are read within the same sentence and table cell. The three words before the next number belong to that number (`Reading 90 > Threshold 85`: `Threshold` is not a role of 90). The check applies to observation fields and MEASURED-role tokens only; hypotheses and recommendations may name a threshold.
- N5-B: no second SEL parser. The recognizer mirrors only the id and date shapes of the Evidence parser (read-only reference) and treats the first four fields positionally. A row whose clock is missing or malformed drops the same four fields, so it grounds less, never more.
- Sparse arrays and P3: `projectSnapshot` picks declared members before `structuredClone`; arrays keep holes so validation sees them; an array over its limit keeps only its length (no per-element read).

## 4. Mutation evidence

34 mutations (33 in the main run, 1 added for the cell-boundary fix) over screening, measurements, validation and snapshot validation. Killed on the final tree: all but the following, which are equivalent or cost-only:

- minimum chunk count 4 to 2 for `sk-`/`AIza`: the older first-chunk rules already block the same inputs.
- last-chunk bound removed: same reason.
- `eyJ` adjacency not required: the older `eyJ\s+` rule blocks the same inputs.
- oversize-array element read: affects iteration cost only (`TOO_MANY_ITEMS` is reported first).

Survivors that were real gaps (minimum total length, hypothesis scope, four-field SEL row, direction field, one issue per path, cell boundary) were killed by added tests and re-verified; two of the first kills were discarded because the test itself was wrong, and were redone after the fix.

## 5. Contract revisions

- Validation rules `sdris-ai-validation/8` to `/9`. Record `/6`, manifest `/5`, prompt `/4` and output schema `/2` are unchanged. New issue code `SPARSE_ARRAY_HOLE` (snapshot validation only, not a record field).
- Compatibility: snapshots with holes now fail validation; undeclared members are dropped silently (as in F6); identical declared data keeps the same fingerprint.

## 6. Remaining limitations and false-positive risks

- Screening is pattern based, not DLP. Not detected: fragments mixed in uneven sizes on purpose (`sk-ab cdefg hi jklm`), non-whitespace separators (`sk-abcd,efgh,ijkl,mnop`), runs under 16 token characters, chunks over 8 characters that are uneven, and secrets with no known prefix.
- False positives: an `sk-`/`AIza`/`eyJ` run of even chunks of 16 or more characters is blocked even if it is prose (rare). Inventory text checked as passing: `sk-hynix DDR4 DDR5 ECC`, `sk-hynix HFS512GD9TNI 512GB NVMe`, `disk-tray bay slot 4`.
- Threshold-only rule: an observation that states a threshold value without saying so (for example `temperature exceeded 85 degrees C`) is rejected when 85 is only a threshold in the evidence. This is conservative by design.
- A SEL-like row with a damaged clock loses its sensor/event ambiguity: its event text is dropped, so legitimate numbers in it do not ground. Unsupported SEL variants: rows with fewer than four fields, a date outside the Evidence parser's shapes, or a non-hex id are treated as non-SEL and keep every cell.
- N4 and N6 remain advisory-only semantic limitations. Grounding stays lexical. State is in memory; restart-safe tracking is an AI-02 obligation.

## 7. Trust boundaries and exports

No new public export and no new trust boundary. `validateEvidenceSnapshot` now reads only declared members of caller input (a narrowing). All earlier fixes (N2, N7 to N12) are exercised by the unchanged earlier suites.

## 8. Re-review checklist for Codex F7

1. Re-run the five reproductions (fragment sizes 2 to 5, threshold claims, damaged-clock SEL rows, sensor-label digits, holes at every array).
2. Try uneven and non-whitespace fragmentation and decide whether they are in scope for AI-01.
3. Try other SEL variants (extra pipes, shifted columns) against the positional rule.
4. Try getters, proxies and deep objects at every level of the snapshot.
5. Re-run the exact root `pnpm test` on a quiet machine.

## 9. Verification (final tree)

| Command                                                             | Exit | Result                                                                                                                         |
| ------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                                    | 0    | PASS                                                                                                                           |
| `pnpm format:check`                                                 | 0    | PASS                                                                                                                           |
| `pnpm lint`                                                         | 0    | PASS                                                                                                                           |
| `pnpm typecheck`                                                    | 0    | PASS                                                                                                                           |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | 0    | PASS                                                                                                                           |
| `pnpm check:architecture`                                           | 0    | PASS (17 packages, 227 files)                                                                                                  |
| `pnpm check:structure`                                              | 0    | PASS                                                                                                                           |
| `git diff --check`                                                  | 0    | clean                                                                                                                          |
| `pnpm test` (root)                                                  | 0    | PASS, 1,480 tests, 0 failed: 399 root, 60 shared-kernel, 32 database, 317 diagnostics, 235 investigation, 69 evidence, 368 api |
| `pnpm db:test`, API smoke test, live inference                      | n/a  | NOT_RUN (not authorized)                                                                                                       |

An earlier attempt to run the first seven gates in a loop failed with exit 127 (shell word splitting); it was discarded and the commands were re-run individually, as listed. The first root run (399/60/32/295+22/235/69/368 before two test-file type fixes) was repeated on the final tree.
