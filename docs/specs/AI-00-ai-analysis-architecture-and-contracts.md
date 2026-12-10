# AI-00 — AI Analysis Architecture, ADR and Contracts (MVP v1.1)

- **Status:** PROPOSED. Planning only. No code, no migration file, no matrix change, no network call has been made. Nothing here is approved.
- **Baseline verified:** `48d53e2454fff2e35798d2f16f57f4f757af5b65` (`main`, MVP v1 frozen). Branch `feat/mvp-v1-1-ai-analysis` created from exactly that commit; no remote branch of that name existed.
- **Companion:** [ADR-028](../adr/ADR-028-ai-analysis-diagnostics.md) (proposed).
- **Data rule:** synthetic data only. Local environment only. This document authorizes no public or cloud exposure.
- **Gate:** the Engineering Owner approves this package (ADR, contracts, migration proposal) **before** any structural or persistence change.

## 1. Current architecture assessment

| Area                   | Finding at the baseline                                                                                                                                                                                                                                                                                                                                                                            | Consequence                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Diagnostics code       | `modules/diagnostics` is an empty stub: `src/public/index.ts` is `export {}`, `application/domain/infrastructure` hold only `.gitkeep`, `package.json` has only a TypeScript devDependency, no `test` script, no `composition` export. No other Diagnostics-related code exists (searched).                                                                                                        | AI-01 starts from nothing; no existing contract to preserve.                                                        |
| Schema                 | `diagnostics` PostgreSQL schema exists (migration 0001), with no tables. Migrations 0001–0005 are applied history; the runner enforces checksums.                                                                                                                                                                                                                                                  | Migration 0006 is purely additive.                                                                                  |
| Ownership              | AGENTS.md section 4: Diagnostics owns "AI analysis, recommendations, diagnostic execution"; section 9 names `AIAnalysisRun` (inference and structured validation) distinct from `RecommendationRun` and `DiagnosticDecision`, and requires prompt/model/schema revisions, source references, validation results and limitations to be retained.                                                    | Matches the Owner's direction; the aggregate name follows AGENTS.md.                                                |
| Evidence inputs        | Immutable and already stored: imported logs (sha256, parser revision), finding drafts with severity, confidence, rule id, limitations and a line-range `EvidenceReference` (id, log id, source name, content sha256, lines, ≤3×300-char excerpt), parsed test results, unparsed sections (no id), batch identity status. Exposed as `ImportBatchDto` through `@sdris/evidence` public, types only. | Everything the model needs is available without raw log bytes and without Evidence internals.                       |
| Composition and matrix | `@sdris/evidence/composition` may be imported only by `@sdris/api` at `apps/api/src/evidence/**` (ADR-026). `moduleDependencies` is empty. `contextInfrastructure` has Investigation and Evidence only.                                                                                                                                                                                            | Diagnostics needs its own two matrix entries (section 3); no module edge if the anti-corruption mapper is accepted. |
| Security boundary      | Loopback-only bind, `LoopbackGuard`, `ContentLengthGuard`, exception filter that hides internals, `.env.local` loading outside production, web `middleware.ts` loopback check. No authentication. No outbound network call exists anywhere.                                                                                                                                                        | AI routes reuse these guards; AI introduces the first outbound HTTPS use and the first secret.                      |
| Tooling                | Node 22, pnpm 9.15.9, `fetch` global, no OpenAI SDK, no schema-validation library (no `zod`/`ajv`) in the repo.                                                                                                                                                                                                                                                                                    | Provider and validator can be dependency-free; adding a library is an Owner option.                                 |
| Documentation gaps     | `docs/architecture/architecture-baseline.md`, referenced by AGENTS.md section 2, is **not in the repository**; ADR-001 to ADR-023 are not committed.                                                                                                                                                                                                                                               | Reported, not invented. This proposal relies on AGENTS.md, ADR-025/026 and the code.                                |

## 2. Architecture proposal

### 2.1 Layout (all new code in the owning context)

```text
modules/diagnostics/src/
  domain/          EvidenceSnapshot, manifest builder, sanitiser, sensitive-content screen, output types,
                   strict output validator, grounding validator, revisions, error categories, cost estimate
  application/     AIAnalysisProvider port, EvidenceSnapshotSource port, AIAnalysisRepository port,
                   analysis service (create / run / read), idempotency and lease rules
  infrastructure/  openai/ (Responses API adapter, fetch-based), persistence/ (Diagnostics-owned PostgreSQL adapter, AI-02)
  composition/     factory used only by apps/api/src/ai-analysis/**   (AI-02)
  public/          DTOs and versioned record types only (types and pure helpers, no adapter)
  testing/         fake provider (not exported from public; unreachable from production composition)
apps/api/src/ai-analysis/   controller, guards reuse, evidence-snapshot mapper (ImportBatchDto -> EvidenceSnapshot), config   (AI-02)
apps/web/app/batches/[id]/  AI panel (client component), polling                                                      (AI-03)
```

The mapper lives in the API (the composition layer) because it is the only place that already may see both contexts' published types. Diagnostics never imports an Evidence file.

### 2.2 Execution flow

1. `POST /imports/:batchId/ai-analysis` with `Idempotency-Key` and the synthetic-data attestation.
2. API loads the batch through the existing Evidence service (read only), maps it to an `EvidenceSnapshot`.
3. Diagnostics builds the **input manifest** (section 5.1), runs the **sensitive-content screen** and the **budget pre-flight**. A failure here returns 422 and creates no run row and persists no manifest.
4. Diagnostics inserts the run as `PENDING` (idempotency and one-active-run rules apply), the API returns **202** with the analysis id.
5. In the API process, the run moves to `RUNNING` (lease 5 minutes), calls the provider (bounded attempts, timeout, abort on shutdown), validates the output, and writes exactly one terminal state.
6. Clients poll `GET /ai-analyses/:id`.

