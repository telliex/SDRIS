# AI-01R-F17 Remediation Report: end-to-end numeric and Reading provenance

Branch `feat/mvp-v1-1-ai-analysis`. Initial HEAD `614348cd357abbc891ab43b524f61f415ffb38d8`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged, merge base equal to it).

Status words are FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED / UNRESOLVED_OWNER_DECISION. Nothing here is independent verification, and AI-01 is not declared accepted. Governance is unchanged: AI-01 FINAL ACCEPTANCE HOLD, AI-02 HOLD, ADR-028 PROPOSED, LIVE_INFERENCE NOT_RUN.

## 1. Work packages

| WP  | Result          | Notes                                                                                                                                                                                         |
| --- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP1 | FIXED           | Closed label registry and unit/dimension compatibility (`reading-admission.ts`); RPM and IOPS are rates.                                                                                      |
| WP2 | FIXED           | Bounded polarity: preposed, postposed, parenthetical and value negation; sticky `NEGATED_READING`; negated labels and negating neighbour cells. Claim-side negation is NOT adjudicated (§19). |
| WP3 | FIXED           | One unsupported lexeme for spaced, U+2215, U+2044, vulgar and ratio-in-words fractions, their dependent operand, and a slash date with a unit.                                                |
| WP4 | FIXED           | Option C implemented: U+FFFD marker in `sanitizeText`, lexer taint that absorbs slash-connected operands, truncation taint. Tested at sanitizer, scanner and full-runner level.               |
| WP5 | PARTIALLY_FIXED | Placeholder date lexicon, hex-id and lost-date/clock cues, and an aligned-only tier. One residual shape stays PLAIN (§19). F6 and F15 pins unchanged.                                         |
| WP6 | FIXED           | 29 new tests, 30 of 30 mutants killed, Validation Rules `/19`, two authorised migrations.                                                                                                     |

## 2. RED reproduction on `614348c` (runner, FakeProvider, synthetic)

Claim `Measured voltage 24 V.` unless noted. Every row was VALID (accepted) before, except the one marked otherwise, and is REJECTED after.

| Blocker | Source                                                                                                                                                                                                          | Before                                               | After                                            |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------ |
| P1-A    | `Foo: 24 V`, `Foo = 24 V`                                                                                                                                                                                       | VALID                                                | REJECTED `QUANTITY_ROLE_MISMATCH`                |
| P1-A    | `Temperature: 24 V`, `Temperature \| 24 V`                                                                                                                                                                      | VALID                                                | REJECTED `QUANTITY_ROLE_MISMATCH`                |
| P1-B    | `Voltage 24 V was not measured.`, `No measured voltage 24 V was recorded.`, `(not measured)`, `could not be measured`, `was not observed`, `was never measured`, `without a measured value`, `: not available.` | VALID                                                | REJECTED `FABRICATED_MEASUREMENT`                |
| P1-C    | claim `Measured voltage 1 / 4 V.` and `1∕4 V` (U+2215) against separate readings                                                                                                                                | VALID                                                | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`            |
| P1-C    | claim `Measured voltage 12/13/2026 V.`                                                                                                                                                                          | VALID                                                | REJECTED `UNSUPPORTED_NUMERIC_SYNTAX`            |
| P1-C    | source `Measured size 3/4 of 8 GB.`, claim `Measured size 8 GB.`                                                                                                                                                | VALID                                                | REJECTED `FABRICATED_MEASUREMENT`                |
| P1-C    | source `Measured voltage 1 / 4 V.`, claim `Measured voltage 1.`                                                                                                                                                 | VALID                                                | REJECTED `FABRICATED_MEASUREMENT`                |
| P1-D    | source `Measured voltage 2<ZWJ> V.`, claim `2 V`                                                                                                                                                                | VALID                                                | REJECTED `FABRICATED_MEASUREMENT`                |
| P1-D    | source `1<ZWSP>/4 V` (the design prototype still admitted this), claim `4 V`                                                                                                                                    | rejected only by accident (`QUANTITY_ROLE_MISMATCH`) | REJECTED `FABRICATED_MEASUREMENT`                |
| P1-E    | `7A \| unavailable \| 07:16:00 \| PS1 voltage 48 V \| Discrete state changed \| Asserted`                                                                                                                       | PLAIN, VALID                                         | `SEL_SUSPECT`, REJECTED `FABRICATED_MEASUREMENT` |
| P1-E    | `7A \| 07:16:00 \| PS1 voltage 48 V \| Discrete state changed` (no date, no `#0x`, no direction)                                                                                                                | PLAIN, VALID                                         | aligned-only, REJECTED `FABRICATED_MEASUREMENT`  |

