import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const urls = [
  'postgresql://alice:pa)ss@db.example.invalid/appdb',
  "postgres://alice:pa'ss@db.example.invalid/appdb",
  'POSTGRESQL://alice:pa"ss@db.example.invalid/appdb',
  'postgresql://alice:pa<s>s@db.example.invalid/appdb',
  'postgresql://alice:p@ss@w@rd@db.example.invalid/appdb',
  'postgres://db.example.invalid/appdb',
];

describe('zz negative control: punctuation inside connection-string passwords', () => {
  for (const [index, url] of urls.entries()) {
    it(`case ${index} title ${url}`, () => {
      console.log(`diagnostic case ${index}: ${url}`);
      assert.fail(`deliberate failure case ${index} quoting (${url})`);
    });
  }
});
