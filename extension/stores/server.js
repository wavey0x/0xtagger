import { matchesDraft, validKey, validateRecord, validateSnapshot } from '../shared.js';

const MAX_CHANGES = 5000;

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
    if (!changes && (response.ok || response.status === 304)) {
      readOnly = response.headers.get('X-0xtagger-Role') !== 'writer';
      if (response.status === 304 && mark) return { records: null, mark: etag || mark };
    }
    if (response.status === 401 || response.status === 403) readOnly = true;
    if (response.status === 401) {
      const error = new Error(session ? 'Your sign-in expired. Enter your book key again.' :
        'This book rejected the access key. Check that it belongs to this server.');
      error.status = 401;
      throw error;
    }
    let body;
    try { body = await response.json(); }
    catch { throw new Error('That server returned an unreadable reply.'); }
    if (!response.ok) {
      const error = new Error(typeof body?.detail === 'string' ? body.detail : 'That server rejected the request.');
      error.status = response.status;
      // Only a conflict for this exact edit can replace a record in the cache.
      if (response.status === 409 && changes?.length === 1 && !changes[0].only_if_unnamed) {
        const conflict = body?.conflicts?.[0];
        if (conflict?.address === changes[0].address && conflict.scope === changes[0].scope) {
          error.current = conflict.current === null ? null : validateRecord(conflict.current);
        }
      }
      throw error;
    }
    if (!changes) return { records: validateSnapshot(body), mark: etag };
    if (!Array.isArray(body?.records) || body.records.length !== changes.length) {
      throw new Error('That server confirmed a different number of records. Refresh before trying again.');
    }
    return body.records.map((value, index) => {
      const saved = value === null ? null : validateRecord(value);
      const draft = changes[index];
      if ((saved && (saved.address !== draft.address || saved.scope !== draft.scope)) || !matchesDraft(saved, draft)) {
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
