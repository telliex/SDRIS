# AI-01R-F16 Remediation Report: bounded Reading admission and source integrity

Branch `feat/mvp-v1-1-ai-analysis`. Initial HEAD `c0dc1deb1a530fd1a9afb4ebdf349df7fff58bfb`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged). Everything is internal to `modules/diagnostics`. Local commits only: no push, PR, merge, amend, rebase or live inference.

Status words are FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED. Nothing here is independent verification, and AI-01 is not declared accepted.

## 1. Work packages

| WP  | Result | Notes                                                                                                                                                                                                    |
| --- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP1 | FIXED  | `measuredCell` label-only promotion replaced by positive admission (`reading-admission.ts`).                                                                                                             |
| WP2 | FIXED  | Two-layer, item-scoped identifier veto replaces the F15 pronoun whitelist.                                                                                                                               |
| WP3 | FIXED  | ASCII fractions are one UNSUPPORTED lexeme; slash dates are NON_MEASUREMENT.                                                                                                                             |
| WP4 | FIXED  | Identity fast path limited to ASCII; every digit-bearing multi-code-point grapheme is one atomic unsupported lexeme over its whole grapheme (`Intl.Segmenter` was already used by the lexer on Node 22). |
| WP5 | FIXED  | Date-independent SEL suspect route; strict rows unchanged.                                                                                                                                               |
| WP6 | FIXED  | Validation Rules `/18`; 29 new tests; 3 historical assertions migrated; 24 mutants, 24 killed.                                                                                                           |

## 2. R1 admission rules as implemented

An UNKNOWN-role, ELIGIBLE source number with a unit becomes a READING only when:

- **R1-a** an explicit measurement cue binds it (unchanged lexer rule; still subject to the veto);
- **R1-b / R1-c** `Label: Value Unit` or `Label = Value Unit`: a 1 to 4 word label after the last digit and clause boundary, no reference/limit/rating word, no clause word (`is if then let set ...`), a last word with a letter and not ending in `/`, and a COMPLETE tail;
- **R1-d** the value alone in its pipe cell with a quantity-noun label (and no reference word) in the previous or next cell, both directions;
- **R1-e** a terse clause whose last word is a quantity noun (`voltage`, `temp`, `time` ...) and a COMPLETE tail.

A tail (cut at the end of its sentence) is complete when it is empty or closing punctuation; a list separator followed by nothing, a measurement cue or a new labelled value; the next labelled measurement of the same line (`temp 71 C volt 12.1 V time 812.3 s`); a measurement cue; a short place after `on|at|across|during|under|via|for|over` that names no inventory, label or catalogue; or a short parenthesis. A predicate (`appears in the inventory`, `was printed on a sticker`) is not complete.

## 3. Identifier veto

- **Layer 1.** A sentence or the next row of the SAME item that holds a STRONG identifier noun, carries no value of its own (no digit before the noun or in the next token, no assigned token, no identifier-shaped token after a copula) and REFERS to something (a pronoun, `same`, `the value|figure|reading|quantity|measurement|number|voltage`) withholds every candidate of the immediately preceding sentence or row.
- **Layer 2.** A READING whose value and unit the same item also presents as an INELIGIBLE identifier is withheld; other values and other items are untouched.
- No pronoun resolution, no verb list. The F15 positive controls (`The vendor assigned the model number.`) remain accepted because that sentence refers to nothing.

## 4. RED to GREEN

RED on `c0dc1de` (first version of `f16-grounding.spec.ts`): 7 of 11 tests failed. Before and after, claim `Measured voltage 24 V.` unless noted:

