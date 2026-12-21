import { $, emptyState, syncText, bookPicker, connectForm, dismissDialog, tooltips, networkPicker, resultHints, resultKeys, shortAddress } from './ui.js';
import { currentSnapshot, parseAddress, recordKey, readBookFile, writeBookFile, reviewImport, sourceName, searchEntry, filterEntries, matchName } from './shared.js';
import { compareScopes, scopeName } from './networks.js';
import { addressIdentity, checksumAddress } from './checksum.js';
import { createEditor, editorStyles } from './editor.js';
import { bookSharing } from './book-share.js';
import { BOOK_ICON, CHEVRON_ICON, CLOSE_ICON, COPY_ICON, EXPORT_ICON, FILTER_ICON, IMPORT_ICON, LOCK_ICON, MORE_ICON, NOTE_ICON, PASTE_ICON, PENCIL_ICON, PLUS_ICON, QR_ICON, SEARCH_ICON, TRASH_ICON, confirmCopied, networkMark, walletMark } from './icons.js';

const touch = matchMedia('(pointer: coarse)');
// On iOS the keyboard shrinks the visual viewport but the layout viewport
// still includes the keyboard. Keep sign-in and modal actions in the visible portion.
const viewport = window.visualViewport;
if (touch.matches && viewport) {
  const fit = () => {
    const style = document.documentElement.style;
    const zoomed = viewport.scale !== 1;
    style.setProperty('--viewport-top', (zoomed ? 0 : viewport.offsetTop) + 'px');
    // iOS can change innerHeight while panning to a focused field. Let
    // CSS measure the covered part against the dialog's own 100dvh.
    style.setProperty('--viewport-end', zoomed ? '100dvh' : (viewport.offsetTop + viewport.height) + 'px');
  };
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
  fit();
}

