# AI-01R-F21-C1-R1 Source Provenance Remediation Report

Branch `feat/mvp-v1-1-ai-analysis`. Synthetic data and FakeProvider only. This is not independent verification. AI-01 Final Acceptance is NOT declared. F21-C2 is NOT implemented. LIVE_INFERENCE: NOT_RUN. ADR-028: PROPOSED.

Status words: FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED / UNRESOLVED_OWNER_DECISION.

The independent F21-C1 review is not in the checkout (`docs/reviews` holds only the C1 implementation report). The exact reproductions of the authorization were used and are recorded in section 3.

| WP   | Result                                    | Notes                                                                                                                                                                                          |
| ---- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-A | FIXED                                     | Numbered metadata and timestamps no longer end or replace the retraction search; the I2 case is killed at the runner. Vocabulary-limited (section 17).                                         |
| R1-B | FIXED                                     | Hex, scientific and unit-bearing operands are owned before masking; dangling signs are owned. Operators outside the closed set stay unrecognised.                                              |
| R1-C | FIXED, with one UNRESOLVED_OWNER_DECISION | The unit-decimal exception is removed for dateless SEL-fronted rows. A free-text second field (`7A \| Fan-1-A \| ...`, and `PS1` in its place) is still read as an ordinary table (section 7). |
| R1-D | FIXED                                     | `occurrenceCount` is a metadata-origin COUNT fact through the same gate; `validation.ts` no longer reads it.                                                                                   |

## 1. Initial and final HEAD

Initial `a4f7d5e792a9ebcf33e5aa30ed51892c0cf2bff8` (verified). Main and merge base `48d53e2454fff2e35798d2f16f57f4f757af5b65` (verified). Final HEAD: the docs commit below. Nothing pushed.

## 2. Commits and changed files

| Commit | Description                                                                                                                                                                             |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| fix    | `fix(diagnostics): numbered metadata, expression ownership, SEL field provenance and metadata-origin count facts (validation rules /24)` (production, historical migrations, revisions) |
| test   | `test(diagnostics): F21-C1-R1 provenance regressions` (new spec, harness helper)                                                                                                        |
| docs   | this report                                                                                                                                                                             |

Production: `domain/measurements.ts`, `domain/facts.ts`, `domain/source-structure.ts` (one internal flag), `domain/validation.ts` (direct count entry removed), `domain/revisions.ts`. Versions: Validation Rules `/24`; Record /6, Manifest /5, Prompt /4, Output Schema /2 unchanged.

## 3. RED reproductions (before any production change, FakeProvider)

| Group  | Source                                                                                                                                      | Result before                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| A      | `L5: Measured voltage 24 V.` / `L6: Note 2: the previous reading was retracted.`                                                            | fact 24 V ADMITTED, `2` ADMITTED (indexed); `Measured voltage 24 V.` VALID, `The reading was 2.` VALID                                |
| A      | `Error 2: ...rejected.`, `Note 2: display reviewed.` + retraction row, `Reviewed at 10:00:00.` + retraction, `Row 7 reviewed.` + retraction | voltage VALID in all four (24 V ADMITTED)                                                                                             |
| A (I2) | `L6: The display was reviewed. The reading was invalid. Measured current 3 A.`                                                              | 24 V ADMITTED, VALID                                                                                                                  |
| B      | `0x1 / 4 V`, `1 V * 4 V`, `1 / - V`                                                                                                         | indexed: `0x1`, `4 V` / `1 V`, `4 V` / `1`; `Measured voltage 4 V.` VALID, `Measured voltage 1 V.` VALID, `Measured voltage 1.` VALID |
| C      | `7A \| 07:16:00 \| PS1 \| Voltage \| 48 V \| Discrete state changed`                                                                        | 48 V ADMITTED (READING_SHAPE_ADMITTED); VALID                                                                                         |
| D      | finding with `occurrenceCount: 2`, excerpt without a reading                                                                                | `The device logged 2 errors.` VALID through a direct entry built in `buildScope`, not through a fact                                  |

## 4. Numbered metadata interpretation (WP-R1-A)

