import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { LEGACY_UNKNOWN_PARSER_REVISION, PARSER_REVISION } from './parser-revision';

/**
 * The revision names the behaviour of the parsers, so the parser sources are pinned to it. If this test fails you changed how a
 * log is read: bump PARSER_REVISION in parser-revision.ts and record the new fingerprint here under the NEW revision (keep the old
 * entry as history). Do not just update the hash, and never reuse a revision for different behaviour.
 */
const PINNED: Readonly<Record<string, string>> = {
  'sdris-evidence-rules/1': 'e74f0ec031d7e36b79ec99c398c06a40a434fb60f661b869d9a3a248ba2a3df3',
  'sdris-evidence-rules/2': '447c9927474fe7c079e6f9ee6f44e36a01f21861933b8b36e62fe5c3fc1976ef',
};

function parserSourceFingerprint(): string {
  const root = __dirname;
  const files = [
    ...readdirSync(path.join(root, 'parsers'))
      .filter((f) => f.endsWith('.ts'))
      .sort()
      .map((f) => path.join('parsers', f)),
    'analyze-log.ts',
  ];
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`${file}\n`);
    hash.update(readFileSync(path.join(root, file)));
    hash.update('\n');
  }
  return hash.digest('hex');
}

describe('parser revision', () => {
  it('is an explicit, non-blank value that is never the legacy marker', () => {
    assert.match(PARSER_REVISION, /^[a-z0-9][a-z0-9./_-]*$/i);
    assert.notEqual(PARSER_REVISION, LEGACY_UNKNOWN_PARSER_REVISION);
  });

  it('is pinned to the parser sources: changing a parser requires a new revision', () => {
    assert.ok(
      PARSER_REVISION in PINNED,
      `PARSER_REVISION ${PARSER_REVISION} has no pinned fingerprint`,
    );
    assert.equal(
      parserSourceFingerprint(),
      PINNED[PARSER_REVISION],
      'the parser sources changed: bump PARSER_REVISION and pin the new fingerprint',
    );
  });
});
