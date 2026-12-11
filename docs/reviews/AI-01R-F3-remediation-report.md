# AI-01R-F3 Remediation Report

- **Scope:** targeted remediation of the nine blocking findings N1, N2, N5, N7, N8, N9, N10, N11 and N12 of the independent Codex re-review of `d3d03c1e0017a6803644525def615f45765a7ce6`. Diagnostics module only. Branch `feat/mvp-v1-1-ai-analysis`. Frozen main baseline `48d53e2454fff2e35798d2f16f57f4f757af5b65`, untouched.
- **Not changed:** main, ADR-028 (still PROPOSED), the AI-00 specification, the dependency matrix, migrations (no 0006), Evidence (DTO and parser), apps, Sprint 0, G5, PR #15. No persistence, HTTP API, Web UI, Vercel setup or AI-02 work. Nothing pushed, merged or opened as a PR.
- **LIVE_INFERENCE: NOT_RUN.** The real OpenAI endpoint was never contacted. All network tests use a loopback server and synthetic data.
- **AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD.**
- **Documentation gap.** The exact newest Codex report was not available in the local checkout. The finding descriptions in the Owner authorization were used as the remediation checklist, and each was reproduced with synthetic inputs before any change (`f3-before.txt`).

## Design summary

- **N1:** screening decodes JSON escapes, NFKC, URL escapes and numeric entities repeatedly (bounded) for every text, in source evidence as well as in model output.
- **N2:** configuration metadata is screened when the runner is created. A withheld record is rebuilt from fixed or re-validated fields, and withheld rejected output has no digest or length.
- **N5:** measured values are grounded in the source excerpt only, after line-ordinal prefixes are removed.
- **N7:** by Owner decision every execution is SIMULATED. The attestation registry is deleted.
- **N8:** every adapter option is read once and validated as read. The request body is built fresh.
- **N9:** an unreadable lifecycle is UNKNOWN.
- **N10:** capacity is reserved synchronously, before any asynchronous work.
- **N11:** pricing, model and provider are captured once and frozen.
- **N12:** raw manifest and fingerprint helpers leave the public entrypoint. `createScreenedManifest` is the only way to obtain manifest content.

## Contract revisions

| Contract         | Before                       | Now                          | Why                                                                                                                                                                                                                         |
| ---------------- | ---------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record           | `sdris.ai-analysis-record/4` | `sdris.ai-analysis-record/5` | `inference.mode` is `SIMULATED` or `NONE`; `liveInference`, `provenance.executionMode` and `transportAttested` are literal `SIMULATED` / `false`; `rejectedOutput.sha256` and `.length` are nullable; new limitation texts. |
| Input manifest   | `sdris.ai-input-manifest/3`  | `sdris.ai-input-manifest/4`  | Manifest content is public only through `createScreenedManifest`.                                                                                                                                                           |
| Validation rules | `sdris-ai-validation/4`      | `sdris-ai-validation/5`      | Measurement grounding comes from the source excerpt only.                                                                                                                                                                   |
| Prompt           | `sdris-ai-prompt/4`          | unchanged                    |                                                                                                                                                                                                                             |
| Output schema    | `sdris.ai-analysis-output/2` | unchanged                    |                                                                                                                                                                                                                             |

Fingerprints are pinned in `revisions.spec.ts`. No `/4` record was ever persisted.

Breaking changes for a future consumer (AI-02):

- Read the record as `/5`.
- `buildInputManifest`, `fingerprintSnapshot` and `buildPrompt` are no longer public. Use `createScreenedManifest` and `buildPromptFromScreened`.
- `AnalysisConfigError` now has the code `SENSITIVE_VALUE`, and a credential-shaped model id, pricing label, provider name or endpoint host is refused at creation.
- The runner admits at most 200 batches that are active or unresolved at once.

## Status of each finding