## 3. Closed label registry and unit/dimension results

Internal, no public type. The LAST word of a label must name a registered quantity whose dimensions include the unit's dimension. A hardware sensor name written as one token (`P0_DTS_Margin`, `CPU-Temp`) names the quantity of its registered parts when they agree; two different quantities in one name name none.

| Family      | Words                                                                                       | Unit dimensions   |
| ----------- | ------------------------------------------------------------------------------------------- | ----------------- |
| VOLTAGE     | volt(s), voltage, vcore, vcc*, vdd*, vddq, vbat, vin, vout, vsa, vpp, vtt, vbus, vref, rail | VOLTAGE           |
| TEMPERATURE | temp(s), temperature, thermal, dts, tj, tcase, tctl, tdie, inlet, exhaust, ambient          | TEMPERATURE       |
| POWER       | power, pwr, watt(s), wattage                                                                | POWER             |
| CURRENT     | current, amp(s), amperage, iout                                                             | CURRENT           |
| TIME        | time, duration, latency, uptime, delay, timeout, elapsed                                    | TIME              |
| RATE        | throughput, bandwidth, rate                                                                 | RATE              |
| speed       | speed                                                                                       | RATE or FREQUENCY |
| FREQUENCY   | frequency, freq, clock                                                                      | FREQUENCY         |
| DATA        | size, capacity                                                                              | DATA              |
| PERCENT     | load, utilization, usage                                                                    | PERCENT           |

`load`, `speed`, `rail`, `power` and `capacity` are listed with the narrowest dimensions they can carry, so they ground only with a compatible unit. A generated matrix of 14 labels x 8 units x 5 shapes (colon, equals, pipe both directions, terse) agrees with an independently written oracle. Unknown labels fail closed. RPM and IOPS now map to RATE (`dimensionOfUnit`). A cue-bound reading whose unit contradicts the quantity word before the number (`Measured voltage 24 C`) is withheld with `LABEL_UNIT_CONFLICT`.

## 4. Affirmative and negated readings

Scanner level: each negated form yields eligibility `UNDETERMINED` reason `NEGATED_READING` (sticky; admission is never consulted). Runner level: each form rejects both `Measured voltage 24 V.` and `The device recorded a 24 V reading.`. Positive controls stay ELIGIBLE READINGs: `Measured voltage 24 V.`, `Voltage not measured. Measured voltage 24 V.`, `Measured voltage 24 V, no errors.`, `Voltage 24 V was measured.`, and an independent affirmative reading in another citation (the claim citing it is VALID; the claim citing the negated item is rejected with `MEASUREMENT_NOT_IN_CITED_EVIDENCE`). A label that carries a negator (`No voltage 24 V`) and a pipe neighbour cell that negates (`Voltage | 24 V | not measured`) are withheld as well. Paths reviewed: ROLE_BEFORE, ROLE_AFTER, CUE_AFTER, R1-b/c/d/e admission, the shared SEL unit and the source index admission.

## 5. Slash and dependent operand results

One UNSUPPORTED lexeme each, with no quantity inside it: `1/4`, `1 / 4`, `1∕4` (U+2215), `1⁄4` (U+2044), `¼`, `12/24`, `10/100/1000`, `3/4 of 8` (operand included), `3 / 4 of 8`, `3 out of 4`, and `12/13/2026 V` (`DATE_WITH_UNIT`). A bare slash date stays `NON_MEASUREMENT`. Preserved: `MB/s`, `GT/s`, `Fan1/Fan2`, `DIMM_A1/DIMM_B1`, `/dev/nvme0n1`, `Fan1/2`. Independent neighbours stay quantities (`Measured voltage 5 V and 1/4 V` keeps `5V`; a clause boundary ends an expression). Source and claim use the same scanner. A claim that carries an unsupported expression is rejected with the existing `UNSUPPORTED_NUMERIC_SYNTAX`. No fraction arithmetic. Dates in claims: a bare date written in a claim is NOT checked against the evidence (unchanged; NOT_FIXED, documented, no new issue code).

## 6. Sanitizer before and after

