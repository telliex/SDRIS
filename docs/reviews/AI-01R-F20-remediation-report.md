# AI-01R-F20 Remediation Report: fail-closed source and claim acceptance boundary

Branch `feat/mvp-v1-1-ai-analysis`. Initial HEAD `43d91b85a1df8d4d0ed2871c2465e9f06ba3f46a`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged; merge base equals it).

Status words: FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED / UNRESOLVED_OWNER_DECISION. Nothing here is independent verification, and AI-01 is not declared accepted. Governance is unchanged: AI-01 FINAL ACCEPTANCE HOLD, AI-02 HOLD, ADR-028 PROPOSED, LIVE_INFERENCE NOT_RUN.

The invariant this round enforces: recognisably unsupported syntax must not become independently grounded facts because a scanner, a field classifier or a validator reached its recognition limit.

## 1. Work packages

| WP   | Result          | Notes                                                                                                                                                                                                                   |
| ---- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-1 | FIXED           | Field-wide votes; aliases always vote; component nouns qualify; `load`, `rail` and `usage` are no wildcards. A label of four or more words after a cue loses its cue role (§17).                                        |
| WP-2 | FIXED           | Closed vocabulary extended; retraction reaches over up to two neutral sentences, source and claim; a new measurement ends the search.                                                                                   |
| WP-3 | FIXED           | One linear scan replaces the bounded regex; an expression of any length is one lexeme.                                                                                                                                  |
| WP-4 | FIXED           | The cut-tail rule is derived from the vocabulary. The retraction vocabulary is closed, so a retraction in other words is still not caught (§17).                                                                        |
| WP-5 | FIXED           | Value-kind gate (hex, integer, unit decimal) with both naming neighbours consulted; DE1 applied, DE2 not added.                                                                                                         |
| WP-6 | PARTIALLY_FIXED | Relative and weekday times and past dates in recommendations are rejected where a quantity is stated. Free-form temporal phrases and numberless historical statements are not certified (documented, by authorisation). |

## 2. RED reproductions on `43d91b8` (FakeProvider, synthetic)

All six finding groups were reproduced before any source change. The cutoff cases use real Evidence output (the real `excerptOf` builder was executed in a scratch workspace); the committed spec uses a one-rule replica of the cut (a line over 300 characters is cut at 300 and ends in U+2026), which I checked against the real builder for every line length from 1 to 700 (0 mismatches). Claim `Measured voltage 24 V.` unless noted; all were VALID before.

| Group | Source or claim                                                                                                                                                         | After (exact code)                                                           |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A     | `Measured DTS controller voltage 24 V`, `DTS controller voltage: 24 V`, `… \| 24 V`, `… 24 V measured`                                                                  | REJECTED `QUANTITY_ROLE_MISMATCH` or `FABRICATED_MEASUREMENT`                |
| B     | `…24 V. The reading is inaccurate.`, `…was incorrect.`, one or two neutral sentences before `The reading was invalid.`; the same as a claim                             | REJECTED `FABRICATED_MEASUREMENT` (source), `QUANTITY_ROLE_MISMATCH` (claim) |
| C     | claim `1` + 41 or 55 closing parentheses + `/4 V`, 41 opening parentheses, `1×4 V`, `1*4 V`, `1 x 4 V`                                                                  | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`                                        |
| D     | real Evidence cut `…24 V, cor…`, `…, with…`, `, co…`, `, c…`, `, inv…`, `, wi…`, `, the…`, `24 V. The…`                                                                 | REJECTED `FABRICATED_MEASUREMENT`                                            |
| E     | `7A \| 07:16:00 \| PS1 \| Count \| 0x2C \| …` and the same with `Errors`, `Voltage`; the three plain-row forms                                                          | REJECTED `FABRICATED_MEASUREMENT`                                            |
| F     | `Measured voltage 24 V yesterday.`, `last week`, `this morning`, `two days ago`, `earlier today`, `on Monday`, `at noon`; a recommendation restating a past measurement | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`                                        |

The new spec `f20-provenance.spec.ts` was written first: 15 of its first 20 tests failed on `43d91b8`.

## 3. Field-wide dimension integrity (WP-1)

