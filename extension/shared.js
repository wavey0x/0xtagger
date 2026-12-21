import { scopeName } from './networks.js';

const MAX_TAGS = 32;
const MAX_TAG_LENGTH = 80;
export const MAX_DESCRIPTION_LENGTH = 1024;

// The server counts Unicode code points. Only strings near the limit
// need a second count because a character uses one or two UTF-16 units.
const tooLong = (text, limit) => text.length > limit && (text.length > 2 * limit || [...text].length > limit);

export function normalizeDescription(value = '') {
  if (value === '') return '';
  if (typeof value !== 'string') throw new Error('Descriptions must be plain text.');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (tooLong(text, MAX_DESCRIPTION_LENGTH) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(text)) {
    throw new Error(`Descriptions must contain at most ${MAX_DESCRIPTION_LENGTH} characters and no control characters except tabs and line breaks.`);
  }
  return text;
}

// Marks every element 0xtagger adds to a page. Nothing carrying it is website
// content, so nothing carrying it is ever read as a wallet display.
export const UI_ATTRIBUTE = 'data-0xtagger-ui';
export const UI = `[${UI_ATTRIBUTE}]`;

// Elements that are editable, interactive, or not a display surface. The
// detection kernel and the controller's final check share this one list.
export const UNSAFE_HOST = 'input,textarea,select,script,style,button,[hidden],[inert],[role="button"],.sr-only,' +
  `[aria-hidden="true"],[contenteditable]:not([contenteditable="false"]),${UI}`;

// How long a page waits before it is scanned again, given what the last scan
// cost. A scan is cheap where a page is small or a change is local, and those
// keep the ordinary 40ms. Where one is expensive — a long list under something
// a site restyles on every frame — the wait grows with it, so scanning never
// takes more than about a tenth of the page's time. A tag arriving a moment
// later is the better trade than a page that stutters. Capped, so one very
// slow scan cannot leave a page unannotated for long.
const SCAN_SHARE = 10;
export const scanDelay = cost => Math.min(1000, Math.max(40, Math.ceil(cost * (SCAN_SHARE - 1))));

export function parseAddress(value) {
  return typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null;
}

export function query(root, selector) {
  const children = [...root.querySelectorAll(selector)];
  if (root.nodeType === 1 && root.matches(selector)) children.unshift(root);
  return children;
}

// A server on this machine. Its hostname is a poor name for a book — nobody
// calls their own computer 127.0.0.1 — so the books name it for what it is.
export const isLoopback = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

export function normalizeAPI(value) {
  const url = new URL(String(value).trim());
  if (url.username || url.password || url.search || url.hash) throw new Error('Use an API address without credentials, a query, or a fragment.');
  const loopback = isLoopback(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('Remote APIs require HTTPS. HTTP is allowed only on localhost.');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// The server encodes 32 bytes as unpadded base64url.
export const KEY_LENGTH = 43;
export const validKey = key => typeof key === 'string' && key.length === KEY_LENGTH && /^[A-Za-z0-9_-]+$/.test(key);

export function parseConnectLink(value) {
  const raw = String(value).trim();
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\?]/.test(raw)) throw new Error('Paste the full private link.');
  let link;
  try { link = new URL(raw); }
  catch { throw new Error('Invalid server link.'); }
  if (!link.hash) throw new Error('This link has no access key. Include #key=…');
  const token = /^#key=(.+)$/.exec(link.hash)?.[1];
  if (!validKey(token)) throw new Error('Invalid access key. Paste one complete private link.');
  link.hash = '';
  return { url: normalizeAPI(link.href), token };
}

// Popup, book tab and content scripts speak the same worker protocol.
export async function rpc(message) {
  let response;
  try { response = await chrome.runtime.sendMessage(message); }
  catch (error) {
    if (error?.message === 'Extension context invalidated.') {
      throw new Error('0xtagger was reloaded. Copy any unsaved edits, then refresh this page.');
    }
    throw error;
  }
  if (!response?.ok) {
    const error = new Error(response?.error || 'The extension could not respond. Try reopening this page.');
    error.status = response?.status;
    error.scope = response?.scope;
    error.current = response?.current;
    throw error;
  }
  return response.result;
}

export function hostPermission(value) {
  const url = new URL(value);
  return `${url.protocol}//${url.hostname}/*`;
}

export function normalizeScope(value) {
  if (value === 'global') return value;
  if (typeof value !== 'string' || !/^eip155:[1-9][0-9]{0,19}$/.test(value)) throw new Error('Use a known network or global tags.');
  return value;
}

