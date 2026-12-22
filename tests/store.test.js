import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange as FakeKeyRange, forceCloseDatabase } from 'fake-indexeddb';
import { createRecords } from '../extension/records.js';
import { createStore } from '../extension/store.js';
import { applyChange, normalizeAPI, normalizeDescription, parseConnectLink, readBookFile, writeBookFile, reviewImport, sourceName, validateRecord } from '../extension/shared.js';

const address = '0x' + 'ab'.repeat(20);
const other = '0x' + 'cd'.repeat(20);
const third = '0x' + 'ef'.repeat(20);
const host = 'http://127.0.0.1:8712';
const token = 'test-only-secret'.padEnd(43, 'A');
const onServer = { kind: 'server', url: host, token };
const response = (value, status = 200, mark = null, role = 'writer') => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: name => (name.toLowerCase() === 'etag' ? mark : name.toLowerCase() === 'x-0xtagger-role' ? role : null) },
  json: async () => structuredClone(value),
});

function harness({ remote = [], notify = () => {} } = {}) {
  const saved = {};
  const calls = [];
  let book = remote;
  let intercept;
  let counter = 0;
  let clock = 100;
  const writes = [];
  const storage = {
    get: async keys => {
      const all = structuredClone(saved);
      if (keys === null || keys === undefined) return all;
      const wanted = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(wanted.filter(key => key in all).map(key => [key, all[key]]));
    },
    set: async entries => { writes.push(...Object.keys(entries)); Object.assign(saved, structuredClone(entries)); },
  };
  let revision = 0;
  const held = (address, scope) => book.find(item => item.address === address && item.scope === scope) || null;
  const apply = ({ address, scope, tags, source, description }) => {
    revision += 1;
    // As server.py does: an origin is settled when the record is created.
    const previous = held(address, scope);
    const origin = previous ? previous.source : source;
    const context = description ?? previous?.description;
    const next = tags.length ? { address, scope, tags, version: 'v' + revision, ...(origin ? { source: origin } : {}), ...(context ? { description: context } : {}) } : null;
    book = [...book.filter(item => item.address !== address || item.scope !== scope), ...(next ? [next] : [])];
    return next;
  };
  const fetch = async (url, options = {}) => {
    calls.push({ url, ...options });
    if (intercept) { const result = await intercept(url, options); if (result) return result; }
    const mark = `"${revision}"`;
    if (!options.method) {
      if (options.headers?.['If-None-Match'] === mark) return response(null, 304, mark);
      return response({ records: book }, 200, mark);
    }
    const { changes } = JSON.parse(options.body);
    const conflicts = [];
    for (const { address, scope, version } of changes) {
      const current = held(address, scope);
      if (version !== (current?.version ?? null)) conflicts.push({ address, scope, current });
    }
    if (conflicts.length) return response({ detail: 'Saved elsewhere.', conflicts }, 409, mark);
    return response({ records: changes.map(apply) }, 200, `"${revision}"`);
  };
  // One database per harness, so a restart reopens the same books and a
  // different test never sees them.
  const indexedDB = new IDBFactory();
  const now = () => ++clock;
  const make = overrides => createStore({ storage, fetch, now, notify, uuid: () => `id-${++counter}`,
    local: { ...createRecords({ indexedDB, keyRange: FakeKeyRange }), ...overrides } });
  const corrupt = async (id, row) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('0xtagger', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('records', 'readwrite');
      transaction.objectStore('records').put({ book: id, ...row });
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  };
  return { store: make(), make, saved, calls, storage, fetch, writes, corrupt,
    remote: () => book, intercept: value => { intercept = value; } };
}
const importRows = (store, rows) => store.merge(rows, store.state().activeBook);
const write = (store, tags, { book = store.state().activeBook, at = address, version = null, ...extra } = {}) =>
  store.save({ book, address: at, changes: [{ scope: 'global', tags, version, ...extra }] });

test('a book exists before anything is set up, and tagging needs no connection', async () => {
  const { store, saved } = harness();
  await store.init();
  assert.equal(store.state().books.length, 1);
  assert.equal(store.state().books[0].where, 'On this device');
  await write(store, ['Treasury']);
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Treasury']);
  // Settings and credentials live in extension storage; books do not.
  assert.deepEqual(Object.keys(saved).sort(), ['activeBook', 'books']);
});

test('a device book survives a restart and removing every name deletes the record', async () => {
  const first = harness();
  await first.store.init();
  await write(first.store, ['Treasury']);
  const version = first.store.state().records[0].version;

  const resumed = first.make();
  await resumed.init();
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]), ['Treasury']);
  await write(resumed, [], { version });
  assert.deepEqual(resumed.state().records, []);
});

test('a browser closing the database connection does not strand an open book', async () => {
  const factory = new IDBFactory();
  let database;
  const indexedDB = {
    open(...args) {
      const request = factory.open(...args);
      request.addEventListener('success', () => { database = request.result; });
      return request;
    },
  };
  const local = createRecords({ indexedDB, keyRange: FakeKeyRange });
  const [record] = (await local.write('book', [{ address, scope: 'global', tags: ['Keep'] }])).records;
  const closed = new Promise(resolve => database.addEventListener('close', resolve, { once: true }));
  forceCloseDatabase(database);
  await closed;
  await local.save('book', [{ ...record, tags: ['Changed'] }]);
  assert.deepEqual((await local.load('book')).records.map(item => item.tags), [['Changed']]);
});

test('a stale version is refused rather than quietly overwriting the newer names', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['First']);
  await assert.rejects(write(store, ['Second']),
    error => error.status === 409 && error.current.tags[0] === 'First');
});

test('an unreadable device book is never presented, or saved over, as an empty one', async () => {
  const { store, make, corrupt } = harness();
  await store.init();
  await write(store, ['Treasury']);
  await corrupt(store.state().activeBook, { address: other, scope: 'global', tags: [] });
  const resumed = make();
  await resumed.init();
  assert.equal(resumed.state().records.length, 0);
  assert.match(resumed.state().error, /record/i);
  await assert.rejects(write(resumed, ['Anything']), /could not be read/);
});

test('an unreadable copy of a server book is rebuilt from the server, never healed as empty', async () => {
  const kept = { address, scope: 'global', tags: ['Treasury'], version: 'v0' };
  const { store, make, corrupt, calls } = harness({ remote: [kept] });
  await store.init();
  const { book } = await store.add({ name: '', storage: onServer });
  // A row the server no longer holds, which no patch of changed records would ever replace.
  await corrupt(book, { address: other, scope: 'global', tags: [] });
  const resumed = make();
  await resumed.init();
  assert.equal(resumed.state().records.length, 0);
  assert.match(resumed.state().error, /record/i);
  await assert.rejects(write(resumed, ['Anything']), /could not be read/);

  // The server has not changed, so a conditional pull would answer 304 and
  // leave nothing in hand. The whole book is asked for instead.
  await resumed.heartbeat();
  assert.equal(calls.at(-1).headers['If-None-Match'], undefined);
  assert.deepEqual(resumed.state().records, [kept]);
  assert.equal(resumed.state().error, null);

  // The bad row is gone, so the next restart reads the copy without help.
  const again = make();
  await again.init();
  assert.deepEqual(again.state().records, [kept]);
  assert.equal(again.state().error, null);
});

test('a failed rebuild cannot leave an empty cache certified by the previous ETag', async () => {
  const kept = { address, scope: 'global', tags: ['Shared'], version: 'one' };
  const { store, make, corrupt } = harness({ remote: [kept] });
  await store.init();
  const { book } = await store.add({ storage: onServer });
  await corrupt(book, { address: other, scope: 'global', tags: [] });
  const interrupted = make({ write: async () => { throw new Error('Disk full'); } });
  await interrupted.init();
  await interrupted.refresh();
  assert.match(interrupted.state().error, /Disk full/);

  const restarted = make();
  await restarted.init();
  await restarted.refresh();
  assert.deepEqual(restarted.state().records, [kept]);
});

for (const operation of ['write', 'save']) {
  test(`a failed ${operation} leaves neither partial records nor a new revision`, async () => {
    const local = createRecords({ indexedDB: new IDBFactory(), keyRange: FakeKeyRange });
    const first = { address, scope: 'global', tags: ['First'], version: null };
    // IndexedDB rejects an uncloneable value synchronously, after the first put was queued.
    await assert.rejects(local[operation]('book', [first, { ...first, scope: 'eip155:1', tags: [() => {}] }]));
    assert.deepEqual(await local.load('book'), { records: [], revision: 0, sync: undefined });
  });
}

