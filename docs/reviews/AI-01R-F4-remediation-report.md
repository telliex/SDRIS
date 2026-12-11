# AI-01R-F4 Remediation Report

- **Scope:** targeted remediation of the eight blocking findings N1, N2, N5 and N8 to N12 of the independent Codex review of `666df1f599a49860db57307796ae5240d0415e45`. Diagnostics module only. Branch `feat/mvp-v1-1-ai-analysis`. Frozen main `48d53e2454fff2e35798d2f16f57f4f757af5b65`, untouched.
- **Not changed:** main, ADR-028 (still PROPOSED), the AI-00 specification, the dependency matrix, migrations (no 0006), Evidence (parser, DTO and integrity records), apps, Sprint 0, G5, PR #15. No database access, persistence, HTTP API, Web UI, Vercel setup or AI-02 work. Nothing pushed, merged or opened as a PR.
- **LIVE_INFERENCE: NOT_RUN.** The real OpenAI endpoint was never contacted. All network tests use a loopback server and synthetic data.
- **N7** stays VERIFIED_FIXED: provenance is still simulated-only and was not touched.
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD.**
- **Evidence limitation.** The formal Codex report was not available locally. The eight descriptions in the Owner authorization were the checklist, and each was reproduced with synthetic inputs before any change (`f4-before.txt`).

## Contract revisions

| Contract         | Before                       | Now                          | Why                                                                                                                                                 |
| ---------------- | ---------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record           | `sdris.ai-analysis-record/5` | `sdris.ai-analysis-record/6` | `cost.maxPossibleUsd` is renamed `cost.estimatedExposureUsd` (an estimate, not a billing maximum). Citation `refs` no longer carry `contentSha256`. |
| Input manifest   | `sdris.ai-input-manifest/4`  | `sdris.ai-input-manifest/5`  | `refs` carry no raw artifact hash, so the manifest fingerprint no longer depends on unscreened content.                                             |
| Validation rules | `sdris-ai-validation/5`      | `sdris-ai-validation/6`      | Batch metadata and counts never ground a measurement.                                                                                               |
| Prompt           | `sdris-ai-prompt/4`          | unchanged                    | The model never saw `refs`.                                                                                                                         |
| Output schema    | `sdris.ai-analysis-output/2` | unchanged                    |                                                                                                                                                     |

Fingerprints are pinned in `revisions.spec.ts`. No `/5` record was ever persisted.

Migration requirements for a future consumer (AI-02):

- Read `cost.estimatedExposureUsd` instead of `maxPossibleUsd`, and treat it as an estimate.
- Do not expect `contentSha256` in any `refs`. Trace evidence through the opaque `logId`, `findingId`, `evidenceReferenceId` and `testResultId`.
- Expect `SnapshotValidationError` code `SENSITIVE_IDENTIFIER` for a credential-shaped identifier.
- Expect the new screening category `UNRESOLVED_ENCODING`.
- Opaque identifiers must not embed, or be deterministically derived from, sensitive raw values.

## Status of each finding

