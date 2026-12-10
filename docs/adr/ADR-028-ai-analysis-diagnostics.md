# ADR-028: AI-Assisted Log Analysis in the Diagnostics Context (MVP v1.1)

- **Status:** PROPOSED — not approved. Implementers must not treat this as a decision. Only the Engineering Owner can accept it.
- **Date:** 2026-12-09 (proposal)
- **Decision Owner:** SDRIS Engineering Owner
- **Scope:** MVP v1.1 "AI Analysis Extension": one user-triggered, evidence-grounded, advisory AI analysis per request, over synthetic data only, local environment only.
- **Baseline:** `48d53e2454fff2e35798d2f16f57f4f757af5b65` (MVP v1, frozen). Branch `feat/mvp-v1-1-ai-analysis`.
- **Related:** AGENTS.md sections 4, 6, 8, 9; ADR-025 (A1/A2), ADR-026; `docs/specs/AI-00-ai-analysis-architecture-and-contracts.md` (the full proposal: schemas, migration 0006 draft, risks).
- **Numbering note:** ADR-027 is a separate proposal on branch `feat/cloud-demo-vercel` and is not on `main`; this ADR takes 028 to avoid a collision. Both branches edit the ADR index; whichever merges second resolves that conflict.

## 1. Context

AGENTS.md section 4 gives **Diagnostics** the ownership of "AI analysis, recommendations, diagnostic execution", and section 9 defines `AIAnalysisRun` (inference and structured validation) as separate from `RecommendationRun` and `DiagnosticDecision`. The `modules/diagnostics` package exists only as an empty public boundary (`export {}`), and the `diagnostics` PostgreSQL schema exists (migration 0001) with no tables. MVP v1 has no AI, no outbound network call, and no provider secret.

The Evidence context (MVP v1) already stores the immutable inputs an analysis needs: imported logs with hashes and parser revisions, deterministic finding drafts with line-range evidence references, parsed test results and unparsed sections.

## 2. Decision (proposed)

1. **Diagnostics owns AI analysis.** A new aggregate-like record, `AIAnalysisRun`, lives in `modules/diagnostics` and in the `diagnostics` schema. Evidence code is not changed except, if needed, for read access through its existing public service; no LLM logic enters the Evidence parser or its package.
2. **Anti-corruption boundary instead of a module edge.** Diagnostics defines its own input type (`EvidenceSnapshot`) and a port (`EvidenceSnapshotSource`). The API composition code maps Evidence's published `ImportBatchDto` (from `@sdris/evidence` public, types only) to that snapshot. **No `moduleDependencies` edge and no import of any Evidence file by Diagnostics.** (Alternative: a declared `@sdris/diagnostics -> @sdris/evidence` public edge; rejected as default because it adds a permanent coupling for a type mapping.)
3. **Provider port with a real adapter.** `AIAnalysisProvider` is a Diagnostics port. The real adapter calls the OpenAI **Responses API** with strict structured output (`text.format = json_schema`, `strict: true`), `store: false`, no tools, using the platform `fetch` (no new npm dependency; no official SDK). A deterministic fake adapter exists for tests only and can never be selected by production configuration.
4. **Explicit, fail-closed configuration.** AI is enabled only when `SDRIS_AI_ENABLED=true`, a model id (`SDRIS_AI_MODEL`, no default), and `OPENAI_API_KEY` are present in the server environment. Otherwise the AI routes answer 503 `AI_NOT_CONFIGURED` and no provider object is constructed. The outbound host is fixed to `api.openai.com`; the key is read only by the API composition root, never logged, never sent to the browser.
5. **Trigger only on request.** Import never calls the provider. `POST /imports/:batchId/ai-analysis` creates a run; failures never touch the stored batch.
6. **Persistence: migration 0006, append-only.** New table `diagnostics.ai_analysis_run` (draft in the AI-00 specification). Migrations 0001–0005 are untouched. A run is created PENDING, moves forward once to a terminal state, and is then immutable (triggers enforce it). A new analysis never overwrites an earlier one.
7. **Grounding is enforced in code, not trusted to the model.** The model cites opaque evidence keys (`E1…En`) that the application issued for one batch; every citation, number, identifier and component label in the output is validated against the supplied evidence; invalid output is stored as a rejected run and never presented as an analysis. Validation status is independent of lifecycle status and of any engineer decision.
8. **Advisory only.** The output cannot accept a finding, change PASS/FAIL, authorize a repair, execute anything, approve RCA or publish knowledge. The UI labels it "AI advisory — unconfirmed".
9. **Security boundary unchanged.** All new routes sit behind the existing loopback guards, upload/size guards and exception filter. This ADR does **not** authorize any cloud or public exposure; ADR-027 (cloud authentication) must precede any such use, and AI routes would also need cost and abuse limits there.

## 3. Exact policy changes proposed (applied only after acceptance, in AI-02)

`scripts/architecture/dependency-matrix.json`, existing entries preserved:

```json
// under "contextInfrastructure"
"@sdris/diagnostics": {
  "workspacePackages": ["@sdris/database"],
  "externalPackages": ["drizzle-orm"]
}

// under "compositionRoots"
"@sdris/diagnostics": {
  "packages": ["@sdris/api"],
  "paths": ["apps/api/src/ai-analysis/**"]
}
```

`moduleDependencies` stays empty. AI-01 (provider and grounding core) needs **no** matrix change because it has no persistence. The `@sdris/diagnostics` package gains a `composition` export in AI-02, as Evidence and Investigation have.

## 4. Consequences

- New outbound network use (HTTPS to OpenAI) appears for the first time, only on an explicit request, only with synthetic data, only when configured.
- Cost and data-retention exposure exist: `store: false` does not remove OpenAI's up-to-30-day abuse-monitoring retention (see the specification, section 8).
- Existing tests that pin the migration count and the matrix change in AI-02 (a separate, explicit authorization is requested at that gate).
- Output is non-deterministic; independent validation must evaluate properties (citations, grounding, expectations), not exact text.

## 5. Rejected alternatives

| Alternative                                                                    | Why rejected                                                                                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| LLM orchestration inside the Evidence parser or package                        | Violates ownership (AGENTS.md section 4) and mixes deterministic interpretation with inference.         |
| Diagnostics importing Evidence public types via a new matrix edge (as default) | Permanent coupling for type mapping; an API-side mapper is enough. Kept as an Owner option.             |
| Storing AI output inside Evidence tables or on the finding                     | Overwrites or blends authoritative data with advisory output; the append-only separate run is required. |
| Official OpenAI SDK                                                            | New runtime dependency and update surface for one HTTP call; `fetch` suffices. Kept as an Owner option. |
| Synchronous long POST holding the HTTP request                                 | Fragile behind the web proxy and for slow models; asynchronous run plus polling proposed.               |
| Letting the model cite database UUIDs                                          | Invites invented ids; opaque per-run keys the application maps back are safer.                          |
| Mocking the provider in the live path                                          | The Owner requires real inference; the fake is test-only and unselectable in production configuration.  |

## 6. Approval gate

Status changes to ACCEPTED only by the Engineering Owner. Acceptance authorizes AI-01 and, per the specification, the later packages only through their own gates; it is not security acceptance and authorizes no migration run, push, deployment or live paid inference.
