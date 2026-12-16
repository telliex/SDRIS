# AI-01R-F21-C1 Thin Typed-Fact Implementation Report

Branch `feat/mvp-v1-1-ai-analysis`. Synthetic data and FakeProvider only. Nothing here is independent verification. AI-01 Final Acceptance is NOT declared. F21-C2 (claim grammar) is NOT implemented. LIVE_INFERENCE: NOT_RUN. ADR-028: PROPOSED.

Status words: FIXED / PARTIALLY_FIXED / NOT_FIXED / NOT_VERIFIED / UNRESOLVED_OWNER_DECISION.

## 0. Work package classification

| WP  | Result                    | Notes                                                                                                                                                                                                                                |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A   | FIXED                     | One internal fact record and one admission gate (`domain/facts.ts`); the quantity index is derived from it.                                                                                                                          |
| B   | FIXED                     | Expression ownership happens before numeric masking; source and claim share the lexer.                                                                                                                                               |
| C   | FIXED (bounded)           | Same-item retraction crosses up to 3 rows and 3 sentences. Residual: A9 and A10 (four neutral rows / numeral-bearing retraction rows).                                                                                               |
| D   | PARTIALLY_FIXED           | Cut rows withhold the reading before them. A retraction beyond character 300 of a cut row, or in an unquoted line, is undetectable without upstream truncation provenance. `tailOmitted` is internal evidence only (Owner decision). |
| E   | FIXED, 7 test migrations  | Strict SEL / pipe role-family quarantine. Design choice flagged in §9: a unit-bearing decimal beside a compatible label stays admitted.                                                                                              |
| F   | FIXED for reachable lists | Table-driven over a pinned vocabulary at three boundaries. `negator` and `valueNegation` are unreachable (§10).                                                                                                                      |
| –   | UNRESOLVED_OWNER_DECISION | Claim-side temporal and out-of-vocabulary retraction cases (§17).                                                                                                                                                                    |

## 1. Initial and final HEAD

Initial `d41dae448640ea00c31cc5bc0cde0511f1d2c07b` (verified). Final: the `test(diagnostics)` commit listed in §2 (plus the docs commit that adds this file). Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (verified, also the merge base). Nothing pushed.

## 2. Changed files and local commits

| Commit    | Description                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------- |
| `82412dc` | feat(diagnostics): typed-fact gate, expression ownership, cross-row retraction (validation rules /23) |
| `28cac31` | test(diagnostics): F21-C1 fact, ownership, retraction, SEL and status-vocabulary specs                |
| docs      | this report                                                                                           |

Production: `domain/facts.ts` (new), `domain/measurements.ts`, `domain/validation.ts` (source-index code removed, 136 lines net), `domain/revisions.ts`. Tests: `revisions.spec.ts`, `f18/f19/f20-provenance.spec.ts`, `f6-remediation.spec.ts` (migrations), `testing/grounding-harness.ts`, `f21-facts.spec.ts` (22), `f21-status.spec.ts` (11). Versions: Validation Rules `/23`; Record /6, Manifest /5, Prompt /4, Output Schema /2 unchanged.

## 3. Internal typed-fact data model

`SourceFact`: `id, itemKey, line, row, span, value, unit, dimension, role, fieldKind (PROSE|CELL|EVENT|ALIGNED), fieldFamilies, lexerStatus, integrity {rowCut, textCut, tailOmitted, windowRows}, admission, reason`. `FactAdmission` = `ADMITTED | INELIGIBLE | UNDETERMINED | WITHHELD | QUARANTINED`. `UnsupportedSpan` records lexer UNSUPPORTED candidates. `ItemFacts = {facts, unsupported}`. None of it is exported through `src/public`; no DTO, issue code or status was added.

## 4. Single authoritative admission gate

