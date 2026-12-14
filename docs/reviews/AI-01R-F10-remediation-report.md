# AI-01R-F10 remediation report

- Branch `feat/mvp-v1-1-ai-analysis`; starting HEAD `1489cb34513053e102bbc80945d604dd533caab4`; frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65` (unchanged).
- Scope: Diagnostics quantity extraction, grounding validation, revision metadata, tests and this report. No Evidence parser or DTO, database, API, Web, provider, screening, snapshot-validation, cost or dependency change. No push, PR, merge, amend or rebase.
- Evidence gap: the formal Codex F9 review is not in the repository. The work follows the concrete cases in the F10 authorization.
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. LIVE_INFERENCE: NOT_RUN.**

## 1. Findings

All three were reproduced on `1489cb3` before any edit (RED: 6 of 8 first-draft tests failed, including every case below).

| Finding                   | Source and claim (synthetic)                                                          | Before                                                             | After                                                                                      | Status |
| ------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ------ |
| N5-A spaced sign          | `Measured voltage - 24 V` (and Unicode minus, and `+ 24 V`), claimed as +24 V / -24 V | +24 V VALID, -24 V REJECTED; `+ 24 V` read as -24 V-style mismatch | -24 V VALID, +24 V REJECTED; `+ 24 V` is positive; a spaced sign in a claim keeps its sign | FIXED  |
| N5-A inventory identifier | `Inventory found part VOLTAGE-24V`, claim `Measured voltage -24 V`                    | VALID                                                              | REJECTED (the value is not in the evidence)                                                | FIXED  |
| N5-B damaged clock        | `7A \| 2026-12-13 \| \| 07:XX \| PS1 voltage 48 V #0x2C \| Discrete state changed`    | sensor label read as event data; 48 V accepted                     | row withheld from measurement grounding; 48 V, the year and `0x2C` are rejected            | FIXED  |

## 2. Changes

- `measurements.ts`
  - A sign written apart from its number is moved next to the digits without changing any offset (`attachSpacedSigns`). It is a unary sign only after a word, `=`, `:`, `(` or at the clause start. After a number, with or without a recognised unit (`5 V - 24 V`, `10 - 24`), it is a range or a difference and is left alone.
  - A signed candidate that is glued to a word or was spaced needs a quantity label (the existing hint and role vocabulary) and a unit; otherwise it is withheld, never read as unsigned.
  - Identifier rejection: an inventory-context word before the token (inventory, part, model, FRU, SKU, serial, product, component, assembly, revision, chassis, hardware, P/N), or an upper-case label glued to a number with its unit attached (`VOLTAGE-24V`) unless an affirmative word such as `measured` or `reading` stands in front.
  - U+2212, U+2010 and U+2011 are minus signs (NFKC already maps U+FE63 and U+FF0D). The original evidence text is not changed; only the scanning copy is.
- `validation.ts`: a sensor field that is clock-shaped, valid or damaged (`07:XX`, `7:16`, `07:??:00`), means the clock column shifted; the SEL row is withheld from quantity grounding (original excerpt, citations and identifiers are unchanged). An explicitly empty clock with aligned fields still works.
- `revisions.ts` and `revisions.spec.ts`: Validation Rules `/11` to `/12`. Record `/6`, manifest `/5`, prompt `/4` and output schema `/2` unchanged. Consumer impact: claims that relied on a spaced sign being dropped, on a part-name token as a reading, or on a damaged-clock SEL row as a source now fail validation.

## 3. Tests and positive controls

`f10-remediation.spec.ts`, 9 tests, covers: spaced and Unicode minus, plus and unsigned sources against signed claims in both directions; ambiguous unlabelled signs; ranges; signed assignments and the reading/threshold comparison; inventory identifiers in nine spellings; genuine `Measured voltage-24 V`, `Reading -24 V`, `Reading=-24 V` and `Voltage Reading=-24 V`; a threshold that does not become a reading; numeric component names; eight damaged or shifted clock layouts (leading empty fields, double separators, `07:??`); aligned rows (valid clock, empty clock, leading empty fields), the Reading/Threshold event and a non-SEL pipe reading.

