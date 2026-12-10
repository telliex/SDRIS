# AI-01 Independent Implementation Review

- **Reviewed:** branch `feat/mvp-v1-1-ai-analysis`, commits `c147337` (AI-01) and `6533c53` (notes), on baseline `48d53e2454fff2e35798d2f16f57f4f757af5b65`.
- **Reviewer:** Claude Code, re-reading its own implementation as a source review. This is **not** the pending independent (Codex) review; it does not replace it.
- **Method:** line-by-line reading of every non-test source file, comparison against ADR-028, the AI-00 specification, the AI-01 authorization and AGENTS.md, then **executable probes** of each suspected defect. Passing tests were not treated as evidence of correctness: the 83 tests pass, and the probes below show defects they do not detect.
- **Constraint kept:** no production code, migration, matrix or ADR change; no provider call (the "real" adapter was pointed only at throw-away loopback servers).
- **Verdict:** **MAJOR DEFECTS FOUND (2 high, 5 medium).** Per the instruction, work stopped here; the AI-02 design deliverables were **not** produced. AI-01 should not be accepted as is.

## Files inspected

`modules/diagnostics/`: `package.json`, `tsconfig.json`, `src/public/index.ts`, `src/domain/{canonical,evidence-snapshot,input-manifest,limits,output,prompt,result,revisions,sanitize,screening,validation}.ts`, `src/application/{provider-port,run-analysis}.ts`, `src/infrastructure/openai/responses-provider.ts`, `src/testing/{fake-provider,fixtures}.ts` and all five `*.spec.ts` files. Also read: `docs/adr/ADR-028-*.md`, `docs/specs/AI-00-*.md`, `docs/specs/AI-01-implementation-notes.md`, `AGENTS.md` sections 4, 6, 8, 9, `scripts/architecture/dependency-matrix.json`, `modules/evidence/src/public/import-dto.ts`. Probes (not committed): `scratchpad/review/probe.ts`, `probe2.ts` in the session scratchpad.

## Test evidence

`pnpm test` (all packages) passes; diagnostics 83/83. `check:architecture`, `check:structure`, lint, format and typecheck pass. Ten mutations of the production code were each caught by the suite. None of that exercises the defects below, because the tests encode the same assumptions as the code. Probe output (verbatim):

```text
E1a JSON-escaped quoted password: status=COMPLETED blocked=- providerCalls=1 leaksPrefix=true
E1b JSON-escaped quoted api_key:  status=BLOCKED   blocked=SENSITIVE_CONTENT_BLOCKED providerCalls=0
E1c unquoted password (control):  status=BLOCKED   blocked=SENSITIVE_CONTENT_BLOCKED providerCalls=0
E2  key cut by the 600-char limit: status=COMPLETED blocked=- providerCalls=1 leaksPrefix=true
E3/E7 attempt-timeout, real adapter: category=ABORTED certainty=UNKNOWN attempts=1 serverProcessed=1 costReported=null
E8  external abort mid-flight:      category=ABORTED certainty=UNKNOWN
E4  Retry-After 120000ms -> waited 30000ms before retrying
E5  evidence "4890 MB" restated as "4890 MB/s": validation=VALID issues=0
E6  claim supported only by batch-context item E1: validation=VALID
E9  malformed snapshot: THROWS TypeError
connection dropped after the server accepted the request: attempts=2 serverReceived=2 failure=NETWORK/UNKNOWN costReported=null perRunCostCap=0.09 worstCasePerAttempt~0.082762
```

## Findings

### High

**H-1 — Sensitive-data screening can be bypassed, and a truncated credential still reaches the provider (A-6; review items 6, 9).**
`run-analysis.ts` screens `prompt.input`, the **JSON-serialised, already-truncated** payload. (a) JSON escapes the quotes of `password="Sup3rSecretValue"` to `\"`, and the `CREDENTIAL_ASSIGNMENT` pattern (`["']?[^\s"',;]{4,}`) cannot match across `\"`: probe E1a was **sent to the provider** (E1c, the unquoted form, is blocked; E1b with single quotes is blocked). (b) Screening runs after the 600-character cut, so a credential split by the cut is not recognised yet its prefix is sent (E2: `AKIAABC…` transmitted). Contradicts "rejection of known credentials" and "defense in depth". The existing screening test only used unquoted, un-truncated secrets.
_Remediation:_ screen each **raw sanitised value before truncation**, not the serialised payload; widen the assignment pattern for quoted and escaped forms; add boundary and escaped-form tests; screen file names and attribute values explicitly.

