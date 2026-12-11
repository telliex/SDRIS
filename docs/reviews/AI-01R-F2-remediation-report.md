# AI-01R-F2 Remediation Report

- **Scope:** targeted remediation of the 12 findings N1 to N12 of the independent Codex re-review of `efccc4ba5ffccb4a35cacec6e95e4f3f037e609d`. Diagnostics module only. Branch `feat/mvp-v1-1-ai-analysis`.
- **Not changed:** main, ADR-028 (still PROPOSED), the AI-00 specification, the dependency matrix, migrations (no 0006), Evidence, apps, Sprint 0, G5, PR #15. No persistence, HTTP API or Web UI. Nothing pushed, merged or opened as a PR.
- **LIVE_INFERENCE: NOT_RUN.** The real OpenAI endpoint was never contacted. All network tests use a loopback HTTP server and synthetic data.
- **AI-01 ACCEPTANCE: HOLD. AI-02: HOLD.** This report claims no acceptance and no complete semantic safety.
- **Source of the findings.** The formal Codex report file was not available to this session. The findings were taken from the Owner's authorization text and from the reviewer's local probe script, which was re-run before (`n-before`) and after (`n-after`) the changes. Each finding below was reproduced before any code was modified.

## Design change in one paragraph

F1 added more pattern checks. F2 moves the trust boundary instead:

- SDRIS (not the model) owns every displayed action field (a closed catalog).
- Model rationale is quarantined as untrusted.
- Records are frozen and copied per caller.
- Provenance is bound to the exact attested adapter.
- Provider-controlled strings are accepted only as opaque tokens.
- Capacities fail closed.
- Budgets are compared unrounded.
- The published fingerprint comes only from screened or opaque data.

## Contract revisions

| Contract         | Before                       | Now                          | Why                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Output schema    | `sdris.ai-analysis-output/2` | unchanged                    | Same fields; the schema constant is now deep-frozen.                                                                                                                                                                                                               |
| Record           | `sdris.ai-analysis-record/3` | `sdris.ai-analysis-record/4` | `approvedChecks` built only from the catalog, separate `untrustedRationales`, `authority.prose` and `forbiddenDecisions`, provenance split into claimed / configured / observed / attested, new block reasons, nullable fingerprints, `INTERNAL` failure category. |
| Input manifest   | `sdris.ai-input-manifest/2`  | `sdris.ai-input-manifest/3`  | The manifest no longer carries a snapshot fingerprint.                                                                                                                                                                                                             |
| Prompt           | `sdris-ai-prompt/3`          | `sdris-ai-prompt/4`          | Catalog and untrusted-rationale wording, no repair or shipment authority.                                                                                                                                                                                          |
| Validation rules | `sdris-ai-validation/3`      | `sdris-ai-validation/4`      | Sign, unit, dimension and role aware measurements, whole-token identities, topic check, authority prose, decoded-payload screening.                                                                                                                                |

Fingerprints are pinned in `revisions.spec.ts`. Breaking changes: record `/3` consumers must move to `/4`. No `/3` record was ever persisted. A future consumer (AI-02) must be written against `/4`.

## Status of each finding