test('a failed sync marker rolls back the full replacement, including its revision', async () => {
  const local = createRecords({ indexedDB: new IDBFactory(), keyRange: FakeKeyRange });
  const record = { address, scope: 'global', tags: ['Before'], version: 'old' };
  const before = await local.write('book', [record], { sync: { mark: '"old"', syncedAt: 1 } });
  await assert.rejects(local.write('book', [{ ...record, address: other }], {
    replace: true, sync: { mark: () => {} },
  }));
  assert.deepEqual(await local.load('book'), before);
});

test('connecting a server from an unreadable book opens one that can be saved to', async () => {
  const { store, make, corrupt } = harness();
  await store.init();
  await corrupt(store.state().activeBook, { address: other, scope: 'global', tags: [] });
  const resumed = make();
  await resumed.init();
  await resumed.add({ name: '', storage: onServer });
  await write(resumed, ['Treasury']);
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]), ['Treasury']);
});

test('a connect link carries the key in the fragment, which is never sent to the server', () => {
  assert.deepEqual(parseConnectLink(`${host}#key=${token}`), { url: normalizeAPI(host), token });
  assert.deepEqual(parseConnectLink(`  ${host}/#key=${token}  `), { url: normalizeAPI(host), token });
  assert.throws(() => parseConnectLink(host), /access key/);
  assert.throws(() => parseConnectLink('nonsense'), /link/);
  assert.deepEqual(parseConnectLink(`https://book.example/private/#key=${token}`),
    { url: 'https://book.example/private', token });
  for (const link of [
    `http://book.example#key=${token}`, `https://user:secret@book.example#key=${token}`,
    `${host}#key=${token.slice(1)}`, `${host}#key=${token}x`, `${host}#key=${token.slice(1)}!`,
    'https://book.example?key=secret#key=other', 'https://book.example#key=secret&key=other',
    'https://book.example#key=secret\nhttps://other.example#key=second',
  ]) assert.throws(() => parseConnectLink(link), error => !error.message.includes('secret'));
});

test('a phone handoff is bound to the current server, outside the shared snapshot', async () => {
  const { store } = harness();
  await store.init();
  const local = store.state().activeBook;
  assert.throws(() => store.bookURL(local));
  const url = 'https://book.example:8443/private/book';
  await store.add({ storage: { kind: 'server', ...parseConnectLink(`${url}/#key=${token}`) } });
  const { activeBook } = store.state();
  assert.equal(store.bookURL(activeBook), url);
  assert.ok(!JSON.stringify(store.state()).includes('/private/book'));
  assert.ok(!JSON.stringify(store.state()).includes(token));
  await store.use(local);
  assert.throws(() => store.bookURL(activeBook));
});

test('books are separate, and switching between them changes neither', async () => {
  const { store, remote } = harness({ remote: [] });
  await store.init();
  const device = store.state().activeBook;
  await write(store, ['Mine']);

  await store.add({ name: 'Team', storage: onServer });
  assert.equal(store.state().bookName, 'Team');
  assert.deepEqual(store.state().records, [], 'a new book starts with what its storage holds');
  await write(store, ['Shared']);

  await store.use(device);
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Mine']);
  await store.use(store.state().books.find(item => item.name === 'Team').id);
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Shared']);
  assert.deepEqual(remote().map(entry => entry.tags[0]), ['Shared'], 'the server holds only its own book');
});

test('a view opening mid-switch cannot see the old records under the new book', async () => {
  const { store, storage } = harness();
  await store.init();
  const device = store.state().activeBook;
  await write(store, ['Private']);
  const { book } = await store.add({ storage: onServer });
  await store.use(device);

  const before = store.state();
  const set = storage.set;
  let during;
  storage.set = entries => { during = store.state(); return set(entries); };
  await store.use(book);
  assert.deepEqual(during, before);
  assert.equal(store.state().activeBook, book);
  assert.deepEqual(store.state().records, []);
});

test('failed settings writes leave the active book and saved names intact, even after restart', async () => {
  const { store, storage, make } = harness();
  await store.init();
  const first = store.state().activeBook;
  const { book } = await store.add({ storage: { kind: 'device' } });
  await write(store, ['Keep me']);
  const before = store.state();
  storage.set = async () => { throw new Error('Settings unavailable'); };
  for (const change of [
    () => store.use(first),
    () => store.rename(book, 'New name'),
    () => store.add({ storage: { kind: 'device' } }),
    () => store.remove(book),
  ]) {
    await assert.rejects(change(), /Settings unavailable/);
    assert.deepEqual(store.state(), before);
  }
  const restarted = make();
  await restarted.init();
  assert.equal(restarted.state().activeBook, book);
  assert.deepEqual(restarted.state().records, before.records);
});

test('a failed key replacement leaves the previous key and its cached records together', async () => {
  const old = { address, scope: 'global', tags: ['Previous'], version: 'old' };
  const { store, make, saved, storage, remote } = harness({ remote: [old] });
  await store.init();
  await store.add({ storage: onServer });
  remote().splice(0, 1, { ...old, tags: ['Replacement'], version: 'new' });
  const replacement = { storage: { ...onServer, token: 'R'.repeat(43) } };
  const full = make({ write: async () => { throw new Error('Disk full'); } });
  await full.init();
  await assert.rejects(full.add(replacement), /Disk full/);
  assert.equal(saved.books.at(-1).storage.token, token);
  storage.set = async () => { throw new Error('Settings unavailable'); };
  await assert.rejects(store.add(replacement), /Settings unavailable/);
  const resumed = make();
  await resumed.init();
  assert.equal(saved.books.at(-1).storage.token, token);
  assert.deepEqual(resumed.state().records, [old]);
});

test('reopening an existing server respects a later request to switch books', async () => {
  const { store, saved } = harness();
  await store.init();
  const first = store.state().activeBook;
  await store.add({ storage: onServer });
  await Promise.all([store.add({ storage: onServer }), store.use(first)]);
  assert.equal(store.state().activeBook, first);
  assert.equal(saved.activeBook, first);
});

test('a failed device deletion leaves the book available to retry', async () => {
  const { store, make } = harness();
  await store.init();
  const { book } = await store.add({ storage: { kind: 'device' } });
  await write(store, ['First']);
  const interrupted = make({ write: async () => { throw new Error('Write failed'); } });
  await interrupted.init();
  await assert.rejects(interrupted.remove(book), /Write failed/);
  const restarted = make();
  await restarted.init();
  for (const view of [interrupted, restarted]) {
    assert.equal(view.state().activeBook, book);
    assert.deepEqual(view.state().records, store.state().records);
  }
});

test('a restart finishes an interrupted removal and keeps every other book', async () => {
  const { make } = harness();
  const local = createRecords({ indexedDB: new IDBFactory(), keyRange: FakeKeyRange });
  const first = make(local);
  await first.init();
  await write(first, ['First']);
  const kept = [first.state().activeBook];
  const { book: removed } = await first.add({ storage: { kind: 'device' } });
  await write(first, ['Removed']);
  kept.push((await first.add({ storage: { kind: 'device' } })).book);
  await write(first, ['Last']);
  const snapshot = ids => Promise.all(ids.map(async id => {
    const { records, sync } = await local.load(id);
    return { records, sync };
  }));
  const before = await snapshot(kept);

  // The worker stops once the book list is saved, before the rows are deleted.
  await new Promise(stopped => {
    const dying = make({ ...local, write: () => { stopped(); return new Promise(() => {}); } });
    dying.init().then(() => dying.remove(removed));
  });
  // Leftovers can sort before, between or after the known books.
  const lost = ['', removed, 'zzz'];
  for (const id of lost) {
    await local.write(id, [{ address, scope: 'global', tags: ['Lost'] }], { sync: { mark: '"1"', syncedAt: 1 } });
  }

  await make(local).init();
  assert.deepEqual(await snapshot(lost), lost.map(() => ({ records: [], sync: undefined })));
  assert.deepEqual(await snapshot(kept), before);
});

// Nobody calls their own computer 127.0.0.1, so a book kept on it is named
// for what it is. A book somewhere else is named for where that is.
test('a server book is named for its host, and one kept here for being here', async () => {
  const near = harness();
  await near.store.init();
  await near.store.add({ storage: onServer });
  assert.equal(near.store.state().bookName, 'Local server');

  const far = harness();
  await far.store.init();
  await far.store.add({ storage: { kind: 'server', url: 'https://book.example', token } });
  assert.equal(far.store.state().bookName, 'book.example');
});