The label region is every word between the cue and the number (the words before the cue, or the last five before the number for a cue-after; in an assignment or pipe, the label cell). Votes: each registered sensor alias (`dts, tj, tcase, tctl, tdie, vcore, vcc*, vdd*, vddq, vbat, vin, vout, vsa, vpp, vtt, vbus, vref, iout, inlet, exhaust, ambient`) and each compound sensor token always votes; a quantity noun votes unless a component noun follows it (`supply, sensor, controller, regulator, module, unit, domain, plane, bus, board, card, converter, circuit, chip, ic, device`). An unknown word votes for nothing and hides nothing. An ambiguous word (`load`, `rail`, `usage`, `utilization`) judges only when it is alone, against its own dimensions. `NONE` (no registered word) fails closed. The same function serves cue-before, cue-after, assignment, pipe, terse and the strict SEL event. Results: all required negatives rejected; all required positives VALID. The direct regression is in the spec: `chainFitsDimension('load','VOLTAGE')` is `false`, `('load','PERCENT')` and `('rail','VOLTAGE')` are `true`, and `Load`, `Usage`, `Utilization` are each rejected on all five routes. A generated matrix of 4 aliases x 3 qualifiers x 3 nouns x 3 units (108 cases) agrees with an independent oracle.

## 4. Bounded retraction (WP-2)

After the candidate's sentence, up to two NEUTRAL sentences (no digit, no registered quantity word, no cue) may stand before the retraction sentence; any other sentence ends the search, so `Measured voltage 24 V. Measured current 3A. The reading was invalid.` withholds only the current reading. The same item or claim field only; no cross-citation inference. The closed vocabulary now includes `inaccurate, incorrect, wrong, unreliable, faulty, suspect, questionable, dubious, spurious, stale, bad` and the negations of `accurate, reliable, correct, trustworthy`. A component-specific sentence (`The sensor was faulty.`) retracts nothing. The verdict is sticky, computed before every role path. The claim side uses the same function; the issue is `QUANTITY_ROLE_MISMATCH` after grounding. Generated: 8 vocabulary words x 0 to 3 neutral sentences (the fourth gap is outside the window and stays eligible).

## 5. Linear numeric scanner (WP-3)

Stage 1 recognises an expression: a numeral followed, across a run of connector characters (whitespace, brackets, signs, the integrity marker) that holds an operator, by another numeral. The operator set is explicit and finite: `/ U+2044 U+2215 U+29F8 U+2571 U+FF0F U+00F7 U+2236 U+2797 U+00D7 U+2715 U+2716 *` and the middle dot, plus `x` or `X` only between two digits. Stage 2 makes the whole run one unsupported lexeme. There is no length bound, so there is no limit to reach. Verified for 16 operators x connector lengths 0, 1, 39, 40, 41, 55, 200 and 5,000 x four templates (512 scanner cases), and through the runner for 39, 40, 41, 55 and 150 characters on source and claim. Preserved: `MB/s`, `GT/s`, hardware names, paths, bare slash dates, `24-48 V`, `5 V, 4 V`, `5 V (and 4 V)`. A claim over 600 characters is rejected by the output schema (`TOO_LONG`) before the scanner matters.

**Scaling (measured in a scratch workspace on the committed source; milliseconds):**

| Adversarial form                      | 600 chars | 2,000 | 10,000 | 20,000 | 50,000 |
| ------------------------------------- | --------- | ----- | ------ | ------ | ------ |
| closing parentheses + slash           | 0.3       | 0.2   | 0.4    | 0.6    | 1.6    |
| opening parentheses + slash           | 0.0       | 0.1   | 0.7    | 0.7    | 1.9    |
| `1 x 1 x …` chain                     | 0.1       | 0.3   | 0.8    | 1.5    | 3.2    |
| `1/1/1/…` chain                       | 0.1       | 0.2   | 0.7    | 1.6    | 4.2    |
| numerals and parentheses, no operator | 1.2       | 3.5   | 16.9   | 42.2   | 167.7  |
| independent readings                  | 0.7       | 2.5   | 17.1   | 57.4   | 310.5  |

The scanner is linear. The last two rows are the existing per-candidate stages, not the scanner, and grow faster than linearly (roughly n^1.8 here); they are bounded by the input caps (source item 600 characters, snapshot excerpt 4,000, claim 600 to 800). The full runner measured 7 to 35 ms for every one of these forms at 600, 2,000 and 3,900 characters (the manifest cuts the item at 600 characters). The committed scaling test asserts a generous 60x ratio for a 10x input and a 2-second ceiling; no timing guarantee is claimed.