export function normalizeTags(values) {
  if (!Array.isArray(values) || values.length > MAX_TAGS) throw new Error(`Use at most ${MAX_TAGS} tags.`);
  const tags = [];
  const seen = values.length > 1 ? new Set() : null;
  for (const value of values) {
    if (typeof value !== 'string') throw new Error('Tags must be plain text.');
    const tag = value.trim();
    if (!tag || tooLong(tag, MAX_TAG_LENGTH) || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(tag)) throw new Error(`Tags must contain 1–${MAX_TAG_LENGTH} characters.`);
    if (seen) {
      const key = tag.toLowerCase();
      if (seen.has(key)) throw new Error('Each tag in a list must be distinct.');
      seen.add(key);
    }
    tags.push(tag);
  }
  return tags;
}

// A source identifies the adapter or agent that first supplied the name.
const SOURCE = /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/;
const MAX_SOURCE_LENGTH = 40;

export function normalizeSource(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_SOURCE_LENGTH || !SOURCE.test(value)) {
    throw new Error('That is not a source a record can carry.');
  }
  return value;
}

const SOURCE_NAMES = {
  'safe:address-book': "Safe's address book",
  'safe:page': 'Safe',
  'etherscan:page': 'Etherscan',
  'styfi:page': 'stYFI',
  'yrisk:page': 'yRisk',
  'arkham:api': 'Arkham',
  agent: 'Agent',
};
export const sourceName = source => Object.hasOwn(SOURCE_NAMES, source) ? SOURCE_NAMES[source] : source || '';

// A lookup should lead to the same name in either view. Cache lowercase
// names for the lifetime of each immutable record, including its aliases.
const names = new WeakMap();
function namesOf(record) {
  let tags = names.get(record);
  if (!tags) {
    tags = record.tags.map(tag => tag.toLocaleLowerCase());
    names.set(record, tags);
  }
  return tags;
}
export function matchName(record, query, tags = namesOf(record)) {
  const address = record.address;
  let rank = address.startsWith(query) ? 2 : address.includes(query) ? 4 : 5;
  let name = record.tags[0];
  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i];
    const score = tag === query ? 0 : tag.startsWith(query) ? 1 : tag.includes(query) ? 3 : 5;
    if (score < rank) { rank = score; name = record.tags[i]; }
    if (!rank) break;
  }
  return rank < 5 ? { record, rank, name } : null;
}

// Only the full book shows and searches network and source columns.
export function searchEntry(record) {
  return {
    record, names: namesOf(record),
    metadata: (scopeName(record.scope) + '\n' + sourceName(record.source)).toLocaleLowerCase(),
  };
}

export function filterEntries(entries, value) {
  const query = value.trim().toLocaleLowerCase();
  if (!query) return entries;
  // A pasted address identifies a wallet, even if someone used that same
  // string as a tag for a different wallet.
  if (parseAddress(query)) return entries.filter(({ record }) => record.address === query);
  const groups = [[], [], [], [], [], []];
  for (const entry of entries) {
    const hit = matchName(entry.record, query, entry.names);
    if (hit) groups[hit.rank].push(entry);
    else if (entry.metadata.includes(query)) groups[5].push(entry);
  }
  return [].concat(...groups);
}

// A name a website displays is worth offering back only if it is a name: not
// an address or a piece of one, and nothing a tag could not hold anyway. Which
// of a site's own words are placeholders is its adapter's business, not this
// one's. Nothing here restricts what a person may deliberately type.
export function usableName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || /^(?:[a-z]+:)?0x[0-9a-f]/i.test(name)) return null;
  try { return normalizeTags([name])[0]; } catch { return null; }
}

function entryOf(item) {
  const address = parseAddress(item?.address);
  if (!address) throw new Error('That is not a full Ethereum address.');
  const scope = normalizeScope(item.scope);
  const tags = normalizeTags(item.tags);
  if (!tags.length) throw new Error('A record cannot have an empty tag list.');
  const source = normalizeSource(item.source);
  const description = normalizeDescription(item.description);
  return { address, scope, tags, ...(source && { source }), ...(description && { description }) };
}

export function validateRecord(value) {
  if (typeof value?.version !== 'string' || !value.version || value.version.length > 128) {
    throw new Error('The API returned an invalid record.');
  }
  const record = entryOf(value);
  record.version = value.version;
  return record;
}

