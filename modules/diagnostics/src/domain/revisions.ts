/**
 * Revisions recorded with every analysis. Each is pinned by a fingerprint test: changing the text behind a revision
 * without bumping it fails `revisions.spec.ts`, so a stored result always names the exact prompt, schema and rules used.
 *
 * History: `sdris-ai-prompt/1`, `sdris.ai-input-manifest/1`, `sdris.ai-analysis-record/1` and `sdris-ai-validation/1` were the
 * AI-01 revisions (commit c147337). AI-01R changed the manifest (evidence classes, withheld identifiers, coverage), the prompt,
 * the validation rules (units, context-only citations) and the record contract (cost, rejected-output isolation), so each moved
 * to `/2`. The output schema is unchanged.
 */
export const PROMPT_REVISION = 'sdris-ai-prompt/2';
export const OUTPUT_SCHEMA_REVISION = 'sdris.ai-analysis-output/1';
export const RESULT_SCHEMA_REVISION = 'sdris.ai-analysis-record/2';
export const MANIFEST_REVISION = 'sdris.ai-input-manifest/2';
export const VALIDATION_RULES_REVISION = 'sdris-ai-validation/2';
