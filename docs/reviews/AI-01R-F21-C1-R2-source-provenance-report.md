# AI-01R-F21-C1-R2 Source Provenance Remediation Report

Written for: the Engineering Owner and the Codex reviewer. Local implementation only. This report claims no independent verification, does not declare C1 Source Integrity accepted, does not authorize C2 and does not declare AI-01 Final Acceptance.

## 1. HEADs

- Initial HEAD: `1179044f724e25ca972490a6a1bc4e8970da7b1b` (verified; branch `feat/mvp-v1-1-ai-analysis`; frozen main and merge base `48d53e2454fff2e35798d2f16f57f4f757af5b65` verified).
- Final HEAD: the commit that records this report (see section 20): `c5b2c75` fix, `47e7280` test, `f497cec` docs, plus the follow-up formatting commit that fills in this section.

## 2. Inventory

- `modules/diagnostics/src/domain/measurements.ts`: header grammar (`HEADER_LABELS`, `HASH_HEADER`, revision parenthetical, `;` terminator), `unitLength`, `numeralThenUnit`, unit-aware `isTimesSign`, `operandBefore`, `danglingSeeds`, end-of-text `+`.
- `modules/diagnostics/src/domain/facts.ts`: aligned-only rows always quarantined (`EVENT_FIELD_UNRESOLVED`); the named-second-field exception is removed.
- `modules/diagnostics/src/domain/source-structure.ts`: `namedSecondField` removed (dead).
- `modules/diagnostics/src/domain/revisions.ts` / `revisions.spec.ts`: Validation Rules `/25`.
- Tests: new `f21-r2-provenance.spec.ts` (13 tests); migrated `f17-provenance.spec.ts`, `f21-facts.spec.ts`; comment/assertion update in `f21-r1-provenance.spec.ts`.
- No Evidence, Snapshot, DB, API, Web, provider, dependency or public DTO file changed.

## 3. RED to GREEN (RED captured at the R1 HEAD before any production edit; independently reproduced, not author-reported)

RED output: `scratchpad/red2-before.out` and `red2b`. Boundaries: lexer candidates, typed fact, index, FakeProvider runner.

| Case                                                                                                 | R1 HEAD (RED)                                  | R2                                                                     |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| A1 `Note 2; the previous reading was retracted.`                                                     | 24 V ADMITTED, VALID                           | 24 V withheld `UNAVAILABLE_READING`, REJECTED / FABRICATED_MEASUREMENT |
| A2 `Id 2: display reviewed.` + `The reading was invalid.`                                            | `2` ADMITTED role UNKNOWN, 24 V indexed, VALID | header INELIGIBLE `NUMBERED_METADATA`, index empty, REJECTED           |
| A3 `#2: ...`                                                                                         | same as A2                                     | same as A2 fixed                                                       |
| A4 `Note 2 (rev 3): ...`                                                                             | `3` INELIGIBLE, 24 V ADMITTED, VALID           | 24 V withheld, REJECTED                                                |
| B1 `1 V x 4 V`                                                                                       | `1 V` and `4 V` both ADMITTED                  | one FRACTION_SYNTAX lexeme, no fact, no index, both claims REJECTED    |
| B2 `1 V x +4 V`                                                                                      | both ADMITTED                                  | same                                                                   |
| B3 `1 V / -`                                                                                         | `1 V` ADMITTED, VALID                          | one lexeme, REJECTED                                                   |
| B4 `1 V * - V.`                                                                                      | `1 V` ADMITTED, VALID                          | same                                                                   |
| B5 `1 [V] / 4 V` (decision below)                                                                    | `1` and `4 V` ADMITTED                         | withheld whole, REJECTED                                               |
| C `7A \| Fan-1-A \| 07:16:00 \| Voltage \| 48 V` and the PS1 / note / Discrete / `07:16:30` variants | 48 V ADMITTED, VALID                           | QUARANTINED `EVENT_FIELD_UNRESOLVED`, REJECTED                         |

Note on A1 and A4: the failing ingredient was the terminator `;` and the revision parenthetical, not the `L6:` prefix (checked with and without the prefix).

