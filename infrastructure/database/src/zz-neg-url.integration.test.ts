import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const credentialed =
  'postgresql://placeholder_user:placeholder_pw@db.example.invalid:5432/placeholder_db';
const plain = 'POSTGRES://db.example.invalid/placeholder_plain';

describe('zz negative control: output quotes connection strings', () => {
  it(`title mentions ${credentialed}`, () => {
    console.log(`diagnostic line with ${plain}`);
    assert.fail(`deliberate failure quoting ${credentialed} and (${plain})`);
  });
});
