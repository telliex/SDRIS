import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const urls = [
  'postgresql://localhost/db?password=pa)-ss&user=alice',
  'postgresql://localhost/db?password=pa))ss',
  "postgresql://localhost/db?password=pa'-ss&user=alice",
  'postgresql://localhost/db?password=pa"-ss&user=alice',
  'postgresql://db.example.invalid/appdb?password=s3cret&user=alice&sslmode=require',
  'postgresql://db.example.invalid/app(db)/v1;x=1,y',
  'postgresql://alice:pa)ss@db.example.invalid/appdb',
  'postgresql://alice:p@ss@w@rd@db.example.invalid/appdb',
  'postgres://alice:p%40ss%29w@db.example.invalid/appdb',
  'POSTGRESQL://alice:s3cret@db.example.invalid/appdb',
  'postgres://db.example.invalid/plain',
];

describe('zz negative control: PostgreSQL URL forms printed by a failing test', () => {
  for (const [index, url] of urls.entries()) {
    it(`case ${index} title ${url}`, () => {
      console.log(`diagnostic case ${index}: ${url}`);
      assert.fail(`deliberate failure case ${index} quoting (${url})`);
    });
  }
});
