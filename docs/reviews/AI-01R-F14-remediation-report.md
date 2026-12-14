# AI-01R-F14 numeric meaning and SEL provenance remediation report

- Branch `feat/mvp-v1-1-ai-analysis`; starting HEAD `45fcff73843af89037dc9720ca41e6aba332b8a1`; frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged, merge base equal to main).
- Scope: `modules/diagnostics` internals only (measurements, validation, source structure, revision metadata, tests, this report). No Evidence parser or DTO, snapshot contract, database, API, Web, provider, screening, cost, dependency or dependency-matrix change. No push, PR, merge, amend or rebase.
- Evidence gaps: the independent Codex F13 report and the architecture reassessment are not in the repository (the reassessment was a chat deliverable). The work follows the F14 authorization and its exact reproductions, re-run on `45fcff7` before any edit (`f14-red-baseline.txt`, scratchpad).
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## 1. Work packages

| WP   | Status | Result                                                                                                                                                                                                                                                                                                                                          |
| ---- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-A | FIXED  | One owner per digit; unsupported sign characters (Unicode `Pd`, plus-minus) and scientific notation are one UNSUPPORTED candidate; a quantity word, or an identifier-shaped word, glued to a number with an adjacent unit is UNSUPPORTED; row continuation covers a trailing sign followed by brackets (and unsupported dashes).                |
| WP-B | FIXED  | New issue code `UNSUPPORTED_NUMERIC_SYNTAX` (ERROR). UNSUPPORTED and AMBIGUOUS never match an evidence entry. An asserted count and any number in an observation need evidence whatever the size; warnings remain only for small numbers in hypotheses, limitations and recommendations.                                                        |
| WP-C | FIXED  | Declaration frame replaces the verb list: up to five plain words (no digit, punctuation or measurement cue) then a declaration noun. Bare nouns (`model`, `part`, `label` ...) declare only at a clause end. Also fixes an F13 over-block: `Measured voltage 12 V, model PSU.` and `, part of the rail.` were REJECTED on `45fcff7`, now VALID. |
| WP-D | FIXED  | S-1A: every empty-clock SEL row is quarantined. Direction is metadata (never a quantity source) and must be empty or `Asserted`/`Deasserted` for a row to be strict. Malformed ids (`?A`, `ZZ`), non-colon clocks (`XX-16-00`, `07h16`) and shifted fields are SEL_SUSPECT.                                                                     |
| WP-E | FIXED  | 31 new tests (`f14-grounding.spec.ts` 23, `f14-structure.spec.ts` 8), Validation Rules `/16`.                                                                                                                                                                                                                                                   |
| WP-F | FIXED  | Binary-searched clause windows, no per-token array copies, hoisted regex. Dense delimiter text is about 2.4x faster; still superlinear (see section 11).                                                                                                                                                                                        |

## 2. RED to GREEN (same cases, `45fcff7` then this tree)

| Blocker                                       | Before (F13 HEAD)                          | After                                     |
| --------------------------------------------- | ------------------------------------------ | ----------------------------------------- |
| `Measured voltage –24 V` vs `24 V` source     | VALID                                      | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`     |
| `24e3 V` vs `24 V` source                     | VALID                                      | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`     |
| `-(\nL2: 24 V)` source, `24`/`+24` claim      | VALID                                      | REJECTED `FABRICATED_MEASUREMENT`         |
| `Measured temp24C` (supported by `24 °C`)     | `UNCLASSIFIED`, matched, VALID             | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`     |
| `Measured railX24 V`, `railX99 V`             | VALID                                      | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`     |
| `The device logged 2 errors.` (also 7, 12)    | 2 and 7: VALID_WITH_WARNINGS; 12: REJECTED | REJECTED `FABRICATED_MEASUREMENT` for all |
| `Voltage 24 V is listed as the model number.` | `+24 V` claim VALID                        | REJECTED `FABRICATED_MEASUREMENT`         |
| Numeric Direction (`Reading 48 V`)            | VALID                                      | REJECTED `FABRICATED_MEASUREMENT`         |
| Empty clock with `XX-16-00` shifted           | VALID                                      | REJECTED (quarantined)                    |
| Malformed id `?A`, `ZZ`                       | VALID (PLAIN)                              | REJECTED (SEL_SUSPECT)                    |

Not reproduced as stated on `45fcff7`: a five-field row with `XX-16-00` in the clock position was already REJECTED. `temp24C` was VALID only when the evidence also contained `24 °C`.

## 3. Numeric ownership and unsupported syntax

