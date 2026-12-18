import { applyChange, hostPermission, normalizeScope, parseAddress, parseConnectLink } from './shared.js';
import { quickNetworks, scopeOf } from './networks.js';
import { CHEVRON_ICON, CLOSE_ICON, COPIED_ICON, DEVICE_ICON, PENCIL_ICON, PLUS_ICON, SERVER_ICON, networkMark } from './icons.js';

export const emptyState = { books: [], activeBook: null, bookName: '', bookKind: 'device', cameFrom: null, records: [], stateRevision: -1, syncedAt: null, error: null };
export const shortAddress = display => `${display.slice(0, 8)}…${display.slice(-6)}`;
export const $ = selector => document.querySelector(selector);
export async function rpc(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) {
    const error = new Error(response?.error || 'The extension could not respond.');
    Object.assign(error, { status: response?.status, current: response?.current });
    throw error;
  }
  return response.result;
}
// An update arrives either whole or as one record. A view that is not exactly
// one revision behind the same book has missed something and asks for the rest.
export function watchBook(held, render) {
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type !== 'Updated') return;
    if (message.state) { render(message.state); return; }
    const next = applyChange(held(), message);
    if (next) render(next);
    else rpc({ type: 'State' }).then(result => render(result.state)).catch(() => {});
  });
}

// Shared by manual entry, import review and the popup. Unknown chain IDs
// stay strings all the way through, including IDs beyond Number precision.
export function networkPicker(container, label, changed = () => {}) {
  container.classList.add('scope-picker');
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  select.append(new Option('All networks', 'global'));
  for (const network of quickNetworks) select.append(new Option(network.name, scopeOf(network)));
  select.append(new Option('Other chain…', 'custom'));
  const field = document.createElement('input');
  field.inputMode = 'numeric';
  field.autocomplete = 'off';
  field.placeholder = 'Chain ID';
  field.setAttribute('aria-label', 'Chain ID');
  const wrap = document.createElement('div');
  wrap.className = 'select-wrap';
  wrap.innerHTML = '<span class="chain-icon"></span>' + CHEVRON_ICON;
  wrap.append(select);
  container.replaceChildren(wrap, field);
  const draw = () => {
    field.hidden = select.value !== 'custom';
    wrap.firstChild.innerHTML = networkMark(select.value);
    field.removeAttribute('aria-invalid');
  };
  draw();
  select.onchange = () => {
    draw();
    if (!field.hidden) field.focus();
    changed();
  };
  field.oninput = () => { field.removeAttribute('aria-invalid'); changed(); };
  return {
    read() {
      if (select.value !== 'custom') return select.value;
      try { return normalizeScope(`eip155:${field.value.trim()}`); }
      catch {
        field.setAttribute('aria-invalid', 'true');
        throw new Error('Choose a known network or enter a positive chain ID (up to 20 digits).');
      }
    },
    reset() { select.value = 'global'; field.value = ''; draw(); },
  };
}