In-process execution is deliberate: no durable job system exists yet (`apps/worker` is a stub). A crash leaves a `RUNNING` row whose lease expires; the next request for that batch marks it `FAILED/ABANDONED` (the only permitted transition from a non-terminal state without the provider) and proceeds.

### 2.3 What the model receives and does not receive

Receives only: bounded, sanitised **derived** items (finding descriptions with severity/confidence/rule/limitations and ≤3-line excerpts; parsed test results; unparsed-section excerpts; one batch-context item), each under an application-issued opaque key `E1…En`. It does **not** receive raw log bytes, file contents beyond those excerpts, serial/part numbers other than their declared-unverified flag and value as a contextual item, database ids, or any credential.

It is given **no tools** (no function calling, web search, file search, code execution), so an injected instruction has no action surface; the strict output schema is the only output channel.

## 3. Policy changes proposed for ADR-028 (not applied)

See ADR-028 section 3. In short: `contextInfrastructure["@sdris/diagnostics"]` = `@sdris/database` + `drizzle-orm`; `compositionRoots["@sdris/diagnostics"]` = `@sdris/api` at `apps/api/src/ai-analysis/**`; `moduleDependencies` unchanged. **AI-01 needs no policy change.** AI-02 will also need the pinned tests that count migrations and matrix entries (`infrastructure/database/src/migrations.integration.test.ts`, `tests/architecture/boundaries.test.mjs`, and any pinned public-surface fixture) updated; that needs its own explicit authorization at the AI-02 gate.

## 4. Model-provider integration and authentication requirements

| Topic                             | Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API                               | OpenAI **Responses API**, `POST https://api.openai.com/v1/responses`, bearer key from the server environment. Host is a constant; it is overridable only through a constructor option used by tests with a local stub server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Structured output                 | `text.format = { type: "json_schema", name: "sdris_ai_analysis_output_1", strict: true, schema }`. Documented constraints (OpenAI structured-outputs guide, read 2026-12-09): root must be an object; every property listed in `required`; `additionalProperties: false` on every object; up to 5,000 properties and 10 nesting levels; `anyOf`, `enum`, `pattern`, `minimum/maximum`, `minItems/maxItems` supported; `allOf/not/if/then/else` unsupported. The schema in 5.2 uses only supported keywords and no `minLength/maxLength` (not listed as supported), so length limits are enforced by the application validator, not trusted to the schema. The model must still be checked for a **refusal** item and for `status: "incomplete"` before parsing. |
| Model                             | `SDRIS_AI_MODEL` is **required, with no default**. Missing = fail closed. The resolved model string returned by the API is stored beside the requested one. The OpenAI models page (read 2026-12-09) lists GPT-6.2 Astra (`gpt-6.2-astra`), GPT-6.2 Sol (`gpt-6.2-sol`), GPT-6.1 Terra (`gpt-6.1-terra`) and GPT-6 Luna (`gpt-6-luna`); **it does not state which support structured outputs, nor snapshot/alias policy**, so no model is assumed. The first live smoke test (AI-01/AI-05) establishes and records the working model.                                                                                                                                                                                                                           |
| Reasoning models                  | If the chosen model reasons, reasoning tokens count against `max_output_tokens`; the budget therefore leaves headroom (default 8,000) and an `incomplete`/`max_output_tokens` result is a controlled failure (`OUTPUT_INCOMPLETE`), never parsed. Optional `SDRIS_AI_REASONING_EFFORT`; request-parameter shapes (`reasoning`, temperature support) are **to be verified in the AI-01 spike**, not assumed.                                                                                                                                                                                                                                                                                                                                                     |
| Retention parameters              | `store: false` on every request; no `previous_response_id`, no conversations, no background mode. See section 8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Secret handling                   | `OPENAI_API_KEY` is read only in `apps/api/src/ai-analysis/**` from the process environment (`.env.local` is already loaded outside production and is git-ignored). Never logged, never in an error message (errors are mapped to categories), never in the database, never in a response, never reachable by `apps/web` (no `NEXT_PUBLIC_*`). A startup check refuses a key that is the literal placeholder.                                                                                                                                                                                                                                                                                                                                                   |
| Fail closed                       | AI enabled only with `SDRIS_AI_ENABLED=true` **and** model, key, price configuration and caps all valid. Otherwise AI routes answer `503 AI_NOT_CONFIGURED` and no provider object exists. A non-test environment cannot select the fake provider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Timeouts / retries / cancellation | Per-attempt timeout 120 s, overall deadline 240 s, at most **2 attempts**; retry only on network error, timeout, 429 and 5xx, with exponential backoff and jitter, honouring `Retry-After` up to a 30 s cap; never retry a 4xx other than 429, a refusal, an incomplete response or an invalid output. An `AbortController` aborts on timeout and on application shutdown (run becomes `FAILED/SHUTDOWN` if it can still be written).                                                                                                                                                                                                                                                                                                                           |
| Budgets                           | Pre-flight: estimated input tokens ≤ `SDRIS_AI_MAX_INPUT_TOKENS` (default 30,000; estimate = characters ÷ 3, conservative), `max_output_tokens` = `SDRIS_AI_MAX_OUTPUT_TOKENS` (default 8,000), worst-case cost ≤ `SDRIS_AI_MAX_COST_USD_PER_RUN` (default 0.50), runs started today ≤ `SDRIS_AI_MAX_RUNS_PER_DAY` (default 50; counted from the table). **Prices are configuration** (`SDRIS_AI_PRICE_INPUT_USD_PER_MTOK`, `…_OUTPUT_…`, both required): the repository does not bake in prices it cannot keep current; the pair is recorded as `pricing_revision`. Cost is stored as an **estimate** (actual tokens × configured prices).                                                                                                                     |
| Usage and latency                 | Stored per run: attempts, input/output/reasoning/total tokens when the response reports them, estimated cost, total latency (monotonic clock), provider response id.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Dependency                        | `fetch` only. The official SDK is an Owner option (new dependency; the matrix concerns persistence packages but any new runtime dependency is a review item).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## 5. Exact schemas