| Id  | Sev | Status            | What changed                                                                                                                                                                                                                                                                                                                                                                 |
| --- | --- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | P1  | FIXED             | The decode-then-screen step is built into `screenSensitiveContent`, so source evidence, the provider-bound request and model output all see `password=...`, `\\u0070...`, full-width letters behind an escape, and `%5Cu0070...`. Blocked runs make zero provider calls and publish no manifest, fingerprint or content.                                                     |
| N2  | P1  | FIXED             | Model id, pricing label, provider name and endpoint host are screened at configuration. `withheldRecord` copies nothing: `modelRequested` is a placeholder and ids and timestamp are re-validated (a test found and fixed a `createdAt` copy in my own fallback). Withheld rejected output has `sha256: null` and `length: null`.                                            |
| N5  | P1  | FIXED             | Quantities are scanned in the source excerpt only. Line-ordinal prefixes are removed and letterless lines ground nothing. Annotations (description, rule id, location, limitations) no longer ground a measurement. Sign, unit, dimension, role and whole-identifier matching are unchanged.                                                                                 |
| N7  | P1  | FIXED             | `provenance.ts` and every trust decision based on class, prototype, host, `analyze` identity or kind are removed. A response is always `SIMULATED` and `liveInference` is always `false`. Claimed provider, configured host, observed response and execution mode remain four separate fields.                                                                               |
| N8  | P2  | FIXED             | Adapter options are read exactly once into locals. Overrides are validated and copied in one pass from data descriptors (accessors, symbols, `toJSON`, class instances and inherited properties are refused). The body is a fresh object with `store: false` as a literal, and the request schema is copied as inert JSON.                                                   |
| N9  | P2  | FIXED             | An unknown, missing or non-string status, a non-JSON body and a non-object body are `MALFORMED_RESPONSE` / `UNKNOWN`. They are tracked, never retried, and need the explicit re-execution intent. Incomplete, failed, cancelled, refusal and queued keep their own classification.                                                                                           |
| N10 | P2  | FIXED (in memory) | Capacity is reserved synchronously: active executions plus unresolved UNKNOWN batches are bounded by 200, and stored plus in-flight keyed results by 1000. Beyond that a run is blocked before dispatch. Nothing is evicted.                                                                                                                                                 |
| N11 | P2  | PARTIALLY_FIXED   | Pricing, model, provider and `analyze` are captured once; `CostLedger` copies and freezes its own values and rejects non-finite configuration; non-finite or negative provider usage is unknown, never zero; a non-finite worst case is refused. A hard upper bound on input tokens is not established (see limits), so every record states the estimate is not a guarantee. |
| N12 | P2  | FIXED             | `createScreenedManifest` validates the snapshot, screens the original strings and the finished manifest, and returns a frozen, registered manifest or categories and counts only. `buildPromptFromScreened` accepts only a registered manifest. Raw helpers are internal.                                                                                                    |

N3 (verified fixed by the reviewer) is unchanged and its tests still pass. N4 and N6 stay conditionally accepted advisory-only limitations and were not expanded.

## P1 before and after

Probe output from `f3-before.txt` (HEAD `d3d03c1`) and `f3-after.txt` (remediated tree).

| Probe                                                    | Before                                       | After                                                          |
| -------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------- |
| N1: four escaped credentials in source evidence          | COMPLETED, 1 provider call, fingerprint      | BLOCKED, 0 provider calls, no fingerprint                      |
| N2: model id `sk-proj-CANARY...`                         | record contained it                          | refused at configuration (`AnalysisConfigError`)               |
| N2: rejected secret output                               | SHA-256 published (guess oracle)             | `sha256: null`, `length: null`                                 |
| N5: annotation `432 MB` grounds a measurement            | VALID                                        | REJECTED (`FABRICATED_MEASUREMENT`)                            |
| N5: `L777: 777` grounds a count of 777                   | VALID                                        | REJECTED (`FABRICATED_MEASUREMENT`)                            |
| N7: accessor `fetchImpl`, then replaced global `fetch`   | REAL_ATTESTED_TRANSPORT, live true           | SIMULATED, live false                                          |
| N8: getter override changing after validation            | `temperature:"x"` and an injected field sent | construction refused                                           |
| N9: unknown status, missing status, non-JSON, array body | PROCESSED, second run executed               | UNKNOWN, second run BLOCKED (`UNKNOWN_OUTCOME_UNRESOLVED`)     |
| N10: 202 concurrent unknown batches                      | 202 admitted                                 | 200 admitted, 2 blocked with 0 calls                           |
| N10: 1002 concurrent keyed runs                          | 1002 stored                                  | bounded (200 active at once); keyed cap tested to exactly 1000 |
| N11: pricing mutated to NaN after creation               | COMPLETED, 1 call, cost null                 | BLOCKED `COST_BUDGET_EXCEEDED`, 0 calls                        |
| N12: public `buildInputManifest` with a credential       | returned the secret                          | export removed; `createScreenedManifest` returns `ok:false`    |

## Changed files

- **Domain:** `screening.ts`, `input-manifest.ts`, `prompt.ts`, `validation.ts`, `cost.ts`, `result.ts`, `revisions.ts`. `provenance.ts` is deleted.
- **Application:** `run-analysis.ts`.
- **Infrastructure:** `openai/responses-provider.ts`.
- **Public:** `public/index.ts`.
- **Testing:** `testing/fixtures.ts` (`secretClock`).
- **Specs:** new `f3-remediation.spec.ts` (30 tests); updated `run-analysis.spec.ts`, `f1-remediation.spec.ts`, `f2-remediation.spec.ts`, `responses-provider.spec.ts`, `revisions.spec.ts`.

## Verification

