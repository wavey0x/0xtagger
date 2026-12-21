import { matchesDraft, validKey, validateRecord, validateSnapshot } from '../shared.js';

const MAX_CHANGES = 5000;
const sameTarget = (record, draft) => record?.address === draft.address && record.scope === draft.scope;

function confirmed(saved, draft) {
  if (!matchesDraft(saved, draft)) return false;
  if (!saved) return true;
  if (!sameTarget(saved, draft) || saved.version === draft.version) return false;
  // An existing record keeps its original source, regardless of the draft.
  return draft.version !== null || (saved.source ?? null) === (draft.source ?? null);
}

export function createServerBook({ url, token, session, fetch: fetcher = globalThis.fetch }) {
  if (session ? token !== undefined || !/^[0-9a-f]{32}$/.test(session) : !validKey(token)) throw new Error('Use a complete book key.');
  let readOnly = true;

  async function request({ mark, changes }) {
    const headers = session ? { 'X-0xtagger-Session': session } : { Authorization: `Bearer ${token}` };
    if (mark) headers['If-None-Match'] = mark;
    if (changes) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetcher(url + '/tags', {
        headers, redirect: 'error', cache: 'no-store',
        ...(session ? { mode: 'same-origin', credentials: 'same-origin' } : { credentials: 'omit' }),
        signal: AbortSignal.timeout(changes?.length > 1 ? 20000 : 5000),
        ...(changes && { method: 'PUT', body: JSON.stringify({ changes }) }),
      });
    } catch {
      // A timed-out write may still have landed. The store reconciles it before retrying.
      throw new Error('That server could not be reached.');
    }
    const etag = response.headers.get('ETag');
    const writer = response.headers.get('X-0xtagger-Role') === 'writer';
    if (!changes && response.status === 304 && mark) {
      readOnly = !writer;
      return { records: null, mark: etag || mark };
    }
    if (response.status === 401 || response.status === 403 || (!changes && response.ok && !writer)) readOnly = true;
    if (response.status === 401) {
      const error = new Error(session ? 'Your sign-in expired. Enter your book key again.' :
        'This book rejected the access key. Check that it belongs to this server.');
      error.status = 401;
      throw error;
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(typeof body?.detail === 'string' ? body.detail : 'That server rejected the request.');
      error.status = response.status;
      // Resolve one disputed network at a time. Import conflicts can instead
      // refer to a covering global name and must go back through review.
      if (response.status === 409 && changes && Array.isArray(body?.conflicts)) {
        const conflict = body.conflicts[0];
        const draft = changes.find(item => !item.only_if_unnamed && sameTarget(conflict, item));
        if (draft && conflict.current !== undefined) {
          const current = conflict.current === null ? null : validateRecord(conflict.current);
          if (current && !sameTarget(current, draft)) {
            throw new Error('A conflict came back for a different record. Refresh before trying again.');
          }
          error.scope = draft.scope;
          error.current = current;
        }
      }
      throw error;
    }
    if (!body) throw new Error('That server returned an unreadable reply.');
    if (!changes) {
      const records = validateSnapshot(body);
      readOnly = !writer;
      return { records, mark: etag };
    }
    if (!Array.isArray(body?.records) || body.records.length !== changes.length) {
      throw new Error('That server confirmed a different number of records. Refresh before trying again.');
    }
    return body.records.map((value, index) => {
      const saved = value === null ? null : validateRecord(value);
      if (!confirmed(saved, changes[index])) {
        throw new Error('That server confirmed a different record. Refresh before trying again.');
      }
      return saved;
    });
  }

  return {
    get readOnly() { return readOnly; },
    load: mark => request({ mark }),
    async put(changes) {
      // Never split one reviewed import across multiple transactions.
      if (changes.length > MAX_CHANGES) throw new Error(`A single write carries at most ${MAX_CHANGES.toLocaleString()} addresses.`);
      return request({ changes });
    },
  };
}