// Two servers on this machine are two books, and the second is not refused
// for wanting the same obvious name — it is told apart by the port, which is
// the only thing that tells them apart anyway.
test('a second local server gets a name of its own', async () => {
  const { store } = harness();
  await store.init();
  await store.add({ storage: onServer });
  await store.add({ storage: { kind: 'server', url: 'http://127.0.0.1:8713', token } });
  assert.deepEqual(store.state().books.map(item => item.name),
    ['My tags', 'Local server', '127.0.0.1:8713']);
});

// Connecting and copying are two things. A book is opened as it is, and what
// was in the last one is carried over afterwards, by the same write a file
// gets: into the book it was offered for, refusing anything already named.
test('what was in the last book is carried into an empty one it connects to', async () => {
  const { store, remote } = harness({ remote: [] });
  await store.init();
  await write(store, ['Treasury'], { source: 'safe:address-book' });
  const came = store.state().records;
  await store.add({ storage: onServer });
  assert.equal(store.state().records.length, 0, 'the book opens as it is');

  await store.merge(came, store.state().activeBook);
  assert.deepEqual(remote().map(entry => entry.tags[0]), ['Treasury']);
  assert.equal(store.state().records[0].source, 'safe:address-book', 'origins travel with the names');
});

test('carrying a book over never writes across a name the far side already has', async () => {
  const { store } = harness({ remote: [{ address, scope: 'global', tags: ['Theirs'], version: 'one' }] });
  await store.init();
  await write(store, ['Mine']);
  const came = store.state().records;
  await store.add({ storage: onServer });
  assert.deepEqual(store.state().records.map(item => item.tags[0]), ['Theirs']);
  await assert.rejects(store.merge(came, store.state().activeBook), /Some names changed/);
  assert.deepEqual(store.state().records.map(item => item.tags[0]), ['Theirs']);
});

test('a draft written for one book is never saved into another', async () => {
  const { store } = harness();
  await store.init();
  const device = store.state().activeBook;
  await store.add({ name: 'Team', storage: onServer });
  await assert.rejects(write(store, ['Treasury'], { book: device }), /switched/);
});

test('an unreachable server costs freshness, not the book', async () => {
  const { store, intercept } = harness({ remote: [{ address, scope: 'global', tags: ['Shared'], version: 'one' }] });
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  intercept(() => { throw new Error('offline'); });
  await store.refresh();
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Shared']);
  assert.match(store.state().error, /could not be reached/);
});

test('removing a device book takes its addresses; removing a server book only forgets it', async () => {
  const { store, make, remote } = harness({ remote: [] });
  await store.init();
  const device = store.state().activeBook;
  await write(store, ['Mine']);
  await store.add({ name: 'Team', storage: onServer });
  await write(store, ['Shared']);
  const team = store.state().activeBook;

  await store.remove(team);
  assert.deepEqual(remote().map(entry => entry.tags[0]), ['Shared'], 'the server still holds it');
  assert.equal(store.state().activeBook, device);

  await store.add({ name: 'Second', storage: { kind: 'device' } });
  const second = store.state().activeBook;
  await write(store, ['Scratch']);
  await store.remove(second);
  const resumed = make();
  await resumed.init();
  await assert.rejects(resumed.use(second), /gone/);
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]), ['Mine'], 'its addresses went with it');
});

test('there is always an address book to tag into', async () => {
  const { store } = harness();
  await store.init();
  await assert.rejects(store.remove(store.state().activeBook), /at least one/);
});

test('the last place for a book is settled in the queue, not before it', async () => {
  const { store } = harness();
  await store.init();
  while (store.state().books.length < 19) await store.add({ storage: { kind: 'device' } });
  // Two views asking at once both read nineteen books before either writes.
  const answers = await Promise.allSettled([
    store.add({ name: 'Nineteen', storage: { kind: 'device' } }),
    store.add({ name: 'Twenty', storage: { kind: 'device' } }),
  ]);
  assert.deepEqual(answers.map(answer => answer.status), ['fulfilled', 'rejected']);
  assert.match(answers[1].reason.message, /as many address books/);
  assert.equal(store.state().books.length, 20);
});

test('invalid book settings cannot erase or silently redirect the saved books', async () => {
  const { store, saved, make, calls, writes } = harness();
  await store.init();
  await store.add({ storage: onServer });
  const original = structuredClone(saved);
  const before = writes.length;
  for (const corrupt of [
    state => { state.books[0] = null; },
    state => { delete state.activeBook; },
    state => { state.books[1].storage.url = 'http://other.example'; },
    state => { state.books[1].storage.token = 'short'; },
  ]) {
    Object.assign(saved, structuredClone(original));
    corrupt(saved);
    await assert.rejects(make().init());
  }
  assert.equal(writes.length, before);
  assert.equal(calls.length, 1);
});

test('a partial save cannot mask a restored server snapshot', async () => {
  const { store, intercept } = harness();
  await store.init();
  await store.add({ storage: onServer });
  await write(store, ['New']);
  intercept((url, { headers }) => headers['If-None-Match'] === '"0"'
    ? response(null, 304, '"0"') : response({ records: [] }, 200, '"0"'));
  await store.refresh();
  assert.deepEqual(store.state().records, []);
});

test('removing the open book leaves the one that replaced it as the open book', async () => {
  const { store, make, saved } = harness();
  await store.init();
  const first = store.state().activeBook;
  await store.add({ name: 'Second', storage: { kind: 'device' } });
  const second = store.state().activeBook;
  await store.remove(second);
  assert.equal(store.state().activeBook, first);
  assert.equal(saved.activeBook, first, 'and storage says so, rather than naming a book that is gone');

  const resumed = make();
  await resumed.init();
  assert.equal(resumed.state().activeBook, first);
});

test('a book can be renamed, and an empty name leaves the old one standing', async () => {
  const { store } = harness();
  await store.init();
  await store.rename(store.state().activeBook, '  Work   wallets  ');
  assert.equal(store.state().bookName, 'Work wallets');
  await store.rename(store.state().activeBook, '   ');
  assert.equal(store.state().bookName, 'Work wallets');
});

test('an interrupted write is checked before it is retried', async () => {
  const { store, make, remote, calls } = harness();
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  // The write reaches the server, and the worker stops before it hears the
  // answer: nothing locally knows that it landed.
  await write(store, ['Treasury']);
  const landed = remote()[0];
  const resumed = make();
  await resumed.init();
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]), ['Treasury']);

  // A retry of the same draft, carrying the version it was written against.
  calls.length = 0;
  await write(resumed, ['Treasury']);
  assert.deepEqual(remote().map(entry => entry.tags[0]), ['Treasury']);
  assert.equal(remote().length, 1, 'the write is not repeated');
  assert.equal(remote()[0].version, landed.version, 'and nothing was written over it');
  assert.deepEqual(calls.filter(call => call.method).map(call => call.method), [],
    'it looked before it wrote, and then had nothing to write');
});

test('a confirmed edit and import reach every view even if settings become unwritable during the request', async () => {
  const notices = [];
  const { store, make, storage, intercept, remote } = harness({ notify: state => notices.push(state) });
  await store.init();
  await store.add({ storage: onServer });
  notices.length = 0;
  const set = storage.set;
  intercept((_url, options) => {
    if (options.method) storage.set = async () => { throw new Error('Settings unavailable'); };
  });
  await write(store, ['Confirmed']);
  assert.deepEqual(notices.at(-1).records, remote());
  storage.set = set;
  await store.refresh();
  const imported = { address: other, scope: 'global', tags: ['Also confirmed'] };
  assert.deepEqual(await importRows(store, [imported]), { added: 1 });
  assert.deepEqual(notices.at(-1).records, remote());
  assert.deepEqual(store.state().records, remote());
  const resumed = make();
  await resumed.init();
  assert.deepEqual(resumed.state().records, remote());
});

test('a retry that discovers read-only access publishes the new snapshot without sending the edit', async () => {
  const notices = [];
  const { store, intercept, calls } = harness({ notify: state => notices.push(state) });
  await store.init();
  await store.add({ storage: onServer });
  intercept(() => { throw new TypeError('Offline'); });
  await assert.rejects(write(store, ['Draft']));
  const arrived = { address: other, scope: 'global', tags: ['From a colleague'], version: 'v2' };
  intercept(() => response({ records: [arrived] }, 200, '"2"', 'reader'));
  await assert.rejects(write(store, ['Draft']), /writer key/);
  assert.deepEqual(notices.at(-1).records, [arrived]);
  assert.equal(notices.at(-1).readOnly, true);
  assert.equal(calls.filter(call => call.method).length, 1);
});

