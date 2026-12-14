# AI-01R-F12 remediation report

- Branch `feat/mvp-v1-1-ai-analysis`; starting HEAD `3c04fb7a931dc1d33d59e519ac9bf4d98bcfec7e`; frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged).
- Scope: Diagnostics quantity extraction, grounding validation, revision metadata, tests and this report. No Evidence parser or DTO, credential screening, snapshot validation, cost, provider, database, API, Web or dependency change. No push, PR, merge, amend or rebase.
- Evidence gap: the formal Codex F11 review is not in the repository. The work follows the reproductions in the F12 authorization.
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## 1. Pipeline map and the structural correction

Extraction to grounding runs: row split, SEL region classification (`quantityRegions`), clause split (`CLAUSE_SEPARATOR`), sign relocation (`attachSpacedSigns`), number and unit extraction, role and eligibility assignment, then entries in the evidence scope. Claims go through the same `scanMeasurements`.

Where information was lost on `3c04fb7`:

| Invariant                     | Where it broke                                                                                                                                                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Signed candidate atomicity | `attachSpacedSigns` moved a sign only across whitespace, so `-(24 V)` left the sign detached and the digits unsigned. The clause splitter ended a clause at every `\n`, so a sign before a line break was cut off from its number.                       |
| B. Source eligibility         | `sourceEligible` looked only at the text before the number, so `24 V is the model number` kept the number eligible. Its cue list also treated `hardware` and `component` as identifier words, which rejected genuine `Measured hardware voltage - 24 V`. |
| C. SEL alignment              | `CLOCK_LIKE` accepted only digits or `?`/`*` before the colon, so `XX:16:00` in the sensor position was not recognised as a shifted clock.                                                                                                               |

A fourth gap was found while probing and is a fail-open path: a withheld ambiguous signed number in CLAIM text produced no token, so the claim passed with no number check (`Note - 24 V was seen.` was VALID).

The corrections stay inside `measurements.ts` and `validation.ts`; no second SEL parser, no external parser, no new export.

## 2. Findings

All reproduced on `3c04fb7` before any edit (RED: 9 of 12 new tests failed; the three passing ones were positive controls).

| Finding                               | Source and claim (synthetic)                                                                                | Before                   | After                                                                                           | Status                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------ |
| P1 sign across brackets               | `Measured voltage -(24 V)`, claimed as +24 V                                                                | VALID                    | REJECTED (`FABRICATED_MEASUREMENT`); -24 V VALID                                                | FIXED                    |
| P1 sign across a line break (reverse) | source `+24 V`; claim `-` then newline then `24 V`                                                          | VALID                    | REJECTED (`FABRICATED_MEASUREMENT`)                                                             | FIXED                    |
| P1 postposed identifier               | `Voltage 24 V is the model number.` / `...is the part number in inventory.`, claim `Measured voltage +24 V` | VALID                    | REJECTED (`FABRICATED_MEASUREMENT`); the number is still extracted and marked source-ineligible | FIXED                    |
| P1 masked clock                       | `7A \| 2026-12-13 \| \| XX:16:00 \| PS1 voltage 48 V #0x2C \| Discrete state changed`                       | 48 V and `0x2C` accepted | row quarantined; 48 V, `0x2C` and the year rejected                                             | FIXED                    |
| P2 hardware nouns                     | `Measured hardware voltage - 24 V`, `Measured component voltage - 24 V`                                     | REJECTED                 | VALID (negative claim), +24 V REJECTED                                                          | FIXED                    |
| Claim-side ambiguity                  | claim `Note - 24 V was seen.`                                                                               | VALID (number skipped)   | REJECTED (`AMBIGUOUS_SIGNED_QUANTITY`)                                                          | FIXED (found during F12) |

## 3. Changes

- `CLAUSE_SEPARATOR`: a line break directly after a sign does not end the clause.
- `attachSpacedSigns`: whitespace, line breaks and opening brackets between a sign and its digits are one candidate; the sign is relocated next to the digits without changing length and keeps its original offset. After a number (with or without a unit) a sign is still a range or difference and is left alone.
- `MeasurementScan.ambiguous`: spans of signed numbers whose role cannot be determined (a spaced or bracketed sign after a word naming no quantity, a doubled sign). They are never rescanned as unsigned. A hyphenated glued identifier (`PSU-24`) is not reported.
- `validateOutput`: an ambiguous span in claim text is an ERROR (`AMBIGUOUS_SIGNED_QUANTITY`), not a skip. In evidence the candidate simply yields no entry.
- `sourceEligible(prefix, rest)`: the last explicit cue before the number governs inside its own clause, and an identifier declaration after the number (`is the model number`, `part number in inventory`, `P/N`, `FRU`, `SKU`, `serial`, `inventory`) makes it ineligible. `product`, `component`, `assembly`, `hardware` and `chassis` count only with `number`, `id`, `label`, `code`, `name` or `tag`. A preposition (`on the part`) is not a declaration.
- `CLOCK_LIKE`: structural: a field of one to four letters, digits, `?` or `*` directly followed by a colon and another component. No list of damaged spellings.
- Validation Rules `/13` to `/14` (record `/6`, manifest `/5`, prompt `/4`, output schema `/2` unchanged). Consumer impact: claims relying on a skipped ambiguous signed number, on a postposed identifier number as a reading, or on a masked-clock SEL row as a source now fail; genuine hardware/component readings now validate. `originalValue` keeps its F11 meaning (the source text exactly as written).

