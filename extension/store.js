import { alreadyNamed, difference, findRecord, indexBook, isLoopback, matchesDraft, normalizeAPI, normalizeDescription, normalizeTags, normalizeScope, normalizeSource, parseAddress, validKey, validateImport } from './shared.js';
import { createServerBook } from './stores/server.js';

const MAX_NAME = 40;
const syncKey = id => `sync:${id}`;
// How recently a book kept elsewhere has to have been asked about before asking
// again is worth the round trip. Opening five tabs is not five syncs.
const PULL_FLOOR = 60000;
const erase = (address, scope) => ({ address, scope, tags: [] });

function checkStorage(where) {
  if (where?.kind === 'device') return;
  if (where?.kind !== 'server') throw new Error('Choose where to keep this book.');
  if (!validKey(where.token) || !where.url || normalizeAPI(where.url) !== where.url) {
    throw new Error('Use a complete private link for this book.');
  }
}

// Only the extension supplies local storage. Hosted books stay in this tab.
export function createStore({ storage, local, hostedBook, fetch: fetcher, notify = () => {}, now = Date.now,
  uuid = () => crypto.randomUUID() }) {
  let books = [];
  let active = null;
  let remote = null;
  let records = [];
  let syncedAt = null;
  let error = null;
  let revision = 0;
  // A write was sent to a server and its answer may never have been heard.
  // Saved with the book's sync state, so it outlives the worker that sent it.
  let needsRefresh = false;
  let came = null;
  // A book that could not be read is never saved over: the save would write
  // over tags this worker never managed to see.
  let unreadable = false;
  // What the server last said this book was, and when we last asked.
  let mark = null;
  let pulledAt = 0;
  let queue = Promise.resolve();
  let pull = null;

  const entry = id => books.find(item => item.id === id);
  const taken = (name, exceptId) => books.some(item =>
    item.id !== exceptId && item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  // A name people chose is never altered behind their back; one we chose for
  // them is, because being stopped over a name you never typed is senseless.
  function freeName(candidates) {
    for (const candidate of candidates) if (candidate && !taken(candidate)) return candidate;
    const base = candidates[candidates.length - 1] || 'Address book';
    for (let suffix = 2; ; suffix += 1) if (!taken(`${base} ${suffix}`)) return `${base} ${suffix}`;
  }
  const server = item => item.storage.kind === 'server'
    ? createServerBook({ url: item.storage.url, token: item.storage.token, fetch: fetcher })
    : null;

  function cleanName(value, fallback) {
    const name = String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
    return name || fallback;
  }
  // Tokens stay in this worker. Nothing here ever reaches a content script.
  function state() {
    const current = entry(active);
    return {
      books: books.map(item => ({ id: item.id, name: item.name, kind: item.storage.kind,
        where: item.storage.kind === 'server' ? new URL(item.storage.url).hostname : 'On this device' })),
      readOnly: remote?.readOnly === true,
      activeBook: active, bookName: current?.name || '', bookKind: current?.storage.kind || 'device',
      // Only while it is still a book, and never the one being looked at.
      cameFrom: came && came.id !== active && entry(came.id)
        ? { id: came.id, name: entry(came.id).name, count: came.count } : null,
      records, stateRevision: revision, syncedAt, error,
    };
  }
  // The revision orders snapshots for every view that holds one, and it comes
  // from the write that produced it: a view is never told about a change the
  // records do not already have. A change to one record is announced as that
  // record; everything else is the whole book, because that is what changed.
  function changed(change = null) { notify(state(), change); }
  function serial(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }
  const replace = (held, address, scope, record) =>
    [...held.filter(item => item.address !== address || item.scope !== scope), ...(record ? [record] : [])];
  // Hosted views keep their snapshot in this tab. The extension also mirrors it to disk.
  async function cacheChanges(changes, options) {
    if (local) ({ revision } = await local.write(active, changes, options));
    else revision += 1;
  }
  async function saveSync() {
    if (remote && storage) await storage.set({ [syncKey(active)]: { mark, syncedAt, pending: needsRefresh } });
  }

  // A partial update cannot certify the rest of the snapshot. Invalidate its
  // ETag before sending the write, including across worker restarts.
  async function beginWrite() {
    mark = null;
    needsRefresh = true;
    await saveSync();
  }

  // Refresh and recovery after an interrupted write use the same snapshot.
  async function readBook() {
    const rebuild = remote && unreadable;
    const answer = remote ? await remote.load(rebuild || needsRefresh ? null : mark) : await local.load(active);
    const changes = answer.records ? difference(records, answer.records) : [];
    if (rebuild || changes.length) {
      if (remote) await cacheChanges(changes, { replace: rebuild });
      else revision = answer.revision;
      records = answer.records;
    }
    const updated = changes.length > 0 || error !== null || unreadable;
    if (remote) {
      mark = answer.mark;
      syncedAt = pulledAt = now();
      needsRefresh = false;
      await saveSync();
    }
    error = null;
    unreadable = false;
    return updated;
  }

  // A State request can arrive during any await. Keep the current book
  // intact until both the next snapshot and its saved selection are ready.
  async function open(item, nextBooks = books, { connect = false } = {}) {
    if (!item) throw new Error('That address book is gone.');
    const { id } = item;
    const candidate = server(item);
    const key = syncKey(id);
    let held, sync;
    if (connect) {
      // Verify a new or replacement key before saving it. This response
      // already contains the current records and permissions.
      const answer = await candidate.load();
      held = await local.write(id, answer.records, { replace: Boolean(entry(id)) });
      sync = { mark: answer.mark, syncedAt: now(), pending: false };
    } else {
      const [cache, settings] = await Promise.all([
        local.load(id).catch(failure => ({ records: [], revision, error: failure?.message || 'Could not read the book.' })),
        candidate && storage.get(key),
      ]);
      held = cache;
      sync = settings?.[key];
    }
    if (nextBooks !== books || id !== active) {
      const settings = { books: nextBooks, activeBook: id };
      if (connect) settings[key] = sync;
      await storage.set(settings);
    }

    if (id !== active) came = active ? { id: active, count: records.length } : null;
    books = nextBooks;
    active = id;
    remote = candidate;
    records = held.records;
    revision = held.revision;
    error = held.error ?? null;
    unreadable = error !== null;
    mark = typeof sync?.mark === 'string' ? sync.mark : null;
    syncedAt = sync?.syncedAt || null;
    needsRefresh = Boolean(sync?.pending);
    pulledAt = connect ? syncedAt : 0;
  }

  async function init() {
    if (hostedBook) {
      active = hostedBook.url;
      books = [{ id: active, name: 'Address book', storage: { kind: 'server', ...hostedBook } }];
      remote = createServerBook({ ...hostedBook, fetch: fetcher });
      return;
    }
    const saved = await storage.get(['books', 'activeBook']);
    if (saved.books === undefined && saved.activeBook === undefined) {
      active = uuid();
      books = [{ id: active, name: 'My tags', storage: { kind: 'device' } }];
      await storage.set({ books, activeBook: active });
    } else {
      books = saved.books;
      if (!Array.isArray(books) || books.some(item => !item?.id || !item.name) ||
          new Set(books.map(item => item.id)).size !== books.length || !entry(saved.activeBook)) {
        throw new Error('The saved list of address books is invalid.');
      }
      for (const item of books) checkStorage(item.storage);
      active = saved.activeBook;
    }
    await open(entry(active));
  }

  function refresh() {
    const started = active;
    if (pull && pull.book === started) return pull.promise;
    const promise = serial(async () => {
      if (active !== started) return { syncedAt };
      const held = records;
      const wasReadOnly = remote?.readOnly;
      try {
        const updated = await readBook();
        if (!updated && remote?.readOnly === wasReadOnly) return { syncedAt };
      } catch (failure) {
        // The hosted UI must distinguish a refused sign-in from an outage.
        if (hostedBook && failure.status === 401) throw failure;
        // A repeated failure is quiet unless records changed before a later
        // step failed, such as recording the sync metadata.
        if (error === failure.message && records === held && remote?.readOnly === wasReadOnly) return { syncedAt };
        error = failure.message;
      }
      changed();
      return { syncedAt };
    });
    pull = { book: started, promise };
    promise.finally(() => { if (pull?.promise === promise) pull = null; }).catch(() => {});
    return promise;
  }

  // The pull nobody asked for. A book kept here has nobody else to hear from,
  // so there is nothing to ask; a book we failed to read is always worth
  // another try. Its own alarm paces it.
  function heartbeat() {
    if (unreadable || remote) return refresh();
    return Promise.resolve({ syncedAt });
  }

  // Asked for wherever someone is about to look at a book: a popup opening, a
  // page coming back to the front, an editor opening. Five tabs waking at once
  // is one pull, not five.
  function sync() {
    if (pulledAt && now() - pulledAt < PULL_FLOOR && !unreadable) return Promise.resolve({ syncedAt });
    return heartbeat();
  }

  function use(id) {
    return serial(async () => {
      await open(entry(id));
      changed();
      return {};
    });
  }

  function newBook(name, where) {
    if (books.length >= 20) throw new Error('That is as many address books as 0xtagger keeps.');
    const chosen = cleanName(name, '');
    if (chosen && taken(chosen)) throw new Error(`You already have an address book called ${chosen}.`);
    const host = where.kind === 'server' ? new URL(where.url) : null;
    const names = !host ? ['Address book']
      : isLoopback(host.hostname) ? ['Local server', host.host] : [host.hostname, host.host];
    return { id: uuid(), name: chosen || freeName(names), storage: where };
  }

  async function add({ name, storage: where }) {
    checkStorage(where);
    return serial(async () => {
      // Check and open in one queued operation so another view can neither
      // duplicate this server nor have its later selection undone.
      const existing = where.kind === 'server' && books.find(item =>
        item.storage.kind === 'server' && item.storage.url === where.url);
      if (existing && existing.storage.token === where.token) {
        await open(existing);
      } else {
        const item = existing ? { ...existing, storage: where } : newBook(name, where);
        const next = existing ? books.map(book => book === existing ? item : book) : [...books, item];
        await open(item, next, { connect: where.kind === 'server' });
      }
      changed();
      return existing ? { book: active, opened: true } : { book: active };
    });
  }

  function rename(id, name) {
    return serial(async () => {
      const item = entry(id);
      if (!item) throw new Error('That address book is gone.');
      const chosen = cleanName(name, item.name);
      if (taken(chosen, id)) throw new Error(`You already have an address book called ${chosen}.`);
      if (chosen === item.name) return {};
      const next = books.map(book => book === item ? { ...book, name: chosen } : book);
      await storage.set({ books: next });
      books = next;
      changed();
      return {};
    });
  }

  // Forgetting a server book leaves the server holding it. Removing a book kept
  // on this device is the only way addresses are deleted here, so callers say so.
  function remove(id) {
    return serial(async () => {
      const item = entry(id);
      if (!item) throw new Error('That address book is gone.');
      if (books.length === 1) throw new Error('0xtagger keeps at least one address book.');
      // Never erase device records if the book list cannot be saved.
      const previous = books, selected = entry(active);
      const next = books.filter(other => other.id !== id);
      if (active === id) await open(next[0], next);
      else {
        await storage.set({ books: next });
        books = next;
      }
      try {
        ({ revision } = await local.write(id, [], { replace: true }));
      } catch (failure) {
        // IndexedDB rolled back the deletion. Restore access to those rows.
        await open(selected, previous);
        throw failure;
      } finally {
        changed();
      }
      if (item.storage.kind === 'server') await storage.remove([syncKey(id)]);
      return {};
    });
  }

  // Bind the review to its book. Recheck for new names just before writing.
  async function merge(incoming, book) {
    const wanted = validateImport(incoming);
    if (!wanted.length) return { added: 0 };
    return serial(async () => {
      if (book !== active) throw new Error('You switched address books. Review these names again.');
      if (unreadable) throw new Error('This address book could not be read, so nothing was added to it.');
      if (remote && needsRefresh) {
        await readBook();
        changed();
      }
      requireWriter();
      const index = indexBook(records);
      if (wanted.some(draft => alreadyNamed(index, draft))) {
        const stale = new Error('Some names changed. Review and import again.');
        stale.status = 409;
        throw stale;
      }
      let saved;
      if (remote) {
        await beginWrite();
        try {
          saved = await remote.put(wanted.map(draft => ({ ...draft, version: null, only_if_unnamed: true })));
        } catch (failure) {
          if (failure.status === 401 || failure.status === 403) {
            needsRefresh = false;
            await saveSync();
            changed();
          }
          throw failure;
        }
        await cacheChanges(saved);
        needsRefresh = false;
        await saveSync();
      } else {
        ({ records: saved, revision } = await local.write(active, wanted));
      }
      records = records.concat(saved);
      changed();
      return { added: wanted.length };
    });
  }

  function requireWriter() {
    if (remote?.readOnly) throw new Error('A confirmed writer key is required to change this book.');
  }

  async function save(draft) {
    if (draft.book !== active) throw new Error('You switched address books. Close this editor and try again.');
    const address = parseAddress(draft.address);
    if (!address) throw new Error('Use a full Ethereum address.');
    const scope = normalizeScope(draft.scope);
    const tags = normalizeTags(draft.tags);
    const description = draft.description === undefined ? undefined : normalizeDescription(draft.description);
    const content = { tags, description };
    const version = draft.version;
    if (!(version === null || typeof version === 'string')) throw new Error('Refresh this record before saving.');
    // Only ever an origin for a record being created; the book keeps the one a
    // record already has, so an editor cannot rewrite where something came from.
    const source = normalizeSource(draft.source);
    const started = active;
    return serial(async () => {
      if (active !== started) throw new Error('You switched address books before this was saved. Try again.');
      if (unreadable) throw new Error('This address book could not be read, so nothing was saved over it.');
      // A write that may already have landed is checked, never simply repeated.
      if (remote && needsRefresh) {
        await readBook();
        const latest = findRecord(records, address, scope);
        if ((latest?.version || null) !== version) {
          // The book already holds what this draft asks for, so the interrupted
          // write landed. Nothing is in dispute; say so instead of asking.
          if (matchesDraft(latest, content)) { changed(); return {}; }
          const conflict = new Error('Saved elsewhere while you were editing.');
          conflict.current = latest;
          conflict.status = 409;
          changed();
          throw conflict;
        }
      }
      requireWriter();
      if (remote) await beginWrite();
      let saved;
      try {
        if (remote) {
          [saved] = await remote.put([{ address, scope, tags, version, source, description }]);
          await cacheChanges([saved || erase(address, scope)]);
        } else {
          ({ record: saved, revision } = await local.save(started, { address, scope, tags, version, source, description }));
        }
      } catch (failure) {
        if (failure.status === 409) {
          if (failure.current && (failure.current.address !== address || failure.current.scope !== scope)) {
            throw new Error('A conflict came back for a different record. Refresh before trying again.');
          }
          // A refusal that names no record at all says only that this draft is
          // out of date. It is not a report that the book is empty, so there is
          // nothing to copy over the saved one and nothing to settle below.
          const told = failure.current !== undefined;
          const current = failure.current ?? null;
          // A book kept here refused because the draft was old, not because the
          // copy is: only a server can have been written behind our back.
          const stale = told && (findRecord(records, address, scope)?.version ?? null) !== (current?.version ?? null);
          needsRefresh = false;
          if (stale) {
            records = replace(records, address, scope, current);
            if (remote) await cacheChanges([current || erase(address, scope)]);
            changed({ address, scope, record: current });
          }
          if (remote) await saveSync();
          // Whoever got there first wrote the very tags this draft carries, so
          // the book says what it was asked to say. A refused write that leaves
          // nothing to decide is a save, not a conflict.
          if (told && matchesDraft(current, content)) return {};
        } else if (failure.status && failure.status < 500) {
          needsRefresh = false;
          if (remote) await saveSync();
          if (failure.status === 401 || failure.status === 403) changed();
        }
        throw failure;
      }
      records = replace(records, address, scope, saved);
      error = null;
      needsRefresh = false;
      await saveSync();
      changed({ address, scope, record: saved });
      // The answer is that it is saved. What was saved reaches this view the
      // same way it reaches every other one, so the book travels once.
      return {};
    });
  }

  // One book's names into another's: read now rather than from whatever a view
  // was holding, so nothing deleted in between comes back with them.
  async function copyBook(from, into) {
    if (into !== active) throw new Error('You switched address books. Open that one again to copy into it.');
    if (from === into || !entry(from)) throw new Error('There is nothing to copy.');
    const held = (await local.load(from)).records;
    return merge(held, into);
  }

  // Return the server path only on request from a trusted view. Never add
  // the connection link, key or proxy path to the state sent to websites.
  function bookURL(id) {
    if (id !== active || !remote) throw new Error('Open the server book again.');
    return entry(id).storage.url;
  }

  return { init, state, bookURL, use, add, rename, remove, refresh, sync, heartbeat, merge, copyBook, save };
}