test('a view open before the worker restarted is not left behind by the book', async () => {
  const { store, make } = harness();
  await store.init();
  await write(store, ['Treasury']);
  // The service worker is torn down whenever it goes idle. A page still holding
  // the last snapshot ignores anything numbered below it, so the count has to
  // belong to the books rather than to this run of the worker.
  const seen = store.state().stateRevision;
  const resumed = make();
  await resumed.init();
  await write(resumed, ['Renamed'], { version: resumed.state().records[0].version });
  assert.ok(resumed.state().stateRevision > seen, `a restart handed out ${resumed.state().stateRevision} again`);
});

test('saving the names a book already holds is a save, not a conflict', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Treasury']);
  // The same edit arrives twice: from a view that had not heard about the first.
  await write(store, ['Treasury']);
  assert.deepEqual(store.state().records.map(entry => entry.tags), [['Treasury']]);
  await assert.rejects(write(store, ['Something else']), error => error.status === 409);
});

test('an interrupted write that landed is answered by what the server now says', async () => {
  const { store, make, remote, intercept, calls } = harness();
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  intercept((url, options) => {
    if (options.method !== 'PUT') return null;
    assert.equal(url, `${host}/tags`);
    const [{ tags }] = JSON.parse(options.body).changes;
    remote().push({ address, scope: 'global', tags, version: 'landed' });
    intercept(null);
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(write(store, ['Treasury']), /server/);
  assert.deepEqual(store.state().records, [], 'the unheard answer never entered the cache');
  assert.deepEqual(remote().map(entry => entry.tags), [['Treasury']], 'the server accepted the write');
  const resumed = make();
  await resumed.init();
  assert.deepEqual(resumed.state().records, [], 'a restart still holds the old cache');
  await write(resumed, ['Treasury']);
  assert.deepEqual(resumed.state().records, remote(), 'retry reads and adopts the confirmed record');
  assert.equal(calls.filter(call => call.method === 'PUT').length, 1, 'the write was sent only once');
  assert.equal(remote()[0].version, 'landed', 'retry did not replace the accepted write');
});

test('reopening a view reconciles a lost write reply even just after a sync', async () => {
  const { store, intercept, remote, calls } = harness();
  await store.init();
  await store.add({ storage: onServer });
  intercept(() => {
    remote().push({ address, scope: 'global', tags: ['Landed'], version: 'accepted' });
    intercept(null);
    throw new TypeError('Connection lost');
  });
  await assert.rejects(write(store, ['Landed']), /server/);
  calls.length = 0;
  await Promise.all([store.sync(), store.sync()]);
  await store.sync();
  assert.deepEqual(store.state().records, remote());
  assert.equal(calls.length, 1);
});

test('a save is one write, and a file carried in is one write however many it holds', async () => {
  const { store } = harness();
  await store.init();
  const settled = store.state().stateRevision;
  await write(store, ['Treasury']);
  assert.equal(store.state().stateRevision, settled + 1, 'one save, one write');

  const { added } = await importRows(store, Array.from({ length: 500 }, (_, index) => ({
    address: '0x' + index.toString(16).padStart(40, '0'), scope: 'global',
    tags: ['Carried ' + index], version: 'from-file',
  })));
  assert.equal(added, 500);
  assert.equal(store.state().stateRevision, settled + 2, 'five hundred addresses, still one write');
  assert.equal(store.state().records.length, 501);
});

test('a refused save writes nothing at all', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['First']);
  const settled = store.state().stateRevision;
  await assert.rejects(write(store, ['Second']), error => error.status === 409);
  assert.equal(store.state().stateRevision, settled, 'the record and the count moved together, or not at all');
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['First']);
});

for (const kind of ['device', 'server']) {
  test(`${kind} moves all tags for a wallet together or leaves every network intact`, async () => {
    const notices = [];
    const { store, make, calls } = harness({ notify: state => notices.push(state) });
    await store.init();
    if (kind === 'server') await store.add({ storage: onServer });
    const book = store.state().activeBook;
    await write(store, ['Treasury', 'Operations'], { description: 'All networks', source: 'agent' });
    await write(store, ['Base'], { scope: 'eip155:8453', source: 'safe:page' });
    const before = store.state();
    const changes = [
      { scope: 'global', tags: ['Treasury'], version: before.records[0].version },
      { scope: 'eip155:8453', tags: ['Base', 'Operations'], version: 'stale' },
    ];
    notices.length = 0;
    await assert.rejects(store.save({ book, address, changes }), { status: 409, scope: 'eip155:8453' });
    assert.deepEqual(store.state().records, before.records);
    assert.equal(store.state().stateRevision, before.stateRevision);
    await assert.rejects(store.save({ book, address, changes: [changes[0], changes[0]] }), /network/);
    assert.equal(notices.length, 0);
    calls.length = 0;
    changes[1].version = before.records[1].version;
    await store.save({ book, address, changes });
    assert.equal(calls.length, kind === 'server' ? 1 : 0);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].stateRevision, before.stateRevision + 1);
    const resumed = make();
    await resumed.init();
    const saved = resumed.state().records;
    assert.deepEqual(saved.find(item => item.scope === 'global').tags, ['Treasury']);
    assert.equal(saved.find(item => item.scope === 'global').description, 'All networks');
    assert.deepEqual(saved.find(item => item.scope === 'eip155:8453').tags, ['Base', 'Operations']);
    assert.equal(saved.find(item => item.scope === 'eip155:8453').source, 'safe:page');
  });
}

test('a book is read back whole, and removing another one leaves it alone', async () => {
  const { store, make } = harness();
  await store.init();
  const first = store.state().activeBook;
  await write(store, ['First'], { at: '0x' + '11'.repeat(20) });
  await write(store, ['Second'], { at: '0x' + 'ee'.repeat(20) });
  await store.add({ name: 'Other', storage: { kind: 'device' } });
  await write(store, ['Elsewhere']);

  const resumed = make();
  await resumed.init();
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]), ['Elsewhere']);
  await resumed.use(first);
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]).sort(), ['First', 'Second']);
  await resumed.remove(resumed.state().books.find(item => item.name === 'Other').id);
  assert.deepEqual(resumed.state().records.map(entry => entry.tags[0]).sort(), ['First', 'Second']);

  const again = make();
  await again.init();
  assert.deepEqual(again.state().records.map(entry => entry.tags[0]).sort(), ['First', 'Second']);
});

// What a review hands on is an absence: names the book does not have. A save
// landing between reading that screen and confirming it makes the review
// stale, so it is read again rather than written over.
test('a book carried in from a file joins the one that is open, and never writes over it', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Treasury']);
  const { added } = await importRows(store, [
    { address: other, scope: 'eip155:8453', tags: ['Payroll'], version: 'from-file' },
  ]);
  assert.equal(added, 1);
  const names = Object.fromEntries(store.state().records.map(entry => [entry.address, entry.tags[0]]));
  assert.deepEqual(names, { [address]: 'Treasury', [other]: 'Payroll' });
  assert.ok(store.state().records.every(entry => entry.version !== 'from-file'),
    'the receiving book issues its own versions');

  await assert.rejects(importRows(store, [{ address, scope: 'global', tags: ['Renamed'] }]),
    /Some names changed/);
  assert.equal(store.state().records.find(entry => entry.address === address).tags[0], 'Treasury');
});

