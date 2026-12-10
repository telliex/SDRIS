# AI-01R Remediation Report

- **Scope:** fixes for the defects in [AI-01-independent-implementation-review.md](AI-01-independent-implementation-review.md), with regression tests. Diagnostics module only.
- **Baseline:** `48d53e2454fff2e35798d2f16f57f4f757af5b65`. Branch `feat/mvp-v1-1-ai-analysis`. Started from `8990b52`.
- **Not changed:** main, ADR-028 (still PROPOSED), the AI-00 specification, the dependency matrix, migrations, Evidence, apps, Sprint 0, G5, PR #15. No migration 0006, no persistence, no API or Web change, no push.
- **LIVE_INFERENCE: NOT_RUN.** The real OpenAI endpoint was never contacted. Every network test uses a disposable loopback HTTP server. AI-01 remains **not** accepted; an independent Codex review is still required.

## Reproduction and results

Defects were reproduced on the unmodified code first (probe output below), 21 of the 22 first regression tests failed before the fix (the 22nd, final-request screening of an e-mail address, passed because that layer already existed), and the same probes were re-run after the fix.

| Id                                            | Before (AI-01, `c147337`)                                                      | After                                                                                                                         | Status                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| H-1 quoted password                           | status COMPLETED, request **sent**, secret in payload                          | BLOCKED, 0 requests                                                                                                           | FIXED                                              |
| H-1 credential cut by the 600-character limit | request sent, prefix `AKIAABC…` transmitted                                    | BLOCKED, 0 requests                                                                                                           | FIXED                                              |
| H-2 accepted request then disconnect          | 2 requests reached the server, cost null, cap exposure 0.166 USD on a 0.09 cap | **1** request, `UNKNOWN`, `cost.knownUsd=null`, `maxPossible 0.0834 ≤ 0.09`                                                   | FIXED                                              |
| M-1 attempt timeout / caller cancel           | both `ABORTED`                                                                 | `ATTEMPT_TIMEOUT` / `CALLER_CANCELLED` / `DEADLINE_EXCEEDED` with `cancellationOrigin`                                        | FIXED                                              |
| M-2 Retry-After 120 s                         | waited 30 s, retried early                                                     | waited 120 s; beyond the deadline: stops, no early retry                                                                      | FIXED                                              |
| M-3 "4890 MB" vs "4890 MB/s"                  | VALID                                                                          | REJECTED (`UNIT_NOT_SUPPORTED_BY_EVIDENCE`)                                                                                   | FIXED                                              |
| M-4 claim citing only E1                      | VALID                                                                          | REJECTED                                                                                                                      | FIXED                                              |
| M-5 rejected output                           | exposed as `output`                                                            | `output: null`, isolated untrusted `rejectedOutput`                                                                           | FIXED                                              |
| M-6 cost                                      | last response only, no completeness flag                                       | cumulative ledger, `complete`, `unknownExposureUsd`, `maxPossibleUsd`                                                         | FIXED                                              |
| M-7 malformed snapshot                        | raw `TypeError`                                                                | `SnapshotValidationError` (paths and codes only)                                                                              | FIXED                                              |
| L-1 domain imports application                | yes                                                                            | provider vocabulary moved to `domain/provider-types.ts`; a test enforces the direction                                        | FIXED                                              |
| L-2 duplicate logs, line coverage             | not sent                                                                       | in the context item (`logCoverage`, duplicate count) and the prompt                                                           | FIXED                                              |
| L-3 response size read after buffering        | whole body buffered                                                            | streamed and cut at the limit; test with an endless body                                                                      | FIXED                                              |
| L-4 declared SN/PN sent                       | sent                                                                           | withheld (presence flag only)                                                                                                 | FIXED                                              |
| L-5 failure caching                           | definite failures cached                                                       | only outcomes that cannot cause a duplicate inference are cached or forgotten as described below; bounded (100)               | FIXED                                              |
| L-6 id created at the end                     | at the end                                                                     | created at the start, or supplied by the caller                                                                               | FIXED                                              |
| L-7 categories vs migration                   | differ                                                                         | one closed list `FAILURE_CATEGORIES` in code; the 0006 draft's category names still differ                                    | PARTIALLY_FIXED                                    |
| L-8 test helpers in builds                    | no exclusion                                                                   | `tsconfig.build.json` excludes them; a test proves the public graph never reaches them; no build script exists to exercise it | PARTIALLY_FIXED / NOT_VERIFIED (real build output) |

Raw probe output: before (`/private/tmp/claude-501/-Users-lucas-Desktop-SDRIS/beef6a62-bf5d-4e9b-881a-a6d2678d066b/scratchpad/review/before-probe.txt`) and after (`/private/tmp/claude-501/-Users-lucas-Desktop-SDRIS/beef6a62-bf5d-4e9b-881a-a6d2678d066b/scratchpad/review/after-probe.txt`) in the session scratchpad.

