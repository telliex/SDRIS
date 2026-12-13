# AI-01R-F8 remediation report

## Scope and review basis

F8 started at `d9558895b257030a9fbed1bdba0664645938e354` on `feat/mvp-v1-1-ai-analysis`. Frozen main was `48d53e2454fff2e35798d2f16f57f4f757af5b65`. Tracked files were clean, and the pre-existing untracked `.pnpm-store/` was outside scope. The independent F7 findings were available in the review conversation and authorization. A standalone independent report and the preferred `docs/architecture/architecture-baseline.md` were absent from the checkout.

**AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## N5-A — Quantity roles

**FIXED in the targeted cases.** Each candidate is kept with its role, value, sign, unit, dimension, source item, and normalized excerpt span. Role matching keeps reading, threshold, reference, metadata, unknown, and typed count distinct. Claim scanning bounds the context to a local clause or cell. Written data labels and explicit observation wording preserve ordinary readings. A bare value or an unrelated reference does not establish a reading. Numeric equality alone cannot authorize a role change.

| Synthetic case                                                                | F7       | F8                           |
| ----------------------------------------------------------------------------- | -------- | ---------------------------- |
| Threshold 85 plus Reference 85, then “The temperature was 85 degrees C”       | VALID    | REJECTED                     |
| Reading 90 and threshold 85 in one sentence, correctly labeled                | REJECTED | VALID in either clause order |
| The same roles in separate pipe cells                                         | VALID    | VALID                        |
| A threshold stated as a threshold, or a reading stated as a reading           | VALID    | VALID                        |
| Observed negative voltage restated with the opposite sign or a different unit | REJECTED | REJECTED                     |

The regression also places the matching reference in a different cited item. The ordinary EDAC transfer spelling and labeled pipe-cell readings remain supported. The internal source span is in normalized excerpt coordinates. The original excerpt, citation, and serialized payload are preserved.

## N5-B — SEL alignment

**FIXED in the targeted cases.** Diagnostics recognizes the SEL identity prefix and checks the remaining field alignment before scanning event data. A missing clock value in its own empty slot can retain an aligned event. Extra separators, an invalid clock, or a missing sensor or event leave the row's quantities unavailable for grounding. The recognized ipmitool reading/threshold form carries its written shared unit for matching without rewriting the excerpt. Source row IDs, dates, clocks, and sensor labels never become measurement candidates in the recognized SEL structure.

| Synthetic case                                                         | F7    | F8       |
| ---------------------------------------------------------------------- | ----- | -------- |
| Extra empty field before sensor, then a claim about its hex ID         | VALID | REJECTED |
| Extra empty fields before clock, then a timestamp claimed as a reading | VALID | REJECTED |
| Aligned SEL reading or event data with an explicitly empty clock slot  | VALID | VALID    |
| Genuine numeric cell in a non-SEL pipe row                             | VALID | VALID    |

Evidence parser ownership and DTOs are unchanged. The conservative alignment check can withhold a legitimate value when the row is damaged or has extra columns. Unsupported formats can remain ambiguous. The quantity checks are lexical and do not establish semantic support or engineer approval.

## Contracts and boundaries

Validation Rules move from `/9` to `/10`. Analysis Record `/6`, Input Manifest `/5`, Prompt `/4`, and Output Schema `/2` retain their existing shapes and pinned prompt/schema digests. Consumers can see new grounding outcomes under Rules `/10`; the quantity model remains internal. No changes were made to Evidence, the dependency matrix, the public API, provider transport, screening, snapshot admission, pricing, migrations, or deployment behavior. P3 malformed in-process getters and proxies remain a deferred non-blocking limitation. N4 and N6 remain advisory-only and require separate semantic evaluation.

The four F7 mutation survivors remain **SURVIVED_WITH_OBSERVABLE_DIFFERENCE**, based on the independent F7 experiments. The minimum chunk count, last-chunk bound, and `eyJ` adjacency affect accepted bounded screening tradeoffs. The oversized-array element read changes side effects and the exception code. It concerns snapshot capture and was outside F8. None of these four F7 mutations were rerun as part of F8.

## Independent re-review cases

Repeat the two-value claims with reversed clauses, pipe cells, and an unlabeled or reference quantity in another cited item. Check a reading with an explicit negative sign, the opposite sign, and a different unit. Validate SEL rows with a correctly empty clock slot, with one or more shifted empty separators, and with a real numeric event. Confirm that the exact cited excerpt remains available and that an ordinary non-SEL numeric cell still grounds the expected observation.

## Verification

| Command or probe                                                    | Exit   | Result                                                                 |
| ------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | 0      | Passed with pinned pnpm 9.15.9. The lockfile stayed unchanged.         |
| `pnpm typecheck`                                                    | 0      | Passed.                                                                |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | 0      | Passed.                                                                |
| `pnpm lint`, `pnpm format:check`                                    | 0 each | Passed.                                                                |
| `pnpm check:architecture`, `pnpm check:structure`                   | 0 each | Passed.                                                                |
| Exact `pnpm test`                                                   | 0      | 1,486 passed in 114.40 s. Root 399, workspaces 1,087, Diagnostics 323. |
| F8 spec against archived F7 source                                  | 1      | Four expected failures and two passing controls.                       |
| F8 spec in the unmodified F8 mutation archive                       | 0      | All six passed.                                                        |

Each targeted mutation was applied separately to a temporary archive and produced a test assertion failure, exit 1.

| Mutation                                     | Classification | Test failure                                                                                    |
| -------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| Remove implicit observation-role enforcement | KILLED         | Threshold plus reference, and threshold plus an unlabeled quantity, could validate as readings. |
| Remove conjunction boundaries                | KILLED         | Correct two-value reading and threshold clauses lost their independent roles.                   |
| Remove SEL alignment checks                  | KILLED         | Shifted metadata validated as a measurement.                                                    |