A finite rule, source text only (`numberedMetadata` scan option, set by `facts.ts`): one of 23 singular labels (`note`, `error`, `err`, `warning`, `warn`, `step`, `row`, `line`, `item`, `entry`, `record`, `event`, `case`, `test`, `run`, `trial`, `attempt`, `section`, `page`, `ref`, `ticket`, `issue`, `footnote`) followed by an optional `#` / `no.` and a bare integer, with no unit, decimal or clock continuation after it (`Note 2 V`, `Row 2.5` stay measurements). The whole `Note 2:` label is blanked so the sentence after it is read on its own; the digits remain recorded as a `NUMBERED_METADATA` NON_MEASUREMENT candidate and an INELIGIBLE / `NUMBERED_METADATA` fact with role METADATA. `record` and `event` are not masked on the source side (an existing F15 expectation keeps `Record 12` as a number that exists but is no count); they and timestamps are only stepped over in the retraction search. The claim side is not touched (`Note 2 shows the voltage.` keeps its number). `previous / prior / preceding / earlier / last / above` are accepted as referent adjectives inside a retraction clause; a retraction word is still required and the cut-tail prefix rule does not use them. No other retraction vocabulary was added.

Window rule (`followingRows`): rows are appended and READ first; the window ends after a row whose text, once metadata is removed, still holds a digit, and at a pipe row. The lexer orders the sentences, so a retraction before a new measurement in the same row still binds backwards and a retraction after it binds to the new measurement.

## 5. I2 outcome

The original I2 mutant (row stop on any digit) is not reported as equivalent. Its distinguishing input is the row `The display was reviewed. The reading was invalid. Measured current 3 A.`: production before R1 returned VALID for the voltage, which was the defect. After R1 the voltage is withheld (`UNAVAILABLE_READING`, REJECTED `FABRICATED_MEASUREMENT` at the runner). Mutants M2 (stop on any digit, no metadata exemption) and M2b (generic digit stop before the row is read) are killed by R1 tests (section 11). Differential: retraction after the new measurement leaves the voltage VALID and withholds the current.

## 6. Numeric expression ownership (WP-R1-B)

Expressions are recognised on a view in which hexadecimal and scientific literals are digit runs, before either is masked; a literal inside an expression is owned by it and is neither masked separately nor a standalone hex candidate. A unit written after the left operand (`1 V * 4`) no longer detaches it (`operandAfter` skips one unit; `operandBefore` looks back over one unit word), and a sign or bracket after an operator must still be followed by a digit (`1 / - V` is dangling and owned). 9 sources (`0x1 / 4 V`, `1 V * 4 V`, `1 / - V`, `1e3 / 4 V`, `4 V / 1e3`, `1 V * 4e2 V`, `0x1 * 0x2 V`, `1 + 4 V`, `1 ^ 4 V`) x 5 operand claims: 45 / 45 REJECTED, one unsupported lexeme each, 0 facts, 0 indexed. Positive controls keep VALID: independent `1 V` and `4 V` rows, `-12 V`, `Address | 0x2C`, `GT/s`, `MB/s`, date and timestamp prefixes, `/dev/nvme0n1`. No arithmetic is evaluated.

## 7. SEL field alignment and the unit-decimal exception (WP-R1-C)

Disposition: the exception is removed for dateless SEL-fronted rows (`alignedOnly`) whose second field is a clock, a date, a placeholder, empty, or a damaged sensor number (`#0x`). Such a row grounds nothing (QUARANTINED, `EVENT_FIELD_UNRESOLVED`). The one structural exception is `namedSecondField` (new internal flag of `classifyRow`): the second field is a free-text name, so the clock stands behind a name column. This is the F15 `7A | Fan-1-A | 07:16:00 | Voltage | 48 V` shape the authorization requires to stay VALID; only a lone unit decimal is read there.

**UNRESOLVED_OWNER_DECISION:** `7A | PS1 | 07:16:00 | Voltage | 48 V | note` has the same structure as `Fan-1-A`, so a "shifted" row with a sensor name in the second field is still VALID. The two cannot be separated by a structural rule. Owner choice: keep the F15 positive control (current), or drop it and quarantine every dateless hex-fronted row.

Migrations (each prior VALID, now REJECTED `FABRICATED_MEASUREMENT`; plain controls preserved):

| File      | Fixture                                                                                  | Control kept VALID                         |
| --------- | ---------------------------------------------------------------------------------------- | ------------------------------------------ |
| f17       | `1 \| 07:16:00 \| Voltage \| 12 V` (moved to its own test)                               | `Rail \| 07:16:00 \| Voltage \| 12 V`      |
| f18       | `7A \| 07:16:00 \| Voltage \| 48 V \| Discrete`                                          | `Run`, `Host` rows                         |
| f19       | `7A \| 07:16:00 \| Voltage \| 48 V \| note`, `7A \| 07:16:00 \| 48 V \| Voltage \| note` | `Rail`, `Run`, `Host \| Address`           |
| f20       | the same two rows, in three places                                                       | `Rail`, `Run`                              |
| f21 facts | `7A \| 07:16:00 \| Voltage \| 48 V \| note`                                              | `7A \| Fan-1-A \| 07:16:00 \| ...` (added) |

