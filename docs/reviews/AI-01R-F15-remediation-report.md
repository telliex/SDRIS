# AI-01R-F15 Remediation Report: bounded numeric and source provenance

Branch `feat/mvp-v1-1-ai-analysis`. Initial HEAD `5fcf95bccc5e423ee91a90a45b832e5878934185`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged). Everything is internal to `modules/diagnostics`. Local commits only: no push, PR, merge, amend, rebase or live inference.

Status words are FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED. Nothing here is independent verification, and AI-01 is not declared accepted.

## 1. Work packages

| WP  | Result          | Notes                                                                                                                                                                                                                        |
| --- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP1 | FIXED           | One authoritative interpretation per original digit-bearing span; compatibility numerals, non-ASCII numerals, fraction slash forms, complete and incomplete exponents and malformed grouping are single unsupported lexemes. |
| WP2 | FIXED           | `unclassifiedCount` removed. A COUNT claim needs a COUNT entry; a COUNT entry supports only a COUNT claim; count is a non-negative integer.                                                                                  |
| WP3 | PARTIALLY_FIXED | The five-word frame is replaced by a sentence-bound STRONG-noun rule; the exact C7 case and its anaphoric variants are closed. Other cross-sentence and cross-row declarations remain accepted (section 9).                  |
| WP4 | FIXED           | Multi-cue SEL suspicion; strict rows additionally require an exact SEL date.                                                                                                                                                 |
| WP5 | FIXED           | Validation Rules `/17`; 25 new tests (two files); two historical tests migrated.                                                                                                                                             |
| WP6 | FIXED           | All gates exit 0; 53 mutants, 53 killed, no survivors, none declared equivalent.                                                                                                                                             |

## 2. RED to GREEN (RED recorded on `5fcf95b`: 20 of 24 new tests failed)

| Case                                                                                                                | F14 behaviour                               | F15 behaviour                                           |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------- |
| `¼ ½ ¾ 2² ① ⑴ 𝟐 1⁄4 ٣` as one numeral                                                                               | two overlapping candidates; `2²` read as 22 | one UNSUPPORTED candidate over the original grapheme(s) |
| `24e+ 24E 1e 24e-`                                                                                                  | read as `24`, grounded by `24 V`            | one UNSUPPORTED lexeme                                  |
| `12,5 1,2345 1,23,456 1.234,5 0,123`                                                                                | commas stripped (`12,5` grounded `125 V`)   | one UNSUPPORTED token (`INVALID_GROUPING`)              |
| Source `¼ V`, claim `4 V`; source `12,5 V`, claim `125 V`                                                           | VALID                                       | REJECTED `FABRICATED_MEASUREMENT`                       |
| `Record ID 2` / `Sensor 2` / `Slot 2` / `Record 12` vs `logged N errors`                                            | VALID                                       | REJECTED `QUANTITY_ROLE_MISMATCH`                       |
| Typed `occurrenceCount` 3 vs `Slot 3 failed.`                                                                       | VALID                                       | REJECTED `QUANTITY_ROLE_MISMATCH`                       |
| `-2 errors`, `1.5 errors` (claim and source)                                                                        | VALID against an equal source               | REJECTED `QUANTITY_ROLE_MISMATCH`                       |
| `Voltage 24 V is recorded in the inventory database as the model number.` (and stored / vendor / assigned variants) | VALID                                       | REJECTED `FABRICATED_MEASUREMENT`                       |
| `Voltage 24 V appears in the inventory database. It is the model number.` (C7)                                      | VALID                                       | REJECTED `FABRICATED_MEASUREMENT`                       |
| `7AAAAAAAA \| 2026-12-13 \| …`, `7A \| 2026-XX-13 \| …`, `7A \| \| 07:16:00 \| …` (lost date)                       | PLAIN, sensor label grounded a claim        | SEL_SUSPECT, nothing grounded                           |

## 3. Numeric ownership (WP1)