| Input                           | Before F17 (sanitized text) | After F17               |
| ------------------------------- | --------------------------- | ----------------------- |
| `Measured voltage 2<ZWJ> V`     | `Measured voltage 2 V`      | `Measured voltage 2� V` |
| `1<ZWSP>24 V was measured`      | `1 24 V was measured`       | `1�24 V was measured`   |
| `1<ZWSP>/4 V`                   | `1 /4 V`                    | `1�/4 V`                |
| `Foo<ZWJ>Voltage`, `24 V<ZWJ>.` | spaces                      | spaces (unchanged)      |
| `1\n24 V`, `1\t24 V`            | `1 24 V`                    | `1 24 V` (unchanged)    |
| item cut inside `245`           | `...24…`                    | `...2�…` or `... �…`    |

`�` is U+FFFD, the replacement character the Evidence excerpt builder already writes for a control character. The provider-facing text still has every invisible character removed. The lexer treats a numeral that touches U+FFFD as one unsupported lexeme and grows it over connected digits, separators, the marker and a slash (with one optional space either side), so `1<ZWSP>/4 V`, `1<ZWSP> / 4`, `1 /<ZWSP>4` and `1<ZWSP>∕4` leave no eligible `4 V`.

## 7. Complete runner-level taint tests

Through sanitizer, manifest and validator, with exact codes: `2<ZWJ> V`, `1<ZWSP>24 V` (claims `24 V`, `1 V`, `124 V`), `1<BEL>24 V`, `1<LRM>24 V`, `1<ZWSP>/4 V` (claims `4 V`, `1 V`, `1`), a literal `1�24 V`, and `Voltage: 2<ZWJ> V` are all REJECTED `FABRICATED_MEASUREMENT`. Paired controls stay VALID: `24 V<ZWJ>.` and `Foo<ZWJ>Voltage: 24 V`. An independent reading beside a tainted numeral is preserved (`Measured voltage 2<ZWJ> V, measured current 3A.` grounds `Measured current 3A.`).

## 8. Truncation

Implemented in `sanitizeText`, not through `textCut`, so no manifest field is needed. When the cut falls inside a numeral the sanitizer keeps one character less and puts the marker before the ellipsis (length stays within `maxChars`). A numeral that ends exactly at the cut (next character is whitespace) is intact and unmarked. Runner level: `Measured voltage 24.` against an item cut inside `245` is REJECTED `FABRICATED_MEASUREMENT` (before: `VALID_WITH_WARNINGS`); an intact reading earlier in the same item still grounds and still carries only `TRUNCATION_NOT_ACKNOWLEDGED`.

## 9. SEL classification results

| Shape                                                                                                                         | Result                                   |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Date `unavailable`, `Unknown`, `n/a`, empty (hex id, 4+ cues)                                                                 | `SEL_SUSPECT`                            |
| Over-width hex id, malformed clock, empty clock, shifted fields, extra delimiter, direction carrying `12 V`, mixed corruption | `SEL_SUSPECT` or strict sensor metadata  |
| Missing Date column (hex id, strict clock in the next field)                                                                  | PLAIN + `alignedOnly`                    |
| Strict row                                                                                                                    | `SEL_STRICT`, event field only           |
| `Rail \| 07:16:00 \| Voltage \| 12 V`, `1 \| 07:16:00 \| Voltage \| 12 V`                                                     | grounds `12 V` (value alone in its cell) |

Generated grid: 5 ids x 7 dates x 5 clocks x 2 sensor fields x 4 tails (1,320 rows after the one documented exclusion) through the runner: no row leaks a value that only the sensor field carries, except the documented residual below. The Evidence parser was read only and is unchanged.

## 10. F6 and F15 historical conflict resolution

No blanket migration. The positional signature from the design was NOT adopted; a narrower structure was.

- **Reproduced first** on `614348c`: `7A | Fan-1-A | 07:16:00 | PS1 | note` is PLAIN (F15 pin); `12 | Memory error count 45 | 10:00:00 | Sensor | ok | Asserted` is not FABRICATED for the claim `The memory count was 45.` (F6 N5-B).
- **Concrete false acceptance** the classifier must stop: `7A | unavailable | 07:16:00 | PS1 voltage 48 V | ... | Asserted` and `7A | 07:16:00 | PS1 voltage 48 V | Discrete state changed` ground the sensor label as a reading.
- **Structural distinction**: the second field. A closed placeholder lexicon (`unknown`, `unavailable`, `n/a`, `none`, `null`, ...) marks a lost date; free text (`Fan-1-A`, `Memory error count 45`) does not. A row with a hexadecimal id and a strict clock but no further SEL structure stays PLAIN and is only restricted: an embedded reading, threshold or reference is withheld, while a COUNT, a value alone in its own cell and every non-hex-id row are untouched.
- **Result**: both pins pass UNCHANGED (their `kind` is still PLAIN, F6 still not FABRICATED). Status: FIXED, no `UNRESOLVED_OWNER_DECISION` migration needed. Legitimate behaviour lost: an embedded reading in a row that starts with a hex id and a strict clock (`7A | 07:16:00 | Measured voltage 12 V | note`), a conservative false negative.