## 6. Cutoff and incomplete correction (WP-4)

A cut tail withholds the reading before it exactly when it could still become a retraction clause: no digit, every complete word in the retraction vocabulary, and the last (possibly partial) word the beginning of a vocabulary word; a leading `and` or `but` is ignored; an empty tail withholds. No list of prefixes. Real-cut results: REJECTED `, cor…`, `, with…`, `, co…`, `, c…`, `, inv…`, `, wi…`, `, the…`, `, and…`, `, not…`, `, no…`, `, no err…`, an empty tail, and the sentence form `24 V. The…`. VALID: `, fan 30…`, `, current 3A…`, `, which…`, `, fan inv…`, `, 30…`, `, no errors.`, `, current 3A.`, `Measured voltage 5 V. Measured voltage 24 V, cor…` for the 5 V claim, an unrelated fragment `xxxxxxxx…`, and another cited item. Every prefix from one letter of twelve vocabulary words is asserted (generated).

## 7. SEL value kinds (WP-5)

A value alone in a cell grounds only when the neighbouring naming cells (previous and next only) accept its kind: a registered quantity accepts a decimal with a compatible unit; a count noun (`count, total, errors, occurrences, failures, retries`) a non-negative integer; an identifier-hex noun (`address, offset, register, code, mask, id`) a hexadecimal literal or an integer; an identifier-int noun (`slot, bay, port, channel, rank, index`) an integer. Any naming neighbour that rejects the kind withholds the value, which covers two neighbours that imply incompatible kinds. The gate applies to every role in aligned-only rows and to hexadecimal literals in any pipe row. DE1: hex under `Slot` is withheld. DE2: not added; `Memory item 45` still grounds as a role-less number while `The memory count was 45.` stays `QUANTITY_ROLE_MISMATCH` (tested). Negatives: all six rows in the authorisation and a 3 x 5 grid of fronts and labels. Positives: `Host | 10:00:00 | Address | 0x2C`, `Register | 0x2C`, `Code | 0x2C`, `Rail | 07:16:00 | Voltage | 12 V`, `Run | 2026-1-13 | …`, the strict SEL reading, threshold and count, `Host | 10:00:00 | Memory error count 45 | ok`. A generated 7-label x 2-shape matrix agrees with the table. `kindAccepts` is also tested directly (13 assertions).

## 8. Dates and scheduling (WP-6)

Relative and weekday times (`yesterday, today, tonight, tomorrow`, `last|this|next|previous` + a time unit, `earlier|later today`, `N units ago` with number words, weekday names, `at noon|midnight`) are one unsupported lexeme in observation, summary, hypothesis and limitation, but only in a sentence that carries a quantity. In a recommendation, a numeric or month-name date, or a relative time, is masked only when a prospective cue stands directly before it (`before, by, until, after, within, no later than, on or before, next`) and its sentence states no past fact (`was, were, measured, recorded, observed, read, reported, logged, detected, captured, taken, ago, yesterday, last`). Otherwise it is rejected (`The voltage was measured at 24 V on December 13, 2026.`, `…measured on 12/13/2026`, `…at 24 V yesterday`, and `The voltage was measured before 12/13/2026.`, which has a cue and a past fact). Only the date span is masked: `Rerun at 99 V before December 20, 2026.` and `…before 12/20/2026.` still reject the absent 99 V with `FABRICATED_MEASUREMENT`. Preserved: `Recommend rerunning before December 20, 2026.`, `…before 12/20/2026.`, `…before 2026-12-20.`, `…by Dec 20.`, `…no later than December 20, 2026.`, `…before next week.`. The issue code is `UNSUPPORTED_NUMERIC_SYNTAX` for a relative time as well; its message text still says "numeric syntax", which is a wording limit, not a new code.

## 9. Historical migrations

Only the four authorised groups changed; each keeps its fixture context, and the before and after are recorded in a comment beside the assertion.