// The same, on a server, and for a write whose answer was lost: the book is
// reconciled first, so an import that already landed is seen rather than
// repeated into a pile of conflicts.
test('an import whose answer was lost is reconciled, not repeated', async () => {
  const { store, intercept, remote } = harness();
  await store.init();
  await store.add({ name: 'Shared', storage: onServer });
  // The server takes the batch; the answer never arrives.
  intercept(async (url, options) => {
    if (options.method !== 'PUT') return null;
    JSON.parse(options.body).changes.forEach(change => remote().push(
      { address: change.address, scope: change.scope, tags: change.tags, version: 'landed' }));
    intercept(null);
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(importRows(store, [{ address, scope: 'global', tags: ['Treasury'] }]),
    /could not be reached/);
  // Asked again, the book sees what landed instead of writing over it.
  await assert.rejects(importRows(store, [{ address, scope: 'global', tags: ['Treasury'] }]),
    /Some names changed/);
  assert.equal(store.state().records.length, 1);
  assert.deepEqual(store.state().records[0].tags, ['Treasury']);
});

test('a file that is not a book is refused before anything is written', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Treasury']);
  await assert.rejects(importRows(store, [{ address, scope: 'global', tags: [] }]));
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Treasury']);
});

test('a view applies one complete wallet edit and asks for a fresh snapshot on a gap', () => {
  const held = { activeBook: 'book-1', stateRevision: 7, syncedAt: null,
    records: [{ address, scope: 'global', tags: ['Treasury'], version: 'one' }] };
  const announce = (changes, revision = 8, book = 'book-1') =>
    ({ type: 'Updated', changes, activeBook: book, stateRevision: revision, syncedAt: 100 });

  const renamed = { address, scope: 'global', tags: ['Renamed'], version: 'two' };
  const after = applyChange(held, announce([renamed]));
  assert.deepEqual(after.records, [renamed]);
  assert.equal(after.stateRevision, 8);
  assert.equal(after.syncedAt, 100);
  assert.deepEqual(held.records.map(entry => entry.tags[0]), ['Treasury'], 'the copy it was given is left alone');

  const added = { address: other, scope: 'eip155:8453', tags: ['Payroll'], version: 'two' };
  assert.equal(applyChange(held, announce([added])).records.length, 2);
  const removed = { address, scope: 'global', tags: [] };
  assert.deepEqual(applyChange(held, announce([removed])).records, []);
  const moved = { ...renamed, scope: 'eip155:1' };
  assert.deepEqual(applyChange(held, announce([removed, moved])).records, [moved]);

  assert.equal(applyChange(held, announce([renamed], 9)), null);
  assert.equal(applyChange(held, announce([renamed], 7)), null);
  assert.equal(applyChange(held, announce([renamed], 8, 'book-2')), null);
  for (const invalid of [[], [renamed, added], [renamed, removed], [{ address, scope: 'global' }], [null]]) {
    assert.equal(applyChange(held, announce(invalid)), null);
  }
  assert.equal(applyChange(held, { type: 'Updated', state: held }), null);
});

test('a sync that learns nothing costs nothing, and a book kept here is never asked', async () => {
  const { store, calls, remote } = harness({ remote: [{ address, scope: 'global', tags: ['Shared'], version: 'one' }] });
  await store.init();
  const device = store.state().activeBook;
  await store.add({ name: 'Team', storage: onServer });
  const settled = store.state().stateRevision;

  calls.length = 0;
  await store.refresh();
  assert.equal(store.state().stateRevision, settled, 'nothing changed, so no view is told anything');
  assert.deepEqual(calls.map(call => call.headers['If-None-Match']), [`"0"`], 'and it asked the cheap way');

  // A book this worker holds in storage has nobody else to hear from.
  await store.use(device);
  calls.length = 0;
  await store.sync();
  assert.deepEqual(calls, []);

  // Switching to a book kept elsewhere is a reason to ask; asking twice is not.
  await store.use(store.state().books.find(item => item.name === 'Team').id);
  calls.length = 0;
  await store.sync();
  assert.equal(calls.length, 1);
  await store.sync();
  assert.equal(calls.length, 1, 'a book asked about a moment ago is not asked again');
  assert.deepEqual(remote().map(entry => entry.tags[0]), ['Shared']);
});

test('writing another book leaves a complete server copy eligible for a conditional read', async () => {
  const { store, calls } = harness({ remote: [{ address, scope: 'global', tags: ['Shared'], version: 'one' }] });
  await store.init();
  const device = store.state().activeBook;
  const { book } = await store.add({ storage: onServer });
  await store.use(device);
  await write(store, ['Local']);
  await store.use(book);
  await store.sync();
  assert.equal(calls.at(-1).headers['If-None-Match'], '"0"');
});

test('a book that did change is sent once, and every view hears about it', async () => {
  const { store, intercept } = harness({ remote: [{ address, scope: 'global', tags: ['Shared'], version: 'one' }] });
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  const settled = store.state().stateRevision;
  intercept(() => ({ ok: true, status: 200, headers: { get: () => '"9"' },
    json: async () => ({ records: [{ address, scope: 'global', tags: ['Renamed elsewhere'], version: 'two' }] }) }));
  await store.refresh();
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Renamed elsewhere']);
  assert.ok(store.state().stateRevision > settled);
});

test('a sync updates exact scopes and drops only the records missing from the new snapshot', async () => {
  const first = { address, scope: 'global', tags: ['All'], version: 'one' };
  const second = { ...first, scope: 'eip155:1', tags: ['Old'], version: 'two' };
  const third = { ...first, address: other, tags: ['Unchanged'], version: 'three' };
  const { store, make, intercept } = harness({ remote: [first, second, third] });
  await store.init();
  await store.add({ storage: onServer });
  const next = [{ ...second, tags: ['Updated'], version: 'four' }, third];
  intercept(() => response({ records: next }, 200, '"updated"'));
  await store.refresh();
  const restarted = make();
  await restarted.init();
  assert.deepEqual(restarted.state().records, next);
});

test('repeated read failures stay quiet, and an unchanged response announces recovery', async () => {
  const notices = [];
  const { store, intercept } = harness({ notify: state => notices.push(state),
    remote: [{ address, scope: 'global', tags: ['Shared'], version: 'one' }] });
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  const settled = store.state().stateRevision;
  notices.length = 0;
  intercept(() => { throw new TypeError('Failed to fetch'); });
  await store.refresh();
  assert.equal(notices.length, 1, 'the first failure reaches the views');
  assert.ok(notices[0].error);
  await store.refresh();
  await store.refresh();
  assert.equal(notices.length, 1, 'the same failure and records are not broadcast again');

  intercept(() => response({ detail: 'Server is restarting.' }, 503));
  await store.refresh();
  assert.equal(notices.length, 2, 'a different failure still reaches the views');
  assert.equal(notices[1].error, 'Server is restarting.');
  intercept((_url, options) => {
    assert.equal(options.headers['If-None-Match'], '"0"');
    return response(null, 304, '"0"');
  });
  await store.refresh();
  assert.equal(notices.length, 3, 'even a 304 announces recovery');
  assert.equal(notices[2].error, null);
  assert.deepEqual(notices[2].records.map(entry => entry.tags), [['Shared']]);
  assert.equal(store.state().stateRevision, settled, 'no records were rewritten');
  await store.refresh();
  assert.equal(notices.length, 3, 'an ordinary unchanged read remains quiet');
});

test('a server refresh updates records and their ETag without writing connection settings', async () => {
  const notices = [];
  const { store, storage, intercept, make } = harness({ notify: state => notices.push(state),
    remote: [{ address, scope: 'global', tags: ['Shared'], version: 'one' }] });
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  notices.length = 0;
  storage.set = async () => { throw new Error('Settings unavailable'); };
  const next = { address, scope: 'global', tags: ['Change'], version: 'two' };
  intercept(() => response({ records: [next] }, 200, '"9"'));
  await store.refresh();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].error, null);
  assert.deepEqual(notices[0].records, [next]);
  const resumed = make();
  await resumed.init();
  assert.deepEqual(resumed.state().records, [next], 'the announcement matches the persisted cache');
  // The server was restored to its original state. The old ETag must
  // not certify the replacement rows after a restart.
  intercept(null);
  await resumed.refresh();
  assert.deepEqual(resumed.state().records.map(item => item.tags), [['Shared']]);
});

test('a file carried into a book on a server travels in one request', async () => {
  const { store, calls, remote } = harness();
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  calls.length = 0;
  const { added } = await importRows(store, Array.from({ length: 50 }, (_, index) => ({
    address: '0x' + index.toString(16).padStart(40, '0'), scope: 'global',
    tags: ['Carried ' + index], version: 'from-file',
  })));
  assert.equal(added, 50);
  const writes = calls.filter(call => call.method === 'PUT');
  assert.equal(writes.length, 1, 'fifty addresses, one round trip');
  assert.equal(JSON.parse(writes[0].body).changes.length, 50);
  assert.equal(remote().length, 50);
});

test('two address books cannot share a name, however they are kept', async () => {
  const { store } = harness();
  await store.init();
  await store.rename(store.state().activeBook, 'Work');
  await assert.rejects(store.add({ name: 'work', storage: { kind: 'device' } }), /already have an address book called/);
  await assert.rejects(store.add({ name: 'Work', storage: onServer }), /already have an address book called/);
  await store.add({ name: 'Team', storage: onServer });
  await assert.rejects(store.rename(store.state().activeBook, 'Work'), /already have an address book called/);
  assert.deepEqual(store.state().books.map(item => item.name), ['Work', 'Team']);
});