## 4. Header grammar and limits

Grammar: LABEL [`#` | `no.`] NUMBER [`(` (`rev`|`revision`|`ver`|`version`|`v`) NUMBER `)`] [`)`] [`:` | `;`].

- Ordinal labels (anywhere in the text): the 23 from R1. Header-only labels (`id`, `index`, `seq`, `rev`, `revision`) and a bare `#N` are headers only at the START of a sentence or row. Mid-sentence `Record ID 2 was logged` keeps the existing identifier rules (an unanchored `id` changed two F15 count tests, so it was anchored; no F15 expectation was edited for that).
- Not headers: `#0x1F`, `#2A`, `Id 2 V`, `Id 2.5`, `Errors 2`, unknown labels (`Widget 2`), a number followed by a unit.
- Limits: a finite label list; any other label still counts as a possible measurement and ends the search (conservative: it can only lose an invalidation, not invent a reading).

## 5. Same-item window and sentence order

The R1 mechanism is unchanged (3-row cap, lexer 3-sentence bound, read-then-stop, pipe row ends the window, citation isolation). Tested across rows: retraction followed by a new measurement keeps the invalidation; a new measurement followed by its own retraction does not retract an unrelated earlier reading (also behind a header row); a retraction in another citation does not apply; an unrelated `fan reading was invalid` does not retract voltage.

## 6. Numeric ownership

A unit (plain, `[V]` or `(V)`) between an operand and its operator no longer detaches it: `isTimesSign` accepts a left operand with a unit, `operandAfter`/`operandBefore` skip one unit or bracketed unit, `danglingSeeds` skips a unit before the operator, and a trailing `+` at the end of text is an operator. Span coverage is asserted (`1 V x 4`, `1 V x +4`, `1 [V] / 4`, `1 V * ٣`). No arithmetic is evaluated. Bracketed units are a supported-grammar decision for OWNERSHIP only: the expression is withheld atomically (conservative).

## 7. SEL quarantine and the F15 migration

Every aligned-only row (SEL id, clock, at least four cells, no date) quarantines every value as `EVENT_FIELD_UNRESOLVED`. Authorized migration: the F15 positive `L5: 7A | Fan-1-A | 07:16:00 | Voltage | 48 V` in `f17-provenance.spec.ts` was VALID and is now REJECTED / FABRICATED_MEASUREMENT; the fixture is preserved, the original expectation and reason are in the test comment, and the migration is repeated in `f21-facts.spec.ts` (R1 had it VALID). The R1 spec dropped its Fan-1-A positive. Classifier tables (`PLAIN`, `alignedOnly`) are unchanged.

## 8. Positive controls kept (asserted)

Strict dated SEL reading, threshold and count; `Host | 10:00:00 | Address | 0x2C`; `Rail | 07:16:00 | Voltage | 12 V`; `Run | 2026-1-13 | 10:00:00 | Voltage | 12 V`; plain host COUNT (ADMITTED). Documented unchanged shape: a clock without seconds (`7A | PS1 | 07:16 | ...`) is not a SEL clock, so that row stays an ordinary table and VALID.

## 9. Metadata COUNT and admission

The R1 architecture is untouched. Tests: the count grounds only a COUNT claim, a header numeral does not become a reading, an unsafe count is INELIGIBLE and never indexed, and an INELIGIBLE header fact is not promoted into the index.

## 10. Mutations (13 executed, plus M12 re-run after a new assertion)

Applied to the working tree one at a time and restored from backup; the full Diagnostics suite ran for each (`mut2.json`).