```text
BEFORE  E1a quoted password: status=COMPLETED providerCalls=1 leaksPrefix=true
BEFORE  E2 cut credential:   status=COMPLETED providerCalls=1 leaksPrefix=true
BEFORE  dropped connection:  attempts=2 serverReceived=2 costReported=null (cap 0.09, worst case per attempt 0.083)
AFTER   E1a quoted password: status=BLOCKED   providerCalls=0 leaksPrefix=false
AFTER   E2 cut credential:   status=BLOCKED   providerCalls=0 leaksPrefix=false
AFTER   dropped connection:  attempts=1 serverReceived=1 costKnown=null complete=false maxPossible=0.083364
```

## Retry and cost semantics (binding Owner policy)

- **Automatic retry only when non-processing is established:** an HTTP 429 rate-limit response (not a quota or spend-limit code), or a connection that never opened (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH`, `ENETUNREACH`, connect timeout; every underlying cause must be a connect-phase code). A call cancelled before it starts is also definite.
- **UNKNOWN, never retried:** timeout, cancellation after the request may have been sent, connection reset, an unexplained network error, any HTTP 5xx, and any error whose non-processing cannot be demonstrated. HTTP 4xx other than 429 and quota errors are definite rejections and not retryable.
- **A second execution needs explicit intent:** after an UNKNOWN outcome the runner remembers the unresolved run per batch (in memory, bounded 200). A new run for that batch is BLOCKED (`UNKNOWN_OUTCOME_UNRESOLVED`) unless it carries `intent: { kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME', previousAnalysisId }` naming that run; a wrong or stale id is BLOCKED (`RE_EXECUTION_NOT_APPLICABLE`). The same idempotency key returns the unknown record and never executes again. These guards are in memory only: a restart forgets them (AI-02 must persist them).
- **Retry-After is a minimum:** never shortened. If it does not fit the remaining deadline the run stops with `RETRY_AFTER_EXCEEDS_DEADLINE` (definite not processed) and no attempt is made. Our own backoff is capped separately.
- **Cost is cumulative over the execution:** a ledger records known usage, partial usage and unknown attempts. `knownUsd` is `null` (never 0) when cost is unknown; `unknownExposureUsd` is the worst case of attempts that may have been billed; `maxPossibleUsd` = known + exposure. A further attempt is refused when known + exposure + one worst-case attempt would exceed the budget. Under the retry policy the ledger only ever grows from an UNKNOWN attempt, after which no retry happens, so that refusal is a defensive second line rather than a path exercised by the integration tests; it is unit-tested on the ledger.

## Contract changes and compatibility

New record revision `sdris.ai-analysis-record/2` (prompt `/2`, manifest `/2`, validation rules `/2`; the output schema `sdris.ai-analysis-output/1` is unchanged). No consumer of `/1` exists yet (nothing persisted or exposed), so there is no compatibility break in practice; the change is additive-breaking and is recorded here as a **proposed delta to ADR-028 and AI-00 §5.4** (neither document was edited and neither is accepted):

1. `output` is non-null only for `VALID` / `VALID_WITH_WARNINGS` (a union discriminated by `validationStatus`). `REJECTED` records carry `output: null`, `resolvedCitations: []` and `rejectedOutput { untrusted: true, sha256, length, untrustedText | null, withheld }`; secret-bearing rejected text is withheld.
2. `usage.estimatedCostUsd` is replaced by `cost { knownUsd | null, complete, unknownExposureUsd, maxPossibleUsd, budgetUsd, pricingLabel }`; `usage` gains `complete` and `reportedResponses`.
3. `failure` gains `cancellationOrigin`, `retryAfterMs`, `retryStoppedBy`; failure categories are the closed list `FAILURE_CATEGORIES` (`ATTEMPT_TIMEOUT`, `DEADLINE_EXCEEDED`, `CALLER_CANCELLED`, `CONNECTION_FAILED`, `NETWORK`, `RATE_LIMITED`, `QUOTA_EXHAUSTED`, `UNAVAILABLE`, `AUTH`, `REJECTED_REQUEST`, `MALFORMED_RESPONSE`, `PROVIDER_CANCELLED`, `PROVIDER_REFUSAL`, `OUTPUT_INCOMPLETE`, `RETRY_AFTER_EXCEEDS_DEADLINE`, `INTERNAL`). The `TIMEOUT` / `ABORTED` categories of AI-01 are gone.
4. `input.manifest` is `null` for any record created before the evidence passed screening (sensitive-content blocks, invalid configuration, missing declaration, unknown-outcome guard).
5. New block reasons `UNKNOWN_OUTCOME_UNRESOLVED`, `RE_EXECUTION_NOT_APPLICABLE`, `INVALID_REQUEST`; `run()` rejects with `SnapshotValidationError` for a malformed snapshot instead of returning a record.
6. Manifest items carry `evidenceClass` (`BATCH_METADATA` vs `SOURCE_OBSERVATION`); declared serial and part numbers are replaced by presence flags.
7. Failure vocabulary for AI-02: the migration 0006 draft's `error_category` examples must be replaced by `FAILURE_CATEGORIES`, and the draft needs a place for `certainty`, `cancellationOrigin` and the cost fields (`cost_complete`, `unknown_exposure_micro_usd`); this is for the AI-02 design, not done here.

## Existing tests that changed, and why

No assertion was weakened to pass. These existing tests encoded the superseded AI-01 behaviour and were rewritten to the binding policy: timeout / 5xx / network failures are no longer retried (calls 2 → 1, category `ATTEMPT_TIMEOUT` / `DEADLINE_EXCEEDED`), the attempt-cap test now uses 429 responses, "an unknown outcome is not cached" became the opposite (guarded), cost assertions moved to `cost.knownUsd`, rejected text moved to `rejectedOutput`, a declared serial can no longer be quoted, the HTTP-classification table marks 5xx non-retryable, revision pins and revision names moved to `/2`, and one fixture reused a test-result id (the new snapshot validation rightly rejected it).

## Verification

| Command                                                  | Result                                                                                                                                 |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @sdris/diagnostics test`                  | PASS, 114 tests (AI-01: 83)                                                                                                            |
| `pnpm test` (all packages)                               | PASS: root 399, shared-kernel 60, database 32, **diagnostics 114**, investigation 235, evidence 69, api 368; 0 failures                |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`       | PASS                                                                                                                                   |
| `pnpm check:architecture`                                | PASS (the checker caught a test in `application/` importing an infrastructure adapter; the test was moved to `infrastructure/openai/`) |
| `pnpm check:structure`, `pnpm install --frozen-lockfile` | PASS                                                                                                                                   |
| Not run                                                  | `pnpm db:test` and the local smoke (no database, API or Web code changed)                                                              |

**Mutation results (21 mutants, all KILLED):** pre-truncation screening ignored; final-request screening ignored; serial/part numbers sent again; manifest kept in blocked records; unknown outcomes retryable; unknown-outcome guard removed; unknown outcome not remembered by the idempotency key; refused connection treated as unknown; cancellation origin ignored; Retry-After shortened; Retry-After beyond the deadline still retried; unit check removed; hypothesis context-only rule removed; observation context-only rule removed; rejected output exposed as `output`; secret-bearing rejected text kept; unknown attempt costs nothing; unknown cost reported as zero; snapshot validation bypassed; streaming size bound removed; caller analysis id ignored. Two defence layers overlap by design (raw-string cross-item screening and final-request cross-item screening): removing either alone survives, removing both fails the test.

## Remaining limitations (honest)

**Sensitive-data screening is a net, not a guarantee.** It blocks the credential shapes and the e-mail pattern listed in `screening.ts`, partial key prefixes, quoted and escaped assignments, zero-width hiding, line-break splits, cross-item splits, and 40+ character mixed-case tokens. It does **not** detect: public IP addresses, host names, MAC addresses, serial numbers that were not declared, passwords written without a keyword, secrets in prose, short or low-entropy secrets, base64 fragments below the length threshold, non-ASCII look-alike characters, or confidential text that matches no pattern. High-entropy and `token`/`secret` rules may block benign text (the run is then refused, not truncated). The synthetic-data declaration and the human responsibility not to import real logs remain the primary control.

- **Units and citations are lexicon heuristics.** Only the listed unit family is checked (bytes, bits, rates, hertz, temperature, volts, watts, amps, time, RPM, IOPS, percent); an unlisted unit is not validated. The metadata-versus-diagnostic wording test is vocabulary based and can misclassify a sentence. Neither proves correctness.
- **In-memory only.** Idempotency, the unknown-outcome guard and the per-batch history disappear on restart. No exactly-once claim is made.
- **An unknown outcome may still have been billed;** the ledger reports exposure, it cannot know.
- **`fetch` error codes** were verified on the local Node 22.23 only. Behaviour behind a proxy, with TLS failures, or on other runtimes is NOT_VERIFIED and would be classified UNKNOWN (the safe direction) unless it matches the connect-phase codes.
- **Provider response fields** (`usage` names, `status` values, model parameter support) are still unconfirmed by a live call.

## Remaining decisions for AI-02 design

Persistence of the unresolved-unknown guard and of intents; reconciliation of an immutable terminal row after an unknown outcome (for example a separate append-only reconciliation record, since terminal rows must stay immutable); the `ai_analysis_run` columns for certainty, cancellation origin and cost completeness; whether synchronous awaited execution suffices for the local-only MVP (the runner is already awaited); cloud implications (no durable background execution can be assumed); how the API maps `SnapshotValidationError` and the new block reasons to HTTP status codes.

## Recommendation

Request the independent Codex review of AI-01 plus this remediation before any AI-02 implementation. AI-01 is **not** declared accepted.
