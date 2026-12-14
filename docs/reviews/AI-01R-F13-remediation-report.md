# AI-01R-F13 grounding architecture refactor report

- Branch `feat/mvp-v1-1-ai-analysis`; starting HEAD `0e2c5ed69544d806183595d540f84cfded349cf9`; frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged).
- Scope: `modules/diagnostics` internals only (quantity extraction, source structure, grounding validation, revision metadata, tests, this report). No Evidence parser or DTO, database, API, Web, provider, screening, snapshot-validation, cost, dependency-matrix or public-interface change. No push, PR, merge, amend or rebase.
- Evidence gaps: the independent Codex F7–F12 review reports and the AI-01 Grounding Architecture Proposal are not in the repository (the proposal was a chat deliverable). The work follows the F13 authorization and the F12 reproductions re-run on `0e2c5ed`.
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## 1. Current versus target pipeline

Before (F12): `item text → row split (\n only) → SEL regions (local grammar) → CLAUSE SPLIT (destructive) → attachSpacedSigns → number regex → role → eligibility (boolean, clause-bounded) → entries`, claims through the same scan. A withheld or unmatched number emitted nothing.

After (F13), all inside Diagnostics:

```
item text
 → splitRows (CRLF, CR, LF, U+2028/9, L<n>: marker; offsets kept)          source-structure.ts
 → classifyRow: SEL_STRICT | SEL_SUSPECT | PLAIN → quantity regions         source-structure.ts
 → scanMeasurements(region):                                                measurements.ts
     mask hex / PCI / MAC (NON_MEASUREMENT)
     clause boundaries as POSITIONS (no cut before reading a candidate)
     one plan per number token: QUANTITY | NON_MEASUREMENT | AMBIGUOUS | UNCLASSIFIED
     role and hint from the local window; tri-state eligibility
 → only ELIGIBLE candidates enter the evidence index                        validation.ts
 → claim: same lexer; AMBIGUOUS rejected, UNCLASSIFIED checked, exact match
```

## 2. Work packages

| WP  | Result                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| WP1 | Contract tests written first (`f13-grounding.spec.ts`, 18 tests), RED on `0e2c5ed`: 11 of the first 15 failed. Generated cross-product with a fixed seed, no dependency. |
| WP2 | `source-structure.ts`: `splitRows`, `classifyRow`; SEL constants and `quantityRegions` removed from `validation.ts`.                                                     |
| WP3 | Atomic lexer and numeric dispositions in `measurements.ts`; accounting invariant proved by a generated test (600 texts).                                                 |
| WP4 | Tri-state sticky eligibility; comma and bracket apposition before and after the quantity; the index admits ELIGIBLE only.                                                |
| WP5 | Claim side consumes typed candidates; Validation Rules `/15`; no new issue code.                                                                                         |
| WP6 | Old clause-cut path, `attachSpacedSigns`, `NUMBER`, the SEL regexes in `validation.ts` and the boolean-only eligibility are removed; one grounding path remains.         |

## 3. RED to GREEN (reproduced on `0e2c5ed` before any edit)

| Finding                                                        | Before                                                      | After                                                                   | Status |
| -------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------- | ------ |
| Claim `-\r\n24 V`, repeated LF, bracket and line break         | `24`, sign lost, role UNKNOWN; VALID against `+24 V` source | one span, value `-24`; REJECTED against `+24`/`24`, VALID against `-24` | FIXED  |
| `Note+24 V` claim                                              | no token, no issue, VALID                                   | AMBIGUOUS, rejected with `AMBIGUOUS_SIGNED_QUANTITY`                    | FIXED  |
| `Voltage 24 V, the model number.` and expanded forms           | eligible reading                                            | INELIGIBLE(IDENTIFIER_DECLARED_AFTER); the claim is rejected            | FIXED  |
| Shifted SEL with `XX::00`                                      | `0x2C` accepted                                             | SEL_SUSPECT; every metadata claim rejected                              | FIXED  |
| Hex metadata as a factual claim                                | rejected already                                            | still rejected (control)                                                | FIXED  |
| Genuine hardware and component readings, SEL event data, pipes | valid                                                       | valid (controls)                                                        | FIXED  |

