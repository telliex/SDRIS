import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('zz negative control: a passing test prints a PostgreSQL URL', () => {
  it('passes but prints a connection string', () => {
    console.log('diagnostic postgresql://alice:pa)-ss@db.example.invalid/appdb?password=x)-y');
    assert.ok(true);
  });
});