export async function startBook({ rpc, watchBook, watchPending = () => {}, watchOpen = () => {}, manageBooks = false }) {
let state = emptyState;
let busy = false;
let reading = 0;
let choosingFile = false;
let editor;
let entries = [];
let visibleRows = [];
let total = '';
let removal = null;
let addingTo = null;
const tell = (message, success = false) => {
  $('#message').classList.toggle('success', success);
  $('#message').textContent = message?.message || String(message || '');
};
const searchField = $('#search');
const sharing = bookSharing(rpc, tell);
const compact = matchMedia('(max-width: 720px)');
const options = $('#options-dialog');
const closeOptions = () => options.close();
dismissDialog(options, closeOptions);
options.querySelector('button').innerHTML = CLOSE_ICON;
options.querySelector('button').onclick = closeOptions;
$('#options').onclick = () => options.showModal();
function arrangeTools() {
  if (options.open) closeOptions();
  if (compact.matches) options.append($('#book-options'));
  else $('.book-actions').prepend($('#book-options'));
  searchField.placeholder = compact.matches ? 'Search tags or address' : 'Search tags or paste an address';
}
compact.addEventListener('change', arrangeTools);
arrangeTools();
// A phone can paste a wallet without the app ever inspecting the clipboard
// on launch, on focus, or on return from another app.
const paste = $('#paste-address');
const pasteMessage = $('#paste-message');
paste.hidden = !touch.matches || !navigator.clipboard?.readText;
paste.onclick = async () => {
  const book = state.activeBook;
  const query = searchField.value;
  let text;
  reading++;
  try { text = await navigator.clipboard.readText(); } catch {}
  finally { reading--; }
  if (book !== state.activeBook || query !== searchField.value || editor || pending || $('dialog[open]')) return;
  const address = parseAddress(text?.trim());
  if (address) {
    clearFilters();
    searchField.value = checksumAddress(address);
    newSearch();
  } else {
    searchField.focus();
    pasteMessage.textContent = text === undefined ? 'Touch and hold the search field to paste.' : 'Copy a full 0x address first.';
  }
};
const networkFilter = $('#by-network');
const sourceFilter = $('#by-source');
const manualNetwork = networkPicker($('#network'), 'Network');
const quickNetwork = networkPicker($('#quick-network'), 'Where new tags apply', () => {
  $('#quick-add .message').textContent = '';
});
const reviewNetwork = networkPicker($('#review-network'), 'Import network', () => { tell(''); renderReview(); });
$('#location').insertAdjacentHTML('beforeend', CHEVRON_ICON);
$('.search-field').insertAdjacentHTML('afterbegin', SEARCH_ICON);
for (const [id, svg] of Object.entries({
  import: IMPORT_ICON, export: EXPORT_ICON, lock: LOCK_ICON, filter: FILTER_ICON, 'remove-book': TRASH_ICON,
  options: MORE_ICON, 'paste-address': PASTE_ICON,
  'add-address': PLUS_ICON, 'reset-query': CLOSE_ICON, 'close-add': CLOSE_ICON, 'close-remove': CLOSE_ICON,
})) $('#'+id).insertAdjacentHTML('afterbegin', svg);
const shadow = $('#editor-host').attachShadow({ mode: 'open' });
// Paint the saved book once, rather than an unfinished shell and an empty book.
const ready = Promise.all([editorStyles(shadow), rpc({ type: 'State' })]);
const theme = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => $('#editor-host').toggleAttribute('data-dark', theme.matches);
theme.addEventListener('change', applyTheme); applyTheme();
const setup = manageBooks && connectForm({ busy: value => { busy = value; render(); }, error: tell });
function connect() {
  if (!setup || busy || $('#server').open) return;
  if (editor || pending || $('dialog[open]')) {
    tell('Finish editing before connecting a server.');
    return;
  }
  tell('');
  setup.open();
}
$('#connect-empty').onclick = connect;
const picker = manageBooks ? bookPicker({ connect, remove: askRemove, tell }) : () => {};
$('#location').closest('.connection-line').hidden = !manageBooks;
function render(next = state, changes) {
  if (!currentSnapshot(next, state)) return;
  if (state.error && !next.error && $('#message').textContent === state.error) tell('');
  const switched = next.activeBook !== state.activeBook;
  const updated = switched || next.records !== state.records || next.readOnly !== state.readOnly;
  if (switched) { searchField.value = ''; clearFilters(); quickNetwork.reset(); limit = SHOWN; tell(''); }
  if (updated) indexBook(next, switched || next.readOnly !== state.readOnly, changes);
  state = next;
  picker(state);
  // A confirmation belongs to the book named in its text. Another open
  // window can rename it, select a different book or add more addresses.
  if (removal && (state.activeBook !== removal.id || state.bookName !== removal.name ||
      state.books.length < 2 || (removal.here && state.records.length !== removal.size))) closeRemove();
  if (addingTo) {
    const blocked = state.activeBook !== addingTo.id || state.readOnly;
    const submit = $('#manual-form [type="submit"]');
    if (blocked || submit.disabled) $('#address-error').textContent = !blocked ? ''
      : state.activeBook !== addingTo.id ? `You switched books. Return to ${addingTo.name} to add this address.`
        : 'This address book is read only.';
    submit.disabled = blocked;
  }
  $('#add-address').hidden = Boolean(state.readOnly);
  $('#import').hidden = Boolean(state.readOnly);
  $('#read-only').hidden = !state.readOnly;
  $('#location').disabled = busy;
  // Only a book kept somewhere else can be out of date with what it holds.
  $('#refresh').hidden = state.bookKind !== 'server';
  $('#lock').disabled = busy;
  $('#filter').hidden = !state.records.length;
  if (!state.records.length) showFilters(false);
  $('#refresh').disabled = busy || $('#refresh').hasAttribute('aria-busy');
  $('#export').disabled = !state.records.length;
  $('#sync').textContent = syncText(state);
  $('#sync').dataset.tip = state.error || '';
  $('#sync').dataset.offline = String(Boolean(state.error));
  if (editor) editor.updateState(state);
  // A review is a decision about one book. If that book moved under it, what
  // it would add is worked out again; if you left that book entirely, the
  // decision is about somewhere you are no longer looking, so it is put away
  // rather than quietly retargeted.
  if (pending && pending.book !== state.activeBook) {
    const left = state.books.find(item => item.id === pending.book)?.name;
    showReview(false);
    tell(`Those names were for ${left || 'another address book'}. Import them again from here.`);
  } else if (pending && !busy && (updated || pending.retry || pending.name !== state.bookName)) renderReview();
  search();
  sharing.update(state);
}
const keyOf = record => recordKey(record.address, record.scope);
const byName = (a, b) => a.record.tags[0].localeCompare(b.record.tags[0]) ||
  a.record.address.localeCompare(b.record.address) || a.record.scope.localeCompare(b.record.scope);

// The rest of the book is already sorted. Locate a changed name with
// a binary search so each edit needs only a handful of locale comparisons.
function insertEntry(record) {
  const entry = searchEntry(record);
  let low = 0, high = entries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (byName(entries[middle], entry) < 0) low = middle + 1;
    else high = middle;
  }
  entries.splice(low, 0, entry);
}
function indexBook(next, reset, changes) {
  let filtersChanged = true;
  if (!reset && changes && next.stateRevision === state.stateRevision + 1) {
    filtersChanged = false;
    for (const record of changes) {
      const index = entries.findIndex(item => item.record.address === record.address && item.record.scope === record.scope);
      const previous = entries[index]?.record;
      if (previous) entries.splice(index, 1);
      if (record.tags.length) insertEntry(record);
      if (!previous || !record.tags.length || previous.source !== record.source) filtersChanged = true;
    }
  } else {
    // Preserve visited rows, their checksums and any copy feedback across a sync.
    const previous = new Map();
    if (!reset) for (const entry of entries) if (entry.row) previous.set(keyOf(entry.record), entry);
    entries = next.records.map(searchEntry).sort(byName);
    if (previous.size) for (const entry of entries) {
      const held = previous.get(keyOf(entry.record));
      if (held && held.record.version === entry.record.version) entry.row = held.row;
    }
  }
  if (!filtersChanged) return;
  const addresses = new Set(), networks = new Set(), sources = new Set();
  for (const record of next.records) {
    addresses.add(record.address);
    networks.add(record.scope);
    sources.add(record.source || '-');
  }
  total = `${addresses.size.toLocaleString()} address${addresses.size === 1 ? '' : 'es'}`;
  filterOptions(networkFilter, 'Any network', networks, scopeName, reset, compareScopes);
  filterOptions(sourceFilter, 'Any source', sources, key => key === '-' ? 'No source' : sourceName(key), reset);
}
function filterOptions(select, label, choices, describe, reset, compare) {
  const value = select.value;
  const options = [...choices].map(key => new Option(describe(key), key));
  options.sort((a, b) => compare ? compare(a.value, b.value) : a.label.localeCompare(b.label));
  select.replaceChildren(new Option(label, ''), ...options);
  if (!reset && options.some(item => item.value === value)) select.value = value;
}
function showFilters(show) {
  $('#filters').hidden = !show;
  $('#filter').setAttribute('aria-expanded', String(show));
}
function clearFilters() {
  networkFilter.value = sourceFilter.value = '';
  showFilters(false);
}
$('#filter').onclick = () => {
  showFilters($('#filters').hidden);
  if (!touch.matches && !$('#filters').hidden) networkFilter.focus();
};
networkFilter.onchange = sourceFilter.onchange = newSearch;
$('#reset-filters').onclick = () => {
  clearFilters(); newSearch();
  if (!touch.matches) searchField.focus();
};
function networkLabel(scope) {
  const tag = document.createElement('span');
  tag.className = 'network-label';
  tag.innerHTML = `<i class="chain-icon">${networkMark(scope)}</i>`;
  tag.append(scopeName(scope));
  return tag;
}
async function edit(address, scope, trigger, focusTag) {
  if (state.readOnly) return;
  if (editor && !(await editor.leave())) return;
  if (editor) return;
  const book = state.activeBook;
  const index = visibleRows.indexOf(trigger?.closest('tr'));
  // A dialog restores its opener on close. Restoring a phone's text
  // field can bring the keyboard back over the result just saved.
  if (touch.matches && document.activeElement.matches('input,textarea')) document.activeElement.blur();
  shadow.host.classList.add('editing');
  editor = createEditor(shadow, { address, scope, state, focusTag, modal: true, descriptions: true,
    save: async draft => {
      const result = await rpc({ type: 'Save', draft });
      if (trigger === searchField && state.activeBook === book && parseAddress(searchField.value.trim()) === address) {
        clearFilters(); search();
      }
      return result;
    },
    close: () => {
      editor = null;
      shadow.replaceChildren();
      shadow.host.classList.remove('editing');
      // A save can re-sort the book, remove this row or replace its button.
      // Keep the reader on that wallet and network, or on the next result.
      let back;
      if (book === state.activeBook && !state.readOnly) {
        if (!trigger) back = $('#add-address');
        else if (trigger === searchField) back = touch.matches
          ? $('#results .record') || $('#quick-add:not([hidden]) button') : searchField;
        else {
          const row = visibleRows.find(item => item.dataset.key === recordKey(address, scope));
          back = (row || visibleRows[Math.min(index, visibleRows.length - 1)])?.querySelector('.record');
        }
      }
      (back || (touch.matches ? $('#refresh') : searchField)).focus();
    },
  });
}
// A few names fit under the primary one. Longer lists expand in place,
// keeping the wallet, network and copy control together on small screens.
function tagNames(record, cell) {
  const label = document.createElement('strong');
  label.dir = 'auto';
  const [primary, ...aliases] = record.tags;
  label.textContent = primary;
  if (!aliases.length) return label;
  const secondary = document.createElement('span');
  label.append(secondary);
  const text = aliases.join(' · ');
  if (aliases.length <= 2 && text.length <= 64) secondary.textContent = text;
  else {
    const details = document.createElement('details');
    details.className = 'aliases';
    const summary = document.createElement('summary');
    summary.textContent = `${aliases.length} alias${aliases.length === 1 ? '' : 'es'}`;
    details.append(summary, aliases.join('\n'));
    cell.append(details);
    secondary.className = 'matched-alias';
  }
  return label;
}
function matchedName(record) {
  const query = searchField.value.trim().toLocaleLowerCase();
  if (query && !parseAddress(query)) return matchName(record, query)?.name;
}
function bookRow(record) {
  const identity = addressIdentity(record.address);
  const { display: displayAddress, seed } = identity;
  const row = document.createElement('tr');
  row.dataset.key = keyOf(record);
  row.innerHTML = '<td class="tag-cell"><button class="record"></button></td><td class="address-cell"><div class="address-value"><code class="address-full"></code><button class="address-toggle" aria-expanded="false"><code class="address-short"></code></button></div></td><td class="network-cell"></td><td class="source-cell"></td>';
  const open = row.querySelector('.record');
  const label = tagNames(record, row.querySelector('.tag-cell'));
  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.innerHTML = walletMark(seed);
  if (state.readOnly) {
    label.dataset.tip = displayAddress;
    const identity = document.createElement('div');
    identity.className = 'identity';
    identity.append(avatar, label);
    open.replaceWith(identity);
    if (record.description) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Description';
      details.append(summary, record.description);
      identity.after(details);
    }
  } else {
    open.innerHTML = record.description ? NOTE_ICON : PENCIL_ICON;
    open.classList.toggle('has-note', Boolean(record.description));
    open.prepend(avatar, label);
    open.dataset.tip = displayAddress;
    open.setAttribute('aria-label', `Edit tags for ${record.tags[0]} on ${scopeName(record.scope)}, ${displayAddress}`);
    const aliases = label.querySelector('span')?.textContent;
    if (aliases) open.setAttribute('aria-description', aliases);
    open.onclick = () => edit(record.address, record.scope, open, matchedName(record));
  }
  const middle = document.createElement('span');
  middle.textContent = displayAddress.slice(8, -6);
  row.querySelector('.address-full').append(displayAddress.slice(0, 8), middle, displayAddress.slice(-6));
  row.querySelector('.address-short').textContent = shortAddress(displayAddress);
  const toggle = row.querySelector('.address-toggle');
  toggle.insertAdjacentHTML('beforeend', CHEVRON_ICON);
  const expand = show => {
    row.classList.toggle('show-full-address', show);
    toggle.setAttribute('aria-expanded', String(show));
    toggle.setAttribute('aria-label', show ? 'Collapse address' : `Show full address ${displayAddress}`);
  };
  expand(false);
  toggle.onclick = () => expand(!row.classList.contains('show-full-address'));
  row.querySelector('.network-cell').append(networkLabel(record.scope));
  const source = row.querySelector('.source-cell');
  source.textContent = sourceName(record.source) || '—';
  if (!record.source) source.classList.add('unknown');
  const copy = document.createElement('button'); copy.className = 'quiet icon copy'; copy.innerHTML = COPY_ICON;
  copy.setAttribute('aria-label', `Copy ${displayAddress}`); copy.dataset.tip = `Copy ${displayAddress}`;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(displayAddress);
      confirmCopied(copy, `Copied ${displayAddress}`);
    } catch {
      // Reveal the full value before selecting it: the compact address is only
      // display text, never a value anyone should copy by accident.
      if (!row.isConnected || editor || $('dialog[open]')) return;
      expand(true);
      const range = document.createRange(); range.selectNodeContents(row.querySelector('.address-full'));
      getSelection().removeAllRanges(); getSelection().addRange(range);
      tell('Address selected. Use Copy on your device.');
    }
  };
  const qr = document.createElement('button');
  qr.className = 'quiet icon qr';
  qr.innerHTML = QR_ICON;
  qr.setAttribute('aria-label', `Show QR code for ${record.tags[0]} on ${scopeName(record.scope)}, ${displayAddress}`);
  qr.setAttribute('aria-haspopup', 'dialog');
  qr.dataset.tip = 'Show QR code';
  qr.onclick = () => sharing.wallet(row, record, identity);
  row.querySelector('.address-value').append(copy, qr);
  (state.readOnly ? copy : open).dataset.primary = '';
  return row;
}
// A screenful at a time. Building a row for every address in a large book
// costs seconds and shows nobody anything: searching is how you find one.
const SHOWN = 250;
const BATCH = 50;
let limit = SHOWN;
let drawing;
function rowFor(entry) {
  const row = entry.row ||= bookRow(entry.record);
  const preview = row.querySelector('.matched-alias');
  if (preview) {
    const name = matchedName(entry.record);
    const text = name && name !== entry.record.tags[0] ? name : '';
    if (preview.textContent !== text) {
      preview.textContent = text;
      const open = preview.closest('.record');
      if (text) open?.setAttribute('aria-description', `Matching alias: ${text}`);
      else open?.removeAttribute('aria-description');
    }
  }
  return row;
}
function showResults(matches, typing) {
  cancelAnimationFrame(drawing);
  const results = $('#results');
  const page = matches.slice(0, limit);
  const keep = visibleRows.every((row, i) => row === page[i]?.row);
  // Put the first screen under the keyboard immediately. Further batches
  // belong to this query only and stop as soon as the query or book changes.
  const batch = (typing || !visibleRows.length) && !document.hidden;
  const first = batch ? Math.max(BATCH, keep ? visibleRows.length : 0) : page.length;
  const rows = page.slice(0, first).map(rowFor);
  if (keep) {
    if (rows.length > visibleRows.length) results.append(...rows.slice(visibleRows.length));
  } else {
    const current = document.activeElement;
    const key = current.closest('#results tr')?.dataset.key;
    results.replaceChildren(...rows);
    if (key) {
      const row = rows.find(item => item.dataset.key === key);
      const action = ['.copy', '.qr', '.address-toggle'].find(selector => current.matches(selector)) || '[data-primary]';
      (row?.querySelector(action) || searchField).focus({ preventScroll: true });
    }
  }
  visibleRows = rows;
  const more = matches.length > limit;
  $('#shown span').textContent = `Showing ${page.length.toLocaleString()} of ${matches.length.toLocaleString()}`;
  $('#shown').hidden = !more || visibleRows.length < page.length;
  function append() {
    const next = page.slice(visibleRows.length, visibleRows.length + BATCH).map(rowFor);
    results.append(...next);
    visibleRows.push(...next);
    if (visibleRows.length < page.length) drawing = requestAnimationFrame(append);
    else $('#shown').hidden = !more;
  }
  if (visibleRows.length < page.length) drawing = requestAnimationFrame(append);
}
function search(typing = false) {
  const query = searchField.value.trim();
  const unfiltered = query ? filterEntries(entries, query) : entries;
  const network = networkFilter.value, source = sourceFilter.value;
  const filtered = [network, source].filter(Boolean).length;
  const matches = filtered ? unfiltered.filter(({ record }) =>
    (!network || record.scope === network) && (!source || (record.source || '-') === source)) : unfiltered;
  showResults(matches, typing);
  const active = Boolean(query || filtered);
  $('#filter span').textContent = filtered ? `Filter · ${filtered}` : 'Filter';
  $('#filter').dataset.count = filtered;
  $('#filter').setAttribute('aria-label', filtered ? `Filter addresses, ${filtered} active` : 'Filter addresses');
  $('#filter').classList.toggle('active', Boolean(filtered));
  $('#reset-filters').disabled = !filtered;
  const status = active ? `${matches.length.toLocaleString()} result${matches.length === 1 ? '' : 's'}` : '';
  $('#count').textContent = status || total;
  $('.records-table').hidden = !matches.length;
  $('#empty').hidden = Boolean(matches.length);
  // A filter can hide a saved address. Only offer creation if the entire
  // book has no record of the pasted address on any network.
  const newAddress = !state.readOnly && state.activeBook && !unfiltered.length && parseAddress(query);
  $('.search-field .key-hints')?.remove();
  if (query && matches.length) $('#reset-query').before(resultHints(state.readOnly ? 'Copy' : 'Edit', !state.readOnly));
  if (newAddress) $('#reset-query').before(resultHints('Add', false));
  $('#quick-add').hidden = !newAddress;
  if (newAddress) {
    const { display, seed } = addressIdentity(newAddress);
    $('#empty i').innerHTML = walletMark(seed);
    $('#empty p').textContent = 'New address';
    $('#quick-add code').textContent = display;
  } else if (!matches.length) {
    $('#empty i').innerHTML = active ? SEARCH_ICON : BOOK_ICON;
    $('#empty p').textContent = active ? 'No matches' : 'No addresses yet';
  }
  $('#empty-hint').hidden = state.readOnly || active;
  const first = manageBooks && state.bookKind === 'device' && state.books.length === 1 && !state.records.length;
  $('#connect-empty').hidden = !first || active;
  $('#clear-search').hidden = !active || Boolean(newAddress);
  // A book that opens with nothing in it, beside the one left behind holding
  // something, offers to carry those names over — here, where the emptiness
  // is, rather than in a dialog that has to be answered. It waits, it never
  // interrupts, and it goes when either half stops being true, so there is no
  // dismissal to remember and nothing to nag with.
  const carry = !active && !state.readOnly && !state.records.length && state.cameFrom?.count ? state.cameFrom : null;
  $('#copy-in').hidden = Boolean(state.records.length) || !carry;
  if (carry) {
    const many = carry.count;
    $('#copy-in').textContent = busy ? 'Copying…'
      : `Copy ${many.toLocaleString()} address${many === 1 ? '' : 'es'} from ${carry.name}`;
    $('#copy-in').disabled = busy;
  }
}
$('#more').onclick = () => {
  const first = visibleRows.length;
  limit += SHOWN;
  search();
  visibleRows[first]?.querySelector('.record, .copy').focus({ preventScroll: true });
};
function resetQuery() {
  searchField.value = '';
  newSearch();
  searchField.focus();
}
$('#reset-query').onclick = resetQuery;
$('#clear-search').onclick = () => { clearFilters(); resetQuery(); };
$('#quick-add form').onsubmit = event => {
  event.preventDefault();
  const address = parseAddress(searchField.value.trim());
  if (!address || $('#quick-add').hidden || !state.activeBook || state.readOnly) return;
  try {
    const scope = quickNetwork.read();
    edit(address, scope, searchField);
  } catch (error) {
    $('#quick-add .message').textContent = error.message;
    $('#quick-network input').focus();
  }
};
resultKeys(searchField, $('#results'), {
  row: 'tr', primary: '[data-primary]',
  copy: row => row?.querySelector('.copy'),
  fallback: () => $('#quick-add:not([hidden]) button'),
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      editor || pending || $('dialog[open], :popover-open')) return;
  if (event.key === '/' && !event.target.matches('input, textarea, select')) {
    event.preventDefault(); searchField.focus(); searchField.select();
  } else if (event.key === 'Escape' && event.target.closest('#filters, #filter')) {
    event.preventDefault();
    showFilters(false); searchField.focus();
  } else if (event.key === 'Escape' && event.target === searchField) {
    event.preventDefault();
    if (searchField.value) resetQuery();
    else if (!$('#filters').hidden || networkFilter.value || sourceFilter.value) { clearFilters(); newSearch(); }
  }
});
// The same write a file gets: one transaction, bound to the book it is offered
// for, refusing anything that arrived in the meantime.
$('#copy-in').onclick = async () => {
  const carry = state.cameFrom;
  if (busy || !carry?.count) return;
  busy = true; render();
  try {
    const result = await rpc({ type: 'CopyBook', from: carry.id, into: state.activeBook });
    tell(`${result.added.toLocaleString()} name${result.added === 1 ? '' : 's'} copied from ${carry.name}.`, true);
  } catch (error) {
    tell(error?.status === 409 ? 'That book changed. Open it again to see what is there.' : error);
  } finally { busy = false; render(); }
};
function newSearch() {
  pasteMessage.textContent = '';
  // The toolbar stays in reach in a long book. A new query starts at its
  // first result even if the previous one was scrolled a long way down.
  const panel = $('.book-panel');
  const top = panel.getBoundingClientRect().top;
  if (top < 0) window.scrollBy(0, top);
  limit = SHOWN;
  quickNetwork.reset();
  $('#quick-add .message').textContent = '';
  search(true);
}
$('#search').oninput = newSearch;
watchOpen(({ query, connect: requested }) => {
  if (requested) return connect();
  if (typeof query !== 'string') return;
  clearFilters();
  $('#search').value = query;
  newSearch();
  if (!editor) $('#search').focus({ preventScroll: true });
});