Additional fail-open found and closed during F13: a range end written tightly (`24-48 V`) was never checked (48 was dropped); a date part, a hyphenated identifier and a PCI address left junk quantities. A sign ending one source row no longer lets the next row's number ground as unsigned.

## 4. Typed candidate and disposition design

`NumericCandidate { disposition, kind, span (original offsets), signSyntax, eligibility }`; `Measurement` gains `eligibility`, `disposition`, `signSyntax` (all earlier fields keep their meaning). `MeasurementScan.candidates` lists every numeric span; `ambiguous` is derived from it.

- Dispositions: QUANTITY; NON_MEASUREMENT (hex handled as a quantity, PCI address, MAC address, date part, alphanumeric or hyphenated identifier, part name); AMBIGUOUS (doubled sign, sign glued to an unlabelled word, spaced sign without a label and unit); UNCLASSIFIED (a quantity word glued to its number, a leading-dot decimal, digits after `_` or `.`).
- UNCLASSIFIED is checked like a claim number (existing codes) and is UNDETERMINED as a source, so it never grounds anything.
- Accounting invariant: every number token gets exactly one plan; the generated test asserts every digit of 600 composed texts lies in some candidate span.

## 5. SEL classification

- SEL_STRICT: hex id first, SEL date second, five or six ASCII-delimited fields, a clock of `\d{2}:\d{2}:\d{2}` or `Pre-Init`, a non-empty sensor that is not clock-shaped, a non-empty event, a line of at most 1000 characters. Only the event and direction fields supply quantities.
- SEL_SUSPECT: a pipe row whose first non-empty field is a hex id and whose next non-empty field is a SEL date, that is not strict (leading empty fields, damaged or masked clock including `XX::00`, extra delimiter, fewer than five fields, full-width bar, over-long line). The whole row is withheld; there is no generic fallback.
- PLAIN: everything else, including pipe-delimited readings (`| -24 V | Voltage | trace`). The id/date boundary above is the documented line between SUSPECT and PLAIN: a pipe row without a hex id followed by a SEL date stays PLAIN.
- One extension of Evidence's shape, kept for earlier pinned behaviour: an explicitly empty clock with all other fields in place stays strict (Evidence itself would not parse it). It is a one-line change to drop.
- The Evidence parser is not imported or changed; the classifier is a read-only positional mirror, not a second parser.

## 6. Eligibility

INELIGIBLE reasons: `IDENTIFIER_DECLARED_BEFORE` (identifier cue governs in the local clause, or a comma apposition `Part number, 24 V`), `IDENTIFIER_DECLARED_AFTER` (`is the model number`, or a comma or bracket apposition read across the clause separator up to a hard boundary, only when the declaration is not itself followed by a value). UNDETERMINED: unclassified numeric syntax. The index admits ELIGIBLE only; the labelled-cell inference runs after that gate and cannot promote anything. A reading in the same excerpt, or cited separately, is evaluated on its own context.

## 7. Claim-side outcomes

AMBIGUOUS spans → `AMBIGUOUS_SIGNED_QUANTITY` (the F12 code, no new code). UNCLASSIFIED numbers and range ends are ordinary quantities (`FABRICATED_MEASUREMENT`, `UNVERIFIED_NUMBER` warning for small unitless values). Non-measurement syntax is not asked for. Signed value, unit and dimension, role, citation and span are matched as before.

## 8. Tests

- Diagnostics: 356 (baseline) → 390 (+34: 18 grounding, 16 structure). Root `pnpm test`: see the verification table.
- Existing assertions modified (S-1, explicitly authorized by the Owner: leading-empty SEL rows are quarantined): `f9-remediation.spec.ts` N5-B shifted row `-24 V` VALID → REJECTED; `f10-remediation.spec.ts` and `f12-remediation.spec.ts` aligned-rows tests: the two leading-empty rows now expect REJECTED for the reading (the 48 V, year and `0x2C` rejections and all other rows unchanged). No other existing assertion was changed or removed.
- Errors in my own first-draft tests, fixed: a control that needed a label inside the same cell; a `model number` cell next to a separate reading cell (correctly eligible); a wrong sign-syntax expectation for a bracket before the sign.

