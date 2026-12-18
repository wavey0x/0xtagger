import { $, emptyState, currentSnapshot, syncText, bookPicker, connectForm, dismissDialog, tooltips } from './ui.js';
import { parseAddress, recordKey, normalizeScope, readBookFile, reviewImport, sourceName, searchEntries, filterEntries } from './shared.js';
import { scopeName } from './networks.js';
import { checksumAddress } from './checksum.js';
import { createEditor, editorStyles } from './editor.js';
import { COPY_ICON, PENCIL_ICON, TRASH_ICON, confirmCopied } from './icons.js';

export async function startBook({ rpc, watchBook, watchPending = () => {}, watchSearch = () => {}, manageBooks = false }) {
let state = emptyState;
let busy = false;
let editor;
let entries = [];
let visibleRows = [];
let removal = null;
let addingTo = null;
const tell = (message, success = false) => {
  $('#message').classList.toggle('success', success);
  $('#message').textContent = message?.message || String(message || '');
};
const shadow = $('#editor-host').attachShadow({ mode: 'open' });
// Paint the saved book once, rather than an unfinished shell and an empty book.
const ready = Promise.all([editorStyles(shadow), rpc({ type: 'State' })]);
const theme = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => $('#editor-host').toggleAttribute('data-dark', theme.matches);
theme.addEventListener('change', applyTheme); applyTheme();
const setup = manageBooks && connectForm({ container: $('#server'), state: () => state, created: render,
  busy: value => { busy = value; render(); }, error: tell,
});
const picker = manageBooks ? bookPicker({
  connect: () => setup.open(),
  // One field is not worth a dialog: the book is made and its row opens on its
  // own name. A refusal — twenty books already — lands where every other one
  // does, on the page behind the menu.
  create: async () => {
    try { const { book } = await rpc({ type: 'AddBook', name: '', storage: { kind: 'device' } }); tell(''); return book; }
    catch (error) { tell(error); throw error; }
  },
  choose: async book => {
    try { await rpc({ type: 'Use', book }); tell(''); } catch (error) { tell(error); }
  },
  // A refused name is reported in the row being typed in, so the picker keeps it.
  rename: async (book, name) => { await rpc({ type: 'RenameBook', book, name }); tell(''); },
}) : () => {};
$('#location').closest('.connection-line').hidden = !manageBooks;
function render(next = state) {
  if (!currentSnapshot(next, state)) return;
  const switched = next.activeBook !== state.activeBook;
  const updated = switched || next.records !== state.records || next.readOnly !== state.readOnly;
  if (switched) { $('#search').value = ''; limit = SHOWN; tell(''); }
  if (updated) indexBook(next, switched || next.readOnly !== state.readOnly);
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
  $('#remove-book').disabled = busy || state.books.length < 2;
  $('#remove-book').dataset.tip = state.books.length < 2 ? '0xtagger keeps at least one address book.' : 'Remove this address book';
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
}
const keyOf = record => recordKey(record.address, record.scope);
function indexBook(next, reset) {
  const count = new Set(next.records.map(record => record.address)).size;
  $('#count').textContent = `${count.toLocaleString()} address${count === 1 ? '' : 'es'}`;
  // Reading a new revision should leave unrelated rows, their checksums
  // and any copy feedback alone. Cache only rows the user has visited.
  const previous = new Map();
  if (!reset) for (const entry of entries) if (entry.row) previous.set(keyOf(entry.record), entry);
  entries = searchEntries(next.records);
  for (const entry of entries) {
    const held = previous.get(keyOf(entry.record));
    if (held && held.record.version === entry.record.version) entry.row = held.row;
  }
  entries.sort((one, two) => one.record.tags[0].localeCompare(two.record.tags[0]) ||
    one.record.address.localeCompare(two.record.address) || one.record.scope.localeCompare(two.record.scope));
}
async function edit(address, scope = 'global', trigger) {
  if (state.readOnly) return;
  if (editor && !(await editor.leave())) return;
  if (editor) return;
  const book = state.activeBook;
  const index = visibleRows.indexOf(trigger?.closest('tr'));
  shadow.host.classList.add('editing');
  editor = createEditor(shadow, { address, scope, state, modal: true, descriptions: true,
    save: draft => rpc({ type: 'Save', draft }),
    close: () => {
      editor = null;
      shadow.replaceChildren();
      shadow.host.classList.remove('editing');
      // A save can re-sort the book, remove this row or replace its button.
      // Keep the reader on that wallet and network, or on the next result.
      let back;
      if (book === state.activeBook && !state.readOnly) {
        if (!trigger) back = $('#add-address');
        else {
          const row = visibleRows.find(item => item.dataset.key === recordKey(address, scope));
          back = (row || visibleRows[Math.min(index, visibleRows.length - 1)])?.querySelector('.record');
        }
      }
      (back || $('#search')).focus();
    },
  });
}
function tagNames(record) {
  const label = document.createElement('strong');
  label.dir = 'auto';
  label.textContent = record.tags[0];
  if (record.tags.length > 1) {
    const aliases = document.createElement('span');
    aliases.textContent = record.tags.slice(1).join(' · ');
    label.append(aliases);
  }
  return label;
}
function bookRow(record) {
  const displayAddress = checksumAddress(record.address);
  const row = document.createElement('tr');
  row.dataset.key = keyOf(record);
  row.innerHTML = '<td class="tag-cell"><button class="record"></button></td><td class="address-cell"><div class="address-value"><code class="address-full"></code><code class="address-short" aria-hidden="true"></code></div></td><td class="network-cell"></td><td class="source-cell"></td>';
  const open = row.querySelector('.record');
  const label = tagNames(record);
  if (state.readOnly) {
    label.dataset.tip = displayAddress;
    open.replaceWith(label);
    if (record.description) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Description';
      details.append(summary, record.description);
      label.after(details);
    }
  } else {
    open.innerHTML = PENCIL_ICON;
    open.prepend(label);
    open.dataset.tip = displayAddress;
    open.setAttribute('aria-label', `Edit tags for ${record.tags.join(', ')} on ${scopeName(record.scope)}, ${displayAddress}`);
    open.onclick = () => edit(record.address, record.scope, open);
  }
  row.querySelector('.address-full').textContent = displayAddress;
  row.querySelector('.address-short').textContent = `${displayAddress.slice(0, 8)}…${displayAddress.slice(-4)}`;
  row.querySelector('.address-cell').setAttribute('aria-label', displayAddress);
  row.querySelector('.network-cell').textContent = scopeName(record.scope);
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
      row.classList.add('show-full-address');
      const range = document.createRange(); range.selectNodeContents(row.querySelector('.address-full'));
      getSelection().removeAllRanges(); getSelection().addRange(range);
      tell('Address selected. Copy it with your keyboard.');
    }
  };
  row.querySelector('.address-value').append(copy);
  return row;
}
// A screenful at a time. Building a row for every address in a large book
// costs seconds and shows nobody anything: searching is how you find one.
const SHOWN = 250;
let limit = SHOWN;
function search() {
  const query = $('#search').value.trim();
  const matches = query ? filterEntries(entries, query) : entries;
  const rows = matches.slice(0, limit).map(entry => entry.row ||= bookRow(entry.record));
  if (rows.length !== visibleRows.length || rows.some((row, index) => row !== visibleRows[index])) {
    const current = document.activeElement;
    const key = current.closest('#results tr')?.dataset.key;
    const results = $('#results');
    if (rows.length > visibleRows.length && visibleRows.every((row, i) => row === rows[i])) {
      results.append(...rows.slice(visibleRows.length));
    } else {
      results.replaceChildren(...rows);
      if (key) {
        const row = rows.find(item => item.dataset.key === key);
        const button = row?.querySelector(current.matches('.copy') ? '.copy' : '.record');
        (button || $('#search')).focus({ preventScroll: true });
      }
    }
    visibleRows = rows;
  }
  $('.records-table').hidden = !matches.length;
  $('#empty').hidden = Boolean(matches.length);
  if (!matches.length) $('#empty p').textContent = state.records.length ? 'No matches found.' : 'No addresses tagged yet.';
  // A search that found nothing is not the moment to explain importing.
  $('#empty-hint').hidden = state.readOnly || Boolean(state.records.length);
  $('#clear-search').hidden = !state.records.length;
  // A book that opens with nothing in it, beside the one left behind holding
  // something, offers to carry those names over — here, where the emptiness
  // is, rather than in a dialog that has to be answered. It waits, it never
  // interrupts, and it goes when either half stops being true, so there is no
  // dismissal to remember and nothing to nag with.
  const carry = !state.readOnly && !state.records.length && state.cameFrom?.count ? state.cameFrom : null;
  $('#copy-in').hidden = Boolean(state.records.length) || !carry;
  if (carry) {
    const many = carry.count;
    $('#copy-in').textContent = busy ? 'Copying…'
      : `Copy ${many.toLocaleString()} address${many === 1 ? '' : 'es'} from ${carry.name}`;
    $('#copy-in').disabled = busy;
  }
  $('#shown').hidden = matches.length <= limit;
  $('#shown span').textContent = `Showing ${rows.length.toLocaleString()} of ${matches.length.toLocaleString()}`;
}
$('#more').onclick = () => {
  const first = visibleRows.length;
  limit += SHOWN;
  search();
  visibleRows[first]?.querySelector('.record, .copy').focus({ preventScroll: true });
};
$('#clear-search').onclick = () => {
  $('#search').value = '';
  newSearch();
  $('#search').focus();
};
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
  // The toolbar stays in reach in a long book. A new query starts at its
  // first result even if the previous one was scrolled a long way down.
  const panel = $('.book-panel');
  const top = panel.getBoundingClientRect().top;
  if (top < 0) window.scrollBy(0, top);
  limit = SHOWN;
  search();
}
$('#search').oninput = newSearch;
watchSearch(query => {
  $('#search').value = query;
  history.replaceState(null, '', query ? `${location.pathname}?q=${encodeURIComponent(query)}` : location.pathname);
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
$('#remove-book').innerHTML = TRASH_ICON;
// Only a book kept here is destroyed by this, so only that one is typed out
// first. Forgetting a book a server holds is undone by pasting its link again.
const typed = () => $('#remove-name').value.trim() === removal?.name;
$('#remove-name').oninput = () => { $('#confirm-remove').disabled = !typed(); };
$('#remove-name').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && typed()) $('#confirm-remove').click(); };
$('#remove-book').onclick = () => {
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
};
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
  addingTo = null;
  addDialog.close(); $('#manual-form').reset();
  $('#manual-form [type="submit"]').disabled = false;
  $('#manual-form [aria-invalid]')?.removeAttribute('aria-invalid');
  $('#address-error').textContent = '';
  (state.readOnly ? $('#search') : $('#add-address')).focus({ preventScroll: true });
};
dismissDialog(addDialog, closeAdd);
$('#close-add').onclick = closeAdd; $('#cancel-add').onclick = closeAdd;
$('#add-address').onclick = () => {
  addingTo = { id: state.activeBook, name: state.bookName };
  addDialog.showModal();
  $('#manual-address').focus();
};
$('#manual-address').onchange = () => {
  const address = parseAddress($('#manual-address').value.trim());
  if (address) $('#manual-address').value = checksumAddress(address);
};
$('#manual-form').onsubmit = event => {
  event.preventDefault();
  if (!addingTo || addingTo.id !== state.activeBook || state.readOnly) return;
  let field = $('#manual-address');
  $('#manual-form [aria-invalid]')?.removeAttribute('aria-invalid');
  try {
    const address = parseAddress(field.value.trim());
    if (!address) throw new Error('Paste a full hexadecimal Ethereum address.');
    field = $('#network');
    const id = field.value.trim();
    const scope = id ? normalizeScope(`eip155:${id}`) : 'global';
    closeAdd(); edit(address, scope); tell('');
  } catch (error) {
    $('#address-error').textContent = error.message;
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }
};
$('#manual-form').oninput = event => {
  if (!event.target.hasAttribute('aria-invalid')) return;
  event.target.removeAttribute('aria-invalid');
  if (!$('#manual-form [type="submit"]').disabled) $('#address-error').textContent = '';
};
$('#refresh').onclick = async () => {
  $('#refresh').disabled = true; $('#refresh').setAttribute('aria-busy', 'true');
  try {
    const result = await rpc({ type: 'Refresh' });
    render({ ...state, syncedAt: result?.syncedAt ?? state.syncedAt });
    tell('');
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
  try {
    const text = await file.text();
    if (book !== state.activeBook || state.readOnly) return tell('The address book changed. Open the file again to review it.');
    if (pending || busy) return tell('Finish the current import before opening another file.');
    const { records, unnamed } = readBookFile(text);
    review(records, { unnamed, what: file.name });
  } catch (error) {
    tell(error instanceof SyntaxError ? 'That file is not a 0xtagger export or a Safe address book.' : error);
  }
}
$('#import').onclick = () => $('#import-file').click();
$('#import-file').onchange = event => {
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
  const blob = new Blob([JSON.stringify({ records: state.records }, null, 2) + '\n'], { type: 'application/json' });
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
    (state.readOnly ? $('#search') : $('#import')).focus({ preventScroll: true });
    readPending().catch(tell);
  }
}
function review(records, { unnamed = 0, what = '' } = {}) {
  if (state.readOnly) return;
  // A file that named a network for nothing lands everywhere, and the network
  // is shown rather than asked about. Offering to change it is only honest
  // where the file itself said nothing either way.
  const scoped = records.some(item => item?.scope && item.scope !== 'global');
  // The book these names were read against. Confirming sends it back, so a
  // switch between reading the screen and pressing the button is refused
  // rather than quietly redirected.
  pending = { records, unnamed, what, scoped, book: state.activeBook, page: 0, left: new Set(), badScope: '' };
  showReview(true);
  $('#review-scope').hidden = scoped || !records.length;
  $('#review-network').value = '';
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
  bad.querySelector('ul').replaceChildren(...outcome.invalid.map(item => {
    const line = document.createElement('li');
    line.textContent = `Row ${item.row}: ${item.reason[0].toLocaleLowerCase()}${item.reason.slice(1)}`;
    return line;
  }));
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
    const name = document.createElement('td'); name.append(tagNames(entry));
    const at = document.createElement('td'); at.className = 'address';
    at.textContent = checksumAddress(entry.address);
    const where = document.createElement('td'); where.textContent = scopeName(entry.scope);
    const drop = document.createElement('td');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'quiet drop';
    const reflect = () => {
      const out = pending.left.has(entry.row);
      row.toggleAttribute('data-left-out', out);
      button.textContent = out ? 'Put back' : 'Leave out';
      button.setAttribute('aria-label', `${button.textContent} ${entry.tags[0]}`);
    };
    reflect();
    button.onclick = () => {
      if (!pending.left.delete(entry.row)) pending.left.add(entry.row);
      reflect();
      updateSelection();
    };
    drop.append(button);
    row.append(name, at, where, drop);
    return row;
  }));
  if (focused) {
    const row = Array.from($('#review-rows').rows).find(row => row.dataset.row === focused);
    (row?.querySelector('button') || $('#cancel-import')).focus({ preventScroll: true });
  }
}
// A new page begins at the first name. The controls stay at the top to
// keep traversing pages possible without tabbing past every row.
function turnPage(delta) {
  const trigger = document.activeElement;
  pending.page += delta;
  renderReviewPage();
  $('#review .table-scroll').scrollTop = 0;
  if (trigger.disabled) $('#review-rows .drop').focus({ preventScroll: true });
}
$('#previous-page').onclick = () => turnPage(-1);
$('#next-page').onclick = () => turnPage(1);
// Excluding a single name does not change any of the other rows. Keep
// focus, scroll position and the checksums already on screen.
function updateSelection() {
  const rows = pending.choices.filter(entry => !pending.left.has(entry.row));
  $('#confirm-import').textContent = rows.length
    ? `Import ${rows.length.toLocaleString()} name${rows.length === 1 ? '' : 's'}` : 'Nothing to import';
  $('#confirm-import').disabled = state.readOnly || busy || !rows.length || Boolean(pending.badScope);
  pending.ready = rows;
}
// What the file said, with the one network choice the screen offers applied to
// a file that named none. Recomputed before anything is written.
function scoped() {
  const id = $('#review-network').value.trim();
  if (pending.scoped || !id) return pending.records;
  const scope = normalizeScope(`eip155:${id}`);
  return pending.records.map(item => ({ ...item, scope }));
}
$('#review-network').oninput = () => { tell(''); renderReview(); };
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
  if (busy || state.readOnly || !pending?.ready?.length || pending.badScope) return;
  const review = pending;
  busy = true;
  render();
  $('#review').inert = true;
  $('#confirm-import').textContent = 'Importing…';
  try {
    const result = await rpc({ type: 'Import', records: review.ready, book: review.book });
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
  if (asked) { $('#search').value = asked; search(); }
  $('.book').hidden = false;
  (pending ? $('#review h2') : $('#search')).focus({ preventScroll: true });
}
}