**H-2 — Automatic retry of an unknown outcome can silently run a second paid inference, and the cost cap is not cumulative (Owner requirement "no silent duplicate inference", review item 4).**
The runner retries `TIMEOUT`, `NETWORK` and `UNAVAILABLE`, all of which are `UNKNOWN` outcomes (the provider may have processed and billed the request). Probe: the server accepted the request and dropped the connection; the runner sent it **twice** (`serverReceived=2`), reported only one failure, `costReported=null`, and a run whose worst case per attempt (0.083 USD) fits under a 0.09 cap actually exposed up to 0.166 USD. Cost counts only the last response; attempts that may have been billed are invisible. The record gives the caller no signal that two executions may have happened.
_Remediation:_ auto-retry only outcomes known not to have been processed (HTTP 429 and pre-send failures such as connection refused or DNS errors); on `UNKNOWN` return an explicit unknown-outcome result and let the caller start a **new execution** deliberately; enforce the budget cumulatively over attempts; add `costComplete` and per-attempt records.

### Medium

**M-1 — The runner's attempt timeout and a caller cancel are both reported as `ABORTED` and not retried (review item 3).** The adapter classifies by "the signal I was given is aborted"; the runner's own timer aborts that same signal (E3, E8). The documented `TIMEOUT` category is reachable only when the adapter's separate 120 s timer wins the race with the runner's identical 120 s timer. The unit test used a fake provider, so it did not show this. Caller cancellation and timeout cannot be distinguished.

**M-2 — `Retry-After` is shortened, not respected (provider requirement).** `min(maxMs, max(retryAfter, jitter))` truncates a 120 s instruction to 30 s (E4). The provider documentation says to wait at least as long. If the instruction exceeds the cap or the remaining deadline the run should stop, not retry early.

**M-3 — Units are never validated (CLAUDE.md golden invariant on ambiguous FIO units; review item 5).** V04 compares numbers only. Evidence `4890 MB` restated as `4890 MB/s` passes with no issue (E5). The same applies to `GB`/`GiB`, `°C`/`°F`.

**M-4 — The batch-context item is a universal citation (review item 5).** E1 always exists, so any claim "supported" by `E1` satisfies V02/V03 (E6). Observations about log events should have to cite at least one non-context item.

**M-5 — Contract: a REJECTED output is still exposed as `output`.** AI-00 said a rejected output is kept for audit but not presented as an analysis; the record has `output` populated with `validationStatus = REJECTED`. A consumer that reads `output` first is misled. It needs a distinct field (for example `rejectedOutput`) with `output` null.

**M-6 — Cost and usage are incomplete without saying so (review item 4).** Only the last response contributes usage; there is no `costComplete` flag, so an independent project cannot tell a true zero from an unknown one.

**M-7 — A caller-supplied snapshot is not validated (review item 2).** A malformed snapshot throws a raw `TypeError` (E9), while other operational problems return a record. The API adapter will supply the snapshot, but the contract should be explicit and bounded (counts, string lengths).

### Low

- **L-1 Layering:** `domain/result.ts` imports types from `application/provider-port.ts` (domain depends on application). The architecture checker does not cover intra-module layers.
- **L-2 Snapshot omissions versus AI-00 §5.1:** duplicate-log notes (`duplicateOfLogId`) and coverage (`recognizedLineCount` of `lineCount`) are carried in the snapshot but never reach the model, which is therefore not told how little of a log was understood and may over-claim "nothing else is wrong".
- **L-3** The adapter reads the whole response body before applying its size cap.
- **L-4 Data minimisation:** declared serial and part numbers are sent to the provider as plain text.
- **L-5** The in-memory idempotency cache keeps definite failures (for example a 429), so the same key can never retry; AI-02 must state this deliberately.
- **L-6** `analysisId` is generated only when the record is finalised; a persistent run needs its id at the PENDING insert, so the runner needs a create/execute split.
- **L-7** Failure categories differ from the categories drafted for migration 0006; a single mapping is needed.
- **L-8** `src/testing/` is not excluded from any future build output; AI-02 composition must keep it unreachable.

### Confirmed sound (read and tested)

No Evidence import and no database access; the architecture checker passes; no logging statements exist in the module; the key is absent from errors, serialisation and request bodies (tested); `store:false`, no tools, strict schema, redirects refused, loopback or OpenAI host only; kind labelling prevents a stub from being reported as live inference; insufficient evidence makes zero provider calls and does not depend on `findings.length`; hedged wording is not rejected.

## Test gaps

No test for: credentials in escaped/quoted form or crossing the truncation point or in `source`/`testName`; a timeout or cancel through the **real adapter and runner together**; unknown-outcome retries counting calls on the wire; `Retry-After` above the cap; cumulative cost across attempts; unit restatement; citation of the context item only; a malformed or oversized snapshot; the contract fields a validation project reads when output is rejected.

## Required decisions before AI-02 design continues

1. Authorize an **AI-01R remediation** (production-code change, not covered by this design task): H-1, H-2, M-1…M-7, with tests, and a fresh review.
2. Retry policy: confirm that an unknown provider outcome is **never retried automatically** and that a new execution is always an explicit caller action (this decides the AI-02 lifecycle, so the AI-02 design should follow it, not precede it).
3. Whether units, context-only citation and snapshot validation are rules (errors) or warnings.
