# AI-01R-F18 Remediation Report: source and claim provenance

Branch `feat/mvp-v1-1-ai-analysis`. Initial HEAD `30c48c0a2280c60e534cda8527302ad91a745ae2`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged; merge base equals it).

Status words: FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED / UNRESOLVED_OWNER_DECISION. Nothing here is independent verification, and AI-01 is not declared accepted. Governance is unchanged: AI-01 FINAL ACCEPTANCE HOLD, AI-02 HOLD, ADR-028 PROPOSED, LIVE_INFERENCE NOT_RUN.

## 1. Work packages

| WP   | Result          | Notes                                                                                                                                                                        |
| ---- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-A | FIXED           | `labels.ts` is the one registry for every source route and the claim-side hint. The cue-bound route now consults it.                                                         |
| WP-B | FIXED           | Candidate-bound status. Cross-sentence references are NOT handled (§19).                                                                                                     |
| WP-C | FIXED           | One numeric grammar and one numeral-integrity step for source and claim text; line breaks preserved.                                                                         |
| WP-D | PARTIALLY_FIXED | The last clause of a row that ends in U+2026 grounds nothing. It is a heuristic: it does not prove upstream truncation, and `...` written with three dots is not recognised. |
| WP-E | FIXED           | One gate for every numeric role; damaged-date signature; F6 N5-B migrated as approved. F15 `Fan-1-A` and `Run \| 2026-1-13` stayed valid unchanged.                          |
| WP-F | FIXED           | Observation, hypothesis and recommendation scoped separately. Numberless negation and the summary/limitation fields are not covered (§19).                                   |
| WP-G | PARTIALLY_FIXED | Numeric dates (slash, ISO, day-month-year with dashes) are rejected in observations and in `$.summary`. Limitations, hypotheses and month-name dates are not (§12, §19).     |

## 2. RED reproductions on `30c48c0` (FakeProvider, synthetic)

Claim `Measured voltage 24 V.` unless noted. All VALID before; REJECTED after.

| Blocker | Source or claim                                                                                                               | After (exact code)           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 1       | `Measured DTS 24 V`, `Measured Foo 24 V`                                                                                      | `FABRICATED_MEASUREMENT`     |
| 2       | `No device in the test setup measured voltage 24 V.`, `…was explicitly marked unavailable.`, `Voltage: 24 V (hypothetical)`   | `FABRICATED_MEASUREMENT`     |
| 2       | `Estimated`, `Predicted`, `Simulated voltage: 24 V`, `Voltage would read 24 V when enabled.`, `Voltage: 24 V (test value, …)` | `FABRICATED_MEASUREMENT`     |
| 3       | claims `1  /  4 V`, `1 / (4) V`, `(1)/4 V`, `1<ZWSP>/4 V`                                                                     | `UNSUPPORTED_NUMERIC_SYNTAX` |
| 3       | source `3/4 of +8 V`, `of -8 V`, `of + 8 V`, `of (8) V`, claim `8 V`                                                          | `FABRICATED_MEASUREMENT`     |
| 4       | line cut at 300 characters ending `…24…` (and `24 V…`, `2.5`, `3/4`), claim `Measured voltage 24.`                            | `FABRICATED_MEASUREMENT`     |
| 5       | `ZZ \| 2026-XX-13 \| 07:16:00 \| PS1 voltage 48 V \| …`                                                                       | `FABRICATED_MEASUREMENT`     |
| 5       | `7A \| 07:16:00 \| PS1 error count 48 \| …` (count), `…PS1 sensor 0x2C…` (hex), `…PS1 slot 48…` (role-less)                   | `FABRICATED_MEASUREMENT`     |
| 6       | evidence `Measured voltage 24 V.`, claims `Voltage 24 V was not measured.`, `No voltage of 24 V was recorded.`                | `QUANTITY_ROLE_MISMATCH`     |
| 7       | claims `…measured on 12/13/2026.`, `…24 V on 2026/12/13.`, ISO form, and the same date as the cited evidence                  | `UNSUPPORTED_NUMERIC_SYNTAX` |