An initial test mistake worth recording: very short excerpts return `INSUFFICIENT_EVIDENCE` before validation, so the helper adds a neutral filler row. Two assertions that only checked `REJECTED` passed for the wrong reason under mutation; they now assert `FABRICATED_MEASUREMENT` where that is the point.

## 4. Mutation results

15 mutations, run individually against the full Diagnostics suite.

- KILLED: spaced signs not attached; range guard removed; range guard accepts any word; unit not required; quantity label not required; inventory context ignored; part-name rule removed; part-name overrides affirmative; Unicode minus not normalised; hyphen variants not normalised; spaced label ignored; SEL damaged-clock check reverted; clock-like pattern too narrow; clock-like pattern ignores damaged letters.
- SURVIVED, equivalent: "spaced sign after any context". The quantity-label requirement already withholds every candidate that guard would admit.
- Survivors found on the first pass (label required, part-name rule, range guard, hyphen variants, affirmative override) were turned into tests and re-run; the first-pass kills that were not real were redone.

## 5. Limitations

- Lexical, not semantic. The label vocabulary is the existing hint and role list; a spaced or glued sign after a quantity word outside it (for example `current - 24 A`) is withheld, a conservative false negative.
- An inventory-context word within 40 characters before a labelled token withholds it, even in a genuine sentence (`Part temperature -5 C`).
- An all-caps glued token with an attached unit is a part name unless an affirmative word precedes it; `VOLTAGE-24V` written as a real rail reading without such a word is not accepted.
- A clock-shaped sensor field withholds the whole row: legitimate event readings in a damaged-clock row do not ground. Rows with a damaged clock in the clock column were already withheld.
- A sign after a number with an unrecognised unit word is treated as unary. N4 and N6 remain advisory-only; restart-safe tracking remains an AI-02 obligation. The P3 malformed declared getter/proxy limitation is unchanged.

## 6. Architecture and trust boundaries

No public export, parser ownership, dependency, persistence or trust-boundary change. The SEL recognizer remains a read-only positional mirror of the Evidence grammar and is not a second parser.

## 7. Suggested Codex F10 cases

Spaced signs next to units and labels outside the vocabulary; `+`/`-` after `=` and `:`; ranges with and without units; part-name spellings with other separators (`VOLTAGE_24V`, `VOLTAGE 24V`); inventory words further than 40 characters away; damaged clocks in other positions (`7A | date | 07:XX | sensor | event`); row shifts with three or more empty fields.

## 8. Verification (final tree)

| Command                                                             | Exit | Result                                                                                                                         |
| ------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                                    | 0    | PASS                                                                                                                           |
| `pnpm format:check`                                                 | 0    | PASS                                                                                                                           |
| `pnpm lint`                                                         | 0    | PASS                                                                                                                           |
| `pnpm typecheck`                                                    | 0    | PASS                                                                                                                           |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json` | 0    | PASS                                                                                                                           |
| `pnpm check:architecture`                                           | 0    | PASS (17 packages, 230 files)                                                                                                  |
| `pnpm check:structure`                                              | 0    | PASS                                                                                                                           |
| `git diff --check`                                                  | 0    | clean                                                                                                                          |
| `pnpm test` (root)                                                  | 0    | PASS, 1,500 tests, 0 failed: 399 root, 60 shared-kernel, 32 database, 337 diagnostics, 235 investigation, 69 evidence, 368 api |
| `pnpm db:test`, API smoke test, live inference                      | n/a  | NOT_RUN (not authorized)                                                                                                       |

Diagnostics grew from 328 (independent F9 baseline) to 337: nine new F10 tests. No existing assertion was changed or removed.