`factsOfItem` decides in a fixed order: METADATA, non-ELIGIBLE lexer state, cut clause, role refinement, role-family ambiguity, aligned-row rules, hex rule, ADMITTED, identifier-declared veto. `admittedQuantities` returns exactly the ADMITTED facts; `validation.ts` has no second route. The property test in `f21-facts.spec.ts` checks "in the index iff ADMITTED and lexer ELIGIBLE" over the whole test corpus. PROTOTYPE_VERIFIED by the suite; not independently verified.

## 5. Numeric ownership before masking

A scientific literal that overlaps an expression is owned by the expression lexeme and is neither masked nor a separate candidate; a standalone literal is still one SCIENTIFIC_NOTATION lexeme. `danglingSeeds` owns `1 / V`; a spaced `+` and `^` are operators. Tested at span, candidate, index and runner level and as a claim. In the 45-combination operand-claim matrix F20 accepted 9; C1 accepts 0.

## 6. Cross-row retraction

Corpus of 59 cases (scratch, real `excerptOf`, FakeProvider). F20 had 20 definite-expectation mismatches; C1 has 10 (A9, A10, C1, E1, E2, E4–E8). 14 outcomes changed, all toward REJECTED; no control flipped. Retraction two or three rows later withholds the reading at lexer, fact, index and runner. A new measurement interrupts the search; an unrelated component invalidation does not remove the reading; another item neither retracts nor is retracted.

## 7. Truncation and incomplete tail

With the real Evidence builder: reading + builder-cut row → REJECTED; three-row retraction → REJECTED; 4th line not quoted → VALID (`tailOmitted` recorded only); retraction beyond character 300 → VALID (undetectable); a cut tail in another citation touches nothing; an unrelated cut row (`fan 30`) → VALID. No exact-upstream-truncation claim is made.

## 8. SEL strict role-family

SEL-fronted rows and pipe cells naming more than one role family ground nothing unless the value is alone in its cell, a unit decimal, and kind-compatible. Hex alone in a pipe row needs kind agreement. Positive plain-table rows, strict SEL events, thresholds and counts keep their capability.

## 9. Historical migration audit

Seven tests changed, each fixture individually, originals preserved, each with a plain-table control: f18 (2), f19 (2 plus the generated grid), f20 (3 plus DE2 and the kind×shape matrix), f6 N5-B. None of the five flipped fixtures has positive structural evidence (hex id + clock, no date, only a neighbouring label). **Flag for the Owner:** `7A | 07:16:00 | Voltage | 48 V | note` stays admitted because a unit-bearing decimal cannot be SEL metadata. One previously unpinned plain integer-under-Voltage grid case is skipped with a comment.

## 10. Source-status mutation coverage

Bounded single-word deletion sweep over all nine vocabularies in `STATUS_VOCABULARY` against a pinned independent copy (120 mutants), recorded per boundary (B1 lexer, B2 fact, B3 runner):

| Vocabulary        | Mutants | Killed |
| ----------------- | ------- | ------ |
| negationWord      | 11      | 11     |
| quantifierNegator | 7       | 7      |
| unavailable       | 16      | 16     |
| hypothetical      | 17      | 17     |
| estimated         | 9       | 9      |
| supportWord       | 17      | 17     |
| preposition       | 20      | 20     |
| negator           | 14      | 0      |
| valueNegation     | 9       | 0      |

Survivors: all 23 are `negator` / `valueNegation`. `negatesText` has no callers, so these words are unreachable from any candidate, fact or runner outcome; no end-to-end kill was fabricated. `without` in `quantifierNegator` and `preposition` is killed only by the pin-equality test (no boundary B1–B3 changed outcome, so no runner-level effect is shown for that deletion; the word is also in the unreachable `negator` list). An earlier sweep was discarded because the spec iterated the production vocabulary (vacuous); this one uses the pinned copy.

## 11. Full regression totals