| Id  | Sev | Status            | What changed                                                                                                                                                                                                                                                                                                                                                                             |
| --- | --- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | P1  | FIXED             | Screening adds a fragmented-name rule (`pass\nword=...`) and a fragmented-bearer rule. Decoding runs to a fixed point within 8 rounds and 64 variants. If the decoder is still unfolding at the bound, the text is blocked as `UNRESOLVED_ENCODING` instead of being treated as safe. The same function guards source evidence, the final request, model output and the public manifest. |
| N2  | P1  | FIXED             | Every identifier and the parser revision is screened in snapshot validation (fixed code `SENSITIVE_IDENTIFIER`, no echo). The final record net now covers blocked records too. The withheld record re-validates and screens the ids it keeps. Adapter override errors use fixed messages.                                                                                                |
| N5  | P1  | FIXED             | Batch metadata (rejected-entry count, log counts, coverage) never grounds a measurement. Only SOURCE observations do, after line-ordinal prefixes are stripped. Annotations, file names and line numbers do not count. Sign, unit, dimension and exact identity are unchanged.                                                                                                           |
| N8  | P2  | FIXED             | Schema arrays are copied by index from data descriptors only: a non-genuine array, an index accessor, an extra own property or a sparse array is refused, and no caller-owned method such as `map` is invoked. `config.provider` is read once, and its method is called with that same object.                                                                                           |
| N9  | P2  | FIXED             | A 200 response larger than the limit is `MALFORMED_RESPONSE` / `UNKNOWN`: tracked, never retried, explicit intent required, cost incomplete with exposure. An oversized error body keeps the classification of its HTTP status.                                                                                                                                                          |
| N10 | P2  | FIXED (in memory) | The idempotency key is reserved in the in-flight table before any provider code can run, so a synchronous re-entrant call sees it. Batch capacity was already reserved before dispatch. Tests cover re-entrant fan-out, the same key across two batches, a keyed burst at the cap, and release after completion, failure, cancellation and a synchronous throw.                          |
| N11 | P2  | FIXED             | Usage above 1e12 tokens is treated as unknown, so the arithmetic cannot overflow. `cost()` has a defensive non-finite guard that never serialises `null` beside a complete flag. `maxPossibleUsd` is renamed `estimatedExposureUsd`. Admission still compares unrounded values.                                                                                                          |
| N12 | P2  | FIXED             | `contentSha256` is removed from every manifest and citation `refs`. The manifest fingerprint therefore no longer depends on a hash of the full, unscreened log. Raw hashes stay inside the snapshot (Evidence's own record is untouched).                                                                                                                                                |

N4 and N6 are unchanged advisory-only limitations.

## Before and after

Probe output from `f4-before.txt` (HEAD `666df1f`) and `f4-after.txt` (remediated tree).

| Probe                                                               | Before                                 | After                                                              |
| ------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------ |
| N1: split `Bearer` token, split `pass\nword=`, 9-layer URL encoding | COMPLETED, 1 provider call             | BLOCKED, 0 provider calls                                          |
| N2: credential-shaped `batchId`                                     | present in the FAILED record           | `SnapshotValidationError` `SENSITIVE_IDENTIFIER`, value not echoed |
| N2: unknown override key `sk-proj-...`                              | echoed in the adapter error            | fixed message                                                      |
| N5: rejected-entry count 432 grounds "count of 432"                 | VALID                                  | REJECTED (`FABRICATED_MEASUREMENT`)                                |
| N8: array with own `map`                                            | invoked, request proceeded             | refused, `DEFINITE_NOT_PROCESSED`, nothing sent                    |
| N8: `config.provider` getter returning two objects                  | `a.analyze` called with receiver `b`   | one read, receiver `a`                                             |
| N9: oversized 200                                                   | PROCESSED, second run executed         | UNKNOWN, second run BLOCKED                                        |
| N10: same key, two batches, re-entrant provider                     | 2 dispatches                           | 1 dispatch, the second gets `IDEMPOTENCY_KEY_CONFLICT`             |
| N12: raw log SHA-256 in manifest and record                         | present; fingerprints differ by sha256 | absent; fingerprints equal                                         |

The N11 overflow case could not be shown through the provider probe (the budget blocked the call first), so it is covered at the `CostLedger` level in the regression tests instead.

## Changed files

- **Domain:** `screening.ts`, `snapshot-validation.ts`, `validation.ts`, `input-manifest.ts`, `cost.ts`, `revisions.ts`.
- **Application:** `run-analysis.ts`.
- **Infrastructure:** `openai/responses-provider.ts`.
- **Specs:** new `f4-remediation.spec.ts` (29 tests); updated `remediation.spec.ts`, `responses-provider.spec.ts`, `revisions.spec.ts`, `run-analysis.spec.ts`.

## Verification

| Command                                                                                        | Result            | Notes                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                               | PASS              | Lockfile unchanged.                                                                                                                                                   |
| `pnpm format:check`                                                                            | PASS              |                                                                                                                                                                       |
| `pnpm lint`                                                                                    | PASS              |                                                                                                                                                                       |
| `pnpm typecheck`                                                                               | PASS              |                                                                                                                                                                       |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json`                            | PASS              | Diagnostics build verification.                                                                                                                                       |
| `pnpm check:architecture`                                                                      | PASS              | 17 packages, 224 files.                                                                                                                                               |
| `pnpm check:structure`                                                                         | PASS              |                                                                                                                                                                       |
| `pnpm -r --if-present test`                                                                    | PASS              | 254 diagnostics, 235 investigation, 69 evidence, 60 shared-kernel, 32 database, 368 api; 0 failures.                                                                  |
| `pnpm exec tsx --conditions=sdris-source --test "src/**/*.spec.ts"` (in `modules/diagnostics`) | PASS              | 254 pass, 0 fail.                                                                                                                                                     |
| `pnpm test` (root stage, then workspaces)                                                      | **FAIL**          | See below. The root stage reported 1 failure of 399, so the workspace stage did not run inside that command.                                                          |
| `node --test tests/architecture/boundaries.test.mjs`                                           | PASS              | 216 of 216, but 1006 s.                                                                                                                                               |
| `node --test tests/bootstrap/test-stage-supervisor.test.mjs`                                   | 1 FAIL, then PASS | Run 1 inside `pnpm test`: "a destination that never flushes" failed after a 900 s wait. Run 2 alone: "lossless output forwarding" failed. Run 3 alone: 50 of 50 pass. |
| `pnpm db:test`, smoke test                                                                     | NOT_RUN           | Nothing touching the database, API or web changed.                                                                                                                    |
| Live inference                                                                                 | NOT_RUN           | Not authorized.                                                                                                                                                       |

**The single `pnpm test` command did not pass in this session.**

- The failing tests are in the root test-stage supervisor (`tests/bootstrap`), which does not import Diagnostics. They are pipe and timeout tests, and a different one failed each time.
- The machine was under heavy load: Firefox and VS Code were running, and the load average was 3 to 6.
- The architecture checker itself takes about 1.5 s, but the 216-scenario file took 17 minutes, so the timing bounds were being hit.
- I could not prove the cause, and I did not verify these two files on the previous HEAD. I treat it as an environmental timing issue with the evidence above, not as a proven non-regression. A re-run on a quiet machine is recommended.

## Mutation checks

- **Method:** one edit, the whole diagnostics suite, then restore. 24 mutations across N1, N2, N5 and N8–N12.
- **Result:** 21 killed, 3 survived.
- **Survivors:**
  - `N11 non-finite guard removed`. This is equivalent: the 1e12 usage ceiling makes overflow impossible, so the guard in `cost()` is defence in depth with no reachable test.
  - `N12 test-result raw hash restored` and `N12 unparsed raw hash restored`. These were a real coverage gap, because the first test only used a snapshot with findings. I added a test with test-result and unparsed-section snapshots, and both mutations are now killed.
- **Old code:** the new spec was run against `666df1f` in a detached worktree. 18 of 28 tests failed there, and the other 10 were positive controls or behaviors F3 had already fixed. The 29th test was added afterwards.

## Remaining safety and semantic limitations

- Screening is pattern based and is not DLP. Fragment handling covers named credentials, API-key shapes and bearer tokens, not arbitrary secrets.
- The decoder is bounded at 8 rounds and 64 variants, and fails closed beyond that. A legitimate line with extreme layering would be refused.
- Measurement grounding is lexical. A source number in the same excerpt is still not proof of semantic support. N4 and N6 are unchanged.
- The input-token estimate is bytes divided by three plus a fixed overhead. The cost fields are estimates for simulated AI-01, not a billing cap.
- A line that has letters and begins with a number and a colon is treated as a line ordinal plus content.

## Restart-safe limitations

- All state is in memory: unresolved UNKNOWN history, keyed results, active batches and the in-flight key table. A restart or a second runner instance loses them.
- Restart-safe tracking, shared exclusion and persistence are AI-02 obligations.

## New trust boundaries and public exports

- New screening category `UNRESOLVED_ENCODING` and new snapshot-validation code `SENSITIVE_IDENTIFIER`.
- `MAX_REPORTED_TOKENS` is exported from `domain/cost.ts` for tests. It is not exported from the public entrypoint.
- No public export was added. The public entrypoint still exposes `createScreenedManifest` and `buildPromptFromScreened` from F3, and `CostRecord` now has `estimatedExposureUsd`.

## Recommended independent Codex re-review scope

- Re-run all eight probes against the new HEAD.
- Attack fragmented formats beyond those named, and encodings at and beyond the decoder bound.
- Try credential-shaped identifiers in every snapshot field.
- Check that no early-return path avoids the record screen.
- Try re-entrancy through the clock, the id generator and the signal listeners as well as the provider.
- Look for any remaining public path to raw artifact hashes.
- Re-run the root `pnpm test` on a quiet machine.

## Recommendation

Ready for independent re-review. Not ready for acceptance. AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. `LIVE_INFERENCE: NOT_RUN`.
