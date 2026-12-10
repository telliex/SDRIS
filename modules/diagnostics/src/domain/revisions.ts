/**
 * Revisions recorded with every analysis. Each is pinned by a fingerprint test: changing the text behind a revision
 * without bumping it fails `revisions.spec.ts`, so a stored result always names the exact prompt, schema and rules used.
 */
export const PROMPT_REVISION = 'sdris-ai-prompt/1';
export const OUTPUT_SCHEMA_REVISION = 'sdris.ai-analysis-output/1';
export const RESULT_SCHEMA_REVISION = 'sdris.ai-analysis-record/1';
export const MANIFEST_REVISION = 'sdris.ai-input-manifest/1';
export const VALIDATION_RULES_REVISION = 'sdris-ai-validation/1';