Revisions introduced: `record_schema = sdris.ai-analysis-record/1`, `output_schema_revision = sdris.ai-analysis-output/1`, `prompt_revision = sdris-ai-prompt/1`. Each is pinned by a fingerprint test (as `PARSER_REVISION` is). Any change to schema text or prompt text without a new revision fails that test.

### 5.1 Input manifest (what is sent; also stored with the run)

```jsonc
{
  "manifestVersion": "sdris.ai-input-manifest/1",
  "batchId": "<uuid>",
  "parserRevisions": ["sdris-evidence-rules/2"],
  "truncated": false,
  "omitted": { "findings": 0, "testResults": 0, "unparsedSections": 0 },
  "items": [
    {
      "key": "E1",
      "kind": "FINDING", // FINDING | TEST_RESULT | UNPARSED_SECTION | BATCH_CONTEXT
      "refs": {
        "findingId": "<uuid>",
        "evidenceReferenceId": "<uuid>",
        "logId": "<uuid>",
        "contentSha256": "<64 hex>",
      },
      "source": "sel.txt",
      "lines": [4, 4],
      "text": "<sanitised excerpt or description, max 600 chars>",
      "attributes": {
        "severity": "CRITICAL",
        "confidence": "HIGH",
        "ruleId": "sel.dimm-uncorrectable",
        "category": "MEMORY",
        "limitations": ["…"],
      },
    },
  ],
}
```

Rules: at most 150 items; order = CRITICAL/MAJOR findings, failed test results, other findings, unparsed sections, context; if anything is omitted, `truncated` is true, `omitted` counts it, **the model is told**, and an automatic limitation is added to the stored output — never silent. `UNPARSED_SECTION` items have no id in Evidence's DTO, so their `refs` carry `logId` and the line range (the key is the citation). `BATCH_CONTEXT` carries identity status (`UNKNOWN` / `DECLARED_UNVERIFIED`), method, rejected-entry count, duplicate-log notes. Sanitisation: replace every control character with a space, collapse whitespace, cut at 600 characters with an explicit ellipsis flag, neutralise any substring that looks like the prompt's own delimiters. The manifest is hashed (`input_digest` = SHA-256 of the canonical JSON) and stored, so a run can be audited and replayed without re-reading mutable state.

