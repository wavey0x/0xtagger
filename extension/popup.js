import { hostPermission, normalizeScope, parseAddress } from './shared.js';
import { appearancePanel } from './appearance.js';
import { $, rpc, emptyState, currentSnapshot, syncText, bookPicker, connectForm, watchBook, tooltips } from './ui.js';
import { quickNetworks, scopeName } from './networks.js';
import { checksumAddress } from './checksum.js';
import { CLOSE_ICON, COPY_ICON, PENCIL_ICON, confirmCopied, resetCopy } from './icons.js';

let state = emptyState;
let sites = {};
let tab;
let siteURL;
let busy = false;
let siteBusy = false;
let hasAccess = false;
let health = null;
let counts;
let countsPort;
let checkingTimer;
let timedOut = false;
let siteError = '';
let resultsQuery = '';
let recordsByAddress;
let editor = null;
let reloadNeeded = false;
const shadow = $('#editor-host').attachShadow({ mode: 'open' });
let editorReady;
const bookSearch = new BroadcastChannel('0xtagger-book-search');
const theme = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => $('#editor-host').toggleAttribute('data-dark', theme.matches);
theme.addEventListener('change', applyTheme); applyTheme();
const tell = error => { $('#message').textContent = error?.message || String(error || ''); };
const node = (tag, className, value) => {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined) item.textContent = value;
  return item;
};
const shortAddress = address => `${address.slice(0, 8)}…${address.slice(-6)}`;

async function edit(address, scope) {
  const book = state.activeBook;
  try {
    const { createEditor, editorStyles } = await import('./editor.js');
    await (editorReady ??= editorStyles(shadow));
    if (state.readOnly || state.activeBook !== book || editor) return;
    $('#home').hidden = true;
    $('#editor-host').hidden = false;
    tell('');
    editor = createEditor(shadow, { address, scope, state, popup: true,
      save: draft => rpc({ type: 'Save', draft }),
      close: () => {
        editor = null;
        shadow.replaceChildren();
        $('#editor-host').hidden = true;
        $('#home').classList.add('returning');
        $('#home').hidden = false;
        renderFinder();
        $('#lookup').focus();
        rpc({ type: 'State' }).then(result => render(result.state)).catch(tell);
      },
    });
    editor.focus();
  } catch (error) {
    $('#editor-host').hidden = true;
    $('#home').hidden = false;
    tell(error);
  }
}

function renderExact(address, output) {
  const found = [...(recordsByAddress.get(address) || [])]
    .sort((a, b) => (a.scope === 'global' ? -1 : b.scope === 'global' ? 1 : scopeName(a.scope).localeCompare(scopeName(b.scope))));
  $('#lookup-status').textContent = found.length ? 'Saved names for this address.' : 'No saved names for this address.';
  if (found.length) {
    const group = node('div', 'lookup-detail');
    // A network name takes precedence over the default there. The rows are
    // separate edits, but one group, and the address already occupies the field.
    for (const record of found) {
      group.append(resultRow(record, {
        others: record.tags.length - 1,
        scope: record.scope === 'global' ? (found.length > 1 ? 'Other networks' : 'All networks') : scopeName(record.scope),
        action: state.readOnly ? '' : 'Edit tags',
        open: state.readOnly ? null : () => edit(address, record.scope),
      }));
    }
    output.append(group);
    return;
  }
  if (state.readOnly) {
    output.append(node('p', 'lookup-hint', 'No saved names for this address. This book is read only.'));
    return;
  }
  // A pasted address has no reliable chain context, unlike a name read from a
  // website. The global choice is explicit before a new record is written.
  const controls = node('div', 'add-controls');
  controls.dataset.address = address;
  controls.dataset.book = state.activeBook;
  const select = node('select');
  select.setAttribute('aria-label', 'Where new tags apply');
  for (const [value, label] of [['global', 'All networks'], ...quickNetworks.map(network => [`eip155:${network.chain}`, network.name]), ['custom', 'Other chain…']]) {
    const option = node('option', '', label); option.value = value; select.append(option);
  }
  const chain = node('input', 'add-chain');
  chain.inputMode = 'numeric'; chain.placeholder = 'Chain ID'; chain.setAttribute('aria-label', 'Chain ID');
  chain.hidden = true;
  chain.autocomplete = 'off';
  const add = node('button', 'primary', 'Add tags');
  add.type = 'button';
  const error = node('p', 'lookup-error');
  error.setAttribute('role', 'alert');
  function clearError() {
    error.textContent = '';
    chain.removeAttribute('aria-invalid');
  }
  select.onchange = () => {
    clearError();
    chain.hidden = select.value !== 'custom';
    if (!chain.hidden) chain.focus();
  };
  chain.oninput = clearError;
  chain.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add.click(); }
  };
  add.onclick = () => {
    try {
      const scope = select.value === 'custom' ? normalizeScope(`eip155:${chain.value.trim()}`) : select.value;
      error.textContent = '';
      edit(address, scope);
    } catch (failure) {
      chain.setAttribute('aria-invalid', 'true');
      error.textContent = failure.message;
      chain.focus();
    }
  };
  controls.append(select, add); output.append(controls, chain, error);
}

