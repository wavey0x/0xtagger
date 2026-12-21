import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerBook } from '../extension/stores/server.js';

const token = 'test-only-token'.padEnd(43, 'A');
const address = '0x' + 'ab'.repeat(20);
const url = 'https://example.com';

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

test('only a readable snapshot or conditional match confirms writer access', async () => {
  const headers = { 'X-0xtagger-Role': 'writer' };
  let reply = Response.json({ records: [{}] }, { headers });
  const book = createServerBook({ url, token, fetch: async () => reply });
  await assert.rejects(book.load(), /invalid record/);
  assert.equal(book.readOnly, true);
  reply = new Response(null, { status: 304, headers });
  await assert.rejects(book.load());
  assert.equal(book.readOnly, true);
  await book.load('"1"');
  assert.equal(book.readOnly, false);
  reply = new Response('Access refused', { status: 403 });
  await assert.rejects(book.load(), { status: 403 });
  assert.equal(book.readOnly, true);
});

test('a conflict identifies the exact network, even when its record was deleted', async () => {
  const first = { address, scope: 'global', tags: ['Treasury'], version: 'before' };
  const second = { ...first, scope: 'eip155:1', tags: [] };
  const conflict = { address, scope: second.scope, current: null };
  const book = createServerBook({ url, token, fetch: async () =>
    Response.json({ conflicts: [conflict] }, { status: 409 }) });
  await assert.rejects(book.put([first, second]), { status: 409, scope: second.scope, current: null });
  conflict.current = first;
  await assert.rejects(book.put([first, second]), /different record/);
});

test('a saved record must carry a fresh version and keep the requested creation source', async () => {
  const draft = { address, scope: 'global', tags: ['Treasury'], version: 'before' };
  const book = createServerBook({ url, token, fetch: async () => Response.json({ records: [draft] }) });
  await assert.rejects(book.put([draft]), /different record/);
  await assert.rejects(book.put([{ ...draft, version: null, source: 'agent' }]), /different record/);
});