// Show the action the highlighted result will take. The native buttons
// remain the accessible controls (and work without these shortcuts).
export function resultHints(action, copy = true) {
  const hints = document.createElement('span');
  hints.className = 'key-hints';
  hints.setAttribute('aria-hidden', 'true');
  const add = (label, key) => {
    const cap = document.createElement('kbd');
    cap.textContent = key;
    hints.append(label, cap);
  };
  if (action) add(action, '↵');
  if (copy) add('Copy', /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ C' : 'Ctrl C');
  return hints;
}

// Rows keep ordinary button semantics and Tab order. Arrow keys walk the
// primary actions. Never replace a native copy of selected text.
export function resultKeys(input, list, { row, primary, copy, fallback }) {
  const handle = event => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const searching = event.target === input;
    const current = event.target.closest(row);
    if (!searching && !current) return;
    // Keep refining a search after arrowing through the matches. Moving focus
    // during keydown leaves insertion, deletion and undo to the native field.
    if (!searching && event.target.matches(primary) && !event.ctrlKey && !event.metaKey) {
      if (event.key === '/') {
        event.preventDefault();
        input.focus(); input.select();
        return;
      }
      if (event.key === 'Backspace' || (event.key.length === 1 && event.key !== ' ')) {
        input.focus();
        if (event.key !== 'Backspace' && parseAddress(input.value.trim())) input.select();
        return;
      }
    }
    if (event.shiftKey) return;
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() !== 'c' || !getSelection().isCollapsed ||
          searching && (input.selectionStart !== input.selectionEnd || !input.value.trim())) return;
      const button = copy(current || list.querySelector(row));
      if (button) { event.preventDefault(); button.click(); }
      return;
    }
    if (searching && event.key === 'Enter') {
      event.preventDefault();
      if (input.value.trim()) (list.querySelector(primary) || fallback?.())?.click();
    } else if (!searching && event.key === 'Escape') {
      event.preventDefault();
      input.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...list.querySelectorAll(primary)];
      const index = searching ? -1 : items.findIndex(button => current.contains(button));
      const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
      if (searching && next < 0 || !items.length) return;
      event.preventDefault();
      if (next < 0) input.focus();
      else items[next]?.focus();
    }
  };
  input.addEventListener('focus', () => {
    // Enter now acts on the first result, even after scrolling a long list.
    if (input.value.trim()) list.querySelector(primary)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  input.addEventListener('keydown', handle);
  list.addEventListener('keydown', handle);
}

// Every control that carries one already has its own accessible name, so this
// is the sighted reader's half of a tooltip and nothing is announced twice.
export function tooltips() {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.popover = 'manual';
  tip.setAttribute('aria-hidden', 'true');
  document.body.append(tip);
  let target = null;
  let timer;
  // A book update can remove a hovered result without firing pointerout.
  const changed = new MutationObserver(() => {
    if (!target?.isConnected || !target.getClientRects().length) hide();
  });
  function hide() {
    clearTimeout(timer);
    changed.disconnect();
    target = null;
    if (tip.matches(':popover-open')) tip.hidePopover();
  }
  function hint(element) {
    const clipped = child => child && child.scrollWidth > child.clientWidth;
    // Keep clear of rows that already show the whole name or address.
    if (element.matches('.lookup-item')) {
      return [...element.querySelectorAll('.lookup-name strong, .lookup-alias')].filter(clipped)
        .map(child => child.textContent).join(' · ');
    }
    if (element.matches('#location') && !clipped(element.querySelector('span'))) return '';
    if (element.matches('[data-book]') && !clipped(element.querySelector('strong'))) return '';
    if (element.closest('.tag-cell') && element.closest('tr').querySelector('.address-full')?.getClientRects().length) return '';
    return element.dataset.tip;
  }
  function show() {
    if (!target?.isConnected || !target.getClientRects().length || target.matches('[aria-expanded="true"], .confirmed')) return;
    const text = hint(target);
    if (!text) return;
    tip.textContent = text;
    tip.classList.toggle('hex', /0x[0-9a-f]{40}/i.test(text));
    tip.showPopover();
    const anchor = target.getBoundingClientRect();
    const line = target.closest('#results tr')?.getBoundingClientRect() || anchor;
    const box = tip.getBoundingClientRect();
    const under = line.bottom + 4;
    const fits = under + box.height + 6 <= innerHeight;
    tip.style.left = `${Math.max(6, Math.min(document.documentElement.clientWidth - box.width - 6, anchor.left + (anchor.width - box.width) / 2))}px`;
    tip.style.top = `${Math.max(6, fits ? under : line.top - box.height - 4)}px`;
    changed.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  }
  const schedule = event => {
    const element = event.target.closest?.('[data-tip]');
    if (element === target) return;
    hide();
    if (!element?.dataset.tip) return;
    target = element;
    timer = setTimeout(show, 360);
  };
  document.addEventListener('pointerover', event => {
    if (!event.buttons && event.pointerType !== 'touch') schedule(event);
  });
  document.addEventListener('pointerout', event => {
    if (target?.contains(event.target) && !target.contains(event.relatedTarget)) hide();
  });
  document.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) schedule(event);
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  window.addEventListener('scroll', hide, { capture: true, passive: true });
}