function copyButton(display, className = 'quiet copy') {
  const copy = node('button', className);
  copy.type = 'button'; copy.innerHTML = COPY_ICON;
  copy.setAttribute('aria-label', `Copy ${display}`);
  return copy;
}

function resultRow(record, { name = record.tags[0], others = 0, address = '', note = '', scope = '', action = '', open }) {
  const row = node('div', 'lookup-row');
  row.dataset.key = address ? record.address : record.scope;
  const item = node(open ? 'button' : 'div', 'lookup-item');
  if (open) item.type = 'button';
  item.dataset.tip = name;
  const head = node('span', 'lookup-name');
  head.append(node('strong', '', name));
  if (others > 0) head.append(node('span', 'more-count', `+${others}`));
  item.append(head);
  if (address || note || scope) {
    const under = node('small');
    // A long primary name must never push the address or chain out of view.
    if (address) under.append(node('span', 'hex', address));
    if (scope) under.append(node('span', '', address ? '· ' + scope : scope));
    if (note) under.append(node('span', 'lookup-alias', note));
    item.append(under);
  }
  if (action) {
    const icon = node('span', 'lookup-action');
    icon.innerHTML = PENCIL_ICON;
    icon.setAttribute('aria-hidden', 'true');
    item.append(icon);
  }
  item.setAttribute('aria-label',
    [name, note, scope, others > 0 ? `and ${others} more` : '', address, action || (open ? 'Show address details' : '')]
      .filter(Boolean).join(', '));
  item.onclick = open;
  item.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); returnToSearch(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = [...$('#lookup-result').querySelectorAll('button.lookup-item')];
      const next = items.indexOf(item) + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) $('#lookup').focus();
      else items[next]?.focus();
    }
  };
  row.append(item);
  if (address) {
    const display = checksumAddress(record.address);
    const copy = copyButton(display, 'quiet lookup-copy');
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(display); confirmCopied(copy, `Copied ${display}`); }
      catch { tell('Copy was refused. Open the address to copy it.'); }
    };
    row.append(copy);
  }
  return row;
}

// Count distinct wallets, but only keep the five results the popup shows.
// Each network competes with the other names for that wallet first.
const names = new WeakMap();
function bestMatches(query) {
  const winners = [];
  let count = 0;
  const compare = (a, b) => a.rank - b.rank || a.record.tags[0].localeCompare(b.record.tags[0]) ||
    a.record.address.localeCompare(b.record.address);
  for (const [address, records] of recordsByAddress) {
    const addressRank = address.startsWith(query) ? 2 : address.includes(query) ? 4 : 5;
    let choice;
    for (const record of records) {
      if (!names.has(record)) names.set(record, record.tags.map(tag => tag.toLocaleLowerCase()));
      const tags = names.get(record);
      let rank = 5, index = 0;
      for (let i = 0; i < tags.length; i++) {
        const tag = tags[i];
        const score = tag === query ? 0 : tag.startsWith(query) ? 1 : tag.includes(query) ? 3 : 5;
        if (score < rank) { rank = score; index = i; }
        if (!rank) break;
      }
      rank = Math.min(rank, addressRank);
      if (rank === 5) continue;
      const match = { record, rank, name: record.tags[index] };
      if (!choice || compare(match, choice) < 0) choice = match;
    }
    if (!choice) continue;
    count++;
    if (winners.length === 5 && compare(choice, winners[4]) >= 0) continue;
    const before = winners.findIndex(item => compare(choice, item) < 0);
    winners.splice(before < 0 ? winners.length : before, 0, choice);
    if (winners.length > 5) winners.pop();
  }
  return { winners, count };
}

