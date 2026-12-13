# AI-01R-F9 remediation report

## Scope

F9 started at `abb32463e6d2c411a014ad1585c6b45b9b7b50dc` on `feat/mvp-v1-1-ai-analysis`. Frozen main was `48d53e2454fff2e35798d2f16f57f4f757af5b65`. The tracked working tree and index were clean. The pre-existing untracked `.pnpm-store/` was outside scope. I used the independent F8 findings in the review conversation and the Owner's reproductions because a standalone independent report was absent from the checkout. The preferred `docs/architecture/architecture-baseline.md` was also absent.

**AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## Before and after

| Finding                 | Synthetic source and claim                                                                                                                 | F8       | F9       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------- | -------- |
| N5-A signed quantity    | `Measured voltage-24 V` or `Measured voltage−24 V`, claimed as +24 V                                                                       | VALID    | REJECTED |
| N5-A signed quantity    | Same source, claimed as −24 V                                                                                                              | REJECTED | VALID    |
| N5-B SEL alignment      | Leading empty field before the record ID or empty field before the date. Sensor label `PS1 voltage 48 V #0x2C` claimed as an observed 48 V | VALID    | REJECTED |
| P2 threshold assignment | `Threshold=82 degrees C`, claimed as the threshold                                                                                         | REJECTED | VALID    |
| P2 threshold assignment | Same assigned threshold and a separately labeled reference, claimed as an observed 82 degrees C                                            | REJECTED | REJECTED |

**FIXED in the targeted cases.** The number scanner keeps an attached sign when the preceding label names a supported quantity or role and a recognized unit follows. The scanner cannot restart at the digits of a rejected signed candidate. Regular signed and unsigned forms keep the existing convention that an explicit plus and an unsigned positive value compare as the same value. The source span retains the sign in normalized coordinates. Hyphenated hardware identifiers remain usable as identifiers, and their numeric suffixes cannot supply readings.

Diagnostics recognizes the SEL record ID and date as the first two populated fields. It checks the alignment of the fields after the date before scanning for quantities. Extra empty fields before the identity do not expose metadata. A clearly aligned suffix can still supply event measurements, while a shifted or ambiguous suffix is withheld. Original excerpt text, evidence IDs and citation provenance remain unchanged. Evidence owns the SEL grammar and its parser and DTOs were left unchanged.

The measurement scanner retains the label with its assigned value. Inequalities, equality comparisons, and conjunctions can separate quantity clauses. Correct threshold and reference attribution, signed reading assignment, and both clause orders in a combined reading and threshold claim passed the focused controls. The existing DIMM ECC, SEL temperature, NVMe SAT, and non-SEL pipe-reading controls passed in the Diagnostics suite.

## Contracts and limitations

Validation Rules move from `/10` to `/11`. Record `/6`, Manifest `/5`, Prompt `/4`, and Output Schema `/2` retain their existing shapes. The pinned prompt and schema digests remain unchanged. No public export, dependency boundary, parser ownership, migration, provider behavior, screening, snapshot admission, or pricing changed.

An attached number after a label outside the recognized quantity and role vocabulary may be withheld. The scanner remains lexical and does not infer range, tolerance, or undocumented unit semantics. SEL forms with damage that obscures the ID/date pattern or event boundary may remain unsupported. Recognizable ambiguous layouts can withhold legitimate quantities. N4 and N6 remain advisory-only limitations. The documented P3 limitation and restart-safe tracking remain outside F9.

## Independent re-review scope

Check attached ASCII and Unicode minus signs beside both quantity labels and hyphenated identifiers. Retest `Threshold=82` and signed `Reading=...` with explicit units, then compare with a combined reading/threshold expression. Probe leading empty identity columns with both an aligned event and an ambiguous clock/sensor suffix. Verify through the final record that the original excerpt and source references are preserved.

## Verification

| Command or experiment                                               |   Exit | Result                                                                 |
| ------------------------------------------------------------------- | -----: | ---------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    |      0 | Pinned pnpm 9.15.9. Lockfile unchanged.                                |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck`                  | 0 each | Passed.                                                                |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` |      0 | Passed.                                                                |
| `pnpm check:architecture`, `pnpm check:structure`                   | 0 each | Passed.                                                                |
| Exact `pnpm test`                                                   |      0 | 1,491 passed in 109.53 s. Root 399, workspaces 1,092, Diagnostics 328. |
| Pre-edit F9 regressions against F8                                  |      1 | Four expected failures and one passing control.                        |
| Final focused F9 regressions                                        |      0 | Five passed.                                                           |

Mutations were applied individually in a temporary archive. The unmodified control passed all five tests.

| Mutation                                      | Classification | Exit and outcome                                               |
| --------------------------------------------- | -------------- | -------------------------------------------------------------- |
| Restore the previous arithmetic sign boundary | KILLED         | Exit 1. Signed-reading and hyphenated-identifier tests failed. |
| Assume SEL ID and date are in columns 1 and 2 | KILLED         | Exit 1. Shifted-metadata and safe-event tests failed.          |
| Split all `=` operators into separate clauses | KILLED         | Exit 1. Assignment-role test failed.                           |

The four F7 survivors remain **SURVIVED_WITH_OBSERVABLE_DIFFERENCE** based on the independent F7 experiments. Minimum chunk count, last-chunk bounds, and `eyJ` adjacency concern accepted bounded screening tradeoffs. The oversize-array mutant changes element access and the typed issue. These mutations were outside F9 and were not rerun.