| Case                                                                                                         | F15 (`c0dc1de`)              | F16                                            |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------- | ---------------------------------------------- |
| A1 `lists it as`, A2 separate row, A3 `serves as`, A4 colon form                                             | VALID                        | REJECTED `FABRICATED_MEASUREMENT`              |
| A5, A7, A8 (`Observed voltage 24 V.` + open declaration)                                                     | VALID                        | REJECTED `FABRICATED_MEASUREMENT`              |
| `Voltage 24 V appears in the inventory database.`                                                            | VALID                        | REJECTED `QUANTITY_ROLE_MISMATCH`              |
| `1/4 V` source, claim `1.`                                                                                   | VALID                        | REJECTED `FABRICATED_MEASUREMENT`              |
| `7A \| 07:16:00 \| PS1 voltage 48 V #0x2C \| ...` (no date), `Unknown` date, 17-character id                 | PLAIN, VALID                 | SEL_SUSPECT, REJECTED `FABRICATED_MEASUREMENT` |
| Keycap or digit plus combining acute in the claim                                                            | VALID                        | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`          |
| `CPU0 Vcore = 1.08 V`, `Voltage: 24 V`, `Voltage \| 24 V`, `voltage 12 V on rail`, `-24 V \| Voltage \| ...` | Vcore rejected, others VALID | all VALID                                      |

Reverse-direction fraction false acceptance (Codex): NOT_VERIFIED. Not reproduced before or after.

## 5. F-5 investigation: FIXED, no assertion changed

The original F-5 test passes unmodified. The design prototype lost it because it tested the whole text before the value for reference words (`threshold` earlier in the line); the label is the text after the last digit. Each abbreviated field (`temp 71 C`, `volt 12.1 V`, `time 812.3 s`) is admitted because its label ends in a quantity noun and its tail is the next labelled measurement. Paired negatives that differ only in structure (a predicate after the value, labels such as `rack`/`bay`/`slot`, a following open declaration) are rejected.

## 6. Historical test migrations (3, all under the F16 authorization)

| Test                                                                | Previous expectation                                  | New expectation                                                                | Basis                                       | Paired control                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------- | -------------------------------------------------- |
| `f15-grounding` "C7 residual (UNRESOLVED ACCEPTANCE RISK)"          | the three forms VALID                                 | REJECTED `FABRICATED_MEASUREMENT`                                              | Owner authorization section 6               | predicate-only form REJECTED; `Voltage 24 V` VALID |
| `f13-structure` "ranges, differences and dates ..." (one assertion) | two NON_MEASUREMENT DATE entries for ISO + slash text | ISO text keeps two; ISO + slash text has three; slash parts are not quantities | Owner WP3 (slash dates are NON_MEASUREMENT) | a number beside a date is still a quantity         |
| `revisions.spec` revision name                                      | `/17`                                                 | `/18`                                                                          | Owner authorization                         | n/a                                                |

No other assertion was changed. F-5, N5, F13 eligibility and F15 controls pass unmodified.

## 7. Mutation testing (final code): 24 mutants, 24 killed, 0 survivors

M1 tail check, M2 label-only promotion, M3 open-declaration veto, M4 same-value conflict, M5 citation isolation (crude shared-store mutant), M6 fraction atomicity, M7 slash-date masking, M8 identity fast path, M9 date-independent SEL, M10 SUSPECT reaching generic scanning, M11 reference test, M12 always-open declaration, M13 cross-row declaration, M14 clause-word guard, M15 label slash/digit guard, M16 grapheme runs, M17 old compat flag, M18 pipe non-reading labels, M19 placeholder date, M20 sensor+direction route, M21 list-continuation predicate guard, M22 place blocklist, M23 SEL id limit, M24 reference/limit labels. A first round had four survivors (M15, M18, M21, M22); targeted tests were added and all were killed. Note on M15: the digit half of the guard is unreachable by construction (digits are stripped from the label first); the slash half is tested. No mutant is declared equivalent.

## 8. Gates (all exit 0)

`pnpm install --frozen-lockfile`, `format:check`, `lint` (one `no-control-regex` finding fixed), `typecheck`, `tsc --noEmit -p modules/diagnostics/tsconfig.build.json`, `check:architecture`, `check:structure`, `test`, `build`. Tests: Diagnostics 475 (446 baseline + 29 new), repository 1,638 (1,609 + 29), 0 failed.

## 9. Compatibility and security

Record `/6`, Manifest `/5`, Prompt `/4`, Output Schema `/2` unchanged; Validation Rules `/18`. No new issue code or status (`UNSUPPORTED_NUMERIC_SYNTAX`, `FABRICATED_MEASUREMENT`, `QUANTITY_ROLE_MISMATCH` only). No new dependency, migration, API, Web, Evidence parser or DTO change; the dependency matrix is untouched. N1, N2, N7 to N12 suites pass unchanged. Synthetic data and FakeProvider only.

## 10. Conservative false negatives

- A genuine reading followed by a referring open declaration (`Observed voltage 24 V. It is the model number.`).
- The same value and unit in one item as both reading and identifier.
- Labels ending in a digit (`PSU0: 12.1 V`); labels longer than four words; `Label: Value` with a trailing predicate or a place naming an inventory or label.
- Three-part slash expressions and `24/7` in claims (now unsupported); a slash date is never a measurement.
- A SEL-shaped row with two SEL-specific cues is withheld whole.
- Pre-existing and unchanged: `P12V/P3V3` makes `P12` an IDENTIFIER_WITH_UNIT unsupported lexeme (NOT_FIXED, out of scope).

## 11. Remaining acceptance risks

- R1-b/c admit any bounded, non-identifier, non-reference label with a unit (`Foo: 24 V`). A claim that names the quantity matches it by value and unit. This is the Owner-approved shape; it is PARTIALLY_FIXED relative to the strictest reading of C7.
- An identifier declaration with no reference token and no value, in a different sentence, is not linked to the quantity (by design).
- Real log corpora were not exercised: NOT_VERIFIED.

## 12. Recommended Codex F16 review scope

`reading-admission.ts` tail and label grammar; `declaresIdentifierWithoutValue` and `carriesOwnValue`; Layer 2 in `sourceQuantities`; `FRACTION_ASCII` and `SLASH_DATE` lookarounds; the ASCII-only fast path and run seeding in `normalizedSource`; the SEL date-independent route in `classifyRow`.
