/**
 * Exchange primitives of the S0-07 TypeScript contracts (unstable 0.x).
 *
 * These are plain TypeScript aliases. They describe what a future transport mapper must produce; **nothing in this
 * package validates, serializes or maps anything at runtime**, and the aliases do not enforce their formats.
 *
 * Serialization conventions (a policy for a mapper that does not exist):
 * - identifiers: the existing UUIDv7 string, lowercase canonical form;
 * - timestamps: the existing ISO UTC instant string;
 * - versions: integers from 1 to 2147483647;
 * - an absent optional property is omitted, never `null`;
 * - an absent read result is `ok(null)` in the exchange contract (the in-process service answers `ok(undefined)`).
 */

/** A UUIDv7 identifier in lowercase canonical form. */
export type WireId = string;

/** An ISO 8601 UTC instant, as the existing `Timestamp` string. */
export type WireTimestamp = string;

/** A case version: an integer from 1 to 2147483647. */
export type WireVersion = number;