| Mutant                                    | Result                                               | Observability                                                            |
| ----------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| M1 no `#` header                          | KILLED (4 R2)                                        | runner and scanner                                                       |
| M2 no `;` terminator                      | KILLED (2)                                           | runner and scanner                                                       |
| M3 no revision parenthetical              | KILLED (2)                                           | runner and scanner                                                       |
| M4 no `Id` header labels                  | KILLED (4)                                           | runner and scanner                                                       |
| M5 no unit before `x`                     | KILLED (3)                                           | runner, span, adversarial                                                |
| M6 no bracketed unit                      | KILLED (3)                                           | runner, span                                                             |
| M7 no unit skip in dangling scan          | KILLED (1)                                           | runner                                                                   |
| M8 trailing `+` not an operator           | KILLED (1)                                           | runner                                                                   |
| M9 aligned exception restored             | KILLED (19 total, 1 R2)                              | runner, F15/F17/F18                                                      |
| M10 header anchor off                     | KILLED (3; two F15 count tests)                      | runner and scanner                                                       |
| M11 header unit guard off                 | KILLED (3)                                           | runner and scanner                                                       |
| M12 `operandBefore` unit lookback off     | SURVIVED first; KILLED after adding a span assertion | scanner span only (the runner outcome is identical: REJECTED either way) |
| M13 `followingRows` break uses raw digits | KILLED (4)                                           | runner                                                                   |

Honest note: M12 is not a runner-level semantic kill. The C1 status-vocabulary survivors (`negator`, `valueNegation`) were not re-swept.

## 11. Gates (all executed)

`pnpm install --frozen-lockfile` 0; `pnpm format:check` 0; `pnpm lint` 0; `pnpm typecheck` 0; `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` 0; `pnpm check:architecture` 0 (253 files); `pnpm check:structure` 0; `pnpm test` 0 with 1,814 passing and 0 failing (399 root, 60 shared-kernel, 32 database, 651 diagnostics, 235 investigation, 69 evidence, 368 api; the expected 1,801 baseline plus 13); `pnpm build` 0.

## 12. Performance

Final code only (no baseline measured, so the relative cost is NOT_VERIFIED): 3 to 4 rows 0.16 ms per pass; 4,000-repeat adversarial chains (`1 V x `, `1 [V] / - `) 7 to 16 ms, nothing admitted; 5,000 header rows 59 ms. The adversarial spec asserts under 8 s.

## 13. Security and capacity

No credential, provider, store, idempotency, citation, redaction or capacity code changed; the suite covering N1/N2 and N7-N12 passes unmodified. Real inference: NOT_RUN. No dependency change.

## 14. Revisions

Validation Rules `sdris-ai-validation/25`. Record /6, Manifest /5, Prompt /4, Output Schema /2 unchanged. No contract file changed, so contract digests are unchanged by construction (the digests themselves were not recomputed: NOT_VERIFIED).

## 15. Conservative false negatives

Dateless SEL-fronted rows with a genuine name column (the former F15 positive) are now withheld; a connected unit expression is withheld whole; labels outside the finite list are possible measurements and end a retraction search.

## 16. Remaining source false acceptances

Out-of-vocabulary retractions; retractions beyond the window or the 300-character excerpt cutoff; the unquoted fourth-line invalidation; unknown labels (`Widget 2`); a date-only or timestamp prose number still an ADMITTED role-less fact; role-less `4 V` after `and` (lexer quirk, pre-existing); `A` is read as a dimension-only unit (`3 A` has an empty unit, pre-existing); a SEL-style row whose clock has no seconds is treated as an ordinary table.

## 17. Deferred C2 limits

Temporal and historical wording (`recently`, `in the past`), numberless factual claims, and claim-side grammar are untouched.

## 18. Real-log compatibility

NOT_VERIFIED (synthetic data only).

## 19. Recommended Codex review scope

1. The header grammar and the sentence-start anchor; 2. unit and bracket handling in `operandAfter`/`operandBefore`/`danglingSeeds` and the `x` rule; 3. over-capture risk of `unitLength` on real units (`GT/s`, `MB/s` are tested); 4. the F15 migration and the withdrawn exception; 5. that the retraction window and metadata COUNT paths are unchanged.

## 20. Final Git status

Branch `feat/mvp-v1-1-ai-analysis`; commits on top of `1179044`: `c5b2c75`, `47e7280`, `f497cec` and one report-formatting commit. Working tree: only untracked `.pnpm-store/`, never staged. No push, PR, merge, amend, rebase or deployment.
