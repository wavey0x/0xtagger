import { recordConflict, validateRecord, validateSnapshot } from './shared.js';

// Where books are kept. Every record of every book lives in one store, keyed by
// the book it belongs to, so a book is a range: it loads, copies and deletes as
// one, while a save touches only the edited networks of one wallet.
//
// Only the worker opens this. Views ask the worker for what they need, which is
// what keeps a single copy authoritative — and means no other context can be
// holding the database open when its shape changes.
//
// Every write carries the book's revision with it, in the same transaction, so
// the count that orders snapshots cannot disagree with the records it counts.
const NAME = '0xtagger';
const RECORDS = 'records';
const META = 'meta';
const REVISION = 'revision';
const syncKey = id => `sync:${id}`;

const wrap = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const settled = transaction => new Promise((resolve, reject) => {
  transaction.oncomplete = resolve;
  transaction.onerror = () => reject(transaction.error);
  transaction.onabort = () => reject(transaction.error || new Error('That write did not finish.'));
});

export function createRecords({ indexedDB: factory = globalThis.indexedDB, keyRange = globalThis.IDBKeyRange } = {}) {
  const book = id => keyRange.bound([id], [id, []]);

  // Share a single open request. A failed open or an unexpected browser
  // close lets the next operation open a fresh connection.
  let opening = null;
  const forget = () => { opening = null; };
  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = factory.open(NAME, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(RECORDS, { keyPath: ['book', 'scope', 'address'] });
          request.result.createObjectStore(META, { keyPath: 'key' });
        };
        request.onsuccess = () => {
          request.result.onclose = forget;
          resolve(request.result);
        };
        request.onerror = () => reject(request.error);
      });
      opening.catch(forget);
    }
    return opening;
  }

  async function begin(mode = 'readwrite') {
    const database = await open();
    return database.transaction([RECORDS, META], mode);
  }
  async function standing(meta) {
    const held = await wrap(meta.get(REVISION));
    return Number.isSafeInteger(held?.value) ? held.value : 0;
  }
  async function bumped(meta) {
    const revision = await standing(meta) + 1;
    meta.put({ key: REVISION, value: revision });
    return revision;
  }
  // A record with no tags is a record removed, the same as everywhere else.
  function store(records, id, { address, scope, tags, version, source, description }) {
    if (!tags.length) { records.delete([id, scope, address]); return null; }
    const saved = { address, scope, tags, version: version ?? crypto.randomUUID(), ...(source ? { source } : {}), ...(description ? { description } : {}) };
    records.put({ book: id, ...saved });
    return saved;
  }

  async function commit(transaction, id, wanted, { replace = false, sync } = {}) {
    const records = transaction.objectStore(RECORDS);
    const meta = transaction.objectStore(META);
    let saved;
    try {
      if (replace) records.delete(book(id));
      saved = wanted.map(record => store(records, id, record));
      // Only this book's complete snapshot can carry its ETag. A failed
      // transaction must leave the old rows and their ETag together.
      if (sync) meta.put({ key: syncKey(id), value: sync });
      else if (replace) meta.delete(syncKey(id));
    } catch (error) {
      // Synchronous errors (e.g. structured cloning) don't abort queued puts.
      transaction.abort();
      throw error;
    }
    const revision = replace || wanted.length ? await bumped(meta) : await standing(meta);
    await settled(transaction);
    return { records: saved, revision, sync };
  }

  return {
    async load(id) {
      const transaction = await begin('readonly');
      const meta = transaction.objectStore(META);
      const [held, revision, sync] = await Promise.all([
        wrap(transaction.objectStore(RECORDS).getAll(book(id))), standing(meta), wrap(meta.get(syncKey(id))),
      ]);
      return { records: validateSnapshot({ records: held }), revision, sync: sync?.value };
    },
    // Check every network in the same transaction before moving any names.
    async save(id, changes) {
      const transaction = await begin();
      const records = transaction.objectStore(RECORDS);
      const held = await Promise.all(changes.map(({ scope, address }) => wrap(records.get([id, scope, address]))));
      const wanted = changes.map(({ address, scope, tags, version, source, description }, index) => {
        const existing = held[index] ? validateRecord(held[index]) : null;
        if ((existing?.version ?? null) !== version) throw recordConflict(scope, existing);
        return { address, scope, tags, source: existing ? existing.source : source,
          description: description ?? existing?.description };
      });
      return commit(transaction, id, wanted);
    },
    // Copies and imports bring their own sources. Server snapshots also
    // carry their versions, so the next edit can use them for conflict checks.
    async write(id, wanted, options) {
      return commit(await begin(), id, wanted, options);
    },
    // Delete the rows and ETag of every book not listed, by clearing the gaps
    // between known books. In key order, any array sorts after any string.
    async prune(ids) {
      const transaction = await begin();
      const records = transaction.objectStore(RECORDS);
      const meta = transaction.objectStore(META);
      let from = [];
      for (const id of [...ids].sort()) {
        records.delete(keyRange.bound(from, [id], true, true));
        from = [id, []];
      }
      records.delete(keyRange.bound(from, [[]], true, true));
      const kept = new Set([REVISION, ...ids.map(syncKey)]);
      for (const key of await wrap(meta.getAllKeys())) if (!kept.has(key)) meta.delete(key);
      await settled(transaction);
    },
  };
}
