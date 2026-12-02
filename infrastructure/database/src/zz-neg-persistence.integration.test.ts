import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('zz negative control: a persistence invariant fails', () => {
  it('fails on purpose', () => {
    assert.fail('deliberate persistence failure');
  });
});
