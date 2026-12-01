# S0-07 — Investigation Exchange Contracts (unstable 0.x)

**Status:** implemented as TypeScript types in `packages/contracts` (`@sdris/contracts`). Specification: [S0-07-api-contract-packaging.md](../specs/S0-07-api-contract-packaging.md). Decisions: [S0-07-owner-decision-register.md](../specs/S0-07-owner-decision-register.md).

## What this is, and what it is not

These are **TypeScript types** that describe what a future boundary would exchange for the seven existing Investigation operations. They are **not** runtime validation, **not** a serializer or mapper, **not** an HTTP API and **not** evidence of wire conformance. Nothing in the repository produces or consumes them at runtime; there is no controller, no `main.ts` wiring, no OpenAPI or JSON Schema, and no real authentication. The package exports types only (no runtime value).

The Investigation application and domain contracts (`InvestigationService` and the types of `@sdris/investigation`) remain authoritative and unchanged. A request context and a correlation label are transport metadata and are not fields of any contract; an `ActorHandle`, credential, token, permission list or issuer capability never appears in one.

## Operations

| Operation             | Request                      | Response (envelope)                                                | Errors a response can carry |
| --------------------- | ---------------------------- | ------------------------------------------------------------------ | --------------------------- |
| `registerUut`         | `RegisterUutRequest`         | `RegisterUutResponse` = `ExchangeResult<UutDto, CommandErrorCode>` | the 15 codes                |
| `getUut`              | `GetUutRequest`              | `GetUutResponse` = `ExchangeResult<UutDto \| null, ReadErrorCode>` | the 3 access codes          |
| `registerTestAttempt` | `RegisterTestAttemptRequest` | `RegisterTestAttemptResponse`                                      | the 15 codes                |
| `getTestAttempt`      | `GetTestAttemptRequest`      | `GetTestAttemptResponse`                                           | the 3 access codes          |
| `openCase`            | `OpenCaseRequest`            | `OpenCaseResponse`                                                 | the 15 codes                |
| `getCase`             | `GetCaseRequest`             | `GetCaseResponse`                                                  | the 3 access codes          |
| `linkAttempt`         | `LinkAttemptRequest`         | `LinkAttemptResponse`                                              | the 15 codes                |

`stage` and `role` are plain strings in requests because the service validates them (`invalid_test_stage`, `invalid_link_role`); responses use the closed vocabularies (`TestStageName`, `LinkRoleName`). `expectedVersion` is required and is validated at runtime by the service (`invalid_expected_version`); the type does not duplicate that check.

## Serialization conventions (a policy for a mapper that does not exist)

| Topic                    | Convention                                                                                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Identifiers              | the existing UUIDv7 string, lowercase canonical form (`WireId`)                                                                  |
| Timestamps               | the existing ISO UTC instant string (`WireTimestamp`)                                                                            |
| Versions                 | integers from 1 to 2147483647 (`WireVersion`)                                                                                    |
| Absent optional property | omitted, never `null`                                                                                                            |
| Absent read result       | `ok(null)` in the exchange contract; the in-process service answers `ok(undefined)`; absence is a success, never an access error |
| Correlation label        | transport metadata: a lowercase canonical UUID (36 characters), validated by the service                                         |

The aliases do not enforce these formats. A mapper that produced them would be separately authorized work.

## Envelope

`ExchangeResult<TValue, TCode>` is `{ ok: true; value }` or `{ ok: false; error }` and mirrors `Result` and `SdrisError` (`code`, `message`, optional `details`, optional `correlationId`). It names no HTTP status, header or body format. `message` is for humans and may be reworded; `code` and the allowlisted `details` are the contract.

## Error catalogue and public details allowlist

The 15 existing codes (all `investigation.*`; published code strings never change). `details` is restricted to exactly these keys. This is the current exchange contract; it is **not** enforced at runtime and does **not** authorize exposing a raw runtime error object over HTTP or another external transport.

| Code                                                                  | Public `details`                                                                                                                                                 |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unauthenticated`                                                     | none                                                                                                                                                             |
| `invalid_request_context`                                             | `{field: 'context' \| 'correlationId'}`                                                                                                                          |
| `permission_denied`                                                   | `{requiredPermission: string}`                                                                                                                                   |
| `invalid_link_role`                                                   | `{actual: string}`                                                                                                                                               |
| `invalid_test_stage`                                                  | `{actual?: string}`                                                                                                                                              |
| `invalid_expected_version`                                            | `{reason: 'not_a_number' \| 'not_a_safe_integer' \| 'out_of_range'; minimum: 1; maximum: 2147483647; actualType}`                                                |
| `uut_mismatch`                                                        | `{expected: string; actual: string}` (from the domain; the repository check carries none)                                                                        |
| `case_not_found`, `uut_not_found`, `attempt_not_found`                | `{actual: string}`                                                                                                                                               |
| `case_already_exists`, `uut_already_exists`, `attempt_already_exists` | none                                                                                                                                                             |
| `concurrency_conflict`                                                | two variants: `{expectedVersion; actualVersion}` from the service, or `{expectedVersion}` from the repository race. **Do not assume `actualVersion` is present** |
| `version_exhausted`                                                   | `{actualVersion: 2147483647; maximumVersion: 2147483647}`                                                                                                        |

Existing behavior that a consumer can see, documented and not changed by S0-07: `invalid_test_stage` and `invalid_link_role` echo the caller's string (or the `typeof` tag); `permission_denied` names the required permission; `unauthenticated` never says which part failed.

**Consumers must tolerate unknown error codes and unknown `details` keys safely.** They are not producer contract fields. Runtime error sanitization, input-size limits and the permission-disclosure policy are deferred to future, separately authorized API work. Never part of any error: an actor handle or issuer capability, credentials or tokens, internal authorization state, stack traces, arbitrary internal error objects, security-log events, infrastructure diagnostics.

## Compatibility policy (initial)

- The package contract is **unstable `0.x`**. No HTTP endpoint version is defined and the wire format is not generally available.
- Error code strings that exist today are stable and are never changed or removed.
- Additive changes (a new optional property, a new code) still pass the drift and compatibility checks; consumers tolerate unknown codes and properties.
- Breaking changes (removing or renaming a property or code, changing a type, making an optional property required, changing a convention above) need Engineering Owner approval.

## How drift is checked

- `apps/api/src/composition/contract-drift.spec.ts`: type-level assertions, enforced by `pnpm typecheck`, that the catalogue equals the service's published codes, that the details allowlist neither omits a source key nor names one the source cannot produce, that entity and request shapes keep the same keys and optionality as the module types, that each response matches its operation, and that no forbidden field appears anywhere in a contract type.
- `apps/api/src/composition/contract-conformance.integration.test.ts`: real results from the real composition on PostgreSQL, including all 15 error codes, compared with the contract by test-local code. The JSON round trip in that test is not a product serializer. The repository variant of `concurrency_conflict` is covered by types only.
- `tests/architecture/type-surface.test.mjs`: the exact export list of `@sdris/contracts`, types only, no leak of identity, module or persistence types.
- `pnpm check:architecture`: unchanged rules and an unchanged dependency matrix.