## 4. Tests and mutation results

`f12-remediation.spec.ts`: 14 tests, asserting value, sign, role, source span, final status and issue code. They cover bracket, spaced, Unicode and line-break signs in both directions, spans that include the sign, ranges and differences, signed assignments and thresholds, nine postposed declarations, prefix declarations in every spelling, a genuine reading beside an identifier and in a separate cited item, threshold-only and reference-only values, hardware and component nouns, 13 masked clock forms in five row layouts, valid-clock, empty-clock and non-SEL controls, and claim-side ambiguity.

19 targeted mutations (sign across a line break, bracket candidates, relocation, ambiguity reporting, doubled signs, label requirement, postfix declaration and its cue list, cue order, generic-noun cues, claim-side rejection, clock structure and placeholder width): all 19 killed. Four survived the first pass; none was assumed equivalent. Each had an observable difference, got a test (prepositions after a quantity, bare `inventory`, cue order in one clause, three- and four-letter clock placeholders) and was killed on the re-run.

## 5. Limitations

- Lexical. The label vocabulary is the existing quantity and role list. A spaced or bracketed sign after a word outside it, or at the start of a clause with nothing before it (`... and +(12 V)`), is withheld in evidence and REJECTED in a claim (conservative; the claim can be rewritten with an attached sign).
- A dash used as punctuation before a number and unit in a claim (`supply - 24 V rail`) is now rejected as ambiguous.
- Identifier detection covers the listed nouns. Other identifier vocabularies are not recognised; a quantity next to an unlisted identifier noun stays eligible.
- A clock-like first token of up to four characters followed by a colon in the sensor field withholds the whole row, including a sensor label such as `PS1:Status`. Legitimate event readings in such a row do not ground.
- Rows with fewer than five cells after the date, with more than five, or with an unrecognised date or hex id keep the F11 treatment.
- N4 and N6 remain advisory-only; the P3 malformed declared getter/proxy limitation and restart-safe tracking (AI-02) are unchanged.

## 6. Trust boundaries

No new public export, dependency, parser ownership change or trust boundary. `AMBIGUOUS_SIGNED_QUANTITY` is a new validation issue code inside the existing issue structure. The SEL recognizer remains a read-only positional mirror of the Evidence grammar.

## 7. Suggested Codex F12 cases

Nested and mixed brackets around signs; signs split by tabs, carriage returns and multiple line breaks; `+`/`-` after `:` and `=` with line breaks; identifier nouns outside the list and mixed declarations before and after the number; a genuine reading and an identifier in one clause joined by commas; masked clocks with other placeholders and in the date or event position; rows with three or more empty fields; claims with dashes used as punctuation.

## 8. Verification (final tree)

| Command                                                             | Exit | Result                                                                                                                         |
| ------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                                    | 0    | PASS                                                                                                                           |
| `pnpm format:check`                                                 | 0    | PASS                                                                                                                           |
| `pnpm lint`                                                         | 0    | PASS                                                                                                                           |
| `pnpm typecheck`                                                    | 0    | PASS                                                                                                                           |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | 0    | PASS                                                                                                                           |
| `pnpm check:architecture`                                           | 0    | PASS (17 packages, 232 files)                                                                                                  |
| `pnpm check:structure`                                              | 0    | PASS                                                                                                                           |
| `git diff --check`                                                  | 0    | clean                                                                                                                          |
| `pnpm test` (root)                                                  | 0    | PASS, 1,519 tests, 0 failed: 399 root, 60 shared-kernel, 32 database, 356 diagnostics, 235 investigation, 69 evidence, 368 api |
| `pnpm db:test`, API smoke test, live inference                      | n/a  | NOT_RUN (not authorized)                                                                                                       |

Diagnostics grew from the independent F11 baseline of 342 to 356 (14 new F12 tests); the root from 1,505 to 1,519. No existing assertion was changed, weakened or removed. Two gate hiccups during development were fixed before the final run: an unused test helper (lint) and a duplicate `FILLER` declaration; the final-tree run above is the only one counted.