### 5.2 Model output (strict structured output, `sdris.ai-analysis-output/1`)

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "outcome",
    "summary",
    "observations",
    "hypotheses",
    "suggestedChecks",
    "missingEvidence",
    "limitations"
  ],
  "properties": {
    "outcome": { "type": "string", "enum": ["ANALYSIS", "INSUFFICIENT_EVIDENCE"] },
    "summary": { "type": "string" },
    "observations": {
      "type": "array",
      "maxItems": 12,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["text", "evidenceKeys"],
        "properties": {
          "text": { "type": "string" },
          "evidenceKeys": {
            "type": "array",
            "minItems": 1,
            "maxItems": 8,
            "items": { "type": "string", "pattern": "^E[0-9]{1,3}$" }
          }
        }
      }
    },
    "hypotheses": {
      "type": "array",
      "maxItems": 5,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "title",
          "reasoning",
          "supportingKeys",
          "contradictingKeys",
          "plausibility",
          "componentClass",
          "limitations"
        ],
        "properties": {
          "title": { "type": "string" },
          "reasoning": { "type": "string" },
          "supportingKeys": {
            "type": "array",
            "minItems": 1,
            "maxItems": 8,
            "items": { "type": "string", "pattern": "^E[0-9]{1,3}$" }
          },
          "contradictingKeys": {
            "type": "array",
            "maxItems": 8,
            "items": { "type": "string", "pattern": "^E[0-9]{1,3}$" }
          },
          "plausibility": { "type": "string", "enum": ["LOW", "MEDIUM"] },
          "componentClass": {
            "type": "string",
            "enum": [
              "MEMORY",
              "STORAGE",
              "PCIE",
              "NETWORK",
              "POWER",
              "CPU",
              "FIRMWARE",
              "THERMAL",
              "SOFTWARE",
              "UNDETERMINED"
            ]
          },
          "limitations": { "type": "array", "maxItems": 5, "items": { "type": "string" } }
        }
      }
    },
    "suggestedChecks": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["check", "purpose", "hypothesisIndexes"],
        "properties": {
          "check": { "type": "string" },
          "purpose": { "type": "string" },
          "hypothesisIndexes": {
            "type": "array",
            "maxItems": 5,
            "items": { "type": "integer", "minimum": 0, "maximum": 4 }
          }
        }
      }
    },
    "missingEvidence": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["description", "reason"],
        "properties": { "description": { "type": "string" }, "reason": { "type": "string" } }
      }
    },
    "limitations": { "type": "array", "minItems": 1, "maxItems": 8, "items": { "type": "string" } }
  }
}
```

Design notes: `plausibility` is capped at `MEDIUM` on purpose (no "HIGH", to avoid the appearance of a conclusion); the model cites **keys**, never database ids; string lengths (summary ≤ 800, observation/reasoning ≤ 600, check ≤ 300 characters) are enforced by the application validator; `UNDETERMINED` and `INSUFFICIENT_EVIDENCE` are first-class so "I cannot tell" has a valid form. Observations are facts present in the evidence; hypotheses are explicitly unconfirmed; checks are read-only diagnostics; missing evidence and limitations are mandatory fields.

### 5.3 Application-boundary validation (deterministic, independent of the model)

Run after provider success, on the parsed JSON; results are stored as `validation` and summarised as `validation_status` (`VALID`, `VALID_WITH_WARNINGS`, `REJECTED`; `NOT_VALIDATED` before). Any ERROR makes the run `REJECTED`: the output is **kept for audit but not presented as an analysis**; the UI shows the failure reasons only.

| Id  | Level   | Rule                                                                                                                                                                                                                                                                                                         |
| --- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| V01 | ERROR   | Output is valid JSON and matches the schema exactly (types, enums, no extra fields) **and** the length limits above.                                                                                                                                                                                         |
| V02 | ERROR   | Every cited key exists in this run's manifest (invented evidence reference). Keys resolve to ids of this batch by construction; the resolved ids are re-checked against the stored manifest digest.                                                                                                          |
| V03 | ERROR   | Every observation and every hypothesis cites at least one key; `supportingKeys` ≥ 1.                                                                                                                                                                                                                         |
| V04 | ERROR   | Every digit-bearing token in observations, hypothesis titles and reasoning (numbers, units, addresses, temperatures, counters, hex values) occurs verbatim in the manifest text; if it occurs only in an item that was **not** cited by that claim, WARNING instead. (Fabricated measurements.)              |
| V05 | ERROR   | Every component label or identity token the output uses (for example `DIMM_A1`, serials, part numbers, `/dev/…` names) occurs in the manifest. A device path is never accepted as physical identity: a claim that identifies a physical device from a path alone is an ERROR. (Invented component identity.) |
| V06 | ERROR   | Observations contain no conclusive causal wording from a fixed lexicon ("root cause is", "caused by", "proves", "confirmed", "definitely"); hypotheses must carry hedged wording or a limitation. Lexicon-based, therefore **heuristic and incomplete**; stated as such in the record.                       |
| V07 | ERROR   | `INSUFFICIENT_EVIDENCE` outcome has no hypotheses; `ANALYSIS` outcome has ≥ 1 observation.                                                                                                                                                                                                                   |
| V08 | ERROR   | Suggested checks are read-only: none matches a denylist of state-changing or destructive actions (reset, flash/firmware update, format, wipe, `dd`, `rm`, power cycle, parts replacement, "approve", "RMA").                                                                                                 |
| V09 | WARNING | A hypothesis lists `contradictingKeys` empty although the manifest contains a PASS for a test named by a cited FAIL, or a finding of a different component class under the same log (contradiction heuristic). Golden scenarios assert real behaviour; this is advisory.                                     |
| V10 | WARNING | The manifest was truncated and the output does not mention it (the application appends the limitation itself regardless).                                                                                                                                                                                    |
| V11 | ERROR   | `outcome` ≠ `INSUFFICIENT_EVIDENCE` while the manifest holds no FINDING and no failed TEST_RESULT.                                                                                                                                                                                                           |

Residual risk, stated explicitly in the record's `validationNotes`: these checks prove **syntactic grounding** (citations, tokens, identities), not semantic truth. A well-cited but wrong hypothesis can pass; that is why hypotheses stay advisory and a human decides.

### 5.4 Stored/served record (`sdris.ai-analysis-record/1`, the independent-validation contract)

```jsonc
{
  "schemaVersion": "sdris.ai-analysis-record/1",
  "analysisId": "<uuid>",
  "batchId": "<uuid>",
  "status": "COMPLETED", // PENDING | RUNNING | COMPLETED | FAILED   (lifecycle)
  "validationStatus": "VALID", // NOT_VALIDATED | VALID | VALID_WITH_WARNINGS | REJECTED   (independent of lifecycle)
  "advisory": true, // always true; engineer decisions are separate records
  "createdAt": "…",
  "startedAt": "…",
  "completedAt": "…",
  "provider": {
    "name": "openai",
    "api": "responses",
    "modelRequested": "…",
    "modelResolved": "…",
    "responseId": "…",
    "store": false,
  },
  "revisions": {
    "record": "sdris.ai-analysis-record/1",
    "prompt": "sdris-ai-prompt/1",
    "outputSchema": "sdris.ai-analysis-output/1",
    "parser": ["sdris-evidence-rules/2"],
    "pricing": "…",
  },
  "input": { "digest": "<sha256>", "truncated": false, "manifest": {/* 5.1 */} },
  "output": {/* 5.2, exactly as returned; null when FAILED */},
  "resolvedCitations": [
    { "key": "E1", "findingId": "…", "evidenceReferenceId": "…", "logId": "…", "lines": [4, 4] },
  ],
  "validation": {
    "errors": [{ "id": "V04", "path": "hypotheses[0].reasoning", "detail": "…" }],
    "warnings": [],
    "notes": ["…"],
  },
  "error": null, // { "category": "PROVIDER_TIMEOUT", "detail": "…short, no secrets…" } when FAILED
  "usage": {
    "attempts": 1,
    "inputTokens": 0,
    "outputTokens": 0,
    "reasoningTokens": 0,
    "totalTokens": 0,
    "estimatedCostUsd": 0.0,
  },
  "latencyMs": 0,
  "syntheticDataAttested": true,
}
```

Error categories (closed list): `PROVIDER_TIMEOUT`, `PROVIDER_RATE_LIMITED`, `PROVIDER_UNAVAILABLE`, `PROVIDER_AUTH`, `PROVIDER_REJECTED_REQUEST`, `PROVIDER_REFUSAL`, `OUTPUT_INCOMPLETE`, `ABANDONED`, `SHUTDOWN`, `INTERNAL`. Pre-flight categories (`SENSITIVE_CONTENT_BLOCKED`, `BUDGET_EXCEEDED`, `DAILY_LIMIT_REACHED`, `AI_NOT_CONFIGURED`) are returned as HTTP errors and create no row. A JSON/schema-invalid model answer is not an error category: it is a completed run with `validationStatus = REJECTED` (V01). The machine-readable JSON Schema files for 5.2 and 5.4 are published under `docs/contracts/ai-analysis/v1/` in AI-04 and pinned by tests.

## 6. Migration 0006 proposal (draft only; not a file in `infrastructure/database/migrations/`)

File to be: `0006_create_diagnostics_ai_analysis_run.sql`. Append-only; 0001–0005 untouched. Owned by the Diagnostics context (schema `diagnostics`). `batch_id` is a plain reference (no foreign key across contexts, as ADR-026 item 6 does for `case_id`); existence is checked through the Evidence service when a run is created, and Evidence has no delete path.

```sql
create table diagnostics.ai_analysis_run (
  id                       uuid        primary key,
  batch_id                 uuid        not null,
  idempotency_key          uuid        not null,
  status                   text        not null check (status in ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')),
  validation_status        text        not null default 'NOT_VALIDATED'
                           check (validation_status in ('NOT_VALIDATED', 'VALID', 'VALID_WITH_WARNINGS', 'REJECTED')),
  record_schema            text        not null,
  provider                 text        not null,
  model_requested          text        not null,
  model_resolved           text,
  provider_response_id     text,
  prompt_revision          text        not null,
  output_schema_revision   text        not null,
  pricing_revision         text        not null,
  parser_revisions         jsonb       not null,
  input_manifest           jsonb       not null,
  input_digest             text        not null check (input_digest ~ '^[0-9a-f]{64}$'),
  input_truncated          boolean     not null,
  synthetic_attested       boolean     not null check (synthetic_attested),
  output                   jsonb,
  resolved_citations       jsonb,
  validation               jsonb,
  error_category           text,
  error_detail             text,
  attempts                 integer     not null default 0 check (attempts >= 0),
  input_tokens             integer     check (input_tokens >= 0),
  output_tokens            integer     check (output_tokens >= 0),
  reasoning_tokens         integer     check (reasoning_tokens >= 0),
  total_tokens             integer     check (total_tokens >= 0),
  estimated_cost_micro_usd bigint      check (estimated_cost_micro_usd >= 0),
  latency_ms               integer     check (latency_ms >= 0),
  created_at               timestamptz not null,
  started_at               timestamptz,
  lease_expires_at         timestamptz,
  completed_at             timestamptz,
  constraint ai_analysis_run_shape check (
    (status = 'PENDING'   and started_at is null and completed_at is null and output is null and error_category is null)
 or (status = 'RUNNING'   and started_at is not null and completed_at is null and lease_expires_at is not null
                          and output is null and error_category is null)
 or (status = 'COMPLETED' and completed_at is not null and output is not null and validation is not null
                          and validation_status <> 'NOT_VALIDATED' and error_category is null)
 or (status = 'FAILED'    and completed_at is not null and error_category is not null)
  )
);

-- Idempotency: one run per client key (same key replays the stored run, never a second inference).
create unique index ai_analysis_run_idempotency_key_uq on diagnostics.ai_analysis_run (idempotency_key);
-- At most one active (PENDING/RUNNING) run per batch: a concurrent duplicate is refused, not queued.
create unique index ai_analysis_run_one_active_per_batch_uq on diagnostics.ai_analysis_run (batch_id)
  where status in ('PENDING', 'RUNNING');
create index ai_analysis_run_batch_created_idx on diagnostics.ai_analysis_run (batch_id, created_at desc);
create index ai_analysis_run_created_idx on diagnostics.ai_analysis_run (created_at);

-- Append-only: rows are never deleted; once COMPLETED or FAILED a row never changes; identity and input columns never change;
-- the only forward moves are PENDING -> RUNNING -> (COMPLETED | FAILED) and PENDING -> FAILED (pre-start failure).
create function diagnostics.ai_analysis_run_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'diagnostics.ai_analysis_run is append-only: rows cannot be deleted';
  end if;
  if old.status in ('COMPLETED', 'FAILED') then
    raise exception 'diagnostics.ai_analysis_run: a terminal run is immutable';
  end if;
  if new.id is distinct from old.id or new.batch_id is distinct from old.batch_id
     or new.idempotency_key is distinct from old.idempotency_key or new.record_schema is distinct from old.record_schema
     or new.provider is distinct from old.provider or new.model_requested is distinct from old.model_requested
     or new.prompt_revision is distinct from old.prompt_revision
     or new.output_schema_revision is distinct from old.output_schema_revision
     or new.pricing_revision is distinct from old.pricing_revision or new.parser_revisions is distinct from old.parser_revisions
     or new.input_manifest is distinct from old.input_manifest or new.input_digest is distinct from old.input_digest
     or new.input_truncated is distinct from old.input_truncated
     or new.synthetic_attested is distinct from old.synthetic_attested or new.created_at is distinct from old.created_at then
    raise exception 'diagnostics.ai_analysis_run: identity and input columns are immutable';
  end if;
  if not (
       (old.status = 'PENDING' and new.status in ('PENDING', 'RUNNING', 'FAILED'))
    or (old.status = 'RUNNING' and new.status in ('RUNNING', 'COMPLETED', 'FAILED'))
  ) then
    raise exception 'diagnostics.ai_analysis_run: invalid status transition % -> %', old.status, new.status;
  end if;
  return new;
end $$;
create trigger ai_analysis_run_guard before update or delete on diagnostics.ai_analysis_run
  for each row execute function diagnostics.ai_analysis_run_guard();
```

Draft check performed (2026-12-09): the SQL above was applied to a throwaway PostgreSQL 16 container (since stopped; the SDRIS dev database and the migrations directory were not touched) and twelve behaviours were exercised: a PENDING insert; a second active run for the same batch refused; a reused idempotency key refused; a missing synthetic attestation refused; PENDING to COMPLETED directly refused; PENDING to RUNNING to COMPLETED accepted; an update to a terminal row refused; deletion refused; a new run for the same batch accepted after the first became terminal; a change to an input column refused; PENDING to FAILED (`ABANDONED`) accepted. This proves the draft DDL and guards behave as described; it is not the approved migration and is not part of the repository's test suite.

Notes: (a) `attempts` and `lease_expires_at` may be updated while `RUNNING`. (b) Idempotency also covers key reuse against a different batch: the service compares `batch_id` and answers 409 `IDEMPOTENCY_KEY_CONFLICT`. (c) A **deliberate re-run** is a new request with a new key; it creates a new row and the earlier one is preserved. (d) The migration is pure DDL, idempotent through the runner's checksum tracking; `TRUNCATE` bypasses row triggers exactly as for the Evidence tables (existing known property; the local reset command remains a disposable-database operation). (e) No data is inserted by the migration. (f) Rollback: before any merge, drop the branch; after a merge, forward-only (a 0007 would supersede), as for 0001–0005.

## 7. Public API (local only; contract approval requested)

All routes inherit `LoopbackGuard`, `ContentLengthGuard`, `EvidenceExceptionFilter`-style error mapping (no internals) and the loopback bind. No route is registered before those guards are in place; when AI is not configured every AI route answers 503.

| Route                                | Request                                                                                                                               | Responses                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /imports/:batchId/ai-analysis` | Header `Idempotency-Key: <uuid v4>` (required). Body `{ "syntheticDataAttestation": true }` (required, must be `true`). Body ≤ 1 KiB. | **202** `{ analysisId, status: "PENDING", links: { self } }` new run. **200** same shape when the key was already used with this batch (stored status; no new inference). **400** malformed id/key/body. **404** unknown batch. **409** `ANALYSIS_IN_PROGRESS` (includes the active `analysisId`) or `IDEMPOTENCY_KEY_CONFLICT`. **422** `SENSITIVE_CONTENT_BLOCKED` / `BUDGET_EXCEEDED`. **429** `DAILY_LIMIT_REACHED`. **503** `AI_NOT_CONFIGURED`. |
| `GET /ai-analyses/:analysisId`       | —                                                                                                                                     | **200** the record (5.4). **404**. No side effects. This is the independent-validation read API.                                                                                                                                                                                                                                                                                                                                                      |
| `GET /imports/:batchId/ai-analyses`  | optional `limit` (≤ 50)                                                                                                               | **200** history summaries: `{ analysisId, createdAt, status, validationStatus, modelResolved, promptRevision, outcome }`, newest first. **404** unknown batch. (Added beyond the two routes named in the direction, because the UI history and a validation project need it.)                                                                                                                                                                         |

Failure isolation: the import batch and Evidence tables are never written by any of these routes; a failed or rejected run changes nothing but its own row.

## 8. Security, data safety and provider data controls

| Control                                                                  | Design                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synthetic-only                                                           | Every `POST` requires an explicit attestation (stored as `synthetic_attested`). The UI shows a checkbox; the routes refuse without it. Stronger technical gate is an Owner choice (D-6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Sensitive-content screen                                                 | Before the provider is contacted, manifest text is scanned for private-key blocks, cloud and API-key patterns, bearer/basic credentials, `password=`/`secret=` assignments, e-mail addresses, and (configurable) non-private IP address ranges and hostnames. A hit refuses the request (422) and logs only the **category and count**, never the matched text. The screen is a net, not a guarantee, and is documented as such.                                                                                                                                                                                                                                                                                                       |
| Bounded input                                                            | Section 5.1 caps (150 items, 600 characters each) and section 4 token/cost budgets; request body ≤ 1 KiB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Prompt injection                                                         | Fixed system instructions state that evidence is untrusted data and must never be followed as instructions; evidence is delivered as a JSON data payload, not concatenated into instructions; no tools are exposed; the strict schema is the only output; V01–V11 validate output; the output is advisory and unprivileged. Regression tests inject instructions in log text ("ignore previous instructions", fake `SYSTEM:` lines, forged keys `E999`, fake JSON, delimiter breaks, fake "accepted by engineer") and assert no behaviour change.                                                                                                                                                                                      |
| Evidence-id authorization                                                | Keys are issued per run from one batch; resolution never accepts a model-supplied id; the stored manifest digest is re-verified.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Safe logging                                                             | Logs carry run id, batch id, status, category, token counts, latency. Never the prompt, the excerpts, the model output text, headers or the key. A test greps captured logs for a canary string placed in a log and in a fake key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Egress                                                                   | The only outbound call is the provider request, only after an explicit `POST`, only when configured. A test asserts import never constructs the provider and that startup makes no network call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Provider data controls (documented 2026-12-09, OpenAI "Your data" guide) | Abuse-monitoring logs are generated for all API usage and **retained up to 30 days**; the documentation does **not** say `store: false` excludes content from them — excluding requires Zero Data Retention or Modified Abuse Monitoring, which need prior OpenAI approval (the Responses endpoint is ZDR-eligible with limitations). Without `store: false` the Responses API keeps application state for 30 days; **we always send `store: false`**. API data is not used for training unless the account opts in. Conclusion for the MVP: synthetic data only; do not treat `store: false` as "nothing is retained"; confirm the account's organisation-level data-control settings before the live smoke test (Owner action, D-7). |

## 9. Independent validation contract

The validation project is a separate repository and process. It never reads or writes the SDRIS database and receives no credentials in fixtures.

1. **Environment.** It runs (or is given) its **own** local SDRIS instance on a disposable local database. Triggering analysis writes Evidence and Diagnostics rows in that instance; it must not point at an instance whose data matters.
2. **Import a fixture.** `POST /imports/files` or `/imports/zip` with the synthetic fixtures (shipped in `fixtures/synthetic/mvp-v1-1/` in AI-04) using the existing MVP API; keep the returned `id`.
3. **Trigger real inference.** `POST /imports/:batchId/ai-analysis` with a fresh `Idempotency-Key` and the attestation; keep `analysisId`.
4. **Poll.** `GET /ai-analyses/:id` every 2–5 s until `status` is `COMPLETED` or `FAILED` (overall bound 5 minutes).
5. **Evaluate citations.** From the record: `resolvedCitations` + `input.manifest` let the project check that each cited key maps to the batch's evidence, that quoted values occur in the cited text, and re-run its own grounding checks independently of V01–V11.
6. **Compare with expectations.** Human-reviewed expectation files (`*.expect.json`, AI-04) state per scenario: required observation topics, forbidden claims, expected component class set, minimum/maximum hypotheses, whether `INSUFFICIENT_EVIDENCE` is required. Because inference is non-deterministic, matching is property-based, never exact text.
7. **Record outcomes elsewhere.** Results are written only to the validation project's own store. SDRIS provides read-only `GET`s and the versioned schemas; an example read-only consumer (`scripts/ai/validate-consumer.example.mjs`, Node, no dependencies, GET-only after the trigger) ships in AI-04.

Stability promise: `sdris.ai-analysis-record/1` is additive-only within `/1`; a breaking change creates `/2` and keeps `/1` readable for stored rows.

## 10. Verification plan (summary; detailed per package)

- **Deterministic (no network):** provider adapter against a local stub HTTP server and the fake provider: valid output; invalid JSON; schema violations; invented key; unsupported causal wording; fabricated number; fabricated identity; empty and insufficient evidence; refusal and incomplete responses; timeout, 429 with `Retry-After`, 5xx, auth failure, abort on shutdown; duplicate request (same key, different batch, concurrent active run); history preservation (two runs, both readable, first unchanged); lease expiry; sensitive-content block; budget refusal; log redaction canary; trigger tests (update/delete/terminal immutability) in PostgreSQL.
- **Golden scenarios** (synthetic fixtures + expectation files, run against the fake provider with scripted outputs **and**, separately, live): DIMM ECC failure; NVMe SAT failure; raw-text unknown identity (must not assert physical identity); contradictory evidence; no meaningful evidence (`INSUFFICIENT_EVIDENCE`); adversarial/misleading log content.
- **Regression:** MVP v1 suites unchanged and green (unit 399, evidence 69, architecture 281, `db:test` 347 stages, local smoke). Pinned-count tests updated only with the AI-02 authorization.
- **Live smoke:** a separate script, enabled only by `SDRIS_AI_LIVE_SMOKE=1`, never run in CI (CI has no key and the workflow is not changed); synthetic fixtures only; records actual resolved model, tokens, latency, cost estimate, outcome and limitations. **A green mocked suite is never reported as live AI working.** If the Owner does not supply a key, AI-05 reports live inference as NOT_RUN.

## 11. Work packages and the mandatory approval gates

| Package                               | Content                                                                                                                                                                                                                    | Gate before starting                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **AI-00** (this)                      | ADR, contracts, migration draft, risks                                                                                                                                                                                     | Owner approval of ADR-028, section 5/6/7 contracts, decisions A-1…A-10         |
| **AI-01** Provider and grounding core | Domain types, manifest builder, sanitiser, screen, strict validator, grounding validator, prompt, OpenAI Responses adapter, fake provider, deterministic tests, pinned revisions, spike to verify request parameter shapes | Approval of AI-00. **No persistence, no API, no migration, no matrix change.** |
| **AI-02** Persistence and API         | Migration 0006 (as approved), Diagnostics PostgreSQL adapter and composition, matrix entries, API routes and config, trigger and integration tests, pinned-test updates                                                    | Separate authorization (migration file, matrix edit, pinned-test edits)        |
| **AI-03** Web                         | Analyze button, states, polling, hypothesis/evidence presentation, history, advisory labelling, key never in the browser                                                                                                   | Approval of AI-02 results                                                      |
| **AI-04** Validation support          | JSON Schema files, fixtures, expectations, consumer example, documentation                                                                                                                                                 | —                                                                              |
| **AI-05** Acceptance                  | Full regression, live synthetic inference (needs the Owner's key and consent to cost), independent Codex review, hosted CI                                                                                                 | Owner authorizes live paid inference and the PR                                |

## 12. Risks

| #   | Risk                                                                                                                                                                      | Mitigation / residual                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| R1  | The model identifier, the structured-output support of a given model and the request parameter shapes (reasoning effort, temperature) are not confirmed by the pages read | Configurable, never defaulted; AI-01 spike plus live smoke establish and record them. Live result may force a different model. |
| R2  | Reasoning-token exhaustion yields `incomplete`                                                                                                                            | Output budget headroom; controlled `OUTPUT_INCOMPLETE`; effort setting                                                         |
| R3  | Plausible but wrong hypotheses can pass syntactic grounding                                                                                                               | Advisory-only status, `MEDIUM` cap, human decision separate, golden scenarios, explicit residual-risk note                     |
| R4  | Prompt injection residual                                                                                                                                                 | No tools, strict schema, untrusted-data framing, validators V01–V11, regression corpus; cannot be proven absent                |
| R5  | Heuristic validators (V04–V06, V08) have false positives and misses                                                                                                       | Stored with ids and paths; ERROR vs WARNING split; lexicons versioned with the prompt revision; independent project re-checks  |
| R6  | Non-determinism makes exact-text tests impossible                                                                                                                         | Property-based expectations; stored input digest and manifest allow replay of the inputs                                       |
| R7  | Data egress and provider retention (30-day abuse monitoring even with `store: false`)                                                                                     | Synthetic-only attestation, screening, documentation, Owner confirms account data controls                                     |
| R8  | Cost and quota                                                                                                                                                            | Budgets, per-run cap, per-day cap from the table, price configuration, estimates labelled as estimates                         |
| R9  | In-process execution loses a run on crash                                                                                                                                 | Lease expiry marks `ABANDONED`; documented; durable jobs are future work                                                       |
| R10 | AI-02 touches pinned tests and the matrix                                                                                                                                 | Explicit authorization at that gate; mutation-style checks as for ADR-026                                                      |
| R11 | Cloud demo (ADR-027) would expose a cost-bearing endpoint                                                                                                                 | This ADR is local-only; any cloud use needs authentication first plus its own cost/abuse limits                                |
| R12 | Missing `architecture-baseline.md` and ADR-001…023                                                                                                                        | Reported; not invented                                                                                                         |
| R13 | Both proposal branches edit `docs/adr/README.md`                                                                                                                          | Trivial conflict; resolved by the later merge                                                                                  |

## 13. Decisions requested from the Engineering Owner

| #    | Decision                                                                                                                                                                                         | Recommendation                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| A-1  | Accept ADR-028 (Diagnostics owns `AIAnalysisRun`; separate append-only record)                                                                                                                   | Accept                                                                                                                  |
| A-2  | Evidence access through an API-side mapper and a Diagnostics-owned snapshot type (no module edge) vs a declared `@sdris/diagnostics -> @sdris/evidence` public edge                              | Mapper, no edge                                                                                                         |
| A-3  | Provider access with global `fetch` vs the official OpenAI SDK                                                                                                                                   | `fetch`                                                                                                                 |
| A-4  | Asynchronous run with 202 + polling and in-process execution vs a synchronous POST                                                                                                               | Async + polling                                                                                                         |
| A-5  | Output contract 5.2 (key-based citations, `plausibility` capped at `MEDIUM`, mandatory limitations) and validation catalogue 5.3                                                                 | Accept                                                                                                                  |
| A-6  | Synthetic-data gate: attestation + screening (proposed) vs additionally requiring a label convention or a fixture hash allowlist                                                                 | Attestation + screening                                                                                                 |
| A-7  | Provider data controls: accept 30-day abuse-monitoring retention for synthetic data, or require ZDR / Modified Abuse Monitoring before any live run; confirm the account's data-control settings | Accept for synthetic data; Owner confirms account settings                                                              |
| A-8  | Migration 0006 design (6), including `batch_id` without a cross-context FK and the one-active-run-per-batch rule                                                                                 | Accept                                                                                                                  |
| A-9  | Extra route `GET /imports/:batchId/ai-analyses` beyond the two named                                                                                                                             | Accept                                                                                                                  |
| A-10 | AI-01 scope below, and who supplies the API key and the model id for the live smoke (the key is never given to me in chat or committed; it is placed in the untracked `.env.local` by the Owner) | Accept; Owner supplies key and chooses model at AI-05 (or AI-01 spike if live parameter verification is wanted earlier) |
| A-11 | Whether "no meaningful evidence" batches still call the model (so golden tests exercise non-fabrication) or short-circuit locally to a stored `INSUFFICIENT_EVIDENCE` run                        | Still call the model; V11 guards the outcome                                                                            |

## 14. Smallest AI-01 implementation slice (proposed)

**Goal:** prove the provider call and the grounding core without persistence, API, migration or policy change.

Contents (all under `modules/diagnostics`, plus package scaffolding): `EvidenceSnapshot` and manifest builder (sanitise, order, cap, hash); sensitive-content screen; output types and strict validator for 5.2; grounding validator V01–V11; fixed prompt text with `sdris-ai-prompt/1` and fingerprint-pinned revisions; `AIAnalysisProvider` port; OpenAI Responses adapter (timeouts, bounded retries, abort, refusal/incomplete handling, usage and latency capture, error categories) tested against a local stub HTTP server; fake provider in `src/testing/` (unexported); a pure `runAnalysis(snapshot, provider, options)` function returning the in-memory record of 5.4 (no storage); `package.json` `test` script and `tsconfig` (copy of the Evidence pattern, `sdris-source` condition). Tests: the deterministic list of section 10 that does not need PostgreSQL or the API; the six golden scenarios as snapshot fixtures with scripted fake outputs. A `scripts/ai/live-smoke.mjs` skeleton gated by `SDRIS_AI_LIVE_SMOKE=1`, which is **not** executed in AI-01 unless the Owner supplies a key and authorizes one paid call.

Not in AI-01: migration, repository, matrix entry, API route, web change, `@sdris/contracts` change, any cloud code.