## 11. F-5 positive control

`fio_seq_read threshold 5000 MB actual 4890 MB temp 71 C volt 12.1 V time 812.3 s`: temperature, voltage, time, threshold and actual all still ground (F16 and F17 tests). A unit contradiction inside one abbreviated field (`temp 71 V`) is withheld without affecting its neighbour (`volt 12.1 V`).

## 12. Independent valid server-log reading controls

Still VALID: `Voltage: 24 V`, `Voltage = 24 V`, `CPU0 Vcore = 1.08 V`, `PSU0 Voltage | 12.1 V`, `P0_DTS_Margin: -2 °C`, `CPU-Temp: 71 C`, `Fan speed: 3000 RPM`, `Throughput: 500 MB/s`, `Latency | 12 ms`, `Load: 85 %`, `kernel | 07:16:00 | Measured voltage 12 V | note`, `Run | 2026-12-13 | Measured voltage 12 V | note`, `12 | Memory temperature | 45 C | note | extra | more`, `90 C | Memory temperature | upper limit`, and the strict SEL event reading and threshold.

## 13. Historical assertion migrations (authorised only)

| Assertion                                             | Before    | After                                   | Rationale                                                     | Surviving paired control                         |
| ----------------------------------------------------- | --------- | --------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------ |
| F16 R1: `L5: x = 24 V` with `Measured voltage 24 V.`  | VALID     | REJECTED `QUANTITY_ROLE_MISMATCH`       | An unregistered label establishes no measurement role.        | `L5: voltage = 24 V` stays VALID                 |
| F16 WP3: `quantities('Measured voltage 3/4 of 8 GB')` | `['8GB']` | `[]`, one unsupported lexeme `3/4 of 8` | The operand of an unsupported fraction cannot ground a claim. | `quantities('Measured voltage 4 V')` is `['4V']` |

Not migrated: the F6 N5-B and F15 threshold assertions, and F16 `P0_DTS_Margin: -2 °C` (kept by the compound-sensor rule).

## 14. Mutation matrix

Run twice. First run, on the code before the formatting and lint fixes: 29 killed, 1 survivor (Z13). Second run, on the final code, after the Z13 test was added: 30 of 30 killed. Each mutant was applied in place, the full Diagnostics suite run, and the file restored byte for byte (verified with `cmp` against a snapshot). On the final code: 30 mutants, 30 killed, 0 survivors, 0 declared equivalent. The Z13 survivor was NOT equivalent: it was a missing test (a negated label such as `No voltage 24 V`), and a test was added.