// Removing a book kept here destroys its addresses; removing one kept on a
// server only forgets it. Same button, deliberately different words.
const removeDialog = $('#remove-dialog');
function closeRemove() {
  removal = null;
  removeDialog.close();
  $('#remove-error').textContent = '';
  $('#location').focus({ preventScroll: true });
}
dismissDialog(removeDialog, closeRemove);
$('#close-remove').onclick = closeRemove;
$('#keep-book').onclick = closeRemove;
// Only a book kept here is destroyed by this, so only that one is typed out
// first. Forgetting a book a server holds is undone by pasting its link again.
const typed = () => $('#remove-name').value.trim() === removal?.name;
$('#remove-name').oninput = () => { $('#confirm-remove').disabled = !typed(); };
$('#remove-name').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && typed()) $('#confirm-remove').click(); };
function askRemove() {
  const current = state.books.find(item => item.id === state.activeBook);
  if (!current) return;
  const here = state.bookKind === 'device';
  removal = { ...current, here, size: state.records.length };
  const count = new Set(state.records.map(record => record.address)).size;
  const addresses = `${count} address${count === 1 ? '' : 'es'}`;
  $('#remove-heading').textContent = here ? 'Delete address book' : 'Remove address book';
  $('#remove-copy').textContent = here
    ? `Deletes ${current.name} and its ${addresses}. This cannot be undone.`
    : `Removes ${current.name} from 0xtagger. ${current.where} keeps its ${addresses}.`;
  $('#confirm-remove').textContent = here ? 'Delete' : 'Remove';
  $('#remove-name').hidden = !here;
  $('#remove-name').disabled = false;
  $('#remove-name').value = '';
  $('#confirm-remove').disabled = here;
  $('#remove-error').textContent = '';
  removeDialog.showModal();
  (here ? $('#remove-name') : $('#keep-book')).focus();
}
$('#confirm-remove').onclick = async () => {
  const target = removal;
  if (!target || target.id !== state.activeBook || (target.here && !typed())) return;
  $('#confirm-remove').disabled = $('#remove-name').disabled = true;
  try {
    await rpc({ type: 'RemoveBook', book: target.id });
    if (removal === target) closeRemove();
  } catch (error) {
    if (removal !== target) return tell(error);
    $('#confirm-remove').disabled = $('#remove-name').disabled = false;
    $('#remove-error').textContent = error.message;
  }
};
const addDialog = $('#add-dialog');
const closeAdd = () => {
  const top = addingTo?.top;
  addingTo = null;
  addDialog.close(); $('#manual-form').reset(); manualNetwork.reset();
  $('#manual-form [type="submit"]').disabled = false;
  $('#manual-form [aria-invalid]')?.removeAttribute('aria-invalid');
  $('#address-error').textContent = '';
  (state.readOnly ? $('#search') : $('#add-address')).focus({ preventScroll: true });
  // iOS can pan the list behind the modal to reveal its first field.
  if (touch.matches && viewport?.scale === 1 && top != null) window.scrollTo({ top, behavior: 'instant' });
};
dismissDialog(addDialog, closeAdd);
$('#close-add').onclick = closeAdd; $('#cancel-add').onclick = closeAdd;
$('#add-address').onclick = () => {
  addingTo = { id: state.activeBook, name: state.bookName, top: scrollY - (viewport?.offsetTop || 0) };
  const pasted = parseAddress(searchField.value.trim());
  if (pasted) $('#manual-address').value = checksumAddress(pasted);
  addDialog.showModal();
  $('#manual-address').focus();
};
$('#manual-address').oninput = event => {
  const input = event.target;
  const address = parseAddress(input.value.trim());
  if (address && !event.isComposing && input.selectionEnd === input.value.length) input.value = checksumAddress(address);
};
$('#manual-address').onkeydown = event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  $('#manual-form').requestSubmit();
};
$('#manual-form').onsubmit = event => {
  event.preventDefault();
  if (!addingTo || addingTo.id !== state.activeBook || state.readOnly) return;
  let field = $('#manual-address');
  $('#manual-form [aria-invalid]')?.removeAttribute('aria-invalid');
  try {
    const address = parseAddress(field.value.trim());
    if (!address) throw new Error('Paste a full hexadecimal Ethereum address.');
    field = $('#network input');
    const scope = manualNetwork.read();
    closeAdd(); edit(address, scope); tell('');
  } catch (error) {
    $('#address-error').textContent = error.message;
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }
};
$('#manual-form').oninput = event => {
  event.target.removeAttribute('aria-invalid');
  if (!$('#manual-form [type="submit"]').disabled) $('#address-error').textContent = '';
};
$('#refresh').onclick = async () => {
  $('#refresh').disabled = true; $('#refresh').setAttribute('aria-busy', 'true');
  try {
    const result = await rpc({ type: 'Refresh' });
    render({ ...state, syncedAt: result?.syncedAt ?? state.syncedAt });
    tell(state.error);
  } catch (error) { tell(error); }
  finally { $('#refresh').removeAttribute('aria-busy'); render(); }
};
// A file picked and a file dropped are the same file, so they meet here and
// go to the same review.
async function openFile(file) {
  if (!file) return;
  // A confirmed import owns this screen until it answers: opening another
  // review over it would leave the first to close the second on its way out,
  // and the file that arrived second would be quietly dropped.
  if (busy) { tell('Finishing the import you confirmed. Try that file again in a moment.'); return; }
  if (pending) { tell('Finish reviewing these names before opening another file.'); return; }
  const book = state.activeBook;
  reading++;
  try {
    const data = await file.arrayBuffer();
    if (book !== state.activeBook || state.readOnly) return tell('The address book changed. Open the file again to review it.');
    if (pending || busy) return tell('Finish the current import before opening another file.');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { return tell('Save the file as UTF-8 and import it again.'); }
    const { records, unnamed } = readBookFile(text);
    review(records, { unnamed, what: file.name });
  } catch (error) { tell(error); }
  finally { reading--; }
}
$('#import').onclick = () => { closeOptions(); choosingFile = true; $('#import-file').click(); };
$('#import-file').oncancel = () => { choosingFile = false; };
$('#import-file').onchange = event => {
  choosingFile = false;
  const [file] = event.target.files;
  event.target.value = '';
  openFile(file);
};