export function currentSnapshot(next, current) {
  return Number.isSafeInteger(next?.stateRevision) && next.stateRevision >= current.stateRevision;
}
export function syncText(state) {
  // A book kept here is simply saved; only a book that travels has news.
  if (state.bookKind === 'device') return '';
  if (state.error) return 'Using your saved copy';
  return state.syncedAt
    ? `Synced ${new Date(state.syncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : 'Connecting…';
}
export function dismissDialog(dialog, close) {
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('pointerdown', event => {
    const box = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) close();
  });
}

// One control for the book in use, and the list of books it opens. A book is
// renamed in its own row, so a name has nowhere else to be changed. Editing is
// a local swap of that row: the list is rebuilt only once the edit is over.
export function bookPicker({ connect, remove, tell }) {
  const trigger = $('#location');
  const menu = $('#location-menu');
  const removeButton = $('#remove-book');
  const footer = trigger.closest('.book-line');
  let latest = emptyState;
  let editing = null;
  let creating = false;
  let prefix = '', typedAt = 0;
  // A book just made on this device opens straight into its own name, in the
  // row it was made in: one field is not worth a dialog, and the name is
  // editable there for the rest of its life anyway.
  let naming = null;
  const find = id => latest.books.find(item => item.id === id);
  const mark = item => `<i class="kept">${item.kind === 'server' ? SERVER_ICON : DEVICE_ICON}</i>`;

  menu.addEventListener('beforetoggle', event => {
    const opening = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(opening));
    prefix = '';
    if (footer) {
      if (opening) position();
      else document.body.style.minHeight = '';
    }
  });
  // A browser popup is only as tall as its document, and a menu in the top
  // layer adds nothing to it, so the open menu asks the page for its room.
  menu.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    makeRoom();
    focusRow(menu.querySelector('.name-edit') || menu.querySelector('[aria-checked="true"]') || menu.querySelector('button'), true);
  });
  if (footer) new ResizeObserver(makeRoom).observe($('#home'));
  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); menu.showPopover(); }
  });
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (['F2', 'ArrowRight'].includes(event.key) && document.activeElement?.dataset.book) {
      event.preventDefault(); startEdit(document.activeElement.dataset.book); return;
    }
    if (event.key === 'Tab') { menu.hidePopover(); trigger.focus(); return; }
    const options = [...menu.querySelectorAll('button:not(.rename):enabled')];
    const index = options.indexOf(document.activeElement);
    if (event.key.length === 1 && event.key !== ' ') {
      event.preventDefault();
      const char = event.key.toLocaleLowerCase();
      const now = performance.now();
      prefix = now - typedAt < 650 && prefix !== char ? prefix + char : char;
      typedAt = now;
      const ordered = options.slice(index + 1).concat(options.slice(0, index + 1));
      focusRow(ordered.find(option => option.textContent.toLocaleLowerCase().startsWith(prefix)));
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    focusRow(options[next]);
  });
  menu.addEventListener('click', event => {
    const option = event.target.closest('button');
    if (!option) return;
    if (option.dataset.rename) { startEdit(option.dataset.rename); return; }
    if (option.dataset.make) {
      // The menu stays open: the list grows a row and that row is the name.
      // Drawn again on the way out, because the book may have arrived before
      // this knew what to call it — and if it has not yet, the draw that
      // brings it finds the note still waiting.
      if (creating) return;
      creating = true;
      rpc({ type: 'AddBook', name: '', storage: { kind: 'device' } }).then(({ book }) => {
        tell('');
        if (menu.matches(':popover-open')) { naming = book; draw(); }
      }).catch(tell).finally(() => { creating = false; });
      return;
    }
    menu.hidePopover();
    if (option.dataset.book) rpc({ type: 'Use', book: option.dataset.book }).then(() => tell('')).catch(tell);
    else if (option.id === 'remove-book') remove();
    else connect();
  });

  function position() {
    // An extension popup can grow to 600px. When search has filled it,
    // place the picker above the footer and leave the page in place.
    const box = footer.getBoundingClientRect();
    const below = 600 - box.bottom - 25;
    const above = box.top - 13;
    const flip = below < 260 && above > below;
    menu.classList.toggle('above', flip);
    menu.style.maxHeight = `${Math.min(260, flip ? above : below)}px`;
  }
  function makeRoom() {
    if (!footer || !menu.matches(':popover-open')) return;
    position();
    document.body.style.minHeight = menu.classList.contains('above') ? ''
      : `${Math.ceil(menu.getBoundingClientRect().bottom + scrollY + 20)}px`;
  }
  function focusRow(button, center = false) {
    if (!button || !menu.matches(':popover-open')) return;
    button.focus({ preventScroll: true });
    const row = button.closest('.book-option') || button;
    const top = row.offsetTop - 4;
    const bottom = row.offsetTop + row.offsetHeight + 4;
    if (center) menu.scrollTop = (top + bottom - menu.clientHeight) / 2;
    else if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }
  function startEdit(id) {
    const item = find(id);
    if (!item) return;
    if (editing) { editing = null; draw(); }
    editing = id;
    menu.querySelector(`[data-book="${id}"]`).closest('.book-option').replaceWith(editRow(item));
    const field = menu.querySelector('.name-edit');
    focusRow(field); field.select();
  }
  // Leaving the field keeps what was typed and Escape drops it. A name the
  // books refuse is answered in the row it was typed in, which stays open.
  async function commit(item, value) {
    if (editing !== item.id) return;
    const name = value.trim();
    const field = menu.querySelector('.name-edit');
    if (field.readOnly) return;
    field.readOnly = true;
    try {
      if (name && name !== item.name) {
        await rpc({ type: 'RenameBook', book: item.id, name });
        tell('');
      }
    } catch (error) {
      if (!field.isConnected) return;
      field.readOnly = false;
      const note = menu.querySelector('.message');
      note.textContent = error.message;
      field.setAttribute('aria-invalid', 'true');
      focusRow(field);
      makeRoom();
      return;
    }
    if (!field.isConnected) return;
    const focused = field === document.activeElement;
    editing = null;
    // A blur can be the first half of a click on a different book. Keep
    // that button alive between the press and release.
    if (!focused && find(item.id)) {
      field.closest('.editing').replaceWith(optionRow(find(item.id)));
      makeRoom();
    } else draw();
    if (focused) focusRow(menu.querySelector(`[data-book="${item.id}"]`));
  }

  function optionRow(item) {
    const row = document.createElement('div');
    row.className = 'book-option';
    row.setAttribute('role', 'none');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.book = item.id;
    button.dataset.tip = item.name;
    button.setAttribute('role', 'menuitemradio');
    button.setAttribute('aria-checked', String(item.id === latest.activeBook));
    button.setAttribute('aria-keyshortcuts', 'F2 ArrowRight');
    // The host only earns a line when it is not already the book's name.
    const host = item.kind === 'server' && item.where !== item.name ? item.where : '';
    button.innerHTML = `${mark(item)}<span><strong></strong>${host ? '<small></small>' : ''}</span>${COPIED_ICON}`;
    button.querySelector('strong').textContent = item.name;
    if (host) button.querySelector('small').textContent = host;
    const pencil = document.createElement('button');
    pencil.type = 'button';
    pencil.className = 'rename';
    pencil.dataset.rename = item.id;
    pencil.setAttribute('role', 'menuitem');
    pencil.setAttribute('aria-label', `Rename ${item.name}`);
    pencil.dataset.tip = `Rename ${item.name}`;
    pencil.innerHTML = PENCIL_ICON;
    row.append(button, pencil);
    return row;
  }
  function editRow(item) {
    const row = document.createElement('div');
    row.className = 'book-option editing';
    row.setAttribute('role', 'none');
    row.innerHTML = mark(item);
    const field = document.createElement('input');
    field.className = 'name-edit';
    field.maxLength = 40;
    field.autocomplete = 'off';
    field.value = item.name;
    field.setAttribute('aria-label', `Rename ${item.name}`);
    const note = document.createElement('p');
    note.className = 'message';
    note.setAttribute('role', 'alert');
    field.oninput = () => { note.textContent = ''; field.removeAttribute('aria-invalid'); makeRoom(); };
    field.addEventListener('blur', () => commit(item, field.value));
    field.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); commit(item, field.value); }
      if (event.key === 'Escape') { event.preventDefault(); editing = null; draw(); focusRow(menu.querySelector(`[data-book="${item.id}"]`)); }
    });
    row.append(field, note);
    return row;
  }
  function draw() {
    const icon = trigger.querySelector('.kept');
    if (icon) icon.innerHTML = latest.bookKind === 'server' ? SERVER_ICON : DEVICE_ICON;
    trigger.querySelector('span').textContent = latest.bookName || 'Address book';
    trigger.setAttribute('aria-label', `Address book: ${latest.bookName}`);
    trigger.dataset.tip = latest.bookName;
    // A row being renamed owns the list until the name is settled.
    if (editing && find(editing)) return;
    editing = null;
    const focused = menu.contains(document.activeElement) ? document.activeElement.dataset : null;
    const actions = [['make', 'New on this device'], ['connect', 'Connect to a server']].map(([what, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'new-book';
      button.dataset[what] = 'yes';
      button.setAttribute('role', 'menuitem');
      button.innerHTML = what === 'make' ? PLUS_ICON : SERVER_ICON;
      button.append(label);
      return button;
    });
    if (remove && latest.books.length > 1) actions.push(removeButton);
    menu.replaceChildren(...latest.books.map(optionRow), ...actions);
    makeRoom();
    if (focused) {
      const option = [...menu.querySelectorAll('button')].find(button =>
        ['book', 'rename', 'make', 'connect'].some(key => focused[key] && button.dataset[key] === focused[key]));
      focusRow(option || menu.querySelector('[aria-checked="true"]'));
    }
    // Drawn first, then opened for its name: the row has to exist to be typed in.
    if (naming && find(naming)) { const id = naming; naming = null; startEdit(id); }
  }
  return state => {
    const same = latest.activeBook === state.activeBook && latest.bookName === state.bookName &&
      latest.books.length === state.books.length && state.books.every((book, i) => {
        const last = latest.books[i];
        return book.id === last.id && book.name === last.name && book.where === last.where && book.kind === last.kind;
      });
    latest = state;
    if (!same || !menu.childElementCount) draw();
  };
}

// Making a book is the one moment its storage is chosen, and the one moment
// another book's addresses are copied into it.
export function connectForm({ container, created, busy, error, visible = () => {} }) {
  const modal = container instanceof HTMLDialogElement;
  let pending = false;
  let checking;
  container.innerHTML = `<header class="view-heading"><h2>Connect to a server</h2><button type="button" class="quiet icon" data-cancel aria-label="Close">${CLOSE_ICON}</button></header>
    <form id="connect-book" novalidate>
      <label for="connect-link">Server link</label>
      <input id="connect-link" type="password" autocomplete="off" spellcheck="false" autocorrect="off" autocapitalize="off" placeholder="http://127.0.0.1:8712#key=\u2026">
      <p id="server-error" class="message" role="alert"></p>
      <details class="setup-note"><summary>Need a link?</summary>
        <p class="muted">Ask the book owner for a connection link issued for this extension.</p></details>
      <footer class="form-actions"><button type="button" class="quiet" data-cancel>Cancel</button><button id="connect" type="submit" class="primary">Connect</button></footer>
    </form>`;
  const get = selector => container.querySelector(selector);
  const form = get('form');
  const link = get('#connect-link');
  const opened = () => (modal ? container.open : !container.hidden);
  function validation(message = '') {
    get('#server-error').textContent = message;
    if (message) link.setAttribute('aria-invalid', 'true');
    else link.removeAttribute('aria-invalid');
  }
  function close() {
    if (modal) container.close(); else container.hidden = true;
    // The link carries the key to a book. It has no reason to outlive the
    // moment it was used in.
    clearTimeout(checking); form.reset(); validation(); get('.setup-note').open = false;
    visible(false); $('#location').focus();
  }
  container.querySelectorAll('[data-cancel]').forEach(button => { button.onclick = close; });
  if (modal) dismissDialog(container, close);
  else container.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); close(); } });
  // Read as it is typed, never reached for: the link is checked for being one,
  // and nothing is sent anywhere until Connect says so. Complaining mid-word
  // helps nobody, so the field is given a moment to be finished in first.
  link.oninput = () => {
    clearTimeout(checking);
    validation();
    const value = link.value.trim();
    if (!value) return;
    checking = setTimeout(() => {
      try { parseConnectLink(value); }
      catch (failure) { validation(failure.message); }
    }, 400);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    let where;
    try { where = { kind: 'server', ...parseConnectLink(link.value) }; }
    catch (failure) { validation(failure.message); link.focus(); return; }
    // Asked for before anything is awaited: Chrome grants access only while
    // the click that asked for it is still the reason, and the first await
    // ends that. Everything else can wait for the answer.
    const permission = chrome.permissions.request({ origins: [hostPermission(where.url)] });
    clearTimeout(checking);
    pending = true; busy(true); get('#connect').disabled = true; get('#connect').textContent = 'Connecting\u2026';
    validation();
    link.disabled = true;
    get('footer [data-cancel]').textContent = 'Close';
    try {
      if (!await permission) throw new Error('Access to that server was not granted.');
      await rpc({ type: 'AddBook', name: '', storage: where });
      created();
      // The book opening is the proof it worked, so nothing else says so — and
      // nothing is asked about carrying names over. A book that opens empty
      // says so itself, where it is empty, for as long as it stays that way.
      if (opened()) close();
    } catch (failure) {
      if (opened()) get('#server-error').textContent = failure.message; else error(failure);
    } finally {
      pending = false; busy(false); get('#connect').disabled = false; get('#connect').textContent = 'Connect';
      get('footer [data-cancel]').textContent = 'Cancel';
      link.disabled = false;
      if (opened()) link.focus();
      else if (document.activeElement === document.body) $('#location').focus({ preventScroll: true });
    }
  };
  return {
    open() {
      if (pending) return;
      clearTimeout(checking); form.reset(); validation();
      if (modal) container.showModal(); else container.hidden = false;
      visible(true); link.focus();
    },
  };
}