| Id  | Sev | Status          | Summary                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | --- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | P1  | FIXED           | The raw text and the decoded JSON (escapes decoded, keys and string leaves singly and joined) are screened whether or not the payload matches the schema. Short password assignments are credentials; placeholders such as `none`, `redacted` or `masked` are not. A secret-bearing payload is REJECTED and not retained.                                                                     |
| N2  | P1  | FIXED           | The withheld record is rebuilt from a whitelist, keeps the original failure certainty, and takes provider name, response id and model only as opaque tokens (a name is validated at configuration). Cached records are frozen masters; each caller gets a deep copy, including callers sharing an in-flight run.                                                                              |
| N3  | P1  | FIXED           | `ACTION_CATALOG` (nine read-only actions) owns id, label, purpose and safety. The model chooses an id and an optional target only. Its rationale sits in `untrustedRationales`, is never copied into an approved check, and is screened. Unknown ids and unsafe parameters are rejected. Nothing is executable or auto-executed.                                                              |
| N4  | P1  | PARTIALLY_FIXED | Prose that asserts a cause, a hardware verdict, a repair outcome or a release / shipment clearance is REJECTED (excused only by a short explicit negation). The four reviewer examples are rejected. Detection is phrase based; paraphrases outside the lists can pass. The record declares the prose untrusted and lists the forbidden decisions.                                            |
| N5  | P1  | FIXED           | Values keep sign, unit, dimension and quantity role (measurement / threshold / count). Units and dimensions are never inferred from a number. Serials must appear in the cited evidence. Labels compare as whole tokens (`DIMM_A10` is not `DIMM_A1`). Line numbers and file names are not evidence.                                                                                          |
| N6  | P2  | PARTIALLY_FIXED | Every observation or hypothesis needs a SOURCE citation (batch metadata alone no longer supports a hardware statement), and a hardware topic must occur in the cited evidence. The topic lexicon is finite and semantic support is still not verified (`authority.semanticSupportVerified:false`).                                                                                            |
| N7  | P1  | FIXED           | Provenance is an application decision. It requires the registry entry, the exact prototype, the exact `analyze` function and no own `analyze`. A subclass, override, proxy, `Object.create` copy, injected transport or fake endpoint is SIMULATED. Claimed identity, configured endpoint, observed response and trusted classification are separate fields. This is not cryptographic proof. |
| N8  | P2  | FIXED           | Request overrides are validated and copied; the exact instance, prototype and class are frozen. Mutation or `toJSON` cannot override `store:false` or add metadata. The wire body was checked.                                                                                                                                                                                                |
| N9  | P2  | FIXED           | `cancelled` is a processed provider cancellation; `queued` and `in_progress` are malformed / UNKNOWN; unknown or missing statuses never read as a result. Quota and spend-limit errors are non-retryable whether the marker is in `error.code` or `error.type`.                                                                                                                               |
| N10 | P2  | FIXED           | A later definitely-unprocessed execution no longer clears an unresolved UNKNOWN; it clears only when a deliberate re-execution obtains a response. At most 200 unresolved UNKNOWN batches and 1000 keyed results are tracked; beyond that the runner blocks (no eviction, no persistence).                                                                                                    |
| N11 | P3  | FIXED           | Budgets compare unrounded values (rounding is display only). The request estimate counts instructions, payload and the serialised output schema in UTF-8 bytes plus a fixed 256-token allowance. It is an estimate; no exact-billing claim.                                                                                                                                                   |
| N12 | P3  | FIXED           | The published fingerprint is derived from screened or opaque data, presence flags and counts only. Declared serial / part numbers and unscreened content do not influence it; sensitive evidence publishes none. The raw snapshot fingerprint stays internal (idempotency key).                                                                                                               |

## Before and after: the P1 probes

Output of the reviewer's probe script (`n-before` at HEAD `efccc4b`, `n-after` on the remediated tree).

| Probe                                       | Before                                     | After                                                                      |
| ------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------- |
| unsafe check                                | VALID                                      | REJECTED (`DESTRUCTIVE_COMMAND`, `STATE_CHANGING_INSTRUCTION`)             |
| authoritative RCA                           | VALID                                      | REJECTED (`CAUSE_ASSERTED`, `RELEASE_AUTHORITY_CLAIMED`)                   |
| unrelated E2 / irrelevant E1                | VALID                                      | REJECTED (`HARDWARE_TOPIC_NOT_IN_CITED_EVIDENCE`, `CONTEXT_ONLY_CITATION`) |
| Voltage `-12 V`                             | VALID                                      | REJECTED (`FABRICATED_MEASUREMENT`)                                        |
| Latency `4890` (evidence `4890 MB`)         | VALID                                      | REJECTED (`DIMENSION_NOT_SUPPORTED_BY_EVIDENCE`)                           |
| SSD serial `ABCDEFG` (none in evidence)     | VALID                                      | REJECTED (`UNSUPPORTED_COMPONENT_IDENTITY`)                                |
| `DIMM_A1` where evidence has `DIMM_A10`     | VALID                                      | REJECTED (`IDENTITY_NOT_IN_CITED_EVIDENCE`)                                |
| JSON Unicode-escaped password               | REJECTED with schema errors, text retained | REJECTED `SENSITIVE_CONTENT_IN_OUTPUT`, nothing retained                   |
| `password=abc` in a valid output            | COMPLETED / VALID                          | REJECTED                                                                   |
| malicious provider name `password=Review42` | record retained it                         | refused at configuration (`AnalysisConfigError`)                           |
| cache mutation then replay                  | replay returned `password=Review42`        | replay returned the original summary                                       |
| sub-micro budget                            | COMPLETED                                  | BLOCKED, 0 provider calls                                                  |
| subclass with overridden `analyze`          | `REAL_ATTESTED_TRANSPORT`, live true       | SIMULATED, live false                                                      |
| wire body                                   | `store:true`, `metadata` present           | only `store:false`, no metadata, no `toJSON`                               |
| cancelled envelope                          | COMPLETED                                  | FAILED / NOT_VALIDATED                                                     |
| quota only in `error.type`                  | RATE_LIMITED, 2 requests                   | QUOTA_EXHAUSTED, 1 request                                                 |
| UNKNOWN then definite-unprocessed           | later run COMPLETED (3 calls)              | BLOCKED (2 calls)                                                          |

## Changed files

Domain: `actions.ts`, `components.ts` (new), `cost.ts`, `freeze.ts` (new), `input-manifest.ts`, `measurements.ts`, `output.ts`, `prompt.ts`, `prose-safety.ts`, `provenance.ts`, `result.ts`, `revisions.ts`, `screening.ts`, `snapshot-validation.ts`, `validation.ts`.
Application: `run-analysis.ts`. Infrastructure: `openai/responses-provider.ts`. Testing: `testing/fixtures.ts`.
Specs: `f2-remediation.spec.ts` (new, 42 tests) and updates to `run-analysis.spec.ts`, `remediation.spec.ts`, `f1-remediation.spec.ts`, `validation.spec.ts`, `revisions.spec.ts`. The causal-wording tests were rewritten to the new policy.