// A server already in the books is one to open, not one to add again: it is
// the same book either way, and refusing was a dead end.
test('connecting to a server already in the books opens it', async () => {
  const { store } = harness();
  await store.init();
  const { book } = await store.add({ name: 'Team', storage: onServer });
  await store.use(store.state().books.find(item => item.id !== book).id);

  const again = await store.add({ name: 'Team again', storage: onServer });
  assert.deepEqual(again, { book, opened: true });
  assert.equal(store.state().books.length, 2, 'and does not make a second one');
  assert.equal(store.state().activeBook, book, 'and is the book you are looking at');
  assert.equal(store.state().bookName, 'Team', 'keeping the name it already had');
});

test('a name we chose, rather than one you typed, gives way to a free one', async () => {
  const { store } = harness();
  await store.init();
  await store.add({ storage: { kind: 'device' } });
  await store.add({ storage: { kind: 'device' } });
  assert.deepEqual(store.state().books.map(item => item.name), ['My tags', 'Address book', 'Address book 2']);
});

test('a book says which kind of storage holds it', async () => {
  const { store } = harness();
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  assert.deepEqual(store.state().books.map(item => item.kind), ['device', 'server']);
});

// A refusal reports that a draft is out of date. Only one that says what the
// book holds reports anything about the book itself.
test('a refusal that names no record leaves the saved copy alone', async () => {
  const { store, intercept } = harness({ remote: [{ address, scope: 'global', tags: ['Treasury'], version: 'v1' }] });
  await store.init();
  await store.add({ name: 'Team', storage: onServer });
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Treasury']);
  // The server, or something standing between it and us, refuses without
  // saying what it holds.
  intercept((url, options) => (options.method === 'PUT' ? response({ detail: 'Saved elsewhere.' }, 409) : null));
  await assert.rejects(write(store, ['Renamed'], { version: 'v1' }), error => error.status === 409);
  assert.deepEqual(store.state().records.map(entry => entry.tags[0]), ['Treasury']);
});

// Safe exports `address,name,chainId`, one row per chain, so the same name on
// three chains is three rows. That is the same thing our own book says.
test('a Safe address book reads as tags, one record per network', async () => {
  const { store } = harness();
  await store.init();
  const csv = ['address,name,chainId', `${address},Treasury,1`, `${address},Treasury,137`,
    `${other},"Operations, EU",8453`].join('\r\n');
  const result = await importRows(store, readBookFile(csv).records);
  assert.equal(result.added, 3);
  assert.deepEqual(store.state().records.map(item => [item.address, item.scope, item.tags[0]]).sort(),
    [[address, 'eip155:1', 'Treasury'], [address, 'eip155:137', 'Treasury'],
     [other, 'eip155:8453', 'Operations, EU']].sort());
});

// A chain nobody here has heard of is still a network the record belongs to.
test('a Safe row keeps a chain this build does not know, and an empty chain is every network', async () => {
  const { store } = harness();
  await store.init();
  await importRows(store, readBookFile(['address,name,chainId', `${address},Treasury,43114`, `${other},Everywhere,`].join('\n')).records);
  assert.deepEqual(store.state().records.map(item => item.scope).sort(), ['eip155:43114', 'global']);
});

// A spreadsheet leaves a byte-order mark behind; it is not content.
test('a Safe export saved by a spreadsheet still reads', async () => {
  const { store } = harness();
  await store.init();
  await importRows(store, readBookFile(`\uFEFFaddress,name,chainId\n${address},Treasury,1\n`).records);
  assert.equal(store.state().records[0].tags[0], 'Treasury');
});

// Versions are issued by the book that receives a record, so a file that has
// never been in a book has none to give.
test('a file imports without carrying a version, and the book issues one', async () => {
  const { store } = harness();
  await store.init();
  await importRows(store, readBookFile(JSON.stringify({ records: [{ address, scope: 'global', tags: ['Treasury'] }] })).records);
  const [held] = store.state().records;
  assert.equal(held.scope, 'global');
  assert.equal(typeof held.version, 'string');
  assert.ok(held.version);
});

test('our own export reads back', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Treasury', 'Operations']);
  const exported = writeBookFile(store.state().records);
  assert.deepEqual(JSON.parse(exported), { records: [{ address, scope: 'global', tags: ['Treasury', 'Operations'] }] });
  const second = harness();
  await second.store.init();
  await importRows(second.store, readBookFile(exported).records);
  assert.deepEqual(second.store.state().records.map(item => item.tags), [['Treasury', 'Operations']]);
});

// Safe's Members page exports signers from bare arrays, so the file opens on
// data rather than on column names and says nothing about a network. A signer
// is a person, not a deployment, so an unnamed one carries nothing in.
test('a Safe signer export reads without a header, on every network', async () => {
  const { store } = harness();
  await store.init();
  const { records, unnamed } = readBookFile([`${address},dudesahn`, `${other},`, `${third},"Smith, A"`].join('\n'));
  assert.equal(unnamed, 1, 'a signer nobody named names nothing');
  await importRows(store, records);
  assert.deepEqual(store.state().records.map(item => [item.address, item.scope, item.tags[0]]).sort(),
    [[address, 'global', 'dudesahn'], [third, 'global', 'Smith, A']].sort());
});

test('a damaged Safe CSV cannot turn a chain-specific name into a global one or truncate it', () => {
  const header = 'address,name,chainId\n';
  for (const input of [
    `${address},Treasury,1`,
    header + `${address},Treasury`,
    header + `${address},Treasury,1,137`,
    header + `${address},"Treasury,1`,
    header + `${address},"Treasury" West,1`,
    header + `${address},Treas"ury",1`,
  ]) assert.throws(() => readBookFile(input), /Row [12]/);
});

test('quoted names and spreadsheet row numbers survive blank and unnamed rows', () => {
  const text = ['address,name,chainId', '', `${other},,1`, `${address},"Ops ""EU"", West",1`, '', 'bad,Name,1'].join('\r\n');
  const { records, unnamed } = readBookFile(text);
  assert.equal(unnamed, 1);
  assert.deepEqual(records[0], { address, scope: 'eip155:1', tags: ['Ops "EU", West'], row: 4, source: 'safe:address-book' });
  assert.deepEqual(reviewImport(records).invalid.map(item => item.row), [6]);
});

// Skipping a blank name must not make a malformed named row acceptable, and
// the row it complains about is the one a spreadsheet shows, not the one left
// after the blanks were dropped.
test('a blank name is skipped while a malformed named row still names its own line', async () => {
  const { store } = harness();
  await store.init();
  await assert.rejects(importRows(store, readBookFile([
    'address,name,chainId', `${address},,1`, 'not-an-address,Oops,1'].join('\n')).records),
    /Row 3: that is not a full Ethereum address/);
  assert.equal(store.state().records.length, 0, 'one file is one decision');
});

test('a file that is neither is refused, and a bad row says which row', async () => {
  assert.throws(() => readBookFile('name,address\nTreasury,0x1'), /not a 0xtagger export or a Safe address book/);
  const { store } = harness();
  await store.init();
  await assert.rejects(importRows(store, readBookFile(['address,name,chainId', `${address},Treasury,1`, 'not-an-address,Oops,1'].join('\n')).records),
    /Row 3: that is not a full Ethereum address/);
  assert.equal(store.state().records.length, 0, 'one file is one decision');
});

// Where a record came from is history, not permission. It is settled when the
// record is created, it survives every later edit, and it ranks no name above
// another: the first tag still decides what a website shows.
test('a source is set once and survives editing, on this device and on a server', async () => {
  for (const storage of [undefined, onServer]) {
    const { store } = harness();
    await store.init();
    if (storage) await store.add({ name: 'Shared', storage });
    await write(store, ['Treasury'], { source: 'safe:address-book' });
    assert.equal(store.state().records[0].source, 'safe:address-book');
    const { version } = store.state().records[0];
    await write(store, ['Our treasury', 'Treasury'], { version, source: 'etherscan:page' });
    const [held] = store.state().records;
    assert.equal(held.source, 'safe:address-book', 'a later write never rewrites the origin');
    assert.deepEqual(held.tags, ['Our treasury', 'Treasury']);
  }
});

test('a record composed by hand carries no source, and an unknown source is refused', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Treasury']);
  assert.equal('source' in store.state().records[0], false);
  await assert.rejects(write(store, ['Treasury'], { at: other, source: 'evil.example' }),
    /not a source a record can carry/);
});

