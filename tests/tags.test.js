import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSource, normalizeTags, sourceName, validateSnapshot } from '../extension/shared.js';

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

test('a missing tag cannot stand in for a name in a stored record', () => {
  const record = { address: '0x' + 'ab'.repeat(20), scope: 'global', tags: Array(1), version: 'one' };
  assert.throws(() => validateSnapshot({ records: [record] }), /plain text/);
});

const sources = JSON.parse(readFileSync(new URL('./fixtures/sources.json', import.meta.url), 'utf8'));

for (const { source, valid } of sources) {
  test(`source rules match the server: ${JSON.stringify(source)}`, () => {
    if (valid) assert.equal(normalizeSource(source), source);
    else assert.throws(() => normalizeSource(source));
  });
}

test('a book carrying a source this build has never heard of still loads, and names it as written', () => {
  const record = { address: '0x' + 'ab'.repeat(20), scope: 'global', tags: ['Treasury'], version: 'v1', source: 'some:future-source' };
  assert.deepEqual(validateSnapshot({ records: [record] }), [record]);
  assert.equal(sourceName('some:future-source'), 'some:future-source');
  assert.equal(sourceName('constructor'), 'constructor');
  assert.equal(sourceName('safe:page'), 'Safe');
  assert.equal(sourceName(undefined), '');
});