| Test                                                                                 | Before F20                                                          | After F20                                                                                                        | Rationale and surviving paired control                                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F19 cut-prefix assertions (`f19-provenance.spec.ts`, tail vocabulary and boundaries) | `, wi…`, `, cor…`, `, with…` ELIGIBLE (prefixes under four letters) | UNAVAILABLE_READING for every prefix of a retraction word                                                        | The cut tail may still become a retraction; `, fan 30…`, `, which…`, `, k…` stay ELIGIBLE.                                                                                                                |
| F19 hex-under-Slot (`f19-provenance.spec.ts`, value-cell grid)                       | a hexadecimal under `Slot` grounded                                 | withheld                                                                                                         | `Slot` accepts integers only; `Address` still accepts a hexadecimal.                                                                                                                                      |
| F19 relative-date documentation                                                      | `yesterday` recognised as nothing (0 unsupported)                   | 1 unsupported in a sentence with a quantity                                                                      | A numberless sentence stays uncertified (0 unsupported, asserted).                                                                                                                                        |
| F18 local-cut composition (`f18-provenance.spec.ts`, every cut position)             | every complete reading stayed usable                                | a complete reading followed by a cut fragment that could become a retraction (`Mea…`, `Measured c…`) is withheld | The runner and the scanner must agree at every cut position; the test also asserts that the capability is preserved at other positions (at least 5 readings kept) and that the guard fires at least once. |

No F-5, F6 N5-B or F15 control was touched. (An unused variable in the F18 composition test, left by the migration, was removed to satisfy lint.)

## 10. Tests and generated cases

`f20-provenance.spec.ts` has 21 tests. Diagnostics: 588 (baseline 567). Repository: 1,751 (baseline 1,730). Generated or table-driven cases: field matrix 108; retraction vocabulary x gap 32 plus 24 sentence forms; scanner 512 expressions plus 50 runner expressions; 12 real-cut shapes plus three more, and 12 vocabulary words with every prefix; kind matrix 14; relative times 12 x 4 fields.

## 11. Mutation matrix

39 mutants, applied in place, the whole Diagnostics suite run for each, sources restored byte for byte (`cmp` against a snapshot): **39 killed, 0 survivors, 0 declared equivalent.**

First run: 30 killed, 6 survived, 3 not run because my anchors did not match the formatted source. Survivors and what I did: S7 (leftward growth of an expression) needed a test of a tainted numeral that ends an expression after a glued left operand; T3 (complete words ignored in a cut tail) and T4 (digits ignored) needed tails such as `, fan inv…` and `, 30…`; K8 (an embedded value in an aligned-only row) needed an embedded value next to an accepting naming cell; D3 (past-fact check in recommendation dates) needed a cue plus a past fact (`measured before 12/13/2026`); K6 (a quantity label accepting any shape) is **unobservable through the runner**, because every non-unit shape has an empty unit, so the unit dimension is null and the verdict cannot be `FIT`; it is killed at the function level by the direct `kindAccepts('Voltage', 'HEX', 'VOLTAGE')` assertions, so it is not an equivalent mutant of the function. I fixed the anchors for S2, S4 and D4. After adding the tests, the full set was rerun on the final code: all 39 killed. V1 and V3 produced about 127 failures each, because they break the votes entirely; they are valid kills, not refined ones.

| Family                                                                                                                                              | Mutants (killed) |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Field vote removal, alias wildcard, component-modifier bypass, `load` ambiguity bypass, ambiguous universal match                                   | V1 to V6         |
| Cue label check and cue-after region                                                                                                                | V7, V8           |
| Retraction window disabled, overreach, neutral requirement, one-sentence window, vocabulary extension                                               | R1 to R5         |
| Expression operator and multiplication removal, `x` between digits, connector parsing, over-bound fallback, chain minimum, leftward growth          | S1 to S7         |
| Incomplete-tail bypass, prefix check, complete words, digits, leading conjunction                                                                   | T1 to T5         |
| SEL kind check, conflicting neighbour, hex under integer and count labels, unit under count, any-shape quantity, plain hex leakage, embedded values | K1 to K8         |
| Relative-time recognizer, relative time without quantity, factual recommendation date, masking bypass, cue not required, quantity test              | D1 to D6         |

## 12. Quality gates (final tree)

| Command                                                             | Result | Notes                                                                      |
| ------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | PASS   | exit 0                                                                     |
| `pnpm format:check`                                                 | PASS   | exit 0                                                                     |
| `pnpm lint`                                                         | PASS   | exit 0 (the first run found one unused variable in a migrated test, fixed) |
| `pnpm typecheck`                                                    | PASS   | exit 0                                                                     |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | PASS   | exit 0                                                                     |
| `pnpm check:architecture`                                           | PASS   | exit 0                                                                     |
| `pnpm check:structure`                                              | PASS   | exit 0                                                                     |
| `pnpm test`                                                         | PASS   | exit 0; 1,751 tests, 0 failed; Diagnostics 588                             |
| `pnpm build`                                                        | PASS   | exit 0                                                                     |