// Dragging anything else over the page is somebody passing through, so only a
// drag carrying files is answered. Enter and leave fire once per element the
// pointer crosses, so they are counted rather than trusted one at a time.
let carried = 0;
const carriesFile = event => !state.readOnly && [...(event.dataTransfer?.types || [])].includes('Files');
const showDrop = on => { carried = on ? carried : 0; $('#drop').hidden = !on; };
addEventListener('dragenter', event => { if (carriesFile(event)) { carried += 1; showDrop(true); } });
// Without this the browser leaves the page and opens the file on its own.
addEventListener('dragover', event => { if (carriesFile(event)) event.preventDefault(); });
addEventListener('dragleave', event => {
  if (carriesFile(event) && (carried = Math.max(0, carried - 1)) === 0) showDrop(false);
});
addEventListener('drop', event => {
  if (!carriesFile(event)) return;
  event.preventDefault();
  showDrop(false);
  // One book is one decision, and a handful dropped together is not an
  // instruction to pick one. Nothing is read, and the reason stays on screen
  // rather than being wiped by the review it would have opened.
  const files = [...event.dataTransfer.files];
  if (files.length > 1) tell(`${files.length} files. Drop one book at a time.`);
  else openFile(files[0]);
});
$('#export').onclick = () => {
  closeOptions();
  const blob = new Blob([writeBookFile(state.records)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = '0xtagger-book.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
// One screen you read. It says where the names are going and what will be
// added; everything else it has to say, it says in a line. Nothing is chosen
// here, because asking to import was the choice — a row can be left out, and
// that is the whole of it.
let pending = null;
function showReview(on) {
  $('.book-panel').hidden = on;
  $('.book-heading').hidden = on;
  $('#review').hidden = !on;
  // A second import can arrive while one is being read. It waits rather than
  // interrupting, so closing this one is the moment to look again.
  if (!on) {
    pending = null;
    $('#review-rows').replaceChildren();
    $('#review-invalid').open = false;
    (compact.matches ? $('#options') : state.readOnly ? $('#search') : $('#import')).focus({ preventScroll: true });
    readPending().catch(tell);
  }
}
function review(records, { unnamed = 0, what = '' } = {}) {
  if (state.readOnly) return;
  // A file that named a network for nothing lands everywhere, and the network
  // is shown rather than asked about. Offering to change it is only honest
  // where the file itself said nothing either way.
  const scoped = records.some(item => item?.scope !== 'global');
  // The book these names were read against. Confirming sends it back, so a
  // switch between reading the screen and pressing the button is refused
  // rather than quietly redirected.
  pending = { records, unnamed, what, scoped, book: state.activeBook, page: 0, left: new Set(), badScope: '' };
  showReview(true);
  $('#review-scope').hidden = scoped || !records.length;
  reviewNetwork.reset();
  tell('');
  renderReview();
  if (pending) {
    $('#review .table-scroll').scrollTop = 0;
    $('#review h2').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}
function renderReview() {
  if (!pending) return;
  pending.retry = false;
  pending.name = state.bookName;
  $('#review-into').textContent = `Into ${state.bookName}${pending.what ? ` · ${pending.what}` : ''}`;
  // A network nobody can use is a correction to make, not a reason to throw
  // the screen away: the names stay on it and the button waits.
  let wanted;
  try { wanted = scoped(); pending.badScope = ''; }
  catch (error) { pending.badScope = error.message; }
  let outcome;
  try { outcome = reviewImport(wanted ?? pending.records, state.records); }
  catch (error) { tell(error); showReview(false); return; }
  // Left out by the row a name came in on. A position in a list that is worked
  // out again on every change names a different thing each time it changes.
  pending.choices = outcome.add;
  // Earlier exclusions can be hidden by a network choice or a newer sync.
  pending.selected = 0;
  for (const entry of pending.choices) if (!pending.left.has(entry.row)) pending.selected++;
  renderReviewPage();
  const said = [];
  if (outcome.kept) said.push(`${outcome.kept} name${outcome.kept === 1 ? '' : 's'} you already have ${outcome.kept === 1 ? 'was' : 'were'} kept`);
  if (pending.unnamed) said.push(`${pending.unnamed} unnamed row${pending.unnamed === 1 ? '' : 's'} skipped`);
  if (!outcome.add.length && !outcome.kept) said.unshift('No names to import');
  if (!outcome.add.length && outcome.kept && !outcome.invalid.length) said.unshift('All names are already in your book');
  $('#review-summary').textContent = said.length ? `${said.join('. ')}.` : '';
  const bad = $('#review-invalid');
  bad.hidden = !outcome.invalid.length;
  bad.querySelector('summary').textContent = `${outcome.invalid.length} row${outcome.invalid.length === 1 ? '' : 's'} could not be read`;
  const errors = document.createDocumentFragment();
  for (const item of outcome.invalid) {
    const line = document.createElement('li');
    line.textContent = `Row ${item.row}: ${item.reason[0].toLocaleLowerCase()}${item.reason.slice(1)}`;
    errors.append(line);
  }
  bad.querySelector('ul').replaceChildren(errors);
  $('#review-network').setAttribute('aria-invalid', String(Boolean(pending.badScope)));
  if (pending.badScope) $('#review-summary').textContent = pending.badScope;
  updateSelection();
}
// Only the visible part of a large file needs checksums and controls.
// The decision below always covers every page, including any exclusions.
const PAGE_SIZE = 100;
function renderReviewPage() {
  const { choices } = pending;
  pending.page = Math.max(0, Math.min(pending.page, Math.ceil(choices.length / PAGE_SIZE) - 1));
  const first = pending.page * PAGE_SIZE;
  const end = Math.min(first + PAGE_SIZE, choices.length);
  $('#review-pages').hidden = choices.length <= PAGE_SIZE;
  $('#review-pages span').textContent = `${(first + 1).toLocaleString()}–${end.toLocaleString()} of ${choices.length.toLocaleString()}`;
  $('#previous-page').disabled = first === 0;
  $('#next-page').disabled = end === choices.length;
  const focused = document.activeElement.closest('#review-rows tr')?.dataset.row;
  $('#review .table-scroll').hidden = !choices.length;
  $('#review-rows').replaceChildren(...choices.slice(first, end).map(entry => {
    const row = document.createElement('tr');
    row.dataset.row = entry.row;
    const name = document.createElement('td');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !pending.left.has(entry.row);
    const display = checksumAddress(entry.address);
    box.setAttribute('aria-label', `Import ${entry.tags[0]} on ${scopeName(entry.scope)}, ${display}`);
    box.onchange = () => {
      if (box.checked === !pending.left.has(entry.row)) return;
      if (box.checked) pending.left.delete(entry.row);
      else pending.left.add(entry.row);
      pending.selected += box.checked ? 1 : -1;
      updateSelection();
    };
    label.append(box, tagNames(entry, name));
    name.prepend(label);
    const at = document.createElement('td'); at.className = 'address';
    at.textContent = display;
    const where = document.createElement('td'); where.append(networkLabel(entry.scope));
    row.append(name, at, where);
    return row;
  }));
  if (focused) {
    const row = Array.from($('#review-rows').rows).find(row => row.dataset.row === focused);
    (row?.querySelector('input') || $('#cancel-import')).focus({ preventScroll: true });
  }
}
// A new page begins at the first name. The controls stay at the top to
// keep traversing pages possible without tabbing past every row.
function turnPage(delta) {
  const trigger = document.activeElement;
  pending.page += delta;
  renderReviewPage();
  $('#review .table-scroll').scrollTop = 0;
  if (trigger.disabled) $('#review-rows input').focus({ preventScroll: true });
}
$('#previous-page').onclick = () => turnPage(-1);
$('#next-page').onclick = () => turnPage(1);
// Excluding a single name does not change any of the other rows. Keep
// focus, scroll position and the checksums already on screen.
function updateSelection() {
  const { selected, choices } = pending;
  $('#confirm-import').textContent = selected
    ? `Import ${selected.toLocaleString()} name${selected === 1 ? '' : 's'}` : 'Nothing to import';
  $('#confirm-import').disabled = state.readOnly || busy || !selected || Boolean(pending.badScope);
  $('#select-all').hidden = !choices.length;
  $('#select-all span').textContent = choices.length > PAGE_SIZE
    ? `Select all ${choices.length.toLocaleString()}` : 'Select all';
  const all = $('#select-all input');
  all.checked = selected > 0 && selected === choices.length;
  all.indeterminate = selected > 0 && !all.checked;
}
$('#select-all input').onchange = event => {
  for (const entry of pending.choices) {
    if (event.target.checked) pending.left.delete(entry.row);
    else pending.left.add(entry.row);
  }
  for (const box of document.querySelectorAll('#review-rows input')) box.checked = event.target.checked;
  pending.selected = event.target.checked ? pending.choices.length : 0;
  updateSelection();
};
// What the file said, with the one network choice the screen offers applied to
// a file that named none. Recomputed before anything is written.
function scoped() {
  if (pending.scoped) return pending.records;
  const scope = reviewNetwork.read();
  if (scope === 'global') return pending.records;
  return pending.records.map(item => ({ ...item, scope }));
}
// A website was asked what names it keeps, and this is where they are read.
// The popup may be bringing them to a tab that is already open, so this page
// hears about them rather than only looking once while it was starting.
async function readPending() {
  if (!manageBooks || pending) return;
  const held = await rpc({ type: 'PendingImport' }).catch(() => null);
  if (held?.records?.length) review(held.records, { what: sourceName(held.records[0]?.source) });
}
watchPending(changes => {
  if (changes.pendingImport?.newValue) readPending().catch(tell);
});
$('#cancel-import').onclick = () => { if (!busy) { showReview(false); tell(''); } };
$('#confirm-import').onclick = async () => {
  if (busy || state.readOnly || !pending?.selected || pending.badScope) return;
  const review = pending;
  busy = true;
  render();
  $('#review').inert = true;
  $('#confirm-import').textContent = 'Importing…';
  try {
    const records = review.choices.filter(entry => !review.left.has(entry.row));
    const result = await rpc({ type: 'Import', records, book: review.book });
    if (pending !== review) return;
    showReview(false);
    tell(`${result.added.toLocaleString()} name${result.added === 1 ? '' : 's'} imported.`, true);
  } catch (error) {
    // The screen and what was left out stay exactly as they were; only the
    // comparison against the book is worth doing again.
    if (pending === review) {
      pending.retry = true;
      tell(error?.status === 409 ? 'Some names changed. Review and import again.' : error);
    }
    // Everything the wait disabled comes back, not only the review: the book
    // picker is switched off while a write is in flight and had nothing to
    // switch it on again.
  } finally {
    $('#review').inert = false;
    busy = false;
    render();
  }
};

tooltips();
watchBook(() => state, render);
try {
  const [, response] = await ready;
  render(response.state);
  await readPending();
} catch (error) { render(); tell(error); }
finally {
  // Opened from the popup's "19 more": the book lands on those nineteen.
  const asked = new URLSearchParams(location.search).get('q');
  if (asked) {
    if (manageBooks) history.replaceState(null, '', location.pathname);
    searchField.value = asked;
    search();
  }
  $('.book').hidden = false;
  if (pending || !touch.matches) (pending ? $('#review h2') : $('#search')).focus({ preventScroll: true });
  if (manageBooks && location.hash === '#connect') {
    history.replaceState(null, '', location.pathname);
    connect();
  }
}
// The hosted app asks at the instant it would reload. Keep drafts, file
// review, active lookups and the last good snapshot during outages intact.
return () => !editor && !busy && !pending && !choosingFile && !reading && !carried &&
  !state.error && !searchField.value && !networkFilter.value && !sourceFilter.value;
}
