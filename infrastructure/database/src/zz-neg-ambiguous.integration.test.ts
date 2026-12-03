import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('zz negative control: an ambiguous URL is printed by a passing test', () => {
  it('passes but prints a connection string that cannot be redacted safely', () => {
    console.log('diagnostic postgresql://alice:pa ss@db.example.invalid/appdb end');
    assert.ok(true);
  });
});
