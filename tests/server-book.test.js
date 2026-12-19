import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerBook } from '../extension/stores/server.js';

const token = 'test-only-token'.padEnd(43, 'A');

test('a hosted browser keeps the subpath and submits its own key', async () => {
  const requests = [];
  let denied = false;
  const book = createServerBook({ url: 'https://electro.example/0xtagger', token,
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      return new Response(JSON.stringify(denied ? { detail: 'Not allowed' } : { records: [] }), { status: denied ? 401 : 200 });
    },
  });
  assert.deepEqual((await book.load()).records, []);
  assert.equal(requests[0].url, 'https://electro.example/0xtagger/tags');
  assert.equal(requests[0].headers.Authorization, `Bearer ${token}`);
  denied = true;
  await assert.rejects(book.load(), /rejected the access key/);
});

test('server confirmations include an explicitly requested description', async () => {
  const address = '0x' + 'ab'.repeat(20);
  const draft = { address, scope: 'global', tags: ['Wallet'], version: 'before', description: 'Intended' };
  let description = 'Wrong';
  const sent = [];
  const book = createServerBook({ url: 'https://example.com', token, fetch: async (url, options) => {
    sent.push(JSON.parse(options.body).changes[0]);
    const record = { ...draft, version: 'after', description };
    return new Response(JSON.stringify({ records: [record] }));
  } });
  await assert.rejects(book.put([draft]), /different record/);
  description = 'Intended';
  assert.equal((await book.put([draft]))[0].description, description);
  const { description: omitted, ...tagsOnly } = draft;
  await book.put([tagsOnly]);
  assert.equal('description' in sent.at(-1), false);
  await assert.rejects(book.put([{ ...draft, description: '' }]), /different record/);
});