test('editing a hand-created record never assigns it a new source', async () => {
  for (const remote of [false, true]) {
    const { store } = harness();
    await store.init();
    if (remote) await store.add({ storage: onServer });
    await write(store, ['My name']);
    const [{ version }] = store.state().records;
    await write(store, ['Corrected'], { version, source: 'safe:page' });
    assert.equal(store.state().records[0].source, undefined);
  }
});

test('a source survives an export and the import that reads it back', async () => {
  for (const [source, name] of [['safe:page', 'Safe'], ['styfi:page', 'stYFI'], ['yrisk:page', 'yRisk']]) {
    const { store } = harness();
    await store.init();
    await write(store, ['Treasury'], { source });
    const exported = writeBookFile(store.state().records);
    const second = harness();
    await second.store.init();
    await importRows(second.store, readBookFile(exported).records);
    assert.equal(second.store.state().records[0].source, source);
    assert.equal(sourceName(second.store.state().records[0].source), name);
  }
});

test('Arkham provenance survives a book import and is named in the UI', async () => {
  const { store } = harness();
  await store.init();
  await importRows(store, readBookFile(JSON.stringify({ records: [
    { address, scope: 'eip155:1', tags: ['Gate Hot Wallet'], source: 'arkham:api' },
  ] })).records);
  assert.equal(store.state().records[0].source, 'arkham:api');
  assert.equal(sourceName(store.state().records[0].source), 'Arkham');
});

test('agent provenance survives a book import and is named in the UI', async () => {
  const { store } = harness();
  await store.init();
  await importRows(store, readBookFile(JSON.stringify({ records: [
    { address, scope: 'eip155:1', tags: ['Balancer Vault'], source: 'agent' },
  ] })).records);
  assert.equal(store.state().records[0].source, 'agent');
  assert.equal(sourceName(store.state().records[0].source), 'Agent');
});

// An import that adds nothing is not a change, so nothing downstream should be
// told the book moved — and on a server it should not cost a request either.
test('an import carrying nothing writes nothing, asks nothing and moves no revision', async () => {
  const { store, calls } = harness();
  await store.init();
  await store.add({ name: 'Shared', storage: onServer });
  await write(store, ['Treasury']);
  const before = store.state().stateRevision;
  const quiet = calls.length;
  assert.deepEqual(await importRows(store, []), { added: 0 });
  assert.equal(store.state().stateRevision, before, 'nothing changed, so nothing moved');
  assert.equal(calls.length, quiet, 'and nothing was sent');
});

// What an import would do, worked out before anything is written. The unit is
// the address, the same as it is everywhere else: a name you already have is
// kept, and which network either side names it on does not come into it.
test('a review says what would be added, what is already yours, and what it could not read', async () => {
  const held = [{ address, scope: 'eip155:1', tags: ['Treasury'], version: 'one' }];
  const outcome = reviewImport([
    { row: 2, address, tags: ['Already named here'], scope: 'eip155:1' },
    { row: 3, address: other, tags: ['Payroll'], scope: 'eip155:8453' },
    { row: 4, address: 'not-an-address', tags: ['Oops'] },
    { row: 5, address: third, tags: [''] },
  ], held);
  assert.deepEqual(outcome.add, [{ address: other, scope: 'eip155:8453', tags: ['Payroll'], row: 3 }]);
  assert.equal(outcome.kept, 1, 'a name on the same network is left exactly as it is');
  assert.deepEqual(outcome.invalid.map(item => item.row), [4, 5]);
  assert.match(outcome.invalid[0].reason, /full Ethereum address/);
});

// A name covers an incoming one on its own network, or on every network. A
// name on some other chain covers nothing: an address named on Ethereum is
// still nameless on Base, and an import that skipped it would leave it so.
test('a name on one chain does not stand in for a name on another', async () => {
  const held = [
    { address, scope: 'eip155:1', tags: ['Ethereum treasury'], version: 'one' },
    { address: other, scope: 'global', tags: ['Everywhere'], version: 'two' },
  ];
  const outcome = reviewImport([
    { row: 2, address, tags: ['Base treasury'], scope: 'eip155:8453' },
    { row: 3, address, tags: ['On every network'], scope: 'global' },
    { row: 4, address: other, tags: ['Base payroll'], scope: 'eip155:8453' },
  ], held);
  assert.deepEqual(outcome.add.map(item => [item.scope, item.tags[0]]),
    [['eip155:8453', 'Base treasury'], ['global', 'On every network']]);
  assert.equal(outcome.kept, 1, 'a name on every network already covers that one');
});

test('leaving out one JSON entry cannot also exclude a different wallet with the same row field', () => {
  const { records } = readBookFile(JSON.stringify({ records: [
    { row: 7, scope: 'global', address, tags: ['Treasury'] },
    { row: 7, scope: 'global', address: other, tags: ['Payroll'] },
  ] }));
  assert.deepEqual(reviewImport(records).add.map(item => item.row), [1, 2]);
  assert.throws(() => readBookFile('{"records": {}}'), /not an address book/);
});

test('a malformed import cannot silently become global or hide a valid scoped name', () => {
  const record = { address, scope: 'eip155:1', tags: ['Treasury'] };
  assert.throws(() => readBookFile(JSON.stringify([record])), /not a 0xtagger export/);
  const { add, invalid } = reviewImport([
    { address, tags: ['Missing scope'] }, { ...record, source: '?' }, record,
  ]);
  assert.deepEqual(invalid.map(item => item.row), [1, 2]);
  assert.deepEqual(add, [{ ...record, row: 3 }]);
});

test('a review keeps the rest when one row cannot be read, and counts a repeat once', async () => {
  const outcome = reviewImport([
    { row: 2, address, scope: 'global', tags: ['Treasury'] },
    { row: 3, address, scope: 'global', tags: ['Treasury again'] },
    { row: 4, address: other, scope: 'global', tags: ['Payroll'] },
  ], []);
  assert.deepEqual(outcome.add.map(item => item.tags[0]), ['Treasury', 'Payroll']);
  assert.deepEqual(outcome.invalid.map(item => item.row), [3]);
  assert.match(outcome.invalid[0].reason, /already in the file/);
});

// Both of Safe's files are Safe's own address book, so reading one says so.
// Nothing downstream has to be told what it was reading.
test('a Safe file says where its names came from, without being told', async () => {
  for (const text of [[`${address},dudesahn`, `${other},wavey`].join('\n'),
    ['address,name,chainId', `${address},dudesahn,1`, `${other},wavey,`].join('\n')]) {
    const { records } = readBookFile(text);
    assert.deepEqual(records.map(item => item.source), ['safe:address-book', 'safe:address-book']);
    const outcome = reviewImport(records, []);
    assert.ok(outcome.add.every(item => item.source === 'safe:address-book'));
  }
  // A signer export names no network, because a signer is a person.
  const { records } = readBookFile(`${address},dudesahn`);
  assert.equal(records[0].scope, 'global');
});

test('a source read from a file survives all the way into the book', async () => {
  const { store } = harness();
  await store.init();
  const { records } = readBookFile(`${address},dudesahn`);
  await importRows(store, records);
  assert.equal(store.state().records[0].source, 'safe:address-book');
});

// A review is a decision about one book. Switching books between reading the
// screen and confirming it must not quietly redirect the write.
test('an import lands in the book it was reviewed against, or it does not land', async () => {
  const { store } = harness();
  await store.init();
  const first = store.state().activeBook;
  await store.add({ name: 'Second', storage: { kind: 'device' } });
  assert.notEqual(store.state().activeBook, first);
  const rows = [{ address, scope: 'global', tags: ['Treasury'] }];
  await assert.rejects(store.merge(rows), /switched address books/);
  await assert.rejects(store.merge(rows, first), /switched address books/);
  assert.equal(store.state().records.length, 0);
  // Reviewed against the book that is actually open, it lands.
  assert.deepEqual(await store.merge(rows, store.state().activeBook), { added: 1 });
});

