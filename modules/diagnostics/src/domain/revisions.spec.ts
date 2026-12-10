import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalJson, sha256Hex } from './canonical';
import { OUTPUT_JSON_SCHEMA } from './output';
import { PROMPT_INSTRUCTIONS } from './prompt';
import {
  MANIFEST_REVISION,
  OUTPUT_SCHEMA_REVISION,
  PROMPT_REVISION,
  RESULT_SCHEMA_REVISION,
  VALIDATION_RULES_REVISION,
} from './revisions';

/**
 * Each revision names the exact text behind it. Changing the prompt or the output schema without bumping its revision (or
 * bumping a revision without updating the pinned fingerprint) fails here, so a stored result never names a revision that
 * does not match what was sent. When a fingerprint changes on purpose, add the new revision and keep the old one as history.
 */
const PINNED = {
  [PROMPT_REVISION]: '4309eb9281b179e2972d7ad34cb89086ec485fbf9e0255244878010991a35715',
  [OUTPUT_SCHEMA_REVISION]: 'ff413fe360a85c057611efc3046622426684ad2f3dbf2d11be7df867519290ed',
};

test('revision names', () => {
  assert.equal(PROMPT_REVISION, 'sdris-ai-prompt/1');
  assert.equal(OUTPUT_SCHEMA_REVISION, 'sdris.ai-analysis-output/1');
  assert.equal(RESULT_SCHEMA_REVISION, 'sdris.ai-analysis-record/1');
  assert.equal(MANIFEST_REVISION, 'sdris.ai-input-manifest/1');
  assert.equal(VALIDATION_RULES_REVISION, 'sdris-ai-validation/1');
});

test('the prompt text is pinned to its revision', () => {
  assert.equal(sha256Hex(PROMPT_INSTRUCTIONS), PINNED[PROMPT_REVISION]);
});

test('the strict output schema is pinned to its revision', () => {
  assert.equal(sha256Hex(canonicalJson(OUTPUT_JSON_SCHEMA)), PINNED[OUTPUT_SCHEMA_REVISION]);
});

test('the output schema respects the documented strict-mode rules', () => {
  const visit = (node: unknown, path: string, depth: number) => {
    assert.ok(depth <= 10, `${path} is nested deeper than 10 levels`);
    if (typeof node !== 'object' || node === null) return;
    const n = node as Record<string, unknown>;
    for (const forbidden of [
      'allOf',
      'not',
      'if',
      'then',
      'else',
      'dependentRequired',
      'dependentSchemas',
      'minLength',
      'maxLength',
      'oneOf',
    ])
      assert.ok(!(forbidden in n), `${path} uses unsupported keyword ${forbidden}`);
    if (n.type === 'object') {
      const props = Object.keys(n.properties as object);
      assert.equal(n.additionalProperties, false, `${path} must set additionalProperties: false`);
      assert.deepEqual(
        [...(n.required as string[])].sort(),
        [...props].sort(),
        `${path} must require every property`,
      );
      for (const [name, child] of Object.entries(n.properties as object))
        visit(child, `${path}.${name}`, depth + 1);
    }
    if (n.type === 'array') visit(n.items, `${path}[]`, depth + 1);
  };
  visit(OUTPUT_JSON_SCHEMA, '$', 1);
});