function renderFinder(step = '') {
  const input = $('#lookup');
  const output = $('#lookup-result');
  // A deliberate step into a wallet or back to results gets motion.
  // Filtering while typing and receiving a sync stay still.
  output.dataset.step = step;
  const value = input.value.trim();
  $('#lookup-clear').hidden = !input.value;
  const address = parseAddress(value);
  input.rows = address ? 2 : 1;
  $('.brand').hidden = Boolean(resultsQuery);
  $('#results-back').hidden = !resultsQuery;
  $('.site').hidden = !siteURL || Boolean(value);
  const copy = $('#lookup-copy');
  if (copy.dataset.address !== address) resetCopy(copy);
  copy.dataset.address = address || '';
  copy.hidden = !address;
  // An unrelated sync must not interrupt a custom chain being entered.
  if (value && state.activeBook && !recordsByAddress) {
    recordsByAddress = Map.groupBy(state.records, record => record.address);
  }
  const adding = output.querySelector('.add-controls');
  if (address && !state.readOnly && adding?.dataset.address === address &&
      adding.dataset.book === state.activeBook && !recordsByAddress.has(address)) return;
  output.replaceChildren();
  // A paste can beat the first snapshot. Until it arrives we cannot say
  // whether the address is new or whether this book permits edits.
  if (!state.activeBook) {
    if (value) output.append(node('p', 'lookup-hint', 'Checking address book…'));
    return;
  }
  if (!value) {
    $('#lookup-status').textContent = '';
    // The placeholder has already said what this takes. Only a book with
    // nothing in it needs a word, because it has nothing else to show.
    if (!state.records.length) output.append(node('p', 'lookup-hint', state.readOnly
      ? 'No tags yet in this read-only book.' : 'No tags yet. Paste an address to add one.'));
    return;
  }
  if (address) { renderExact(address, output); return; }
  const query = value.toLocaleLowerCase();
  // This field promises names and addresses. Source and scope metadata stay
  // searchable in the full book, where those columns explain their matches.
  const { winners, count } = bestMatches(query);
  if (!count) {
    $('#lookup-status').textContent = 'No matches.';
    output.append(node('p', 'lookup-hint',
      !state.readOnly && value.startsWith('0x') ? 'Paste the full address to add it' : 'No matches'));
    return;
  }
  const list = node('div', 'lookup-list');
  $('#lookup-status').textContent = `${count} ${count === 1 ? 'address' : 'addresses'} found.`;
  for (const { record, name } of winners) {
    const where = record.scope === 'global'
      ? ((recordsByAddress.get(record.address)?.length || 0) > 1 ? 'Other networks' : 'All networks')
      : scopeName(record.scope);
    list.append(resultRow(record, {
      name,
      others: record.tags.length - 1,
      address: shortAddress(checksumAddress(record.address)),
      note: name === record.tags[0] ? '' : record.tags[0],
      scope: where,
      open: () => {
        resultsQuery = input.value;
        input.value = checksumAddress(record.address);
        renderFinder('detail'); input.focus();
      },
    }));
  }
  output.append(list);
  if (count > winners.length) {
    // A way to the rest, rather than a sentence about there being more.
    const more = node('button', 'quiet lookup-more', `${count - winners.length} more`);
    more.type = 'button';
    more.setAttribute('aria-label', `Open ${count - winners.length} more matching addresses in the book`);
    more.onclick = () => openBook(value).catch(tell);
    output.append(more);
  }
}
const setup = connectForm({ container: $('#server'), state: () => state, created: render,
  busy: value => { busy = value; render(); }, error: tell,
  visible: open => {
    if (!open) $('#home').classList.add('returning');
    $('#home').hidden = open;
    tell('');
  },
});
const picker = bookPicker({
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
});
function render(next = state) {
  if (!currentSnapshot(next, state)) return;
  const switched = next.activeBook !== state.activeBook;
  const updated = switched || next.records !== state.records || next.readOnly !== state.readOnly;
  if (next.records !== state.records) recordsByAddress = null;
  state = next;
  picker(state);
  if (editor) editor.updateState(state);
  $('#location').disabled = busy || !state.activeBook;
  renderSync();
  renderHealth();
  if (!updated) return;
  const active = document.activeElement;
  const row = active.closest('.lookup-row');
  renderFinder();
  if (row && !row.isConnected) {
    const replacement = !switched && [...document.querySelectorAll('.lookup-row')].find(item => item.dataset.key === row.dataset.key);
    const button = replacement && replacement.querySelector(active.matches('.lookup-copy') ? '.lookup-copy' : 'button.lookup-item');
    (button || $('#lookup')).focus({ preventScroll: true });
  } else if (!active.isConnected) $('#lookup').focus({ preventScroll: true });
}
function renderSync() {
  const sync = $('#sync');
  const where = busy ? 'Connecting…' : syncText(state) || (state.activeBook ? 'On this device' : '');
  sync.textContent = state.readOnly ? 'Read only · ' + where : where;
  sync.dataset.tip = state.error || '';
  sync.dataset.offline = String(Boolean(state.error));
}
// A port lives only as long as the popup. The site's switch reflects the
// grant and setting independently of whether this document has been scanned.
function watchPage(ready) {
  if (!ready) {
    countsPort?.disconnect();
    countsPort = counts = null;
    return;
  }
  if (countsPort) return;
  const port = chrome.tabs.connect(tab.id, { name: 'popup-counts', frameId: 0 });
  countsPort = port;
  port.onMessage.addListener(value => {
    if (port !== countsPort) return;
    counts = value;
    renderHealth();
  });
  port.onDisconnect.addListener(() => {
    // A closed or navigating tab may have no listener yet.
    void chrome.runtime.lastError;
    if (port !== countsPort) return;
    counts = null;
    timedOut = true;
    renderHealth();
  });
}
function pageSummary({ total, tagged, hidden }) {
  if (!total) return 'No wallet addresses found';
  const wallets = total === 1 ? 'wallet' : 'wallets';
  if (!tagged && !hidden) return total + ' ' + wallets + ' found · No matching tags';
  return tagged + ' of ' + total + ' ' + wallets + ' tagged' + (hidden ? ' · ' + hidden + ' hidden' : '');
}
function siteSummary(enabled, reload, paused, known) {
  if (siteBusy) return enabled ? 'Turning off…' : 'Requesting site access…';
  if (siteError) return siteError;
  if (!enabled) return hasAccess ? 'Tags off on this site' : 'Turn on to request site access';
  if (reload) return 'Tagging paused · Reload needed';
  if (paused) return 'Tagging paused on this page';
  if (known) return pageSummary(counts);
  return timedOut ? 'Couldn’t check this page' : 'Checking this page…';
}
function renderHealth() {
  const enabled = Boolean(siteURL && sites[siteURL.origin]);
  const current = enabled && health?.origin === siteURL.origin ? health : null;
  const reload = reloadNeeded || current?.status === 'reload';
  const paused = current?.status === 'stale';
  $('#adapter-warning').hidden = !reload;
  $('#appearance').hidden = reloadNeeded;
  $('#site-toggle').setAttribute('aria-checked', String(enabled));
  $('#site-toggle').disabled = siteBusy;
  $('#site-toggle').setAttribute('aria-busy', String(siteBusy));
  $('#site-toggle').dataset.tip = enabled ? 'Show the website originals again' : 'Allow 0xtagger to show tags on this site';
  watchPage(current?.status === 'ready' && !reload);
  const known = counts && counts.book === state.activeBook;
  const checking = enabled && !paused && !reload && !known && !siteBusy;
  if (!checking) {
    clearTimeout(checkingTimer);
    checkingTimer = null;
    timedOut = false;
  } else if (!checkingTimer) {
    checkingTimer = setTimeout(() => { timedOut = true; renderHealth(); }, 3500);
  }
  const status = $('#site-status');
  status.classList.toggle('tagged', Boolean(known && counts.tagged));
  status.classList.toggle('warning', Boolean(paused || timedOut || reload || siteError));
  status.textContent = siteSummary(enabled, reload, paused, known);
  $('#retry').hidden = !enabled || reload || !(paused || timedOut || siteError);
  // Only a website that keeps names of its own has any to bring in, and only
  // once it has been turned on. Everywhere else the row is not there at all.
  const offers = !reload && !state.readOnly && current?.imports && current.status === 'ready';
  $('#import-site').hidden = !offers;
  $('#import-site').disabled = busy || siteBusy;
  if (offers) $('#import-site').textContent = `Import names from ${current.adapter}`;
}
async function openBook(query = '') {
  const page = chrome.runtime.getURL('book.html');
  // The book opens on what was being searched, so "19 more" means these
  // nineteen rather than everything.
  const url = query ? `${page}?q=${encodeURIComponent(query)}` : page;
  // documentUrls matches whole URLs, and this one may carry a query, so the
  // book tab is found by its page rather than by a pattern.
  const open = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const book = open.find(context => context.documentUrl?.startsWith(page));
  if (book) {
    await chrome.tabs.update(book.tabId, { active: true });
    await chrome.windows.update(book.windowId, { focused: true });
    // Reusing the live page keeps an unfinished edit or import review intact.
    if (query) bookSearch.postMessage({ tabId: book.tabId, query });
  } else await chrome.tabs.create({ url });
}
async function enable(enabled) {
  // Both asked for before anything is awaited: Chrome grants access only while
  // the click that asked for it is still the reason, and the first await ends
  // that. The note goes with the question rather than after the answer, because
  // this popup may not be here when the answer arrives.
  if (!siteURL || siteBusy) return;
  const origin = siteURL.origin;
  const pending = enabled && rpc({ type: 'Enabling', tabId: tab.id, origin }).catch(() => {});
  siteBusy = true;
  siteError = '';
  try {
    const asked = enabled && chrome.permissions.request({ origins: [hostPermission(origin)] });
    renderHealth();
    if (enabled) {
      hasAccess = await asked;
      if (!hasAccess) throw new Error('Access declined. Turn on to try again.');
    }
    await pending;
    sites = (await rpc({ type: 'Site', tabId: tab.id, origin, enabled })).sites;
    if (!enabled) health = null;
  } catch (error) {
    siteError = error.message;
    if (enabled) {
      await pending;
      await rpc({ type: 'CancelEnabling', origin }).catch(() => {});
    }
  } finally { siteBusy = false; renderHealth(); }
}
$('#site-toggle').onclick = () => enable(!sites[siteURL?.origin]);
async function checkAccess() {
  if (!siteURL) return;
  const granted = await chrome.permissions.contains({ origins: [hostPermission(siteURL.origin)] });
  if (siteBusy) return;
  hasAccess = granted;
  if (!granted) {
    delete sites[siteURL.origin];
    health = null;
  }
  renderHealth();
}
chrome.permissions.onRemoved.addListener(() => checkAccess().catch(tell));
function returnToSearch(clear = false) {
  const input = $('#lookup');
  input.value = clear ? '' : resultsQuery;
  resultsQuery = '';
  renderFinder(input.value ? 'back' : ''); input.focus();
}
$('#results-back').onclick = () => returnToSearch();
$('#lookup').oninput = event => {
  const input = event.target;
  if (input.value.includes('\n')) input.value = input.value.replaceAll('\n', ' ').trim();
  resultsQuery = '';
  renderFinder();
};
$('#lookup-copy').innerHTML = COPY_ICON;
$('#lookup-copy').onclick = async () => {
  const address = parseAddress($('#lookup').value.trim());
  if (!address) return;
  const display = checksumAddress(address);
  const current = () => parseAddress($('#lookup').value.trim()) === address;
  try {
    await navigator.clipboard.writeText(display);
    if (current()) confirmCopied($('#lookup-copy'), 'Address copied');
  }
  catch {
    if (!current()) return;
    $('#lookup').value = display;
    $('#lookup').focus(); $('#lookup').select();
    tell('Address selected. Copy it with your keyboard.');
  }
};
$('#lookup').onkeydown = event => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'ArrowDown') {
    const first = $('#lookup-result button.lookup-item');
    if (first) { event.preventDefault(); first.focus(); }
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    $('#lookup-result button.lookup-item, #lookup-result .add-controls button')?.click();
  }
};
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('#location-menu:popover-open')) return;
  if (!$('#look').hidden) { event.preventDefault(); appearance.close(); }
  else if (!$('#home').hidden && $('#lookup').value) { event.preventDefault(); returnToSearch(); }
});
$('#lookup-clear').innerHTML = CLOSE_ICON;
$('#lookup-clear').onclick = () => returnToSearch(true);
$('#reload').onclick = () => chrome.runtime.reload();
$('#retry').onclick = async () => {
  const button = $('#retry');
  button.disabled = true;
  siteError = '';
  health = null;
  watchPage(false);
  clearTimeout(checkingTimer);
  checkingTimer = null;
  timedOut = false;
  renderHealth();
  try {
    const result = await rpc({ type: 'Retry', tabId: tab.id, origin: siteURL.origin });
    if (result.health) health = result.health;
  } catch { siteError = 'Refresh this tab to try again.'; }
  finally { button.disabled = false; renderHealth(); }
};
$('#open-book').onclick = async () => {
  const button = $('#open-book');
  if (button.disabled) return;
  button.disabled = true; tell('');
  try { await openBook(); }
  catch (error) { tell(error); }
  finally { button.disabled = false; }
};
// This import action only asks what the website keeps; the book page is where
// the user reviews those names and decides what to save.
$('#import-site').onclick = async () => {
  const button = $('#import-site');
  if (button.disabled) return;
  button.disabled = true; tell('');
  try {
    const result = await rpc({ type: 'Harvest', tabId: tab.id });
    if (!result.count) tell('This website is keeping no names to bring in.');
    else { await openBook(); window.close(); }
  } catch (error) { tell(error); }
  finally { button.disabled = false; }
};
const appearance = appearancePanel({
  tell,
  onReloadNeeded(needed) {
    reloadNeeded = needed;
    renderHealth();
  },
});

tooltips();
watchBook(() => state, render);
chrome.runtime.onMessage.addListener(message => {
  if (message?.type !== 'TabHealth' || message.tabId !== tab?.id) return;
  health = message.health;
  renderHealth();
});
render();
$('#lookup').focus();
try {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && /^https?:/.test(tab.url)) siteURL = new URL(tab.url);
  $('#site-name').textContent = siteURL?.hostname || '';
  const result = await rpc({ type: 'State', tabId: tab?.id });
  sites = result.sites; health = result.health; render(result.state);
  appearance.receive(result.look);
  checkAccess().catch(tell);
  // The popup is only ever open for a moment, so ask while it is, rather than
  // waiting for a button press to make the time above it true. The ask is
  // conditional and rate limited, so opening the popup repeatedly costs little.
  const book = state.activeBook;
  rpc({ type: 'Sync' }).then(result => {
    if (state.activeBook === book && result?.syncedAt > state.syncedAt) {
      state = { ...state, syncedAt: result.syncedAt };
      renderSync();
    }
  }).catch(() => {});
} catch (error) { tell(error); }
