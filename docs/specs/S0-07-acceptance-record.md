# S0-07 — Acceptance Record (DRAFT for Engineering Owner review)

**Status: DRAFT. S0-07 is NOT accepted and NOT closed. Independent review (Codex) is pending. Engineering Owner sign-off is blank (section 11).** Nothing here is production readiness, an HTTP claim, or evidence of runtime validation or wire conformance.

- **Execution baseline:** `41cffaebc6338390bff446364ca8e3ea37dc9190` (PR #17 merge), approved by the Owner on 2026-11-30 (register, section 7).
- **Tested implementation SHA:** `a628de8f855d000e26350e2e932442f37d243ad5` (branch `feat/s0-07-api-contracts`), after the P2 remediation (section 7a). Everything in sections 4 to 7a was run at this SHA; the commit after it changes documentation only (this record), checked by diff. The earlier tested SHA was `2d20d2bc45666600cfde0f0c0a4462e75196f49d` (Codex reviewed head `c200a042…` and found two P2 findings); the remediation changed only two test files.
- **Roles:** Claude Code (executor), Codex (independent reviewer, pending), Engineering Owner (final acceptance authority).
- **Specification and decisions:** [S0-07-api-contract-packaging.md](S0-07-api-contract-packaging.md), [S0-07-owner-decision-register.md](S0-07-owner-decision-register.md). Contract document: [../contracts/S0-07-api-contracts.md](../contracts/S0-07-api-contracts.md).

## 1. Delivered

| Deliverable                                                                                                                            | Where                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Request and response types for the seven Investigation operations                                                                      | `packages/contracts/src/investigation.ts`                                        |
| Type-only catalogue of the 15 error codes, the details allowlist, both `concurrency_conflict` variants, the success and error envelope | `packages/contracts/src/errors.ts`                                               |
| Serialization aliases and conventions (policy only)                                                                                    | `packages/contracts/src/primitives.ts`, the contract document                    |
| Types-only public entrypoint                                                                                                           | `packages/contracts/src/index.ts` (37 exported types, no value)                  |
| `@sdris/contracts` workspace dependency of `apps/api`                                                                                  | `apps/api/package.json`, `pnpm-lock.yaml` (the importer entry only)              |
| Type-level drift checks                                                                                                                | `apps/api/src/composition/contract-drift.spec.ts`                                |
| Real-result conformance samples on PostgreSQL                                                                                          | `apps/api/src/composition/contract-conformance.integration.test.ts`              |
| Public export-surface check                                                                                                            | `tests/architecture/type-surface.test.mjs` (new test)                            |
| Contract document and this record                                                                                                      | `docs/contracts/S0-07-api-contracts.md`, `docs/specs/S0-07-acceptance-record.md` |

No production code, migration, third-party dependency, `main.ts` wiring, checker rule or dependency-matrix change (verified: empty diffs).

## 2. Contract inventory

Seven operations, each with `…Request` and `…Response`: `registerUut`, `getUut`, `registerTestAttempt`, `getTestAttempt`, `openCase`, `getCase`, `linkAttempt`. Entities: `UutDto`, `TestAttemptDto`, `InvestigationCaseDto`, `CaseTestAttemptLinkDto`, `LinkResultDto`, `UutRefDto`. Envelope: `ExchangeResult`, `ExchangeSuccess`, `ExchangeFailure`, `ExchangeError`. Errors: `InvestigationErrorCode` (15), `AccessErrorCode` (3), `CommandErrorCode` (15), `ReadErrorCode` (3), `ErrorDetailsByCode`, `ConcurrencyConflictServiceDetails`, `ConcurrencyConflictRepositoryDetails`, `ValueTypeTag`. Primitives: `WireId`, `WireTimestamp`, `WireVersion`; vocabularies `LinkRoleName`, `TestStageName`. The exact error-details allowlist is specification section 6.2 and the contract document.

## 3. Acceptance criteria (specification section 9)

| #   | Criterion                                                                                                             | Evidence                                                                                         | Result                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 1   | Types for all seven operations, exported only through the entrypoint                                                  | contract types; type-surface test pins the 37 exports                                            | PASS (re-marked after P2-1, section 7a)                                 |
| 2   | Catalogue equals the 15 codes and the allowlist equals specification 6.2, enforced by drift checks                    | `contract-drift.spec.ts` (type assertions), `contract-conformance.integration.test.ts`           | PASS (re-marked after P2-2, section 7a)                                 |
| 3   | Both `concurrency_conflict` variants                                                                                  | `ServiceConflictVariantExists`, `RepositoryConflictVariantExists`                                | PASS (the repository variant is covered by types only; no race was run) |
| 4   | No identity capability, credential, handle or permission list reachable from a contract                               | `NoForbiddenFieldAnywhere`, the type-surface regex, the forbidden-key scan, `check:architecture` | PASS                                                                    |
| 5   | Conventions and versioning policy documented, with the no-runtime-validation statement                                | `docs/contracts/S0-07-api-contracts.md`                                                          | PASS (documentation)                                                    |
| 6   | `check:architecture` passes, matrix unchanged, no third-party dependency, lockfile changes only by the workspace link | section 4                                                                                        | PASS                                                                    |
| 7   | The export-surface check pins the contracts exports                                                                   | new test in `type-surface.test.mjs`                                                              | PASS, **by a new test, not by the checker's surface list** (section 8)  |
| 8   | Full D9 locally and in a fresh clone; mutation checks executed                                                        | sections 4 to 6                                                                                  | PASS                                                                    |
| 9   | No claim of HTTP, validation, serialization or conformance; obligations unchanged                                     | this record and the contract document                                                            | PASS                                                                    |

## 4. D9 verification at `a628de8f855d000e26350e2e932442f37d243ad5` (after the P2 remediation)

| Command                                         | Local checkout                                     | Fresh clone | Notes                                                                                                                    |
| ----------------------------------------------- | -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm check:structure`                          | exit 0                                             | exit 0      |                                                                                                                          |
| `pnpm check:architecture`                       | exit 0                                             | exit 0      | 17 packages, 121 files, 10 public type surfaces; the dependency matrix is unchanged                                      |
| `pnpm typecheck`                                | exit 0                                             | exit 0      | the drift assertions are compile-time checks here                                                                        |
| `pnpm lint`                                     | exit 0                                             | exit 0      |                                                                                                                          |
| `pnpm format:check`                             | fails only on the untracked Codex reference report | exit 0      | tracked files verified separately with prettier: pass                                                                    |
| clean `pnpm build`                              | exit 0                                             | exit 0      | generated output removed first                                                                                           |
| `pnpm test`                                     | exit 0                                             | exit 0      | 272 (bootstrap and architecture), shared-kernel 60, database 32, investigation 235, api 131; 0 failed, 0 skipped         |
| `pnpm db:test`                                  | exit 0                                             | exit 0      | database 53, investigation 91, api 80, compiled runtime 5; 0 failed, 0 skipped; includes the Docker restore-server tests |
| `git diff --check`                              | exit 0                                             | exit 0      |                                                                                                                          |
| dependency matrix, migrations, scripts, modules | no change                                          | no change   | `git diff 41cffae..HEAD` is empty for them                                                                               |

New tests since the baseline: 1 (type-surface) in the 272, 2 (drift runtime guards) in api 131, and 7 (drift guards imported and conformance) in the PostgreSQL api count of 80. The S0-05 and S0-06 tests are unchanged (no existing test file was modified except `tests/architecture/type-surface.test.mjs`, which only gained a test).

### Fresh clone (exact SHA, frozen lockfile)

An independent disposable PostgreSQL 16 container (`127.0.0.1:55441`), a clone outside the checkout, `git checkout --detach a628de8f…` (`git status` empty), `pnpm install --frozen-lockfile` (exit 0), then the commands above, each exit 0. Afterwards: 0 leftover test databases, roles and containers; the container and the clone directory removed.

**Disclosed:** my first fresh-clone attempt failed before testing because of an invalid port in my script (the container did not start; `db:test` therefore failed). That run is not evidence. It was repeated with a valid port and passed.

## 5. Mutation and negative checks

Each mutation was applied to committed code, the targeted check was run, and the file was restored with `git checkout`; the tree was clean after every run.

| ID  | Class                    | Mutation                                                   | Command                                                | Result                             |
| --- | ------------------------ | ---------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------- |
| M1  | error-code drift         | a published code removed from the catalogue                | `tsc` in `apps/api`                                    | FAILED (compile error) as expected |
| M2  | error-code drift         | an unpublished code added                                  | `tsc`                                                  | FAILED                             |
| M3  | field-type drift         | `UutDto.createdAt` string to number                        | `tsc`                                                  | FAILED                             |
| M4  | optionality drift        | `UutDto.serialNumber` made required                        | `tsc`                                                  | FAILED                             |
| M5  | optionality drift        | `RegisterUutRequest.hostname` made required                | `tsc`                                                  | FAILED                             |
| M6  | forbidden-field exposure | an `actor` field added to every error                      | `tsc`                                                  | FAILED                             |
| M7  | allowlist drift          | an extra key added to `permission_denied` details          | `tsc`                                                  | FAILED                             |
| M8  | allowlist drift          | the `field` key dropped from `invalid_request_context`     | `tsc`                                                  | FAILED                             |
| M9  | concurrency variants     | the repository variant removed                             | `tsc`                                                  | FAILED                             |
| M10 | absence rule             | `getUut` value changed from `UutDto \| null` to `UutDto`   | `tsc`                                                  | FAILED                             |
| M11 | export surface           | an extra type exported                                     | `node --test tests/architecture/type-surface.test.mjs` | FAILED                             |
| M12 | types-only entrypoint    | a runtime value exported                                   | same                                                   | FAILED                             |
| M13 | identity leakage         | `RequestContext` re-exported from the contracts entrypoint | same                                                   | FAILED                             |
| M14 | dependency direction     | a contracts file imports the Investigation module          | `pnpm check:architecture`                              | FAILED (`dependency/direction`)    |

All 14 were detected (they were re-run after the remediation together with the 17 new ones of section 7a: 31 of 31 detected). M1 and M2 are first reported by the conformance test's key tables; the drift spec also fails on them. Not mutation-tested: the runtime sample checks inside the conformance test (they run only on PostgreSQL), and the repository `concurrency_conflict` variant beyond its type.

## 6. Limitations (what this evidence does not show)

- **TypeScript types are not runtime validation and not wire-conformance evidence.** The JSON round trip and the `undefined` to `null` step in the conformance test are test-local; no serializer, mapper, validator, controller or HTTP binding exists.
- Source-type limitation, stated explicitly: the Investigation module types some errors more loosely than they are emitted (`invalid_link_role` and `uut_mismatch` share `{expected?, actual?}`; the repository's `uut_mismatch`, the three `*_already_exists` and `concurrency_conflict` share `{expectedVersion?, actualVersion?}`). For these, the approved exchange contract is held to the explicit table in `contract-drift.spec.ts` (restated from specification 6.2), not to the source type; precisely typed codes are also compared with their source type in both directions. No approved public contract type was changed to make a test pass.
- The conformance test observed all 15 codes from the real service, but only the service variant of `concurrency_conflict`; the repository variant is covered by types.
- The details allowlist records existing behavior that a consumer can see (the echo of the caller's string in `invalid_test_stage` and `invalid_link_role`, the named required permission). It does not authorize exposing raw runtime errors over an external transport; sanitization, input-size limits and the permission-disclosure policy are deferred to future separately authorized API work.
- The contract tests read the module's types; they cannot detect a behavior change that keeps the types.
- No CI exists. The restore tests need the `docker` CLI. The untested operational procedures, the F1 credential limitation and the absence of HTTP and process-startup evidence from S0-06 are unchanged.

## 7. Independent review

Codex reviewed head `c200a042…` and reported two P2 findings (section 7a). Codex independent re-review of both findings at the remediated head: **pending.** Claude Code's own tests do not satisfy G2-07.

## 7a. Codex review of PR #18 and the P2 remediation

Codex reviewed head `c200a042…` and reported two P2 findings. The Engineering Owner authorized a focused remediation (2026-11-30). Only two test files changed (`contract-drift.spec.ts`, `contract-conformance.integration.test.ts`); no public contract type, production behavior, checker rule, dependency or migration changed.

**P2-1, bidirectional type compatibility.** Finding: widening a DTO property (for example `UutDto.serialNumber` to `string | number`, or `RegisterTestAttemptRequest.stage`) kept keys, optionality and source-to-DTO assignability green, and the response check ran in one direction only. Correction: the branded identifiers and timestamps of the source types are normalized to the exchange primitive `string` (string literals, vocabularies, numbers, optionality and `readonly` are untouched), and entity, request, id-request and response-value shapes must now be **mutually assignable**, with keys and optional keys also compared. The `ok(undefined)` to `ok(null)` rule and the error-code sets are checked as before.

**P2-2, error details value types and optionality.** Finding: contract-to-source assignability and key-set comparisons did not enforce value types or optionality (for example narrowing `invalid_request_context.field`, or requiring `invalid_test_stage.actual`), and the PostgreSQL checker verified allowed keys only. Correction: the approved allowlist of specification 6.2 is restated independently in `contract-drift.spec.ts`, and for each of the 15 codes the contract must equal it in both directions, with keys and optional keys compared (both `concurrency_conflict` variants included). Precisely typed source details (`invalid_request_context`, `permission_denied`, `invalid_test_stage`, `invalid_expected_version`, the three `*_not_found`, `version_exhausted`) must additionally equal the source type in both directions. The real-sample checker now also requires every required key and checks each value's type or enumeration.

**Red-green evidence.** Against the code at `c200a04`, the five Codex-type mutations W1, W2, W3, D1 and D2 left `tsc` green (exit 0, **not detected**). With the remediation each fails typecheck.

| ID  | Mutation (applied to committed code, then restored)                            | Result with the remediation |
| --- | ------------------------------------------------------------------------------ | --------------------------- |
| W1  | `UutDto.serialNumber` widened to `string \| number`                            | FAILED (compile error)      |
| W2  | `RegisterTestAttemptRequest.stage` widened to `string \| number`               | FAILED                      |
| W3  | `LinkAttemptRequest.expectedVersion` widened with `string`                     | FAILED                      |
| W4  | `TestAttemptDto.externalExecutionReference` widened to `string \| number`      | FAILED                      |
| W5  | the `WireId` primitive widened to `string \| number`                           | FAILED                      |
| W6  | the `getCase` response value widened with `number`                             | FAILED                      |
| W7  | `CaseTestAttemptLinkDto.role` widened from the vocabulary to `string`          | FAILED                      |
| W8  | `GetUutRequest.id` widened to `WireId \| number`                               | FAILED                      |
| D1  | `invalid_request_context.field` narrowed to `'context'`                        | FAILED                      |
| D2  | `invalid_test_stage.actual` made required                                      | FAILED                      |
| D3  | `permission_denied.requiredPermission` widened to `string \| number`           | FAILED                      |
| D4  | `uut_mismatch.expected` made optional                                          | FAILED                      |
| D5  | `invalid_expected_version.reason` loses `'out_of_range'`                       | FAILED                      |
| D6  | `version_exhausted.maximumVersion` widened to `number`                         | FAILED                      |
| D7  | `case_not_found.actual` made optional                                          | FAILED                      |
| D8  | the service variant of `concurrency_conflict` gets an optional `actualVersion` | FAILED                      |
| D9  | `invalid_link_role.actual` made optional                                       | FAILED                      |

All 17, plus M1 to M14 re-run, were detected (31 of 31), and the tree was clean after every restore. The full D9 verification and the frozen-lockfile fresh clone were repeated at `a628de8` (section 4): every command exit 0, counts unchanged (272, 60, 32, 235, 131; 53, 91, 80, 5), 0 failed, 0 skipped. The S0-05 and S0-06 tests were not modified and still pass; architecture, migrations, the dependency matrix and all module code are unchanged.

## 8. For the Engineering Owner

- **Public type surface:** `@sdris/contracts` is covered by a new test that uses the existing `analyzeEntrypoint` mechanism, **without changing the checker's rules, its list of surfaces or the dependency matrix**. The checker still reports 10 public type surfaces; the contracts entrypoint is verified by the test, not by that list. If you require it in the checker's own list, that is a checker change, which is excluded.
- A shared drift helper: the conformance test imports two constants from `contract-drift.spec.ts` (a spec file), which registers its guard tests a second time inside that run. Harmless, but a small coupling to consider.
- The workspace dependency changed `pnpm-lock.yaml` by one importer entry only.

## 9. Open obligations (none closed)

OBL-AUD-1 OPEN; OBL-SEC-1 OPEN; Production Security Log retention OUTSTANDING; FU-1, FU-2 and FU-4 TRACKED; F2 not implemented; CI assigned to S0-10. PR #15 is a historical reference and is neither merged, modified nor closed.

## 10. Boundary

No HTTP controller, `main.ts` wiring, OpenAPI, JSON Schema, runtime validator, serializer or mapper, real authentication, identity change, migration, checker change, deployment or audit activation was done. No merge was performed.

## 11. Sign-off

Closure decision: ☐ ACCEPTED ☐ ACCEPTED WITH CONDITIONS ☐ NOT ACCEPTED

Engineering Owner: ______________________ Date: ____________ (pending; not signed)
