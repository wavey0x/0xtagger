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

  // One connection, kept for as long as this worker lives. A failed open is
  // not remembered, so a later attempt is a fresh one rather than the same
  // refusal handed back forever.
  let opening = null;
  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = factory.open(NAME, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(RECORDS, { keyPath: ['book', 'scope', 'address'] });
          request.result.createObjectStore(META, { keyPath: 'key' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      opening.catch(() => { opening = null; });
    }
    return opening;
  }

  async function begin(mode = 'readwrite') {
    const database = await open();
    const transaction = database.transaction([RECORDS, META], mode);
    return [transaction.objectStore(RECORDS), transaction.objectStore(META), transaction];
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

  return {
    async load(id) {
      const [records, meta] = await begin('readonly');
      const [held, revision] = await Promise.all([wrap(records.getAll(book(id))), standing(meta)]);
      return { records: validateSnapshot({ records: held }), revision };
    },
    // Check every network in the same transaction before moving any names.
    async save(id, changes) {
      const [records, meta, transaction] = await begin();
      const held = await Promise.all(changes.map(({ scope, address }) => wrap(records.get([id, scope, address]))));
      const wanted = changes.map(({ address, scope, tags, version, source, description }, index) => {
        const existing = held[index] ? validateRecord(held[index]) : null;
        if ((existing?.version ?? null) !== version) throw recordConflict(scope, existing);
        return { address, scope, tags, source: existing ? existing.source : source,
          description: description ?? existing?.description };
      });
      const saved = wanted.map(record => store(records, id, record));
      const revision = await bumped(meta);
      await settled(transaction);
      return { records: saved, revision };
    },
    // Many at once: a file carried in, a book copied, or the handful of records
    // a sync found changed. One transaction, so a book is never half written.
    // A record that arrives with a version keeps it — that is a server's answer
    // being mirrored; one without gets ours. Either way it brings its own
    // source, because a batch is records arriving rather than records changing.
    async write(id, wanted, { replace = false } = {}) {
      const [records, meta, transaction] = await begin();
      let saved;
      try {
        // A failed rebuild must leave the old cache intact for the next retry.
        if (replace) records.delete(book(id));
        saved = wanted.map(record => store(records, id, record));
      } catch (error) {
        // Synchronous errors (e.g. structured cloning) don't abort queued puts.
        transaction.abort();
        throw error;
      }
      const revision = replace || wanted.length ? await bumped(meta) : await standing(meta);
      await settled(transaction);
      return { records: saved, revision };
    },
  };
}