The seven C1 migrations of the previous round were not reopened.

## 8. Metadata-origin typed fact model (WP-R1-D)

`SourceFact` gained `origin` (`EXCERPT_TEXT | TYPED_METADATA`), `metadataField`, `citation` (`findingId:<id>`, else test result, unparsed section or log), `span: null` for metadata and `fieldKind: META`. `metadataFactsOfItem` emits one fact per FINDING item when `occurrenceCount` is present: ADMITTED / `TYPED_METADATA_COUNT`, role COUNT, unit empty, when it is a non-negative safe integer; otherwise INELIGIBLE / `MALFORMED_METADATA_COUNT`. Absent or null makes no fact. It grounds a COUNT claim and nothing else (`Measured voltage 2 V.` REJECTED; the count of E2 does not ground a claim that cites E3). No public DTO changed.

## 9. Single admission and index path

`validation.ts` contains no reference to `occurrenceCount` and no second index entry (asserted by a test that reads the source). Every index entry is an ADMITTED fact: excerpt-derived or metadata-origin. Mutants M10 and M11 (non-ADMITTED facts indexed) are killed (section 11).

## 10. New regressions and historical migrations

`f21-r1-provenance.spec.ts`: 16 tests asserting lexer candidate, typed fact, index membership and runner outcome for each blocker. `f17-provenance.spec.ts` gained one migration test. Totals: Diagnostics 638 (621 + 17); repository 1,801 (1,784 + 17). Malformed or null counts cannot reach the runner: the snapshot is refused (`SnapshotValidationError`), which the spec asserts; the gate is exercised for them at fact level.

## 11. Mutation inventory (all executed, scratch copy)

| Mutant                                                | New R1 tests failing | Existing tests failing                               |
| ----------------------------------------------------- | -------------------- | ---------------------------------------------------- |
| M1 numbered metadata admitted as a reading (mask off) | 2                    | 0                                                    |
| M2 row stop on any digit                              | 1                    | 0                                                    |
| M2b original I2: digit stop before the row is read    | 2                    | 0                                                    |
| M3 window beyond the allowed rows (3 to 10)           | 1 (fact record)      | 1 (after the added assertion; first run killed by 0) |
| M4 hex masked before expression ownership             | 2                    | 13                                                   |
| M5 unit-bearing arithmetic released                   | 3                    | 0                                                    |
| M6 dangling sign ignored                              | 2                    | 0                                                    |
| M7 unproven aligned decimal admitted                  | 1                    | 6 (the migrated fixtures)                            |
| M8 metadata count admitted without validation         | 1                    | 0                                                    |
| M9 metadata fact removed                              | 2                    | 6                                                    |
| M9b metadata citation removed                         | 1                    | 0                                                    |
| M10 ineligible candidate re-promoted in the index     | 2                    | 23                                                   |
| M11 runner index gate loosened                        | 7+                   | not counted                                          |
| M12 referent words not a retraction                   | 2                    | 0                                                    |
| M13 timestamps do not step over in the search         | 1                    | 0                                                    |
| M14 damaged sensor number counted as a name           | 1                    | 0                                                    |
| M15 metadata label not blanked (digits only)          | 2                    | 0                                                    |

Survivors: none among the 17 executed mutants. Observability caveats, not hidden: (a) M3 has no runner-level effect, because the lexer's own three-sentence bound caps the search first; it is killed only at the fact record (`integrity.windowRows`), and the first R1 run did not kill it until that assertion was added; (b) M9b (citation) is observable only in the fact record; (c) M8 is observable only at fact level because a malformed count cannot reach the runner. The C1 status-vocabulary sweep was not repeated; its survivors (`negator`, `valueNegation`, unreachable) stand. No vocabulary-wide coverage is claimed.

## 12. Quality gates