## 9. Mutation results

32 mutations, one line each, against the full Diagnostics suite: sign atomicity (window cut, gap line breaks, gap brackets, attached and spaced sign dropped, range guard), no-token fail-open (glued and spaced ambiguity, validator ignoring ambiguity, doubled sign), eligibility (apposition, postfix, pre-apposition, prefix cue, value guard, ineligible and undetermined promotion), SEL (suspect as plain, clock-like checks, extra delimiter, full-width bar, long line), identifiers and others (PCI mask, glued identifier, date part, previous-row sign, unclassified eligible, range end, CR row break, glued plus or labelled glue as identifier).

- First pass: 26 killed, 6 survived (M01 window cut, M20 undetermined promotion, M24 previous-row sign, M28 CR row break, M29 plus-glued identifier, M30 labelled-glue identifier). None was judged equivalent; each had an observable difference.
- Tests were added for all six, then the six plus the four mutations on the bounded window code were re-run on the final tree: 10 of 10 killed. Final tally 32 of 32 killed, 0 survivors.

## 10. Contract revisions

Validation Rules `/14` → `/15`. Record `/6`, manifest `/5`, prompt `/4`, output schema `/2` unchanged. Issue codes are free-form strings (`ValidationIssue.code: string`; no schema or consumer enumerates them) and none was added. New internal exports from `measurements.ts` (types) and the new `source-structure.ts` are not re-exported from the public entrypoint.

## 11. Documented conservative false negatives

- Leading-empty, shifted, extra-delimiter and full-width-bar SEL rows no longer ground any reading (S-1).
- A sensor field of up to three short colon-separated components (`PS1:1`) is read as a clock and withholds the row.
- A comma or bracket apposition that names an identifier noun without a following value (`12 V, model PSU`, `12 V, part of the rail`) makes the quantity ineligible.
- A bare spaced or bracketed sign after a word outside the quantity vocabulary, or at the start of a clause or row, is withheld in evidence and rejected in a claim; a dash used as punctuation before a number and unit in a claim is rejected as ambiguous.
- A number glued to a quantity word (`temp24C`) and a leading-dot decimal are UNDETERMINED as sources; a claim containing them needs a verbatim match.
- A sign that ends one source row and a number that opens the next are withheld.
- Identifier detection is lexical (listed nouns); a quantity beside an unlisted identifier noun stays eligible. N4, N6, the P3 getter and proxy limitation and restart-safe tracking (AI-02) are unchanged.

## 12. Trust boundaries and compatibility

No public export, dependency, parser ownership, persistence, API, Web or matrix change. All N1, N2, N7–N12, sparse-array, projection and capacity gates are exercised by the unchanged suites.

## 13. Suggested Codex F13 review scope

Digit accounting on unusual text (other scripts, very long runs); apposition phrasing outside the listed nouns; clock-like sensor labels; leading-empty rows an engineer might expect to ground; the empty-clock extension; ranges and dates in claims; hyphenated identifiers with units; performance on 10 KB rows; a quiet-machine re-run of root `pnpm test`.

## 14. Verification (final tree)

| Command                                                             | Exit | Result                                                                                                                         |
| ------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                                    | 0    | PASS                                                                                                                           |
| `pnpm format:check`                                                 | 0    | PASS                                                                                                                           |
| `pnpm lint`                                                         | 0    | PASS                                                                                                                           |
| `pnpm typecheck`                                                    | 0    | PASS                                                                                                                           |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | 0    | PASS                                                                                                                           |
| `pnpm check:architecture`                                           | 0    | PASS (17 packages, 235 files, 11 public type surfaces)                                                                         |
| `pnpm check:structure`                                              | 0    | PASS                                                                                                                           |
| `git diff --check`                                                  | 0    | clean                                                                                                                          |
| `pnpm test` (root)                                                  | 0    | PASS, 1,553 tests, 0 failed: 399 root, 60 shared-kernel, 32 database, 390 diagnostics, 235 investigation, 69 evidence, 368 api |
| `pnpm db:test`, API smoke test, live inference                      | n/a  | NOT_RUN (not authorized)                                                                                                       |
