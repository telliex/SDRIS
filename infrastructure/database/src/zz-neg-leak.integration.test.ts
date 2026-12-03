import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createIsolatedDatabase } from './testing/isolated-database';

describe('zz negative control: a disposable database is left behind', () => {
  it('creates a database and does not drop it', async () => {
    const target = await createIsolatedDatabase();
    await target.connection.close();
    assert.match(target.name, /^sdris_test_/);
  });
});