| Command                                                                                        | Result           | Notes                                                                                                |
| ---------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                               | PASS             | Lockfile unchanged.                                                                                  |
| `pnpm format:check`                                                                            | PASS             |                                                                                                      |
| `pnpm lint`                                                                                    | PASS             |                                                                                                      |
| `pnpm typecheck`                                                                               | PASS             |                                                                                                      |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json`                            | PASS             | Diagnostics build verification.                                                                      |
| `pnpm check:architecture`                                                                      | PASS             | 17 packages, 223 files.                                                                              |
| `pnpm check:structure`                                                                         | PASS             |                                                                                                      |
| `pnpm test`                                                                                    | PASS             | 225 diagnostics, 235 investigation, 69 evidence, 60 shared-kernel, 32 database, 368 api; 0 failures. |
| `pnpm exec tsx --conditions=sdris-source --test "src/**/*.spec.ts"` (in `modules/diagnostics`) | PASS             | 225 pass, 0 fail.                                                                                    |
| `f3-remediation.spec.ts` run against the old code (`d3d03c1`, detached worktree)               | 22 FAIL / 8 PASS | The 8 that pass are positive controls or behaviours that already held.                               |
| `pnpm db:test`, smoke test                                                                     | NOT_RUN          | Nothing touching the database, API or web changed.                                                   |
| Live inference                                                                                 | NOT_RUN          | Not authorized.                                                                                      |

The package-manager invocation problem reported by the previous review did not occur here: `pnpm test` ran end to end. No inference of a code regression was made from it.

## Mutation checks

- **Method:** one line is edited, the whole diagnostics suite is run, and the file is restored. 35 mutations were prepared across N1, N2, N5 and N7–N12.
- **Result:** 33 killed, 1 survived, 1 needed a corrected anchor and was then killed.
- **Survivor:** replacing `!('value' in descriptor)` with `false` in the override reader. It is an equivalent mutant: an accessor has no `value`, so the next check rejects the undefined value anyway. The check remains as defence in depth.
- **Weak spot:** the `!Number.isFinite(worstCase)` guard in the budget check is not directly reachable now that configuration is validated, and has no dedicated test.

## Remaining risks and limits

- **Confidentiality:**
  - Screening is pattern based and is not DLP. A model id such as `password-Review42xx` is not credential-shaped, so it passes.
  - A secret that is not in a known shape, or is written in an encoding not listed, can still pass.
  - Decoding is bounded (4 rounds, 24 variants per text).
- **Grounding:**
  - Quantity grounding is lexical. Numeric equality in the same excerpt is still not proof of semantic support.
  - A line that has letters but is itself a line ordinal plus text is treated as content.
  - Identity matching still draws on annotations such as the location field, by design (the Owner asked to keep exact identity matching).
  - N4 and N6 limitations are unchanged.
- **Provenance:** nothing reports live inference. A trusted composition is an AI-02 proposal only: a composition root that constructs the provider itself and injects it into the runner through a sealed factory.
- **Concurrency:**
  - The 200 limit applies to active plus unresolved batches together, so no more than 200 batches can be in flight at once.
  - Same-batch exclusion is per runner instance.
- **Cost:** the input-token estimate is bytes divided by three plus a fixed overhead. It is not a proven upper bound for any tokenizer. The output bound is hard (`max_output_tokens`). Real usage can exceed the estimate.
- **Adapter:** a hostile `fetch` or Proxy can still observe the request. The adapter only guarantees what it sends.

## In-memory limitations

- The unresolved-UNKNOWN table, the keyed results, the active-batch table and the one-active-analysis rule live in the runner instance. A restart or a second instance loses them and makes no exactly-once claim.
- Restart-safe tracking, shared exclusion and persistence are AI-02 obligations.
- After an UNKNOWN outcome a batch needs `RE_EXECUTE_AFTER_UNKNOWN_OUTCOME` with the named previous analysis id.

## Proposed deltas (documents not edited)

- AI-00 section 5.4 (record): superseded by `/5`. Provenance is simulated-only until a trusted composition exists.
- AI-00 section 5.3: measurement grounding comes from the source excerpt only.
- ADR-028: capacity reservation, the screened-manifest boundary and "no transport identity is trust" as decisions.

## Owner decisions

1. N11: whether to adopt the byte count as a hard upper bound on input tokens for the budget check. That is at most three times stricter than the current estimate.
2. Whether the combined 200-batch bound on active plus unresolved work is acceptable, or the two limits should be separate.
3. The AI-02 trusted-composition design for any future live-inference claim.

## Recommended independent Codex re-review scope

- Re-run all nine probes against the new HEAD.
- Attack layered encodings in source evidence and in the provider-bound request.
- Try accessor, Proxy and prototype tricks on every adapter option and on the request.
- Race admission under concurrent distinct batches and keys.
- Confirm no public export returns unscreened manifest or snapshot-derived hashes.
- Check that no record field can still carry configuration or provider text.

## Recommendation

Ready for independent re-review. Not ready for acceptance. AI-01 FINAL ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. `LIVE_INFERENCE: NOT_RUN`.