## 13. Contracts and security

Validation Rules `sdris-ai-validation/22` (was `/21`). Record `/6`, Manifest `/5`, Prompt `/4`, Output Schema `/2` unchanged; the pins are in `revisions.ts` and `revisions.spec.ts`. No new DTO, issue code, status or dependency edge. The diff touches only `modules/diagnostics/src/domain` and Diagnostics specs; screening, redaction, `run-analysis.ts`, limits, provider, cost, Evidence, DB, API and Web are untouched, and the existing N1, N2, N7 to N12, citation-isolation, idempotency and capacity suites pass unchanged. No real inference.

## 14. Preserved diagnostic-log controls

Still VALID: F-5 abbreviated log, `CPU0 Vcore = 1.08 V`, `Power supply voltage: 24 V`, `Foo Voltage: 24 V`, `Measured DTS controller temperature 24 C`, `Load: 85 %`, `Fan speed: 3000 RPM`, `Host | 10:00:00 | Address | 0x2C`, `Rail | 07:16:00 | Voltage | 12 V`, `Run | 2026-1-13 | …`, `Host | 10:00:00 | Memory error count 45 | ok`, and the strict SEL event reading, threshold and count.

## 15. Remaining false acceptances

- A retraction written outside the closed vocabulary (`That figure is dubious.`), more than two neutral sentences later, or about a component (`The sensor was faulty.`).
- `, which is invalid` and similar tails whose first word no retraction clause contains.
- Free-form temporal expressions: `recently`, `a while back`, `in the past`, `at the time`, `during the test` (tested as VALID, documented).
- Numberless historical statements (`The unit failed last week.`): not certified either way.
- The hardware-topic contract (unchanged).

## 16. Conservative false negatives

- `, no err…`, `, with…`, `, the…` and any cut tail that could still become a retraction, and an intact reading followed by a cut fragment such as `Mea…`.
- `2x16`-style expressions, `1x4` and any digit-x-digit form.
- A bare value, and especially a hexadecimal, beside a cell that does not accept its kind; a decimal under `Voltage` without a unit.
- A recommendation that schedules without a prospective cue (`Rerun on Monday`).
- A label of four or more words after the cue (`Measured DTS main aux temperature 24 C`): the cue falls outside the three-word window and the label exceeds the four-word admission limit.

## 17. Unsupported source and claim forms

Hexadecimal under non-hex nouns; arithmetic and unsupported operators beyond the set above; COUNT promotion from a naming cell (DE2, not added); cross-citation retraction; unrestricted coreference; month names as words without a day or year; real upstream truncation provenance (a separate Owner decision).

## 18. Suggested Codex F20 review scope

1. `fieldVerdict`, `SENSOR_ALIAS` and `COMPONENT_NOUN`: an alias or noun that should vote and does not, or the reverse.
2. `isRetractionClause`, `RETRACTION_VOCAB`, `isNeutralSentence` and the window: a word set that is too wide or too narrow, and the sentence splitter.
3. `expressionSeeds`, `operandAfter`, `operandBefore`, `isTimesSign`: a connector or operator that still splits an expression, or one that joins two readings.
4. `isCutCorrectionTail`: the vocabulary-derived rule and the leading conjunction.
5. `kindAccepts` and `neighbourKinds`: the nouns, the two-neighbour rule and the plain-row scope.
6. The relative-time list, `SCHEDULING_CUE`, `PAST_FACT` and `sentenceAround`.

## 19. Final Git status

Commits: `79b7b63` (code and tests) and the report commit that follows it. Changed files: `labels.ts`, `measurements.ts`, `reading-admission.ts`, `validation.ts`, `revisions.ts`, `revisions.spec.ts`, the new `f20-provenance.spec.ts`, and the authorised migrations in `f18-provenance.spec.ts` and `f19-provenance.spec.ts`. Only `.pnpm-store/` remains untracked and was never staged. Nothing was pushed, amended, rebased or merged; main is untouched.