- Supported signs unchanged: `+`, `-`, U+2212, U+2010, U+2011. Any other character of Unicode category `Pd`, and `±`/`∓`, directly before a number (also across brackets or a line break, or spaced after a quantity word with a unit, or doubled after another sign) makes the whole expression UNSUPPORTED. After a number the same character is a range operator (`24–48 V` keeps two endpoints). As prose punctuation with no quantity word and unit (`Result — 5 retries`) it is not a sign.
- Scientific notation (`24e3`, `2.4E1`, `24E+3`, with or without an attached unit) is consumed whole before tokenising.
- Word-level owners (identifier or unsupported word) own all digits of their word; shorter tokens inside are discarded; overlapping owners merge and any unsupported part makes the word unsupported. A unit counts only when it ends its word, so `P12V_STBY` is still a rail name.
- Disjointness is asserted by a generated test (600 composed texts, fixed seed): spans never overlap and every ASCII digit has exactly one owner. It failed on `45fcff7` (`0000:3b:00.0 | voltage 24e3 V`, overlapping QUANTITY and ALPHANUMERIC_IDENTIFIER).
- `UNCLASSIFIED` is removed from the disposition set (now UNSUPPORTED); an UNSUPPORTED candidate is not a `Measurement` and has UNDETERMINED eligibility.

## 4. Claim acceptance