export function recordKey(address, scope = 'global') {
  return `${scope}/${address}`;
}

export function validateSnapshot(value) {
  if (!value || !Array.isArray(value.records)) throw new Error('This server did not return a valid 0xtagger book.');
  const seen = new Set();
  return value.records.map(item => {
    const entry = validateRecord(item);
    const key = recordKey(entry.address, entry.scope);
    if (seen.has(key)) throw new Error('The API book contains duplicate records.');
    seen.add(key);
    return entry;
  });
}

// Two tag lists mean the same thing only in the same order: the first tag
// is the one a website shows.
export function sameTags(left, right) {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

// Omitted descriptions are preserved by a write; an empty tag list deletes
// the whole record. Confirm only the content the caller actually asked for.
export function matchesDraft(record, { tags, description }) {
  return sameTags(record?.tags || [], tags) &&
    (!tags.length || description === undefined || (record?.description || '') === description);
}

export function findRecord(records, address, scope) {
  return records.find(item => item.address === address && item.scope === scope) || null;
}

export function recordConflict(scope, current) {
  return Object.assign(new Error('Saved elsewhere while you were editing.'), { status: 409, scope, current });
}

// Apply one wallet's edits together. An empty tag list removes that scope,
// just as it does in storage. A previous snapshot may still be in use.
export function editWallet(records, changes) {
  const [record] = changes;
  const { address, scope } = record;
  if (changes.length > 1) {
    const scopes = new Set(changes.map(item => item.scope));
    const kept = records.filter(item => item.address !== address || !scopes.has(item.scope));
    return kept.concat(changes.filter(item => item.tags.length));
  }
  const index = records.findIndex(item => item.address === address && item.scope === scope);
  if (index < 0) return record.tags.length ? records.concat(record) : records;
  return record.tags.length ? records.with(index, record) : records.toSpliced(index, 1);
}

export function currentSnapshot(next, current) {
  return Number.isSafeInteger(next?.stateRevision) && next.stateRevision >= current.stateRevision;
}

// One edit, applied to the copy a view already holds. Anything other than
// the very next revision of the same book means this view has missed
// something, and the answer to that is to ask for the whole book again.
export function applyChange(state, message) {
  const changes = message?.changes;
  if (!Array.isArray(changes) || !changes.length || message.activeBook !== state.activeBook) return null;
  if (message.stateRevision !== state.stateRevision + 1) return null;
  const address = changes[0]?.address;
  if (!address || changes.some(item => item?.address !== address || !item.scope || !Array.isArray(item.tags))) return null;
  if (changes.length > 1 && new Set(changes.map(item => item.scope)).size !== changes.length) return null;
  const records = editWallet(state.records, changes);
  return { ...state, records, stateRevision: message.stateRevision,
    syncedAt: message.syncedAt ?? state.syncedAt };
}

// What it would take for `held` to say what `incoming` says: the records that
// differ, and the ones that are gone, named with no tags because that is how
// a removal is written everywhere else. An empty answer means a sync learned
// nothing, which should then cost nothing downstream.
export function difference(held, incoming) {
  if (!held.length) return incoming;
  const remaining = indexBook(held);
  const changes = [];
  for (const record of incoming) {
    const key = recordKey(record.address, record.scope);
    if (remaining.get(key)?.version !== record.version) changes.push(record);
    remaining.delete(key);
  }
  for (const { address, scope } of remaining.values()) changes.push({ address, scope, tags: [] });
  return changes;
}

export function indexBook(records) {
  const index = new Map();
  for (const record of records) index.set(recordKey(record.address, record.scope), record);
  return index;
}

// Only portable fields leave the book. Edit versions belong to the original.
export function writeBookFile(records) {
  return JSON.stringify({ records }, ['records', 'address', 'scope', 'tags', 'source', 'description'], 2) + '\n';
}

// A book arrives in one of three shapes: our own JSON export, Safe's address
// book — `address,name,chainId` with a header and one row per chain — or Safe's
// signer export, which is written from bare arrays and so carries no header at
// all, two columns, and a blank name for a signer nobody has named. All three
// say the same things: an address, the tags for it, and the network those tags
// belong to. Reading them here keeps file formats out of the views.
const SAFE_COLUMNS = ['address', 'name', 'chainId'];
const UNKNOWN_FILE = 'That file is not a 0xtagger export or a Safe address book.';

// RFC 4180 fields: commas and newlines survive inside quotes, and a doubled
// quote is a literal one. A name people typed is allowed to contain both.
function* csvRows(text) {
  let cells = [], start = 0, number = 1;
  let quoted = false;
  const badQuotes = () => new Error(`Row ${number} has invalid CSV quotes.`);
  for (let at = 0; at <= text.length; at++) {
    const char = at === text.length ? '\n' : text[at];
    if (char === '"') {
      if (quoted && text[at + 1] === '"') { at++; continue; }
      if (!quoted && text.slice(start, at).trim()) throw badQuotes();
      quoted = !quoted;
      continue;
    }
    if (quoted || (char !== ',' && char !== '\r' && char !== '\n')) continue;
    let field = text.slice(start, at).trim();
    if (field.startsWith('"')) {
      if (!field.endsWith('"')) throw badQuotes();
      field = field.slice(1, -1).replaceAll('""', '"').trim();
    }
    cells.push(field);
    if (char !== ',') {
      if (cells.some(Boolean)) yield { number, cells };
      number++;
      cells = [];
      if (char === '\r' && text[at + 1] === '\n') at++;
    }
    start = at + 1;
  }
  if (quoted) throw badQuotes();
}

// Returns the records a file names, and how many rows named an address but no
// name. A row that names nobody says nothing, so it carries nothing in — but it
// is not a broken file either, and the reader is told how many it passed over.
export function readBookFile(text) {
  // A byte-order mark is what a spreadsheet leaves behind; it is not content.
  const body = text.trimStart();
  if (body.startsWith('[')) throw new Error(UNKNOWN_FILE);
  if (body.startsWith('{')) {
    let records;
    try { ({ records } = JSON.parse(body)); }
    catch { throw new Error(UNKNOWN_FILE); }
    if (!Array.isArray(records)) throw new Error('That file is not an address book.');
    // The position in this file identifies each Leave out decision. Two
    // imported records cannot share it, even if both include a "row" field.
    for (const record of records) if (record && typeof record === 'object') delete record.row;
    return { records, unnamed: 0 };
  }
  const records = [];
  let width = 0, unnamed = 0;
  for (const { number, cells } of csvRows(text)) {
    const [address, name, chain] = cells;
    if (!width) {
      if (parseAddress(address)) width = 2; // Safe signer export.
      else if (cells.length === SAFE_COLUMNS.length && SAFE_COLUMNS.every((key, i) => cells[i] === key)) {
        width = SAFE_COLUMNS.length;
        continue;
      } else throw new Error(UNKNOWN_FILE);
    }
    // Never guess whether an extra comma belongs to the name or the chain.
    if (cells.length !== width) throw new Error(`Row ${number} must have ${width} CSV columns.`);
    if (!name) { unnamed++; continue; }
    records.push({ row: number, source: 'safe:address-book', address, tags: [name],
      scope: chain ? `eip155:${chain}` : 'global' });
  }
  if (!width) throw new Error(UNKNOWN_FILE);
  return { records, unnamed };
}

// Only valid rows claim an address and scope. The receiving book assigns versions.
function importEntry(item, seen) {
  const entry = entryOf(item);
  const key = recordKey(entry.address, entry.scope);
  if (seen.has(key)) throw new Error('This address and network are already in the file.');
  seen.add(key);
  return entry;
}

export function validateImport(records) {
  if (!Array.isArray(records)) throw new Error('That file is not an address book.');
  const seen = new Set();
  return records.map((item, at) => {
    try { return importEntry(item, seen); }
    catch (failure) {
      throw new Error(`Row ${item?.row ?? at + 1}: ${failure.message[0].toLowerCase()}${failure.message.slice(1)}`);
    }
  });
}

// A global name covers every network. A chain-specific name covers only that chain.
export function alreadyNamed(index, { address, scope }) {
  return index.has(recordKey(address, scope)) || index.has(recordKey(address, 'global'));
}

export function reviewImport(records, held = []) {
  if (!Array.isArray(records)) throw new Error('That file is not an address book.');
  const known = indexBook(held);
  const seen = new Set();
  const add = [];
  const invalid = [];
  let kept = 0;
  records.forEach((item, at) => {
    const row = item?.row ?? at + 1;
    let entry;
    try { entry = importEntry(item, seen); }
    catch (failure) { invalid.push({ row, reason: failure.message }); return; }
    if (alreadyNamed(known, entry)) kept += 1;
    else add.push({ ...entry, row });
  });
  return { add, kept, invalid };
}
