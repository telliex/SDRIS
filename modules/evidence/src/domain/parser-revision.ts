/**
 * The revision of the deterministic parsing rules that produced an analysis. It is stored with every imported log and is
 * what makes a stored interpretation reproducible: a finding is "what revision X read in this text", not a property of the text.
 *
 * History: /1 first release (MVP v1); /2 explicit IST/SAT summary lines take precedence over broad kernel-message rules, and
 * analysis is line-bounded (a log over the line ceiling is refused, never truncated).
 *
 * Change this value whenever a parser rule, a classification or any analysis behaviour changes in a way that can alter a
 * stored interpretation. `parser-revision.spec.ts` pins a fingerprint of the parser sources to the revision, so editing the
 * parsers without a conscious bump (or a conscious re-pin) fails the tests. An analysis already stored is never rewritten.
 */
export const PARSER_REVISION = 'sdris-evidence-rules/2';

/** The value given to logs imported before the revision was recorded: it states honestly that nothing is known. */
export const LEGACY_UNKNOWN_PARSER_REVISION = 'legacy-unknown';
