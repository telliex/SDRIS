# AI-01R-F19 Remediation Report: bounded grounding trust boundary

Branch `feat/mvp-v1-1-ai-analysis`. Initial HEAD `d137eba848cabb32971acd747c2d8505b512591b`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged; merge base equals it).

Status words: FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED / UNRESOLVED_OWNER_DECISION. Nothing here is independent verification, and AI-01 is not declared accepted. Governance is unchanged: AI-01 FINAL ACCEPTANCE HOLD, AI-02 HOLD, ADR-028 PROPOSED, LIVE_INFERENCE NOT_RUN.

The invariant this round enforces: an input outside the supported grammar must not become VALID because its unsupported syntax was split into separately matching numeric components.

## 1. Work packages

| WP   | Result | Notes                                                                                                                                                                                   |
| ---- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-A | FIXED  | The explicit label is a chain; admission uses the same chain. `Foo Voltage: 24 V` stays valid on purpose (§4).                                                                          |
| WP-B | FIXED  | Closed-vocabulary retraction sentence, immediately following sentence or row, one source item only.                                                                                     |
| WP-C | FIXED  | Slash, division and ratio signs, any bracket depth, one lexeme on source and claim. A hidden-character split that my own generated corpus found on the claim side is closed.            |
| WP-D | FIXED  | Complete tails after `, ; and but`, and cut tails of at least four letters. A shorter cut stays eligible (§17).                                                                         |
| WP-E | FIXED  | A value alone in a cell needs a neighbouring cell that names it (aligned-only rows: every role; any pipe row: hexadecimal literals).                                                    |
| WP-F | FIXED  | Same retraction semantics on claims. Limitations keep their F18 validation; no blanket exemption was added.                                                                             |
| WP-G | FIXED  | Finite recognizer for numeric and month-name dates; scheduling dates in recommendations are masked and nothing else is. Relative dates and free-form phrases are unsupported by design. |

## 2. RED reproductions on `d137eba` (FakeProvider, synthetic)

All seven independent findings were reproduced before any source change (one probe batch of 94 observation and output-field cases (72 and 22), scratch workspace). Claim `Measured voltage 24 V.` unless noted.

| Finding | Source or claim                                                                                                  | Before                                                               | After (exact code)                    |
| ------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------- |
| A       | `Measured DTS voltage 24 V`, `Foo: 24 V was measured.`, `Foo 24 V measured`, `Measured temperature voltage 24 V` | VALID                                                                | REJECTED `FABRICATED_MEASUREMENT`     |
| B       | `Measured voltage 24 V. The reading was not valid.` and four more retraction sentences, next-row form            | VALID                                                                | REJECTED `FABRICATED_MEASUREMENT`     |
| C       | claim `1 / ((4)) V`, `1⧸4`, `1╱4`, `1∶4`, `1÷4`, `1 / (((4)))`, `((1))/((4))`                                    | VALID                                                                | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX` |
| D       | `, correction: it was not measured`, `, retracted`, `, invalid`, `, not measured`, cut `…, corr…`                | VALID                                                                | REJECTED `FABRICATED_MEASUREMENT`     |
| E       | `7A \| 07:16:00 \| PS1 \| 0x2C \| …`, `PS1 \| 0x2C \| …`, `… \| PS1 \| 48 \| …`                                  | VALID                                                                | REJECTED `FABRICATED_MEASUREMENT`     |
| F       | observation and summary `Measured voltage 24 V. The reading was not valid.`, `Correction: it was not measured.`  | VALID                                                                | REJECTED `QUANTITY_ROLE_MISMATCH`     |
| G       | limitation `…on 12/13/2026.`; month-name dates when their numbers occur in the evidence                          | VALID                                                                | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX` |
| G       | recommendation `Recommend rerunning the test before December 20, 2026.`                                          | REJECTED `FABRICATED_MEASUREMENT` (a scheduling control that failed) | VALID                                 |

The new spec `f19-provenance.spec.ts` was written first: 23 of its first 25 tests failed on `d137eba`.

## 3. Label chain (WP-A)