- `normalizedSource` now records which normalised characters come from a digit-bearing compatibility grapheme whose reading is not one-to-one. Full-width digits (`２４`) stay one-to-one and supported.
- Lexemes are built in ORIGINAL coordinates and extended over adjacent digits and separators; overlapping lexemes merge; each is emitted as one UNSUPPORTED candidate (`COMPATIBILITY_NUMERAL`, `NON_ASCII_NUMERAL`, `FRACTION_SYNTAX`) and masked, so no shorter number can be read from it.
- Order: identifiers, then scientific notation, then compatibility lexemes (so `24e³` is one lexeme).
- Generated test (900 texts, fixed seed): spans are pairwise disjoint, grapheme-aligned (`Intl.Segmenter` on the ORIGINAL text), every digit-bearing grapheme has exactly one owner, no measurement overlaps an unsupported span, each measurement span selects the substring read. A symmetry test (60 cases) runs source and claim through the validator.

## 4. Scientific notation and commas

- Unsupported: `24e3 24e+ 24E 2.4E1 24E+3 1e 24e-`. `24eV` is not an exponent (letters follow).
- Supported grouping only: `^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$` (`1,234`, `1,234,567`, `1,234.5`). `valueForms` strips commas from a valid grouping only.
- Locale decimal commas are outside the MVP. Side effect: `HH:MM:SS,mmm` timestamps and `1,2` style lists are unsupported tokens (rejected if a claim quotes them).

## 5. COUNT provenance (WP2)

- COUNT support: a typed `occurrenceCount` of a cited SOURCE_OBSERVATION item, or an ELIGIBLE text candidate with role COUNT and no unit, in a cited item. UNKNOWN never supports COUNT; a COUNT entry supports only a COUNT claim.
- New bounded cue: `errors|events|occurrences|failures|faults|warnings|retries` immediately before `:` or `=` (`errors: 12`, `errors = 12`). `errors on rail: 12` is not a count.
- Count claims must be non-negative integers (grouping allowed). Zero needs an explicit entry. No new issue code.
- Typed counts bind to the cited item, not to which kind of error the claim names (semantic, NOT_VERIFIED).

## 6. Identifier declarations (WP3)

- A STRONG noun (`model/part/serial/product/component/assembly/hardware/chassis/inventory/fru/sku + number/no/id/identifier/label/code/name/tag`, `FRU`, `SKU`, `P/N`) anywhere after the quantity in the same hard sentence declares it an identifier, unless a digit, a measurement cue (`actual|measured|reading|observed|read|transferred`) or a conjunction (`and|but|while|whereas`) intervenes, or the noun is followed by a value. Reach is the existing 256-character cap. Bare nouns keep the earlier clause-end rule.
- Preserved: `12 V, model PSU.`, `12 V, part of the rail.`, `12 V, model number X-24.`, `Model number PSU-9 measured 12 V.`, a reading in a separately cited item.
- Conservative cost: `Measured voltage 24 V on the unit under the model number ABC` is now withheld although it may be a genuine reading.

## 7. SEL (WP4)

Cues: id-shaped first field (`[0-9A-Za-z?*_-]{1,16}`), date-shaped field directly after the id (empty, exact SEL date, or two/three short components with at least two numeric or placeholder parts), clock-shaped or empty field next, five or more fields, an Asserted/Deasserted field, a `#0x` sensor number. Strong cues: hex id of 1-8 characters, exact SEL date, direction word, `#0x` sensor. SUSPECT when the id and date cues both hold and (4 or more cues with 1 strong, or 3 cues with 2 strong); the earlier id-and-exact-date rule is kept. A row whose second field is ordinary text is never SEL (F6 decision). The strict path now also requires an exact SEL date. A SUSPECT row yields only a METADATA region. Event-only grounding and S-1A are unchanged.

## 8. Tests, mutations, gates

- New tests: 25 (`f15-grounding.spec.ts` 17, `f15-structure.spec.ts` 8), including generated corpora of 900, 60, 600 and 300 cases. Diagnostics 446 tests (F14 baseline 421); repository 1,609 (baseline 1,584), 0 failures.
- Mutation: 53 one-line mutants over measurements, validation and source-structure. 45 killed on the first run; 8 survived (M13 `valueForms` strips any comma, I2 digit blocker, L5, L6, L8, L12, L13, L14 SEL cue thresholds). All eight were test gaps; tests were added and the eight were re-run and killed. No equivalence claim is made for any mutant.
- Gates (each its own command, exit 0): `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json`, `pnpm check:architecture`, `pnpm check:structure`, `pnpm test`.
- Performance: dense 10 KB 32 ms (F14 23 ms), 40 KB 222 ms (190 ms); within run-to-run noise. Still superlinear for dense delimiters; about 1 ms at the contract caps. Not an acceptance gate.