| Command                                                   | Result | Notes                                                |
| --------------------------------------------------------- | ------ | ---------------------------------------------------- |
| `pnpm install --frozen-lockfile`                          | PASS   | exit 0                                               |
| `pnpm format:check`                                       | PASS   | exit 0                                               |
| `pnpm lint`                                               | PASS   | exit 0 (one `no-useless-escape` of mine fixed first) |
| `pnpm typecheck`                                          | PASS   | exit 0                                               |
| `tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | PASS   | exit 0                                               |
| `pnpm check:architecture`                                 | PASS   | 17 packages, 251 files                               |
| `pnpm check:structure`                                    | PASS   | exit 0                                               |
| `pnpm test`                                               | PASS   | 1,784 / 1,784 (baseline 1,751 + 33 new), 0 fail      |
| Diagnostics suite                                         | PASS   | 621 / 621 (baseline 588 + 33)                        |
| `pnpm build`                                              | PASS   | exit 0                                               |

## 12. Mutation inventory and survivors (implementation mutants I1–I16)

Killed by new specs: I1 (6), I3 (1), I4 (2), I5 (1), I6 (2), I7 (2), I8 (2), I9 (16), I10 (7), I11 (16), I12 (2), I15 (1, after a test was added for it). Killed only by existing tests: I13 (1), I14 (4), I16 (2) — no new spec targets them directly. **Survivor: I2** (row window not ended by a numeral row): 0 failing tests anywhere. The lexer already binds a retraction in a numeral-bearing row to that row's own number, so the row-level break is redundant defence; no input found where it changes the outcome. Documented, not killed.

## 13. Performance and capacity

A capacity test (long item, bounded window per row) passes. The scratch prototype measured about +3 % per run (11.9 → 12.3 ms, 20 items). The final code was NOT re-benchmarked: NOT_VERIFIED. Diagnostics suite wall time 17 s.

## 14. Security and contract revision checks

No public DTO, issue code, status, Output Schema, Evidence parser or snapshot, database, API, Web, provider, cost or dependency change. No Diagnostics→Evidence import (`check:architecture` PASS). The N1/N2 and N7–N12 tests (screening, redaction, provenance, immutable requests, accounting, capacity limits) remain in the passing suite. Revisions: `/23` only.

## 15. Positive server-log controls

Plain tables, strict SEL events with a date, thresholds, counts, independent quantities, signed/decimal values, hardware paths and a later independent measurement stay VALID (WP-B, WP-C, WP-E positives in `f21-facts.spec.ts`). Real-log behaviour: NOT_VERIFIED.

## 16. Conservative false negatives

Newly rejected and accepted by design: the 5 migrated SEL-fronted fixtures; readings before any cut row; readings with a retraction within the window. A claim over a quarantined SEL value is rejected as FABRICATED even if the number is true.

## 17. Remaining concrete false acceptances

Known unresolved, not validated semantics: `Measured voltage 24 V recently.`, `… in the past.`; historical statements in recommendation purpose; numberless historical assertions; out-of-vocabulary retractions; same-row `The voltage reading was invalid.` / `That voltage was invalid.` and a retraction followed by a long tail (inherited from F20 §15); `Measured voltage 24 V.` followed by `Note 2: the previous reading was retracted.` (24 stays ADMITTED); A9/A10; retraction beyond character 300; an unquoted line 4. A broad closed-world claim gate was not added (the spike's gate broke 41 of 588 tests). These are UNRESOLVED_OWNER_DECISION for C2.

## 18. Real-log compatibility

NOT_VERIFIED. No real BMC / SEL / manufacturing logs were used.

## 19. Proposed Codex C1 review focus

1. Decision order in `factsOfItem` and absence of a second admission route.
2. `followingRows` bounds and the I2 equivalence argument.
3. The unit-decimal exception in aligned rows and the 7 migrations.
4. `danglingSeeds` linearity (capacity) and `isPlusOperator`.
5. Pinned vocabulary vs `STATUS_VOCABULARY` equality test; the unreachable lists.
6. Whether `tailOmitted` should ever become public (needs an Owner decision).

## 20. Final Git status

Two local code commits plus this docs commit on `feat/mvp-v1-1-ai-analysis`; only untracked `.pnpm-store/` remains (never staged). Nothing pushed, no PR, merge, rebase or amend. Stopping for review.
