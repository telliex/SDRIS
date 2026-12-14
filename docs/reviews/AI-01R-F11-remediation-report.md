# AI-01R-F11 remediation report

## Scope and preflight

F11 started at `cabcf21a1e216f6ecf1c39f408791e3275c5d490` on `feat/mvp-v1-1-ai-analysis`. Frozen main matched `48d53e2454fff2e35798d2f16f57f4f757af5b65`. The tracked working tree and index were clean. The existing untracked `.pnpm-store/` was outside scope. The prior independent F10 findings were available in the review conversation. A standalone independent report and the preferred `docs/architecture/architecture-baseline.md` were absent from the checkout.

**AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## Before and after

| Synthetic case                                                                             | F10                                          | F11                                                                                                   |
| ------------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Bracketed spaced minus in `Measured voltage [- 24 V]`, claimed as positive                 | VALID                                        | REJECTED with `FABRICATED_MEASUREMENT`                                                                |
| Same source claimed as negative, including Unicode minus and parentheses                   | Bracketed source rejected the negative claim | VALID with the original sign                                                                          |
| `Inventory found part VOLTAGE 24V` claimed as observed voltage                             | VALID                                        | REJECTED with `FABRICATED_MEASUREMENT`. The scanner still extracts 24 and marks it source-ineligible. |
| Shifted damaged clock `07:XXX` or `07:XX:00Z`, then a claim about the sensor voltage or ID | VALID                                        | REJECTED with `FABRICATED_MEASUREMENT`                                                                |
| `Hardware monitor measured voltage - 24 V` claimed as a negative voltage                   | REJECTED                                     | VALID                                                                                                 |
| Span for `Measured voltage - 24 V`                                                         | Selected ` 24 V`                             | Selects `- 24 V` exactly                                                                              |

## Implementation and boundaries

The pre-edit pipeline recognized SEL field positions, scanned quantity candidates, and assigned evidence roles. F11 retained those boundaries and made three targeted changes:

- Candidate extraction keeps a potential spaced unary sign with its digits unless the preceding syntax establishes a range or difference. The scanner withholds a signed candidate whose context is ambiguous. Original offsets survive relocation and Unicode normalization. Exact substring controls include brackets, assignments, and an expanded Unicode prefix.
- Source eligibility is evaluated for every candidate before evidence-role promotion. The last explicit inventory or measurement cue in the local clause prefix governs eligibility. Affirmative measurement wording can follow inventory wording. A nearby hardware word alone cannot suppress the later reading. Explicit threshold and reference roles remain distinct from readings.
- A recognizable SEL row with an hour-like prefix in the nominal sensor field is withheld from measurement grounding even when the clock suffix is damaged or wider than two characters. An aligned row with a valid or intentionally empty clock still supplies event quantities. The original excerpt and citations remain available.

Positive controls include signed assignments, unsigned range endpoints, separate cited readings, aligned SEL reading and threshold pairs, non-SEL pipe readings, DIMM ECC, SEL temperature, and NVMe SAT. Earlier assertions were retained.

Validation Rules move from `/12` to `/13`. Record `/6`, Manifest `/5`, Prompt `/4`, and Output Schema `/2` retain their existing shapes. Prompt and schema digests stay pinned. Quantity representation remains internal to Diagnostics. Evidence ownership, parser, DTOs, public exports, dependency boundaries, provider, screening, pricing, snapshots, admission, and persistence are unchanged.

## Limitations and independent re-review

Grounding remains lexical. The local cue set covers the tested inventory and measurement forms. Unrecognized syntax or an ambiguous sign can conservatively withhold a legitimate quantity. The SEL guard can also withhold aligned-looking event data when a clock-like sensor field makes the row ambiguous. F11 does not establish unrestricted natural-language support, full SEL parsing, or semantic correctness. N4 and N6 still require independent semantic evaluation. The documented malformed in-process getter/proxy limitation and restart-safe execution remain outside F11.

Recheck bracketed and assignment signs with exact source substrings, including a Unicode prefix that changes length during normalization. Probe unsigned inventory labels beside a real measurement, including separate cited items and a genuine reading after an inventory cue. Try wider damaged clock forms, leading empty identity fields, and valid empty-clock and non-SEL controls. Verify that withholding quantities leaves the original excerpt and citations intact.

## Verification

| Command or probe                                                    | Exit   | Result                                                                 |
| ------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | 0      | Pinned pnpm 9.15.9. Lockfile unchanged.                                |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck`                  | 0 each | Passed.                                                                |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | 0      | Passed.                                                                |
| `pnpm check:architecture`, `pnpm check:structure`                   | 0 each | Passed.                                                                |
| Exact `pnpm test`                                                   | 0      | 1,505 passed in 113.25 s. Root 399, workspaces 1,106, Diagnostics 342. |
| Pre-edit F11 regressions against F10                                | 1      | Five expected failures.                                                |
| Focused F11 regressions                                             | 0      | Five passed.                                                           |
| Separate database integration and smoke gates                       | —      | Not run.                                                               |

Each mutation ran separately in a temporary archive. The unmodified control passed five of five, exit 0.

| Mutation                                          | Classification | Result                                                    |
| ------------------------------------------------- | -------------- | --------------------------------------------------------- |
| Skip relocation for bracketed spaced signs        | KILLED         | Exit 1. Signed-reading and source-span assertions failed. |
| Use the relocated sign offset as the source start | KILLED         | Exit 1. The source-span assertion failed.                 |
| Skip source eligibility at evidence admission     | KILLED         | Exit 1. Inventory and mixed-source assertions failed.     |
| Restore the narrow clock recognizer               | KILLED         | Exit 1. Damaged-clock assertion failed.                   |
| Ignore a later affirmative measurement cue        | KILLED         | Exit 1. Genuine-measurement control failed.               |

The historical F10 spaced-sign guard survivor was independently shown to have observable differences in the F10 review. It was outside this mutation run and was not reclassified.