The new spec `f18-provenance.spec.ts` was written first: 21 of its 30 initial tests failed on `30c48c0` (the 9 that passed were positive controls and two weak tests, which were strengthened afterwards).

## 3. Unified labels and dimensions (WP-A)

`labels.ts` holds the closed registry (voltage, temperature, power, current, time, rate, speed, frequency, data and percent families, with hardware aliases such as Vcore, Vcc*, DTS, Tj, Tcase, Tctl, Tdie and compound sensor names like `P0_DTS_Margin`). It is internal; no public type. It is read by:

- the cue-bound route (`cueLabelReason`, in `measurements.ts`): the last non-filler word between the cue and the number must be registered and fit the unit; an unregistered word fails closed (`LABEL_UNKNOWN`); a registered contradiction is `LABEL_UNIT_CONFLICT`; `Measured 24 V` leaves the unit to decide; a label before the cue (`Temperature measured 48 V`) can contradict but is not required;
- the cue-after route (registered contradiction only), assignment, equals, aligned pipe, terse and abbreviated routes (`reading-admission.ts`), and the strict SEL event (same lexer);
- the claim-side numeric hint (`hintOfWord`). Ambiguous words (`load`, `usage`, `utilization`, `rail`) are never hints and never decide a cue label next to a registered quantity word.

Results: `Measured DTS 24 V`, `Measured Foo 24 V`, `Measured temp 24 V`, `Temperature: 24 V`, `Voltage: 24 C`, `Foo: 24 V` are withheld; `Measured DTS 24 °C`, `Measured voltage 24 V`, `Measured 24 V`, `CPU0 Vcore = 1.08 V`, `PSU0 Voltage | 12.1 V`, `Fan speed: 3000 RPM`, `temp 71 C volt 12.1 V time 812.3 s` and the strict SEL event reading stay VALID. A generated matrix of 11 labels x 7 units (plus 7 unlabelled forms) agrees with an independent oracle. The separate hardware-topic contract was not changed; its false negative is recorded in §19.

## 4. Candidate-bound status (WP-B)

A status word withholds a candidate (sticky `UNDETERMINED`, reasons `NEGATED_READING`, `UNAVAILABLE_READING`, `HYPOTHETICAL_READING`, `ESTIMATED_READING`) only when it belongs to it:

- before the value, within its clause: any negator not inside a prepositional phrase (`No device … measured voltage 24 V` yes; `at no load` no), and any status word;
- after the value, up to the first preposition that introduces no support word (`with no errors`, `at no load` end the zone; `without a measured value` does not), an open parenthesis where the next candidate begins, or the next quantity word: a predicate negator, a quantifier negator followed by a support word, and any status word that does not pre-modify the next field;
- the nearest candidate owns the word: `Measured voltage 24 V estimated current 3A` withholds the 3A, not the voltage;
- a pipe cell next to the value that is itself a status cell (`not measured`, `n/a`, `simulated`) or a negated label (`No voltage`) withholds it; a label that only mentions a prepositional phrase does not.

Only candidates with a unit or a role are status-bearing, so `Slot 2 was not found` keeps its slot number. `calculated`, `computed`, `may`, `might`, `could` and `should` are not status words. Every route sees the same sticky verdict, including the admission shapes (`Voltage = 24 V (simulated)`, `Voltage | 24 V | estimated`). Positives stay VALID: `Voltage not measured. Measured voltage 24 V.`, `…24 V with no errors.`, `…24 V at no load.`, `…24 V, no errors.`, and an independent reading in another citation (the claim citing the negated item gets `MEASUREMENT_NOT_IN_CITED_EVIDENCE`).

## 5. Source and claim numeric grammar (WP-C)