The chain is the run of registered words directly before the number (fillers ignored). Every non-ambiguous word must measure the unit; an ambiguous word (`load`, `rail`, `usage`) is judged against its own dimensions and only when alone in the chain, never as a wildcard. An unregistered word ends the chain (a component name). An explicit label of unregistered words alone fails closed (`LABEL_UNKNOWN`), before the cue, after the cue or after `Label:`; a reading with no label word is unlabeled and the unit decides. Admission passes the whole label segment, so `DTS voltage: 24 V` and `DTS voltage | 24 V` are withheld there too (`QUANTITY_ROLE_MISMATCH`). Results: all required negatives rejected; all required positives VALID (`Measured 24 V`, `Measured DTS 24 °C`, `CPU0 Vcore = 1.08 V`, `PSU0 Voltage | 12.1 V`, `CPU0 Measured voltage 24 V`, `Power supply voltage: 24 V`, F-5, the strict SEL event). A generated matrix of every pair of 7 registered words x 7 units (343 combinations, on a before-cue and an after-cue form) agrees with an independent oracle.

## 4. Is `Foo` a qualifier? (the question you asked)

`Foo Voltage: 24 V` and `Measured Foo voltage 24 V` stay VALID: the unknown word qualifies a registered chain that follows it directly, exactly like `PSU0` or `Power supply`. `Foo: 24 V`, `Foo: 24 V was measured`, `Measured Foo 24 V` and `Rack 24 V measured` stay rejected: nothing registered follows the unknown word. This is not a general rule that an unknown prefix is harmless; it only applies when a registered word names the quantity. That choice is the Owner decision DA from the design (UNRESOLVED_OWNER_DECISION if you want it stricter).

## 5. Source retraction (WP-B)

A sentence is a retraction when every word is in a closed set (demonstratives, `reading`, `value`, `measurement`, `result`, copulas, status and correction words), it has no digit, and it holds at least one status or correction word. The referent is the immediately preceding sentence of the same item (or the previous row); if that sentence holds several readings all are withheld. The verdict is sticky, computed before any role path. Negatives: five retraction sentences plus `It was invalid.` and `The measurement was discarded.`, in the same row and on the next row, and through the admission shapes (`Voltage: 24 V.`, `Voltage = 24 V.`, `Voltage | 24 V` + next row). Positives: `The current reading was not valid.`, `The fan reading was invalid.`, `The temperature value was rejected.`, `The reading was valid.`, `The value was recorded.`, `The result was available.`, `The reading was invalid. Measured voltage 24 V.`, an independent reading after a retraction, and another cited item. A generated corpus (3 leads x 4 nouns x 6 statuses) confirms that one extra word (`fan`, `current`) breaks the reference.

## 6. Numeric expression ownership (WP-C)

The grammar: optional opening brackets, a signed number, then one or more of (whitespace and closing brackets, up to 40 characters; a slash from the list `/ U+2044 U+2215 U+29F8 U+2571 U+FF0F U+00F7 U+2236 U+2797`; whitespace, opening brackets and a sign, up to 40 characters; a number), then closing brackets. The 40-character bound is a fallback: whatever it matches is unsupported, so a nesting that is merely deeper than expected is still one lexeme. `of`/`out of` operands accept any bracket run, a sign and a filler word. The claim passes the same preprocessing as the source: hidden characters next to a digit become the marker, every other hidden character becomes a space, horizontal whitespace collapses, line breaks stay. Result: no numerator, denominator or dependent operand grounds anything. Generated corpus: 8 slash characters x depths 0 to 6 x 4 gaps x 3 signs = 672 scanner cases, each also asserting that the lexeme span covers the whole expression, plus hidden characters inside the brackets. Preserved: `MB/s`, `GT/s`, `DIMM_A1/DIMM_B1`, `/dev/nvme0n1`, `Fan1/2`, bare slash dates, independent neighbours across `, ; . and` and brackets.

## 7. Correction and cut tails (WP-D)

A tail after a comma, semicolon, `and` or `but` belongs to the previous reading when it is a retraction clause (same closed vocabulary). A cut row whose last tail is empty or the beginning (four letters or more, never `with`) of `correction`, `corrected`, `retracted`, `retraction`, `withdrawn`, `rescinded`, `invalid` or `invalidated` withholds the reading before it. NFKC turns U+2026 into three full stops inside the lexer, so the boundary calculation strips that marker first (tested). Negatives: all ten required tail forms, and every cut prefix of four letters or more. Positives: `, no errors`, `, current 3A` (both readings), `Measured voltage 5 V. Measured voltage 24 V, corr…` (the 5 V stays), another cited item, a cut after `fan`. The mutation harness showed that the prefix length bound (W9) and the trailing-dot strip (W10) are exercised.

## 8. SEL value cells (WP-E)