// A link is pasted a second time when the key behind it has changed. Reopening
// the old one walks straight back into the refusal that prompted it.
test('pasting a link again for a server already here replaces its key', async () => {
  const { store, calls, remote, make } = harness();
  await store.init();
  const { book } = await store.add({ storage: onServer });
  await write(store, ['Old']);
  remote().splice(0, 1, { address: other, scope: 'global', tags: ['New'], version: 'two' });
  calls.length = 0;
  const replacement = 'rotated-secret'.padEnd(43, 'A');
  await store.add({ storage: { ...onServer, token: replacement } });
  await store.sync();
  assert.equal(store.state().books.length, 2, 'and does not make a second book for it');
  assert.equal(calls.length, 1, 'verification already returned the snapshot and role');
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + replacement);
  assert.equal(store.state().activeBook, book);
  assert.equal(store.state().readOnly, false);
  assert.deepEqual(store.state().records, remote());
  const restarted = make();
  await restarted.init();
  assert.deepEqual(restarted.state().records, remote());
});

// Two views asking at once both looked, both found nothing, and both made a
// book for the same server. The looking belongs in the queue with the making.
test('two connections to one server at the same moment make one book', async () => {
  const { store } = harness();
  await store.init();
  const [first, second] = await Promise.all([
    store.add({ storage: onServer }),
    store.add({ storage: onServer }),
  ]);
  assert.equal(store.state().books.length, 2, 'the one it started with, and one more');
  assert.equal(first.book, second.book);
  assert.ok(first.opened || second.opened, 'one of them opened what the other made');
});

// A replacement key replaces nothing until it opens the book: writing one down
// first would break a connection that was working.
test('a replacement key that does not open the book is refused, and the old one stands', async () => {
  const { store, intercept, calls } = harness();
  await store.init();
  await store.add({ storage: onServer });
  intercept(async () => response({ detail: 'rejected' }, 401));
  await assert.rejects(store.add({ storage: { kind: 'server', url: host, token: 'typo'.padEnd(43, 'A') } }), /rejected|refused|Access/i);
  intercept(null);
  await store.refresh();
  assert.equal(calls.filter(call => call.headers?.Authorization).at(-1).headers.Authorization, `Bearer ${token}`);
});

// The book left behind, so that a book opening empty can offer to carry its
// names over. Read at the moment of copying rather than from whatever a view
// was holding, so nothing deleted in between comes back with them.
test('a book opening empty is told which book it came from, and copies it as it is now', async () => {
  const { store } = harness();
  await store.init();
  const first = store.state().activeBook;
  await write(store, ['Treasury']);
  await write(store, ['Payroll'], { at: other });
  assert.equal(store.state().cameFrom, null, 'nothing was left behind yet');

  await store.add({ storage: { kind: 'device' } });
  const empty = store.state().activeBook;
  assert.deepEqual(store.state().cameFrom, { id: first, name: 'My tags', count: 2 });

  // One of them goes while the offer is on screen. What arrives is what the
  // book holds now, not what it held when the offer was made.
  await store.use(first);
  const held = store.state().records.find(item => item.address === other);
  await write(store, [], { at: other, version: held.version });
  await store.use(empty);
  await store.copyBook(first, empty);
  assert.deepEqual(store.state().records.map(item => item.tags[0]), ['Treasury']);
});

test('a book never offers to copy from itself, nor from one that is gone', async () => {
  const { store } = harness();
  await store.init();
  const first = store.state().activeBook;
  await write(store, ['Treasury']);
  await store.add({ storage: { kind: 'device' } });
  const second = store.state().activeBook;
  await store.use(first);
  assert.equal(store.state().cameFrom?.id, second, 'the one just left, not this one');
  assert.notEqual(store.state().cameFrom?.id, first);

  await store.use(second);
  await store.remove(first);
  assert.equal(store.state().cameFrom, null, 'a book that is gone is not a source');
  await assert.rejects(store.copyBook(first, store.state().activeBook), /nothing to copy/);
});

test('descriptions are sparse, bounded Unicode text and never silently truncated', () => {
  assert.equal(normalizeDescription('  Context\r\n\tEvidence  '), 'Context\n\tEvidence');
  assert.equal(normalizeDescription('😀'.repeat(1024)).length, 2048);
  for (const value of ['x'.repeat(1025), '😀'.repeat(1025), 'bad\x00text', 'bad\ud800text', null, 2]) {
    assert.throws(() => normalizeDescription(value));
  }
  const plain = { address, scope: 'global', tags: ['Token'], version: 'one' };
  assert.deepEqual(validateRecord(plain), plain);
  assert.deepEqual(validateRecord({ ...plain, description: '  ' }), plain);
});

for (const kind of ['device', 'server']) {
  test(`${kind} descriptions survive edits, restart, sync and explicit clearing`, async () => {
    const fixture = harness();
    const { store } = fixture;
    await store.init();
    if (kind === 'server') await store.add({ storage: onServer });
    const save = (extra = {}) => write(store, ['Research wallet'], {
      version: store.state().records[0]?.version || null, ...extra });
    await save({ description: '  Funding link\nAttribution tentative.  ', source: 'agent' });
    let held = store.state().records[0];
    assert.equal(held.description, 'Funding link\nAttribution tentative.');
    await save({ tags: ['Renamed', 'Alias'] });
    assert.equal(store.state().records[0].description, held.description);
    const restarted = fixture.make();
    await restarted.init();
    await restarted.refresh();
    assert.equal(restarted.state().records[0].description, held.description);
    assert.equal(restarted.state().records[0].source, 'agent');
    if (kind === 'server') {
      fixture.remote()[0] = { ...fixture.remote()[0], description: 'Updated remotely', version: 'remote-edit' };
      // Force a changed snapshot rather than a conditional unchanged reply.
      fixture.intercept((url, options) => !options.method ? response({ records: fixture.remote() }) : null);
      await store.refresh();
      assert.equal(store.state().records[0].description, 'Updated remotely');
    }
    await save({ description: '' });
    assert.equal('description' in store.state().records[0], false);
    await save({ description: 'Will be removed' });
    await save({ tags: [] });
    assert.deepEqual(store.state().records, []);
  });
}

test('descriptions round-trip through exports, imports and book copies; existing records stay intact', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Wallet'], { description: 'Useful context', source: 'agent' });
  const first = store.state().activeBook;
  const exported = readBookFile(writeBookFile(store.state().records)).records;
  const second = harness().store;
  await second.init();
  await importRows(second, exported);
  assert.equal(second.state().records[0].description, 'Useful context');
  const review = reviewImport([{ ...exported[0], description: 'Do not replace' }], second.state().records);
  assert.equal(review.kept, 1);
  assert.deepEqual(review.add, []);
  await store.add({ storage: { kind: 'device' } });
  await store.copyBook(first, store.state().activeBook);
  assert.equal(store.state().records[0].description, 'Useful context');
  await store.add({ storage: onServer });
  await store.copyBook(first, store.state().activeBook);
  assert.equal(store.state().records[0].description, 'Useful context');
});

test('matching tags cannot hide a conflicting description change', async () => {
  const { store } = harness();
  await store.init();
  await write(store, ['Wallet'], { description: 'First' });
  const version = store.state().records[0].version;
  await write(store, ['Wallet'], { version, description: 'Saved elsewhere' });
  await assert.rejects(write(store, ['Wallet'], { version, description: 'My stale draft' }), { status: 409 });
  assert.equal(store.state().records[0].description, 'Saved elsewhere');
});

test('an interrupted description write is confirmed by its description, not matching tags', async () => {
  const fixture = harness();
  const { store } = fixture;
  await store.init();
  await store.add({ storage: onServer });
  await write(store, ['Wallet'], { description: 'Original' });
  const version = store.state().records[0].version;
  fixture.intercept((url, options) => {
    if (options.method === 'PUT') throw new Error('Never reached server');
  });
  await assert.rejects(write(store, ['Wallet'], { version, description: 'Intended' }));
  fixture.intercept(null);
  fixture.remote()[0] = { ...fixture.remote()[0], description: 'Another edit', version: 'other' };
  await assert.rejects(write(store, ['Wallet'], { version, description: 'Intended' }), { status: 409 });
  assert.equal(store.state().records[0].description, 'Another edit');
});

test('a server book requires a confirmed writer and broadcasts role changes on unchanged snapshots', async () => {
  const notices = [];
  const h = harness({ notify: state => notices.push(state.readOnly) });
  await h.store.init();
  await h.store.add({ storage: onServer });
  const restarted = h.make();
  await restarted.init();
  assert.equal(restarted.state().readOnly, true);
  notices.length = 0;
  for (const role of ['writer', 'reader', 'unexpected', null, 'writer']) {
    h.intercept(() => response(null, 304, '"0"', role));
    await restarted.refresh();
    assert.equal(restarted.state().readOnly, role !== 'writer');
  }
  assert.deepEqual(notices, [false, true, false]);
});