One grammar (`FRACTION`, `OPERAND`, `DEPENDENT_OPERAND`) and one preprocessing step (`claimNumericText`, shared with `sanitizeText`'s marker) read both sides. An operand is a number with an optional sign and one optional bracket either side; up to three whitespace characters may stand around the slash (ASCII, U+2044, U+2215, and U+FF0F after NFKC); `N out of M` and the operand after `of`/`out of` (with an optional filler word, sign or bracket) belong to the expression. A claim passes the same hidden-character marking as the source; line breaks are preserved, so `Measured voltage:\n-\n24 V.` stays `AMBIGUOUS_SIGNED_QUANTITY`. Verified for 22 expression forms on both sides (scanner and runner), plus `¼`. Preserved: `MB/s`, `GT/s`, `DIMM_A1/DIMM_B1`, `/dev/nvme0n1`, `Fan1/2`, bare slash dates, independent neighbours across `, ; . | and`. Issue code: `UNSUPPORTED_NUMERIC_SYNTAX` in claims, `FABRICATED_MEASUREMENT` for a component used as a claim.

## 6. Upstream cutoff (WP-D)

Evidence cuts a line at 300 characters and appends U+2026; the Diagnostics snapshot carries no truncation flag. A region that ends in U+2026 (upstream cut, local 600-character cap, or an authored ellipsis) withholds every candidate that starts in its last clause (the text after the last `. ; , ! ? |` or `and/but/while/whereas`). Negative: `245 V` cut to `24…`, `24 V…`, mid-decimal, mid-fraction, a lost `was marked unavailable`, and a short authored `24…`. Positive: an earlier sentence on the same line, a previous line, a later line, an unrelated reading in the item, and an uncut long line. Local `textCut` composes (a sweep over 27 pad lengths, at least 10 of which cut the item). This does not prove upstream provenance and Evidence is unchanged.

## 7. SEL gate (WP-E)

`mayGround` is the only admission point in `sourceQuantities` for READING, COUNT, THRESHOLD, REFERENCE, role-less and hexadecimal values: strict rows give the event field only, `SEL_SUSPECT` gives nothing, an aligned-only row gives a value alone in its own cell for every role, plain rows are unchanged. A date-shaped field that holds placeholder characters (`2026-XX-13`) is a damaged-date signature whatever the id (`ZZ`, `?A`, `7A`, `Run`). Generated grid: 4 sensor shapes (reading, count, hex, role-less) x 4 ids x 7 dates x 4 clocks x 4 tails = 1,784 runner rows, none grounds. Controls VALID: strict event reading, threshold and count; `Rail | 07:16:00 | Voltage | 12 V`; `Run | 2026-1-13 | 10:00:00 | Voltage | 12 V`; `srv01 | 07:16:00 | kernel: EDAC read 4890 MB on DIMM_A1 | note`; `Host | 10:00:00 | Memory error count 45 | ok`; a value alone in its cell with a compatible label.

## 8. F6 N5-B migration (Owner approved)

Row `12 | Memory error count 45 | 10:00:00 | Sensor | ok | Asserted`, claim `The memory count was 45.`: before F18 not `FABRICATED_MEASUREMENT` (the embedded count grounded); after F18 `REJECTED` with `FABRICATED_MEASUREMENT`. The original assertion was kept in context in `f6-remediation.spec.ts` and replaced by the negative one with its comment; paired controls added (non-SEL host row VALID; a value alone in its own cell VALID as a role-less claim). The F17 spec that embedded the row was migrated the same way. Cost: a COUNT claim from a row that starts with a hexadecimal id and a clock cannot ground at all (a value alone in its cell grounds only a role-less claim: `0A | 10:00:00 | Memory error count | 45 | ok` gives `QUANTITY_ROLE_MISMATCH` for a count claim).

## 9. F15 and plain-table controls

`7A | Fan-1-A | 07:16:00 | PS1 | note` is still `PLAIN` (alignedOnly); `Run | 2026-1-13 | 10:00:00 | Voltage | 12 V` and `Rail | 07:16:00 | Voltage | 12 V` are plain and ground. No F15 assertion changed. Loss: an embedded reading or count in a row with a hex id and a clock (`7A | Fan-1-A | 07:16:00 | PS1 error count 48 | note`) no longer grounds.

## 10. Claim polarity (WP-F)

After the value and unit are grounded (so a missing value keeps `FABRICATED_MEASUREMENT`), a claim token whose eligibility is `UNDETERMINED` with a status reason is rejected as `QUANTITY_ROLE_MISMATCH`. Observations: every status; hypotheses: negated and unavailable only (`may`, `could`, an estimated value stay allowed); recommendations: exempt (`suggestedChecks[].purpose`). Positives: `Voltage 24 V was measured.`, `…measured. Current was not measured.`, `…, and no fault was reported.`, a numberless negation. `The voltage 24 V was unavailable.` in a hypothesis is rejected.

## 11. Claim dates (WP-G)

Claim scanning with `claimDates` (observations and `$.summary`) turns a slash date, an ISO date or a day-month-year date with dashes into one unsupported lexeme (`CLAIMED_DATE`), so the components cannot validate it and the same date in the cited evidence does not help. Source-side dates stay `NON_MEASUREMENT` metadata. Documented limitation: **AI-01 v1 does not validate factual event-date assertions in generated observations.**

## 12. Date limitations

Month-name dates (`December 13, 2026`) are not recognised: their numbers are checked as ordinary numbers, so the claim is accepted when the day and year occur as numbers in the cited evidence (tested and documented). Dotted dates (`13.12.2026`), dates in limitations and hypotheses, and clock times (`07:16:00`, grounded as colon numbers) are also unvalidated.

## 13. F-5 and server-log controls

F-5 `fio_seq_read … temp 71 C volt 12.1 V time 812.3 s` grounds; `CPU0 Vcore = 1.08 V`, `PSU0 Voltage | 12.1 V`, `Fan speed: 3000 RPM`, `P0_DTS_Margin: -2 °C`, `Measured temperature 24 C` (cue and unit agree), the strict SEL event, and a `host | clock | kernel: EDAC read 4890 MB on DIMM_A1 | note` line all stay VALID.

## 14. Generated tests

`f18-provenance.spec.ts` has 34 tests; generated: cue x label x unit matrix (77 + 7), status words x positions (8 x 5 plus negator forms), 23 expression forms on source and claim, a 27-length local-cut sweep, a 1,784-row SEL grid. Diagnostics tests: 538 (baseline 504).

## 15. Mutation results

36 mutants, mutated in place with the whole Diagnostics suite run and the sources restored byte for byte (`cmp`): **36 killed, 0 survivors, 0 declared equivalent.** History, so nothing is hidden: the first run killed 30 of 36 and showed survivors Y12, Y14, Y18, Y31, Y36 and a type-checked-out Y30. That exposed two vacuous tests (the recommendation and hypothesis scoping used wrong output field shapes) and missing cases; tests were fixed and added. Y12 (a closed parenthesis that holds a digit) was dead code, because digits of non-candidates never remain in the masked text, so I removed the branch and replaced the mutant by Y12b (open parenthesis at the next candidate). Final full run on the final code: 35 killed, Y11 survived because a test had changed what it covered; a test for the non-parenthesised pre-modifier was added and Y11 was re-run and killed. Mutants cover: unregistered cue label (Y1), label/dimension bypass (Y2, Y3, Y4, Y36), claim hint vocabulary (Y5), polarity bypass (Y6, Y7, Y8, Y9), hypothetical/unavailable/estimated promotion (Y10), nearest-candidate and parenthesis rules (Y11, Y12b), stickiness (Y13), bare numbers (Y14), claim preprocessing bypass (Y15), dependent operand (Y16, Y19), operand and spacing grammar (Y17, Y18), cut guard (Y20, Y21), SEL gate per role (Y22 to Y26), damaged date and aligned-only (Y27, Y28), claim polarity and scoping (Y29, Y30, Y31), date restriction (Y32, Y33, Y34) and status cells (Y35). Mutation testing shows the tests detect these faults, not that the rules are complete.

## 16. Quality gates (final tree)

| Command                                                             | Result | Notes                                                                     |
| ------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | PASS   | exit 0                                                                    |
| `pnpm format:check`                                                 | PASS   | exit 0                                                                    |
| `pnpm lint`                                                         | PASS   | exit 0                                                                    |
| `pnpm typecheck`                                                    | PASS   | exit 0                                                                    |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | PASS   | exit 0                                                                    |
| `pnpm check:architecture`                                           | PASS   | exit 0                                                                    |
| `pnpm check:structure`                                              | PASS   | exit 0                                                                    |
| `pnpm test`                                                         | PASS   | exit 0; 1,701 tests, 0 failed (baseline 1,667); Diagnostics 538 (was 504) |
| `pnpm build`                                                        | PASS   | exit 0                                                                    |

One intermediate Diagnostics run reported 3 failures while my own stale wait-loops were still running in the background. I stopped those processes by PID and the same tree then passed 538 of 538 repeatedly (single runs, plus the gate run). I could not name the three tests from that run, so the cause (load-sensitive timing) is NOT_VERIFIED.

## 17. Revisions

Validation Rules `sdris-ai-validation/20` (was `/19`). Record `/6`, Manifest `/5`, Prompt `/4`, Output Schema `/2` unchanged. No new public DTO, issue code or status. Manifest text changes in no case: the claim preprocessing is applied to claim text only.

## 18. Security, citations, idempotency, capacity

No change to screening, redaction, `run-analysis.ts`, limits, the provider, the cost module, Evidence, snapshot schema, DB, API, Web or the dependency matrix (the diff touches only `modules/diagnostics/src/domain` and specs). Simulated-only provenance, `store:false`, UNKNOWN retention, idempotency, finite accounting, raw digest exclusion, sparse arrays, declared-field projection, opaque references, citation isolation, 200 active/unresolved batches and 1,000 stored/in-flight results are covered by the unchanged existing suites, all passing.

## 19. Remaining false acceptances and known false negatives

- **NOT_FIXED, false acceptance:** a status stated in a different sentence (`Measured voltage 24 V. The reading was not valid.`) still validates. Bounded cross-sentence linking was not implemented.
- **NOT_FIXED:** `may`, `might`, `could`, `should`, `calculated`, `computed` and `approx` are not status words (by design); `three-dot ...` is not a cut marker; numberless negation is not a claim contradiction; limitations, summary hypotheses and month-name dates are not date-checked.
- **NOT_FIXED, hardware-topic contract:** `Measured DTS 24 °C` with a claim that says "temperature" fails `HARDWARE_TOPIC_NOT_IN_CITED_EVIDENCE` (a third vocabulary that this task excluded).
- **Conservative false negatives:** unregistered sensor names and cue labels (`Measured fan 3000 RPM`, `Measured Foo 24 V`); a cue more than three words before the number (`Measured voltage at no load: 24 V`); `3 A` with a space is not a unit (existing lexer behaviour); the last clause of a long line; embedded readings and counts in rows that start with a hex id and a clock; status words that really belong to the measurement but sit after an unrelated preposition; every date-bearing observation.
- **NOT_VERIFIED:** behaviour on real log corpora and on real Evidence excerpt streams.

## 20. Suggested Codex F18 review scope

1. `statusBefore` / `statusAfter` ownership (preposition guard, support words, quantity-word stop, open parenthesis) for a status word that is wrongly attributed or missed.
2. `cueLabelReason` and the ambiguous-word precedence.
3. Lexeme growth with signs, brackets, slash spacing and `of` operands, on source and claim, for a component that stays eligible.
4. `incompleteTerminalClause` clause boundaries and the authored-ellipsis cost.
5. The `mayGround` gate for every role, the damaged-date signature, and the F6 migration.
6. Claim-side scoping by field, and the date restriction scope.

## 21. Final Git status

Commits: `bb0daf0` (code and tests) and the report commit that follows it. Changed files: new `labels.ts` and `f18-provenance.spec.ts`; modified `measurements.ts`, `reading-admission.ts`, `sanitize.ts`, `source-structure.ts`, `validation.ts`, `revisions.ts`, `revisions.spec.ts`, `f17-provenance.spec.ts`, `f6-remediation.spec.ts`. Only `.pnpm-store/` remains untracked and was never staged. Nothing was pushed, amended, rebased or merged; main is untouched.