| Disposition / case                                                 | Outcome                                             |
| ------------------------------------------------------------------ | --------------------------------------------------- |
| SUPPORTED, grounded (value, sign, unit, dimension, role, eligible) | VALID                                               |
| SUPPORTED, ungrounded: unit, decimal, 3+ digits, or >= 10          | REJECTED                                            |
| SUPPORTED, ungrounded, any number in an observation field          | REJECTED (was a warning for small unitless numbers) |
| COUNT role, ungrounded, any field except a recommendation          | REJECTED                                            |
| Small unitless number in hypothesis, limitation or recommendation  | VALID_WITH_WARNINGS (`UNVERIFIED_NUMBER`)           |
| AMBIGUOUS                                                          | REJECTED `AMBIGUOUS_SIGNED_QUANTITY`                |
| UNSUPPORTED                                                        | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`               |

The field role comes from `fieldsOf` (`observation`, `hypothesis`, `recommendation`, `other`). Counts are grounded by an eligible COUNT, UNKNOWN-role or `occurrenceCount` entry in the cited items; two kinds of error that share a count remain interchangeable (N4/N6, advisory-only limitation).

## 5. Identifier eligibility

Frame after the quantity: up to five filler words with no digit, punctuation or measurement cue, then a strong noun (compound `part number`, `model id` ..., `FRU`, `SKU`, `P/N`, `pn`) or a bare noun that closes its clause. Comma and bracket apposition use the same nouns and keep the value guard (`24 V, model number X-24` stays eligible). Preserved by tests: `12 V, model PSU.`, `12 V, part of the rail.`, `12 V on model PSU-A.`, `hardware voltage -24 V`, `component voltage 12 V`, `... was read near the part number label`, and a genuine reading in a separate cited item. A labelled-cell promotion cannot override INELIGIBLE (test and mutation E5).

## 6. SEL

- Strict: id first (hex), date second, five or six fields, ASCII bars, line <= 1000, non-empty clock matching `hh:mm:ss` or `Pre-Init`, a non-clock-like sensor, non-empty event, direction empty or `Asserted`/`Deasserted`. Only the event field supplies quantities.
- Suspect: SEL date plus an id-shaped first field when the id is hex, or (non-hex id) at least five fields and a clock-shaped or empty field after the date. A quarantined row is only a METADATA region and is never scanned again.
- Plain pipe tables are unchanged (`| -24 V | Voltage |`, `Voltage: 12 V | ...`, `Name | 2026-12-13 | Voltage: 24 V`).

## 7. Historical assertions changed (approved contract migrations)

| Test                                                                                   | Before                                    | After                                           | Reason                |
| -------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------- | --------------------- |
| f10 N5-B aligned rows: `good('')` event reading                                        | VALID                                     | REJECTED                                        | S-1A empty clock      |
| f10 N5-B: empty-clock `cmp` threshold/reading claim                                    | VALID                                     | REJECTED                                        | S-1A                  |
| f11 wider damaged clocks: `''` clock row                                               | VALID                                     | REJECTED                                        | S-1A                  |
| f12 SEL aligned rows: `good('')`; `cmp`                                                | VALID                                     | REJECTED                                        | S-1A                  |
| f12 sensor-label-with-colon row (empty clock)                                          | VALID                                     | row now has a real clock, still VALID           | S-1A fixture change   |
| f13 grounding SEL: `noClock` event reading                                             | VALID                                     | REJECTED                                        | S-1A                  |
| f13 structure: `SEL('')` strict list; `zz \| date \| clock \| PS1 \| event` PLAIN list | STRICT / PLAIN                            | removed (now SUSPECT, covered by f14-structure) | S-1A, malformed id    |
| f13 structure: strict rows expose "event and direction" (1 to 2 regions)               | 1-2                                       | exactly 1                                       | Direction is metadata |
| f13 structure: UNCLASSIFIED measurements (`temp24C`, `voltage5 V`, `.5 V`)             | UNDETERMINED measurement                  | UNSUPPORTED candidate, no measurement           | disposition rename    |
| f7 N5-B: `noClock` event; direction `Asserted after 17 retries`                        | VALID                                     | REJECTED                                        | S-1A; D2              |
| f8, f9 N5-B: empty-clock event reading                                                 | VALID                                     | REJECTED                                        | S-1A                  |
| validation.spec: `There were 7 events.`                                                | VALID_WITH_WARNINGS (`UNVERIFIED_NUMBER`) | REJECTED (`FABRICATED_MEASUREMENT`)             | B4 count policy       |

No other assertion was weakened.

## 8. Tests and mutations

- Diagnostics 421 tests (F13 baseline 390; 31 new: `f14-grounding.spec.ts` 23, `f14-structure.spec.ts` 8), 0 failures. Root `pnpm test` exit 0, 1,584 tests, 0 failures (F13 baseline 1,553).
- Mutations (`mutate14.py`, 33 one-line mutants): 27 killed in the first run. Survivors: U1 (contained shorter token kept), U3 (merge drops unsupported), A2, A3 (count policy), S9 (five-field requirement) were test gaps; tests added, all five killed on rerun. E4 (UNDETERMINED promoted into the index) survives and is an equivalent mutant: after F14 no measurement can carry UNDETERMINED eligibility (UNSUPPORTED is no measurement), so the gate is defensive only. Final: 32 killed, 1 equivalent survivor.

## 9. Quality gates (each run individually, exit codes)

| Command                                                             | Result |
| ------------------------------------------------------------------- | ------ |
| `pnpm install --frozen-lockfile`                                    | exit 0 |
| `pnpm format:check`                                                 | exit 0 |
| `pnpm lint`                                                         | exit 0 |
| `pnpm typecheck`                                                    | exit 0 |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | exit 0 |
| `pnpm check:architecture`                                           | exit 0 |
| `pnpm check:structure`                                              | exit 0 |
| `pnpm test`                                                         | exit 0 |

## 10. Compatibility

- Contracts: Record `/6`, Manifest `/5`, Prompt `/4`, Output Schema `/2` unchanged; Validation Rules `/15` to `/16`.
- `ValidationIssue.code` is a free `string` (`output.ts`); the only code occurrences outside Diagnostics tests are in `validation.ts` and review documents. No API, Web, database or Evidence consumer of issue codes was found in the repository (CONFIRMED_FROM_SOURCE by search). Future AI-02 persistence or external consumers that enumerate codes cannot be verified (NOT_VERIFIED).
- Behavioural changes: `UNSUPPORTED_NUMERIC_SYNTAX` added; fewer `VALID_WITH_WARNINGS` (an ungrounded count or observation number is now REJECTED). Statuses and the public record shape are unchanged. No public Diagnostics export changed other than the internal `MeasurementScan.unsupported` and `NumericDisposition`.

## 11. Performance (`scanMeasurements`, scratchpad `perf14.ts`)

| Size  | Dense delimiters F13 -> F14 | Prose | Identifier mix | Signs/brackets |
| ----- | --------------------------- | ----- | -------------- | -------------- |
| 10 KB | 56 ms -> 23 ms              | 4 ms  | 4 ms           | 7 ms           |
| 20 KB | 135 ms -> 61 ms             | 9 ms  | 6 ms           | 16 ms          |
| 40 KB | n/a -> 190 ms               | 26 ms | 11 ms          | 44 ms          |

Dense delimiter text is still superlinear (about 3x per doubling above 20 KB). At the contract caps (evidence item 600 characters, claim fields 600 to 800) a scan takes about 1 ms (0.6 KB dense measured 1.5 ms). Not an acceptance gate.

## 12. Documented conservative false negatives

- A plain pipe table with a short first word, a SEL date, a clock-like field and at least five fields is withheld.
- Any ungrounded number in an observation (`Slot 3`, `see ticket 5`) is rejected.
- A spaced prose dash directly after a quantity word and before a number with a unit (`voltage — 24 V`) is treated as an unsupported sign.
- A word glued to a number and an adjacent unit (`railX24 V`, `P12V` as a bare word) is unsupported; `P12V_STBY` is not.
- Identifier declarations beyond five filler words, or using a noun outside the list, are not recognised (lexical limitation); N4, N6, restart-safe tracking (AI-02) unchanged.

## 13. Recommended independent F14 review scope

Re-run the F13 blocker reproductions; review the declaration frame for fail-open nouns; review the `Pd`-category rule and spaced-dash exemption; review observation-wide strictness and count policy against product expectations; review the S-1A migration list in section 7; confirm no consumer enumerates issue codes.

## 14. Status

FIXED: P1-A, P1-B, P1-C, P1-D as listed in section 2. NOT_VERIFIED: external issue-code consumers. AI-01 is not accepted.