`mayGround` now also asks `adjacentNamesAValue`: the previous or next cell (never further) must end in a registered quantity word, a count noun (`count, errors, occurrences, failures, retries, total`) or an identifier-value noun (`slot, bay, port, channel, rank, id, address, offset, register, code, mask, index`). It applies to every role in an aligned-only row and to hexadecimal literals alone in a cell of any pipe row. `Event` and `Sensor` are not value-naming (my own generated grid caught `events` and I removed it from the list). Negatives: all rows listed in the authorization, plus a generated grid of 2 values x 2 fronts x 5 unnamed labels on both sides. Positives: `Rail | 07:16:00 | Voltage | 12 V`, `Run | 2026-1-13 | 10:00:00 | Voltage | 12 V`, `Host | 10:00:00 | Address | 0x2C`, `7A | 07:16:00 | Voltage | 48 V | note`, `7A | 07:16:00 | 48 V | Voltage | note`, `7A | 07:16:00 | Slot | 48 | note`, strict SEL reading, threshold and count, `Host | 10:00:00 | Memory error count 45 | ok`, and F15 `Fan-1-A` stays `PLAIN`. Capability lost: a bare value, and especially a bare hexadecimal, next to a cell that does not name a value (`PS1`, `Sensor`, `Note`) no longer grounds anywhere in a pipe table.

## 9. Claim-side invalidation (WP-F)

The claim scanner uses the same functions, so a claim token followed by a retraction sentence or tail is `UNDETERMINED` and, after the value and unit are grounded, rejected with `QUANTITY_ROLE_MISMATCH`; a missing value keeps `FABRICATED_MEASUREMENT`. Observation, summary and limitation are enforced as in F18 (a limitation that restates a retracted number is rejected, tested); a hypothesis keeps modal and estimated language but a clear factual contradiction is rejected; a recommendation is not checked. Positives: unrelated text, an independent reading, a numberless limitation, `The current reading was not valid.` as a limitation, a recommendation to re-measure, a hypothesis that says the value may be near 24 V.

## 10. Dates (WP-G)

The finite recognizer covers numeric slash, ISO, day-month-year with dashes, dotted dates, `Dec. 13`, `December 13, 2026`, `Sept 3rd, 2026`, `13 December 2026`, `13th of December`, `December 2026`. In observation, summary, hypothesis and limitation a recognised date is one unsupported lexeme (`UNSUPPORTED_NUMERIC_SYNTAX`), including when the evidence holds the same date. In a recommendation (`suggestedChecks[].purpose`, `missingEvidence[].description`) the date is masked as `SCHEDULED_DATE` and every other number is still checked (`Recommend rerunning at 99 V before December 20, 2026.` is rejected for the 99 V). Not recognised, by design: `yesterday`, `last week`, a bare month, free-form phrases, and a month name directly before a quantity with a unit (`May 24 V`). `may` is a date only next to a day or a year.

## 11. Historical migration inventory

