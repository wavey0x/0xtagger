import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeTags } from '../extension/shared.js';

// The same cases tests/test_server.py reads. A tag list the server stores and
// the extension refuses makes the whole book unreadable here, so the two sets
// of rules are held to one list.
const cases = JSON.parse(readFileSync(new URL('./fixtures/tags.json', import.meta.url), 'utf8'));

for (const { name, tags, stored } of cases) {
  test(`tag rules match the server: ${name}`, () => {
    if (stored === null) assert.throws(() => normalizeTags(tags));
    else assert.deepEqual(normalizeTags(tags), stored);
  });
}