| Mutant | Mutation                                                   | Killed by (first test)                            |
| ------ | ---------------------------------------------------------- | ------------------------------------------------- |
| Z1     | arbitrary label admission: registry check removed          | WP1 unregistered label (6 failing tests)          |
| Z2     | F16 survivor "Foo assignment": marker path unrestricted    | WP1 unregistered label (5)                        |
| Z3     | F16 survivor "label grammar": `LABEL_TOKEN` check removed  | WP1 unregistered label, `@@ Voltage: 24 V` (1)    |
| Z4     | F16 survivor "terse noun": terse path unrestricted         | WP1 unregistered label, `Rack 24 V` (4)           |
| Z5     | unit/dimension mismatch ignored                            | WP1 contradicted unit (4)                         |
| Z6     | pipe label compatibility ignores the unit                  | WP1 contradicted unit, generated matrix (2)       |
| Z7     | cue-bound contradictory hint allowed                       | WP1 `Measured voltage 24 C` (1)                   |
| Z8     | negation suppression (preposed negator ignored)            | WP2 scanner, runner, generated (3)                |
| Z9     | tail-negation bypass (`(not measured)`, `: not available`) | WP2 scanner, runner, generated (3)                |
| Z10    | postposed cue negation bypass                              | WP2 (4)                                           |
| Z11    | negation not sticky                                        | WP2 (4)                                           |
| Z12    | pipe neighbour negation ignored                            | WP2 runner, negated label (2)                     |
| Z13    | negated label admitted                                     | WP2 negated label (1)                             |
| Z14    | spaced slash operand splitting                             | WP3 (4)                                           |
| Z15    | U+2215 not a fraction slash                                | WP3 (2)                                           |
| Z16    | date-as-quantity exemption                                 | WP3 (2)                                           |
| Z17    | dependent operand leakage                                  | F16 WP3 (migrated), WP3 (3)                       |
| Z18    | ratio in words not a lexeme                                | WP3 (2)                                           |
| Z19    | sanitizer numeral taint removed                            | WP4 sanitizer, runner (2)                         |
| Z20    | slash-connected taint bypass                               | WP3 marker-separated, WP4 scanner, WP4 runner (3) |
| Z21    | lexer ignores the integrity marker                         | WP3, WP4 (3)                                      |
| Z22    | truncation mid-numeral not marked                          | WP4 truncation, runner (2)                        |
| Z23    | SEL placeholder lexicon reduced                            | WP5, generated (3)                                |
| Z24    | aligned-only tier ignored                                  | WP5 (2)                                           |
| Z25    | over-wide hex id not strong (SEL-to-PLAIN)                 | generated SEL grid (1)                            |
| Z26    | lost date and clock marker removed (SEL-to-PLAIN)          | generated SEL grid (1)                            |
| Z27    | RPM and IOPS not a rate                                    | WP1 aliases, RPM/IOPS (2)                         |
| Z28    | placeholder date not a date cue                            | generated SEL grid (1)                            |
| Z29    | aligned-only restriction removed                           | WP5 (2)                                           |
| Z30    | aligned-only tier not produced                             | WP5 (3)                                           |

Required mutations covered: arbitrary labels (Z1, Z2), label grammar bypass (Z3), terse-noun bypass (Z4), unit/dimension conflict (Z5, Z6, Z7), negated cue (Z8, Z10, Z11), negated tail (Z9), slash operand splitting (Z14, Z15), date-as-quantity (Z16), dependent operand (Z17), sanitizer taint removal (Z19, Z21, Z22), slash-connected taint bypass (Z20), SEL-to-PLAIN (Z23, Z25, Z26, Z28). The three F16 survivors are Z2, Z3 and Z4. They were not equivalent: each is killed by a named test. Mutation testing proves the tests detect these 30 faults only; it is not a proof of completeness.

## 15. Quality gates (final tree, before the report commit)

| Command                                                             | Result | Notes                                                                         |
| ------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | PASS   | exit 0, lockfile unchanged                                                    |
| `pnpm format:check`                                                 | PASS   | exit 0                                                                        |
| `pnpm lint`                                                         | PASS   | exit 0 (first run found 5 errors and 1 warning, all fixed)                    |
| `pnpm typecheck`                                                    | PASS   | exit 0                                                                        |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | PASS   | exit 0                                                                        |
| `pnpm check:architecture`                                           | PASS   | exit 0                                                                        |
| `pnpm check:structure`                                              | PASS   | exit 0                                                                        |
| `pnpm test`                                                         | PASS   | exit 0; 1,667 tests, 0 failed (baseline 1,638; Diagnostics 504, baseline 475) |
| `pnpm build`                                                        | PASS   | exit 0                                                                        |

The 29 additional tests are all in `f17-provenance.spec.ts`. `.pnpm-store/` is untracked and was never staged.

## 16. Public contract revisions

Validation Rules `sdris-ai-validation/19` (was `/18`). Record `/6`, Manifest `/5`, Prompt `/4` and Output Schema `/2` are unchanged. No new public DTO, issue status or issue code: every outcome uses `QUANTITY_ROLE_MISMATCH`, `FABRICATED_MEASUREMENT`, `MEASUREMENT_NOT_IN_CITED_EVIDENCE`, `UNSUPPORTED_NUMERIC_SYNTAX` or `DIMENSION_MISMATCH`. Manifest fingerprint and idempotency: the idempotency replay compares the fingerprint of the raw evidence snapshot, which is unchanged. The manifest and projection fingerprints change only for an item that holds an invisible character next to a digit or is cut inside a numeral; the in-memory idempotency scope never spans versions. No existing test depends on such text (the whole suite passes unmodified apart from the two authorised assertions); whether any real evidence contains it is NOT_VERIFIED.