## 9. C7 assessment: UNRESOLVED ACCEPTANCE RISK

Closed (bounded, no NLP): the sentence directly after the quantity's sentence (or after `;`) opens with `it|this|that|they|the/this/that value|number|figure|reading|quantity`, a copula, an optional participle plus `as|in|under`, and a STRONG noun with no value after it. Every quantity of the preceding sentence is withheld.

Still accepted (pinned by a test named `UNRESOLVED ACCEPTANCE RISK`, each a factual false acceptance of an identifier as a measured voltage):

1. `Voltage 24 V appears in the inventory database. The inventory database lists it as the model number.` (object pronoun)
2. `Voltage 24 V appears in the inventory database.` then a new row `It is the model number.` (cross-row; rows are scanned independently)
3. `Voltage 24 V appears in the inventory database. The value serves as the model number.`

Cause: reading support comes partly from `measuredCell` promotion in `validation.ts`, which lets a free-text `Voltage 24 V` (label before the number, no measurement cue) support a `Measured voltage 24 V` claim. Minimum source-capability restriction that would remove the class (NOT implemented, not authorised, effect NOT_VERIFIED): require an affirmative measurement cue or a pipe cell / `Label:` form for READING support, so `Voltage 24 V` in free text supports nothing. That removes legitimate free-text readings and needs an Engineering Owner decision.

Not claimed as safe. AI-01 acceptance readiness is NOT claimed while these remain.

## 10. Historical assertion migrations (Engineering Owner decision D3: no unitless-count leniency)

| File / test                                                                                                 | Before                                                                                | After                                                                                       |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `f5-remediation.spec.ts` "N5 (superseded by the F6 decision)…"                                              | claim `The memory count was ${id}.` not REJECTED against an UNKNOWN-role leading cell | claim is role-less `Memory item ${id} was listed.`; the cell is still retained as evidence  |
| `f6-remediation.spec.ts` "N5-B: a non-SEL pipe-delimited line keeps its legitimate leading numeric reading" | `The memory count was 45.` not REJECTED                                               | role-less claim not REJECTED, and the COUNT claim is REJECTED with `QUANTITY_ROLE_MISMATCH` |
| `revisions.spec.ts`                                                                                         | `sdris-ai-validation/16`                                                              | `sdris-ai-validation/17`                                                                    |

## 11. Compatibility and security

Record `/6`, Manifest `/5`, Prompt `/4`, Output Schema `/2` unchanged; Validation Rules `/17`. No new issue code or status; `UNSUPPORTED_NUMERIC_SYNTAX`, `QUANTITY_ROLE_MISMATCH` and `FABRICATED_MEASUREMENT` are reused. Behaviour changes visible to a consumer: a COUNT claim backed only by an UNKNOWN-role number moves VALID to REJECTED; a claim with a non-ASCII numeral now carries `UNSUPPORTED_NUMERIC_SYNTAX` in addition to `NON_ASCII_DIGITS`. Consumers outside Diagnostics (AI-02) are NOT_VERIFIED. No Evidence, snapshot, database, API, Web, dependency-matrix or provider change. Synthetic fixtures and fake providers only.

## 12. Bounded false negatives

`12,5`, `1,2345`, `HH:MM:SS,mmm` and fractions in claims; a genuine reading in the same sentence as `model number`; a measured value whose count is written other than `N errors` or `errors: N`; a plain pipe table with a date, a clock-like field and five or more columns; number words (`twice`, `no errors`) are not validated.

## 13. Recommended Codex F15 review scope

1. Ownership: `normalizedSource` mapping, lexeme extension and merging, the generator alphabet and oracle.
2. Exponent regex edge cases (`24e` inside identifiers) and the grouping grammar.
3. COUNT matrix in `validation.ts` (the three-way `mismatch`), the `errors:` cue, typed-count scope.
4. `declaredInSentence` blockers and the anaphoric rule; the three pinned residual cases and the `measuredCell` question in section 9.
5. SEL cue thresholds, the date-field gate, and the strict-path date check.
6. The two migrated tests.