## Verification

| Command                                                                                        | Result  | Notes                                                                                            |
| ---------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                                                               | PASS    | Lockfile unchanged.                                                                              |
| `pnpm format:check`                                                                            | PASS    |                                                                                                  |
| `pnpm lint`                                                                                    | PASS    |                                                                                                  |
| `pnpm typecheck`                                                                               | PASS    |                                                                                                  |
| `pnpm exec tsc --noEmit -p modules/diagnostics/tsconfig.build.json`                            | PASS    |                                                                                                  |
| `pnpm check:architecture`                                                                      | PASS    | 17 packages, 223 files.                                                                          |
| `pnpm check:structure`                                                                         | PASS    |                                                                                                  |
| `pnpm test`                                                                                    | PASS    | 197 diagnostics, 235 investigation, 69 evidence, 60 shared-kernel, 32 database, 368 api; 0 fail. |
| `pnpm exec tsx --conditions=sdris-source --test "src/**/*.spec.ts"` (in `modules/diagnostics`) | PASS    | 197 pass, 0 fail.                                                                                |
| `pnpm db:test`, smoke test                                                                     | NOT_RUN | Nothing touching the database, API or web changed.                                               |
| Live inference                                                                                 | NOT_RUN | Not authorized.                                                                                  |

## Mutation checks

Each mutation edits one line, runs the suite and restores the file.

- **First pass:** 28 applicable mutations. 21 killed and 7 survived. One mutation did not apply because its search text did not match.
- **Survivors:** withheld-certainty fallback, in-flight copy sharing, clause splitting, the prototype check, the `analyze` identity check, the request overhead and the schema bytes.
- **Response:** each survivor got a dedicated test (the last six tests of `f2-remediation.spec.ts`). The unmatched mutation was corrected.
- **Second pass:** all 8 targeted mutations killed.
- **Result:** all 29 distinct mutations are killed, one killed only after the corrected anchor, and the tree was verified restored.
- **Caveats:**
  - The clause-splitting test kills the mutant by asserting that two clauses are reported separately. It does not show that the split changes accept / reject outcomes. Without the split the text was still rejected.
  - The `analyze` identity check is largely redundant with the frozen prototype and the own-property check. It is tested directly against the provenance function, not through the adapter.

## Remaining heuristic and security limits

- N4 and N6 rest on phrase and topic lexicons. Paraphrased authority claims, topics outside the lexicon and semantically unsupported claims that cite a real key of the right topic can pass.
- The model's free text is displayed only as advisory prose and rationale marked untrusted. A consumer must keep that marking.
- Screening is not complete DLP. Unlisted credential formats pass.
- Provenance has no cryptographic proof. A patched global `fetch`, a hostile proxy or code inside the package can still affect it.
- The token estimate is a conservative estimate, not a bill.
- Units outside the lexicon are not checked.

## UNKNOWN and idempotency restrictions

- All state is in memory, per runner. A restart loses the unresolved-UNKNOWN table and the idempotency results.
- After an UNKNOWN outcome a batch cannot be analysed again without the explicit `RE_EXECUTE_AFTER_UNKNOWN_OUTCOME` intent.
- The 200-batch UNKNOWN table and the 1000-result cache fail closed. A full table blocks new work, and nothing is evicted.
- One active analysis per batch is enforced in process only. Restart-safe exclusion and persistence are AI-02 obligations.

## Proposed deltas (documents not edited)

- AI-00 section 5.2 and 5.4: superseded by output `/2` and record `/4`.
- AI-00 section 5.3: add the V13 topic rule and the sign / unit / role / dimension and whole-token identity rules.
- ADR-028: state that action text is SDRIS-owned, model rationale is untrusted, provenance is an application decision, and that capacities fail closed.

## Findings needing an Owner decision

1. N4 and N6 stay PARTIALLY_FIXED. Decide whether lexicon-based prose and topic checks are acceptable for the MVP, or whether free text should be removed from displayed and exported surfaces.
2. Whether a persisted AI-02 design must provide restart-safe UNKNOWN tracking before any live inference.
3. Whether to set a pricing policy that treats the token estimate as binding or as advisory.

## Recommended independent re-review scope

Re-run the N1–N12 probes against the new HEAD. Attack the prose and topic lexicons with paraphrases, the screening layers with other encodings, provenance with in-package attestation, and record immutability through every exported accessor. Confirm that no displayed or exported field can carry model-authored text outside the quarantined rationale.

## Recommendation

Ready for independent re-review. Not ready for acceptance. AI-01 ACCEPTANCE: HOLD. AI-02: HOLD. ADR-028: PROPOSED. `LIVE_INFERENCE: NOT_RUN`.