## 17. Security, redaction, citations and capacities

Screening still runs on the raw strings with `stripInvisible`, built from the same character class as before (set unchanged); the sanitizer only adds U+FFFD. The raw sensitive original is never written to output. Simulated-only provenance, `store:false` immutable requests, UNKNOWN retention without retry, idempotency, finite accounting, raw digest exclusion, sparse arrays, declared-field projection, opaque references, citation isolation, the 200 active/unresolved batch limit and the 1,000 stored/in-flight result limit are untouched by this diff (no change to `run-analysis.ts`, the limits or the screening module). No Evidence, Snapshot, DB, migration, API, Web, provider, cost or dependency-matrix change.

## 18. Changed files and commits

`modules/diagnostics/src/domain/`: `measurements.ts` (polarity, hint conflict, slash and ratio lexemes, taint seeds), `reading-admission.ts` (registry, compatibility, negation, `aloneInCell`), `sanitize.ts` (marker and truncation), `source-structure.ts` (placeholder lexicon, hex-id and loss cues, aligned-only), `validation.ts` (aligned-only filter), `revisions.ts` and `revisions.spec.ts` (`/19`). Tests: `f17-provenance.spec.ts` (new), `f16-grounding.spec.ts` and `f16-structure.spec.ts` (the two authorised migrations).

Commits: `e567f1b` code and tests; the report commit follows it (hash in the final handover message).

## 19. Remaining false acceptances and known false negatives

- **NOT_FIXED, false acceptance (residual SEL shape).** A row with a NON-hexadecimal id and a non-exact, damaged date plus a clock and no SEL-only syntax (`ZZ | 2026-XX-13 | 07:16:00 | PS1 voltage 48 V | Discrete state changed`) stays PLAIN and its sensor field can ground. It is structurally the same as the F15 pin `Run | 2026-1-13 | 10:00:00 | Voltage | 12 V`; separating them needs an Owner decision on that pin. UNRESOLVED_OWNER_DECISION.
- **NOT_FIXED, claim-side negation.** A claim such as `Voltage 24 V was not measured.` or `No voltage of 24 V was recorded.` still validates against an affirmative source (`Measured voltage 24 V.`), because its number is grounded and the claim's own polarity is not interpreted. Verified by probe. Not authorised for semantic interpretation; UNRESOLVED_OWNER_DECISION.
- **NOT_FIXED, dates in claims.** A bare date in a claim is not compared with the evidence (unchanged capability gap; no issue code added).
- **Conservative false negatives (FIXED as designed, listed for review):** sensor names outside the registry (`P12V_STBY: 12 V`, `Foo: 24 V`); labels ending in a digit; `Measured voltage 24 V with no errors` (a negator within three words after the value withholds it); embedded readings in rows that start with a hex id and a strict clock; plain tables whose first cell is a hex-looking word (`Bad`, `Face`); a `3 A` written with a space is not recognised as a unit by the lexer (existing behaviour, not changed), so current readings ground only as `3A`; `24/7` and any slash expression in a claim.
- **NOT_VERIFIED:** behaviour on real log corpora (none were used); whether Evidence ever produces an excerpt line without an `L<n>:` marker (the newline-join form `Voltage\n24 V`).

## 20. Suggested Codex F17 review scope

1. The registry (`LABEL_FAMILIES`) and the compound-name rule for over-acceptance.
2. The polarity windows in `roleAndHint` (5 words before, 3 words after the value, cue-bound only) and the claim-side asymmetry.
3. Lexeme growth in `measurements.ts` (slash with one space, dependent operand, marker): look for a path that leaves an eligible operand.
4. `sanitizeText`: marker adjacency (`\p{Nd}` either side), truncation arithmetic, and that screening is unaffected.
5. SEL: the placeholder lexicon, `HEX_ID_ANY_WIDTH` strong cue, `lostDateAndClock`, and the aligned-only tier, against the two residuals above.
6. The two authorised migrations and the F6/F15 pins.

## 21. Final Git status

Branch `feat/mvp-v1-1-ai-analysis`; the tree is clean apart from the untracked `.pnpm-store/` (never staged). Nothing was pushed, no PR was created, nothing was amended, rebased or merged, and main was not touched.

Governance: AI-01 FINAL ACCEPTANCE HOLD. AI-02 HOLD. ADR-028 PROPOSED. LIVE_INFERENCE NOT_RUN. F17 independent review is required and has not happened.