| Command                                                   | Result | Notes                 |
| --------------------------------------------------------- | ------ | --------------------- |
| `pnpm install --frozen-lockfile`                          | PASS   | exit 0                |
| `pnpm format:check`                                       | PASS   | exit 0                |
| `pnpm lint`                                               | PASS   | exit 0                |
| `pnpm typecheck`                                          | PASS   | exit 0                |
| `tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | PASS   | exit 0                |
| `pnpm check:architecture`                                 | PASS   | 252 files, 0 notes    |
| `pnpm check:structure`                                    | PASS   | exit 0                |
| `pnpm test`                                               | PASS   | 1,801 / 1,801, 0 fail |
| `pnpm build`                                              | PASS   | exit 0                |

## 13. Performance and capacity

Final code: 20 items x 3 rows in 2.3 ms per pass; a 30,000-character malformed expression (`1 / `, `0x1 * `, `1 V * ` repeated) in 3 to 16 ms, no admitted fact. A baseline comparison against `a4f7d5e` was NOT measured: NOT_VERIFIED for the relative impact. The 200-batch and 1,000-keyed-result capacity tests are in the passing suite.

## 14. Security and public-contract verification

No change to a public DTO, issue code, status, Output Schema, Evidence parser or snapshot schema, database, API, Web, provider, cost or dependency. `check:architecture` passes, so no Diagnostics-to-Evidence import. N1/N2 and N7-N12 tests (screening, redaction, provenance, immutable requests, accounting, capacity, citation isolation, idempotency) are in the passing suite. Revisions: `/24` only.

## 15. Positive server-log controls

Plain tables (`Rail`, `Run`, `Host | Address | 0x2C`, `Host | Memory error count | 45`), strict dated SEL event readings, `Fan-1-A`, independent `1 V` and `4 V`, signed readings, `GT/s`, `MB/s`, paths and date prefixes, a later affirmative measurement, an unrelated fan invalidation, and a count of an independent item stay VALID. Real-log behaviour: NOT_VERIFIED.

## 16. Conservative false negatives

Newly rejected: a dateless hex- or numeric-fronted row with a clock in its second field, even when the unit and label are right (five test files migrated); any reading followed within three rows by a retraction that follows numbered metadata; unit-bearing operands joined by `*`, `/`, a spaced `+`, `x`, `^` or the division and multiplication signs are one unsupported lexeme (a spaced hyphen is not an operator, so `Measured voltage 12 V - 3 V.` still reads two quantities, checked); a malformed typed count grounds nothing.

## 17. Remaining source false acceptances

- `7A | PS1 | 07:16:00 | Voltage | 48 V | note` (UNRESOLVED_OWNER_DECISION, section 7).
- A numeral label outside the 23 labels (`Ticket` is covered, `Id 2`, `No. 2`, `Ref.` variants without a number, `#2`) still ends the search and is read as a measurement.
- Out-of-vocabulary retraction wording, a retraction beyond the three-row / three-sentence window, a retraction in an unquoted line, a cut beyond character 300 (unchanged from C1).
- A prose timestamp (`Reviewed at 10:00:00.`) is still an ADMITTED role-UNKNOWN fact; it is only stepped over in the search.
- Lexer quirk seen while probing, not changed: `Measured voltage 1 V, current 4 A.` reads `4 A` as role-less (`QUANTITY_ROLE_MISMATCH`), while the same text in a separate clause is VALID.

## 18. Deferred claim-side limitations

Unchanged and not validated: `recently`, `in the past`, historical statements in recommendation purpose, numberless historical assertions, out-of-vocabulary retractions, upstream truncation beyond visible excerpts. F21-C2 is not implemented.

## 19. Suggested Codex R1 review scope

1. `numberedMetadata` labels and the unit / decimal guards; the `record` / `event` exception.
2. `followingRows` read-then-stop and the lexer's sentence order (A3, A4 and the differential).
3. `operandAfter` / `operandBefore` unit gap, `danglingSeeds` and the hex restore, for over-capture (e.g. `12 V - 3 V`, `3 GT/s / 2`).
4. `namedSecondField` and the PS1 / Fan-1-A decision; the six migrated fixtures.
5. `metadataFactsOfItem`: the only count path; `validation.ts` carries none.
6. Referent adjectives in `isRetractionClause`.

## 20. Final Git status

Three local commits on `feat/mvp-v1-1-ai-analysis` on top of `a4f7d5e`; only untracked `.pnpm-store/` remains (never staged). One incident: a `git stash` was run by mistake to take a baseline timing and was popped immediately; the tree was verified afterwards (638 / 638 Diagnostics tests). No push, PR, merge, rebase or amend. Stopping for review.