Only the two authorised migrations changed: F17 `Voltage: 24 V, not measured` (before: REJECTED `QUANTITY_ROLE_MISMATCH`; after: REJECTED `FABRICATED_MEASUREMENT`, because the retraction tail makes the candidate ineligible at the source) and F18 month-name test (before: VALID by accident when the numbers occurred in the evidence; after: REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`). Both assertions keep their context and carry the before and after in a comment. No F5, F6, F15 or other positive was changed.

## 12. Tests

`f19-provenance.spec.ts` has 29 tests. Diagnostics: 567 (baseline 538). Repository: 1,730 (baseline 1,701). Generated cases: 343 chain pairs on two forms; 72 retraction sentences on three variants; 40 tail forms plus every cut prefix; 672 expression forms; a SEL value-cell grid; every date form in five output fields.

## 13. Mutation matrix

28 mutants applied in place, the whole Diagnostics suite run for each, sources restored byte for byte (`cmp` against a snapshot): **28 killed, 0 survivors, 0 declared equivalent.** First run: 26 killed, 2 survivors. W14 (leading bracket bound) first looked equivalent, because it only changed how many leading brackets the lexeme covers, but that is observable in the span, so I added a span assertion rather than argue equivalence; W27 (retraction applied to a bare record number) needed a test. Both were then killed. Covered: conflicting chain bypass (W1, W3, W4), unknown cue-after label (W2), ambiguous wildcard (W3), retraction disabled and overreach (W5, W6), tail dependency and cut prefix (W7 to W10), slash variants and over-depth brackets (W11 to W14, W16), claim normalisation (W15), SEL naming and plain hexadecimal (W17 to W19), claim invalidation and scoping (W20, W28), date recognizer, month names, dotted dates, `may`, month before a quantity and recommendation masking (W21 to W26), bare record numbers (W27). Mutation testing shows these faults are detected; it does not show completeness.

## 14. Quality gates

| Command                                                             | Result | Notes                                          |
| ------------------------------------------------------------------- | ------ | ---------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | PASS   | exit 0                                         |
| `pnpm format:check`                                                 | PASS   | exit 0                                         |
| `pnpm lint`                                                         | PASS   | exit 0                                         |
| `pnpm typecheck`                                                    | PASS   | exit 0                                         |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | PASS   | exit 0                                         |
| `pnpm check:architecture`                                           | PASS   | exit 0                                         |
| `pnpm check:structure`                                              | PASS   | exit 0                                         |
| `pnpm test`                                                         | PASS   | exit 0; 1,730 tests, 0 failed; Diagnostics 567 |
| `pnpm build`                                                        | PASS   | exit 0                                         |

## 15. Contracts and security

Validation Rules `sdris-ai-validation/21` (was `/20`). Record `/6`, Manifest `/5`, Prompt `/4`, Output Schema `/2` unchanged. No new DTO, issue code or status; no dependency edge. The diff touches only `modules/diagnostics/src/domain` and Diagnostics specs; screening, redaction, `run-analysis.ts`, limits, provider, cost, Evidence, DB, API and Web are untouched, and the existing N1, N2, N7 to N12, citation-isolation and capacity suites pass unchanged. No real inference.

## 16. Positive server-log controls

Still VALID: F-5 abbreviated log, `CPU0 Vcore = 1.08 V`, `PSU0 Voltage | 12.1 V`, `Fan speed: 3000 RPM`, `P0_DTS_Margin: -2 °C`, `Measured DTS 24 °C`, `Host | 10:00:00 | Memory error count 45 | ok`, `Host | 10:00:00 | Address | 0x2C`, `srv01 | 07:16:00 | kernel: EDAC read 4890 MB on DIMM_A1 | note`, the strict SEL event reading, threshold and count.

## 17. Remaining false acceptances, false negatives and unsupported forms

- **False acceptance:** a retraction that is not adjacent (an older sentence), outside the closed vocabulary (`That figure is dubious.`) or in another cited item; a correction word not in the list; a cut shorter than four letters (`, cor…`) and `, with…`; relative dates (`yesterday`) and free-form date phrases; an expression whose connector exceeds 40 characters, multiplication and arithmetic; numberless claims.
- **Conservative false negatives:** a tail made only of closed-vocabulary words after a comma, on a reading that was genuinely fine (`…24 V, not measured` on another subject); bare values beside unnamed cells; an unregistered explicit label (`Measured Foo 24 V`); a date quoted in a limitation; a month-name date that is really a quantity label.
- **Not changed, as authorised:** the hardware-topic limitation (a claim saying "temperature" against `DTS` evidence fails `HARDWARE_TOPIC_NOT_IN_CITED_EVIDENCE`); `3 A` with a space is not a unit; the limitation field keeps its F18 validation.
- **NOT_VERIFIED:** real log corpora and real Evidence excerpt streams.

## 18. Suggested Codex F19 review scope

1. `isRetractionClause`, `RETRACTION_VOCAB`, and the referent rule (`following` sentence, tail clause) for a word set that is too wide or too narrow.
2. `cueLabelReason` and `chainFitsDimension`: unknown qualifiers, ambiguous words, the after-cue three-word window.
3. `FRACTION` and the growth loop: a bracket, sign, whitespace or hidden-character form that still leaves an eligible component, on source and claim.
4. `isCutCorrectionTail` and the NFKC handling of the cut marker.
5. `namesAValue` vocabulary and the aligned-only and hexadecimal gates.
6. Date recognizer false positives (`May 13`, `Mar 24`), the unit lookahead, and recommendation masking.

## 19. Final Git status

Commits: `75c4af5` (code and tests) and the report commit that follows it. Changed files: `labels.ts`, `measurements.ts`, `reading-admission.ts`, `sanitize.ts`, `validation.ts`, `revisions.ts`, `revisions.spec.ts`, the new `f19-provenance.spec.ts`, and the two authorised migrations in `f17-provenance.spec.ts` and `f18-provenance.spec.ts`. Only `.pnpm-store/` remains untracked and was never staged. Nothing was pushed, amended, rebased or merged; main is untouched.
