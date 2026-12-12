import { findRecord, MAX_DESCRIPTION_LENGTH, MAX_TAG_LENGTH, matchesDraft, normalizeDescription, normalizeTags, sameTags, sourceName, usableName } from './shared.js';
import { checksumAddress } from './checksum.js';
import { chainLogos } from './vendor/chain-logos.js';
import { quickNetworks, scopeName, scopeSymbol } from './networks.js';
import { EDITOR_MARK, COPY_ICON, COPIED_ICON, EYE_ICON, EYE_OFF_ICON, GLOBE_ICON, CHEVRON_ICON, CLOSE_ICON, GRIP_ICON, PLUS_ICON, confirmCopied } from './icons.js';

const element = (tag, text, attrs = {}) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};

export async function editorStyles(root) {
  const sheet = new CSSStyleSheet();
  const styles = await Promise.all(['colors.css', 'editor.css'].map(async file =>
    (await fetch(new URL(file, import.meta.url))).text()));
  sheet.replaceSync(styles.join('\n'));
  root.adoptedStyleSheets = [sheet];
}

// The confirmation's opposite number, in the same vocabulary: a nudge and a
// ring in the colour the notice is written in, with no overshoot and nothing
// to celebrate. A line of small print in the corner of a panel is easy to miss
// after ten seconds of waiting; the button that was pressed is not.
const RING = '0 0 0 3px var(--0xtagger-warning-pulse)';
const REFUSED = [
  { transform: 'translateX(0)', boxShadow: '0 0 0 0 transparent' },
  { transform: 'translateX(-3px)', boxShadow: RING, offset: .22 },
  { transform: 'translateX(3px)', offset: .52 },
  { transform: 'translateX(-1px)', offset: .78 },
  { transform: 'translateX(0)', boxShadow: '0 0 0 0 transparent' },
];
// Where movement is unwelcome the ring alone says it, and says it where the
// eye already is.
const REFUSED_STILL = [
  { boxShadow: '0 0 0 0 transparent' }, { boxShadow: RING, offset: .3 }, { boxShadow: '0 0 0 0 transparent' },
];

// Shared by the page popover and book. The draft never follows a recycled row.
//
// Every tag is a line of its own with the network it is for. The book keeps one
// list per network, so a line's network says which list its tag is in, and
// saving a line rewrites that list (and the one it left, when it moved).
export function createEditor(container, { address, scope: opened = 'global', state, save, close, onLayout = () => {}, visibility, toggleVisibility, suggestion = null, modal = false, popup = false, newScope = opened, descriptions = false }) {
  const book = state.activeBook;
  const bookName = popup || state.books.length > 1 ? state.bookName : '';
  const displayAddress = checksumAddress(address);
  const own = findRecord(state.records, address, opened);
  // The network the editor was opened for comes first: it is what this page
  // shows. All networks follows, then the quick networks in their usual order.
  const rank = scope => {
    if (scope === opened) return -2;
    if (scope === 'global') return -1;
    const quick = quickNetworks.findIndex(network => `eip155:${network.chain}` === scope);
    return quick >= 0 ? quick : quickNetworks.length;
  };
  // What each network's list said when the editor last read it, and the
  // version a save to it must match.
  const seen = new Map();
  const known = scope => seen.get(scope) || { tags: [], version: null };
  const line = (tag, scope) => ({ tag, scope, saved: { tag, scope }, removed: false, moved: false });
  let lines = [];
  let description = '';
  const read = from => {
    seen.clear();
    const held = from.records.filter(item => item.address === address).sort((a, b) => rank(a.scope) - rank(b.scope));
    for (const record of held) seen.set(record.scope, { tags: record.tags, version: record.version || null, description: record.description || '' });
    description = known(opened).description || '';
    lines = held.flatMap(record => record.tags.map(tag => line(tag, record.scope)));
  };
  read(state);
  // What the website calls this address. Where nothing is saved it is a
  // starting value, so saving is the only thing left to do. Where something is
  // saved the address is settled, and the site's name is not mentioned.
  const prefill = suggestion?.name && usableName(suggestion.name) && !lines.length ? suggestion : null;
  // The last line is always there for a new tag, and saves like any other.
  // New tags use the caller's default, including names the website suggests.
  // Saved tags keep their scope.
  const blank = (tag = '', scope = newScope) => ({ tag, scope, saved: null, removed: false, moved: false });
  let fresh = prefill ? blank(prefill.name) : blank();
  // The new line shows only when it is needed: for an address with no tags,
  // or once "+" is pressed. Otherwise the list is just the tags.
  let adding = false;
  const all = () => (!lines.length || adding || fresh.tag.trim() ? [...lines, fresh] : [...lines]);
  // Compared as a save would store it, so a stray space is not an edit.
  const pending = item => !item.saved ? Boolean(item.tag.trim())
    : item.removed || item.moved || item.tag.trim() !== item.saved.tag || item.scope !== item.saved.scope;
  // A name this editor put in the field itself is not something anyone typed.
  // Treating it as an unsaved draft would make opening one address and then
  // another ask to save work nobody did.
  const untouched = () => Boolean(prefill) && !lines.length && fresh.tag.trim() === prefill.name;
  const descriptionDirty = () => descriptions && description.replace(/\r\n?/g, '\n').trim() !== (known(opened).description || '');
  const edited = () => (!untouched() && all().some(pending)) || descriptionDirty();
  let phase = 'idle';
  let closed = false;
  let activeState = state;
  let pageNotice = '';

  const panel = element(modal ? 'dialog' : 'section', undefined, { class: 'editor', role: 'dialog', 'aria-label': 'Edit wallet tags' });
  panel.innerHTML = `<header><span class="brand" role="img" aria-label="0xtagger">${EDITOR_MARK}<svg class="sheen" aria-hidden="true"><linearGradient id="brand-sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0"/><stop offset="1"/></linearGradient></svg></span><code></code><button type="button" class="quiet copy" aria-label="Copy">${COPY_ICON}</button><span class="source"></span>${visibility ? '<div class="visibility-group"><button type="button" class="quiet visibility" role="switch" aria-label="Show my tags for this address" aria-checked="true"></button></div>' : `<button type="button" class="quiet close" aria-label="Close editor" title="Close">${CLOSE_ICON}</button>`}</header>
    <div class="lines"></div><div class="foot"><button type="button" class="quiet add" aria-label="Add tag" title="Add tag">${PLUS_ICON}</button><button type="button" class="quiet discard" title="Leave without saving (Esc)" hidden>Cancel</button></div>${descriptions ? `<details class="description"><summary></summary><textarea maxlength="${MAX_DESCRIPTION_LENGTH}" autocomplete="off" data-bwignore="true"></textarea></details>` : ''}<div class="networks" role="listbox" aria-label="Save for" popover="manual"></div>
    <p class="notice" role="status"></p><div class="conflict" hidden></div>
    <div class="extras">${modal && own ? '<button type="button" class="quiet clear">Remove tags</button>' : ''}</div>`;
  container.replaceChildren(panel);
  if (modal) panel.showModal();
  const get = selector => panel.querySelector(selector);
  if (popup) {
    panel.classList.add('popup');
    get('code').classList.add('whole');
    const submit = element('button', 'Save', { type: 'button', class: 'save', title: 'Save (Enter)' });
    submit.onclick = event => { if (event.isTrusted) commit(all().filter(pending)); };
    get('.foot').append(submit);
  }
  // A description belongs to the network the editor was opened for. Like the
  // tags, it saves on leaving; Enter is a line break, so Cmd/Ctrl+Enter saves.
  if (descriptions) {
    const input = get('.description textarea');
    input.setAttribute('aria-label', `Description for ${scopeName(opened)}`);
    get('.description').open = Boolean(description);
    input.oninput = () => { description = input.value; updateControls(); };
    input.onkeydown = event => {
      if (event.isTrusted && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(all().filter(pending)); }
    };
  }
  function showDescription() {
    if (!descriptions) return;
    get('.description summary').textContent = `${description ? 'Description' : 'Add description'} · ${scopeName(opened)}`;
    const input = get('.description textarea');
    if (input.value !== description) input.value = description;
    input.disabled = phase !== 'idle' || activeState.readOnly === true;
    input.classList.toggle('dirty', descriptionDirty());
  }
  // The whole address is in the text, so selecting or reading it gives all of
  // it; only its middle is folded away on screen.
  get('code').append(element('span', displayAddress.slice(0, 6)), element('span', displayAddress.slice(6, -4), { class: 'fold' }), element('span', displayAddress.slice(-4)));
  get('code').title = displayAddress;
  const origin = modal && own?.source ? `Source: ${sourceName(own.source)}` : '';
  get('.source').textContent = [bookName, origin].filter(Boolean).join(' · ');
  get('.source').title = [bookName ? `Saving to ${bookName}` : 'Saving to your address book', origin].filter(Boolean).join(' · ');
  get('.source').setAttribute('aria-label', get('.source').title);
  get('.copy').title = `Copy ${displayAddress}`;
  const menu = get('.networks');
  let menuFor = null;
  function outside(event) {
    const path = event.composedPath();
    const box = modal && panel.getBoundingClientRect();
    if (menuFor && !path.includes(menu) && !path.includes(menuFor.button)) closeMenu();
    const inside = path.includes(menu) || path.includes(panel) && (!modal || event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom);
    if (!popup && event.button === 0 && !inside && !path.some(node => node.matches?.('[data-0xtagger-edit]'))) leave(event.isTrusted);
  }
  // Clicking away keeps what was typed: anything waiting is saved, and the
  // editor closes once it is. A failed save leaves it open with the draft.
  // Escape is the way to leave without saving. A website script cannot save
  // by faking a click, so one leaves an edited draft where it is.
  async function leave(trusted) {
    if (phase !== 'idle' || !edited()) { finish(); return true; }
    if (!trusted) return false;
    await commit(all().filter(pending));
    return closed;
  }
  // Dismiss before the browser focuses the clicked website control. The
  // composed path distinguishes panel content across its shadow boundary.
  panel.ownerDocument.addEventListener('pointerdown', outside, true);
  // A click in another frame of the page never reaches this document: an
  // explorer's tables are frames of their own, and the editor can be in one
  // or above one. Focus leaving for that frame is the click away. Focus
  // leaving the browser altogether is not, so switching apps keeps the draft.
  const frame = panel.ownerDocument.defaultView;
  function blurred(event) {
    // Leaving this way saves the draft, so it answers to the same rule as
    // Enter: a blur a website script dispatched is not anyone leaving.
    if (!event.isTrusted || event.target !== frame) return;
    setTimeout(() => {
      if (closed) return;
      const held = panel.ownerDocument.activeElement;
      let elsewhere = /^I?FRAME$/.test(held?.tagName || '');
      if (!elsewhere && frame.top !== frame) { try { elsewhere = frame.top.document.hasFocus(); } catch {} }
      if (elsewhere) { closeMenu(); leave(true); }
    });
  }
  if (!popup) frame.addEventListener('blur', blurred);
  function finish() {
    if (!closed) {
      closed = true;
      panel.ownerDocument.removeEventListener('pointerdown', outside, true);
      frame.removeEventListener('blur', blurred);
      wraps.disconnect();
      closeMenu();
      if (modal) panel.close();
      close();
    }
  }
  function focus() {
    (panel.querySelector('.row textarea:not(:disabled)') || get('.copy')).focus({ preventScroll: true });
  }
  function updateVisibility() {
    if (!visibility || closed) return;
    const view = visibility();
    const button = get('.visibility');
    get('.visibility-group').hidden = !view.available;
    button.disabled = !view.enabled;
    button.setAttribute('aria-checked', String(!view.hidden));
    button.innerHTML = view.hidden ? EYE_OFF_ICON : EYE_ICON;
    button.title = `${view.hidden ? 'Show my tags' : 'Show website original'} for this address on this page. Resets on refresh.`;
  }
  if (visibility) get('.visibility').onclick = () => { if (!closed) { toggleVisibility(); updateVisibility(); } };
  // The toolbar popup has explicit Save and Cancel actions. Closing it must
  // never issue a write. The book keeps its existing click-away behavior.
  else if (popup) {
    get('.close').title = 'Close without saving';
    get('.close').onclick = finish;
  }
  else get('.close').onclick = event => leave(event.isTrusted);
  if (modal) panel.addEventListener('cancel', event => { event.preventDefault(); finish(); });
  if (get('.clear')) get('.clear').onclick = () => { lines.forEach(item => { item.removed = true; }); fresh = blank(); adding = false; renderLines(null); get('.remove')?.focus(); };
  get('.copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(displayAddress);
      confirmCopied(get('.copy'));
    }
    catch { get('code').classList.add('whole'); get('.notice').textContent = 'Select the full address above to copy it.'; queueMicrotask(onLayout); }
  };

  // The network menu, shared by every line. It lives in the top layer, so
  // neither the panel's own scrolling nor a website's clipping can cut it off.
  // A network's own logo where there is one; a plain disc for any other chain.
  const networkMark = choice => (choice === 'global' ? GLOBE_ICON : chainLogos[choice.slice(7)] || '<i class="dot"></i>');
  function placeMenu(button) {
    const at = button.getBoundingClientRect();
    const height = menu.offsetHeight;
    const below = innerHeight - at.bottom - 8;
    menu.style.left = `${Math.max(8, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${below >= height || at.top < height ? at.bottom + 4 : at.top - height - 4}px`;
  }
  function openMenu(item, button) {
    closeMenu();
    const choices = ['global', ...quickNetworks.map(network => `eip155:${network.chain}`)];
    if (!choices.includes(item.scope)) choices.push(item.scope);
    menu.replaceChildren(...choices.map(choice => {
      const option = element('button', undefined, { type: 'button', role: 'option', 'aria-selected': String(choice === item.scope), 'data-scope': choice, tabindex: '-1' });
      option.innerHTML = networkMark(choice);
      option.append(element('span', scopeName(choice), { class: 'name' }));
      // A network with its own tags for this address is marked, which is the
      // only way to see an override without opening the book.
      const named = choice !== 'global' && known(choice).tags.join(', ');
      if (named) { option.append(element('i', undefined, { class: 'own' })); option.title = named; }
      option.append(element('span', scopeSymbol(choice), { class: 'symbol' }));
      option.onclick = () => { closeMenu(); item.scope = choice; renderLines(null); (rowOf(item)?.querySelector('textarea:not(:disabled)') || rowOf(item)?.querySelector('.network'))?.focus(); };
      return option;
    }));
    menuFor = { item, button };
    menu.showPopover();
    button.setAttribute('aria-expanded', 'true');
    placeMenu(button);
    menu.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
    addEventListener('scroll', closeMenu, { capture: true, passive: true });
    addEventListener('resize', closeMenu, { passive: true });
  }
  function closeMenu() {
    if (!menuFor) return;
    menuFor.button.setAttribute('aria-expanded', 'false');
    menuFor = null;
    menu.hidePopover();
    removeEventListener('scroll', closeMenu, { capture: true });
    removeEventListener('resize', closeMenu);
  }
  menu.addEventListener('keydown', event => {
    const options = [...menu.querySelectorAll('[role="option"]')];
    const at = options.indexOf(menu.getRootNode().activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) { event.preventDefault(); options[(at + step + options.length) % options.length].focus(); }
    else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); options.at(event.key === 'Home' ? 0 : -1).focus(); }
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault(); event.stopPropagation();
      const button = menuFor?.button;
      closeMenu(); button?.focus();
    }
  });

  // A name the editor filled in reads as any other tag would, because it is
  // one keystroke from being exactly that — setting it in the muted ink of a
  // placeholder would say the field was empty while it holds the thing a save
  // would store. What it needs instead is to say whose words these are, and
  // that belongs beside them rather than on a line of its own: an aside about
  // the value, not the app accounting for itself.
  //
  // It describes the words in the field and nothing else, so it goes the
  // moment they stop being the website's. A record already saved never shows
  // it: those words are yours whatever they were read from.
  function attribution() {
    const live = Boolean(prefill) && fresh.tag === prefill.name;
    const row = rowOf(fresh);
    const field = row?.querySelector('textarea');
    const shown = row?.querySelector('.from');
    if (!live) { shown?.remove(); field?.removeAttribute('aria-describedby'); }
    else if (row && !shown) {
      const note = element('small', `(from ${sourceName(prefill.source)})`, { class: 'from', id: 'from-site' });
      field.after(note);
      field.setAttribute('aria-describedby', 'from-site');
    }
  }
  function guard() {
    const switched = activeState.activeBook !== book;
    updateControls();
    let notice = pageNotice;
    if (activeState.readOnly) notice = 'This book is read-only.';
    if (switched) notice = `You switched to ${activeState.bookName}. Close this editor and try again.`;
    get('.notice').textContent = phase === 'saved' ? '' : notice;
    queueMicrotask(onLayout);
  }
  // Typing does no layout work of its own; only a name wrapping onto another
  // line, or back, changes the panel's height and moves it.
  const wraps = new ResizeObserver(() => onLayout());
  const rowOf = item => [...panel.querySelectorAll('.row')][all().indexOf(item)];
  // One line's state, said on the line: tinted while it has something to save,
  // plain once it is saved.
  function showLine(item, row = rowOf(item)) {
    if (!row) return;
    const waiting = pending(item);
    row.classList.toggle('dirty', waiting);
    row.classList.toggle('removed', item.removed);
    row.querySelector('.network-mark').innerHTML = networkMark(item.scope);
    row.querySelector('.symbol').textContent = scopeSymbol(item.scope);
    row.querySelector('.save-scope').textContent = scopeName(item.scope);
    row.querySelector('.network').title = `Network: ${scopeName(item.scope)}`;
    row.querySelector('.network').classList.toggle('everywhere', item.scope === 'global');
    const remove = row.querySelector('.remove');
    if (remove) {
      const index = all().indexOf(item) + 1;
      // A removed line says what will happen and offers the way back in words.
      if (item.removed) remove.textContent = 'Undo'; else remove.innerHTML = CLOSE_ICON;
      remove.setAttribute('aria-label', `${item.removed ? 'Keep' : 'Remove'} tag ${index}`);
      remove.title = item.removed ? 'Keep this tag' : 'Remove tag';
    }
  }
  function updateControls() {
    updateVisibility();
    showDescription();
    const busy = phase !== 'idle' || activeState.readOnly === true;
    panel.querySelectorAll('.row').forEach((row, index) => {
      const item = all()[index];
      row.querySelector('textarea').disabled = busy || Boolean(item?.removed);
      row.querySelector('.network').disabled = busy;
      const remove = row.querySelector('.remove');
      if (remove) remove.disabled = busy;
    });
    // "+" waits until there is a tag to add another to.
    get('.add').hidden = all().includes(fresh) && !fresh.tag.trim();
    get('.add').disabled = busy;
    // Leaving without saving, said where it can be seen while there is
    // something to lose. Escape does the same.
    get('.discard').hidden = !popup && !edited();
    get('.discard').disabled = phase !== 'idle';
    if (popup) {
      get('.close').disabled = phase !== 'idle';
      get('.save').disabled = busy || !edited() || activeState.activeBook !== book;
      get('.save').textContent = phase === 'saving' ? 'Saving…' : phase === 'saved' ? 'Saved' : 'Save';
    }
    if (get('.clear')) get('.clear').disabled = busy || !lines.some(item => !item.removed);
  }
  // A new order for the lines. Tags whose order changed within their network
  // are waiting to be saved, since that order is what a page reads.
  function reorder(order, focusAt) {
    for (const scope of new Set(lines.map(item => item.saved?.scope).filter(Boolean))) {
      const before = lines.filter(item => item.saved?.scope === scope);
      order.filter(item => item.saved?.scope === scope).forEach((item, at) => { if (before[at] !== item) item.moved = true; });
    }
    lines = order;
    renderLines(focusAt);
  }
  // "+" opens the new line; pressed again with a tag in it, that tag becomes a
  // line of its own and a new blank opens under it.
  get('.discard').onclick = () => finish();
  get('.add').onclick = () => {
    if (phase !== 'idle') return;
    if (all().includes(fresh) && fresh.tag.trim()) { lines.push(fresh); fresh = blank(); }
    adding = true;
    renderLines(lines.length);
  };
  function renderLines(focusAt = 0) {
    const items = all();
    wraps.disconnect();
    get('.lines').classList.toggle('ranked', lines.length > 1);
    get('.lines').replaceChildren(...items.map((item, index) => {
      const row = element('div', undefined, { class: item === fresh ? 'row fresh' : 'row' });
      // A tag is one line of text, but a long one wraps so the whole name is
      // always in view; Enter saves, so it never holds a line break.
      const input = element('textarea', undefined, { rows: 1, name: `0xtagger-tag-${index + 1}`, maxlength: MAX_TAG_LENGTH, 'aria-label': `Tag ${index + 1}`, 'aria-multiline': 'false', autocomplete: 'off', 'data-bwignore': 'true', spellcheck: 'false' });
      if (item === fresh) input.placeholder = lines.length ? 'Add a tag' : 'Name this address';
      input.value = item.tag;
      // A pasted line break becomes a space, in place, so the caret stays put.
      input.oninput = () => {
        if (/[\r\n]/.test(input.value)) { const at = input.selectionStart; input.value = input.value.replace(/[\r\n]/g, ' '); input.setSelectionRange(at, at); }
        item.tag = input.value;
        showLine(item, row); if (item === fresh) attribution(); updateControls();
      };
      // Order is priority: within one network, the first is the one a page
      // shows. A row is dragged by its handle, or moved with Alt and an arrow.
      input.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
      input.addEventListener('keydown', event => {
        const step = event.altKey && { ArrowUp: -1, ArrowDown: 1 }[event.key];
        const to = index + step;
        if (!step || phase !== 'idle' || item === fresh || to < 0 || to >= lines.length) return;
        event.preventDefault();
        const order = [...lines];
        [order[index], order[to]] = [order[to], item];
        reorder(order, to);
      });
      if (item !== fresh && lines.length > 1) {
        const grip = element('span', undefined, { class: 'grip', title: 'Drag to reorder', 'aria-hidden': 'true' });
        grip.innerHTML = GRIP_ICON;
        // Only the handle starts a drag, so selecting text in the field still works.
        grip.onpointerdown = () => { if (phase === 'idle') row.draggable = true; };
        grip.onpointerup = () => { row.draggable = false; };
        // A drag moves the rows themselves; the order is read back from them
        // once it is let go, so nothing is held against a row that has moved.
        row.addEventListener('dragstart', event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', ''); row.classList.add('dragging'); });
        row.addEventListener('dragend', () => {
          row.draggable = false;
          const order = [...get('.lines').children].map(child => items[child.dataset.index]).filter(other => other !== fresh);
          reorder(order, order.indexOf(item));
        });
        row.prepend(grip);
      }
      row.dataset.index = index;
      // The new line stays last; a row dragged over it stops just above it.
      row.addEventListener('dragover', event => {
        const held = get('.lines .dragging');
        if (!held) return;
        event.preventDefault();
        if (held === row) return;
        const after = item !== fresh && [...row.parentNode.children].indexOf(held) < [...row.parentNode.children].indexOf(row);
        row.parentNode.insertBefore(held, after ? row.nextSibling : row);
      });
      const network = element('button', undefined, { type: 'button', class: 'network', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' });
      network.innerHTML = `<span class="network-mark"></span><span class="symbol" aria-hidden="true"></span><span class="save-scope"></span>${CHEVRON_ICON}`;
      network.onclick = () => { if (menuFor?.item === item) closeMenu(); else openMenu(item, network); };
      // The tick that confirms a save, shown on the line's corner only then.
      const mark = element('span', undefined, { class: 'mark', 'aria-hidden': 'true' });
      row.append(input, network, mark);
      wraps.observe(input);
      if (item !== fresh) {
        const remove = element('button', undefined, { type: 'button', class: 'quiet remove' });
        // A line never saved has nothing to keep: removing it is immediate.
        remove.onclick = () => {
          if (!item.saved) { lines.splice(lines.indexOf(item), 1); renderLines(null); return; }
          item.removed = !item.removed; showLine(item, row); updateControls();
        };
        row.append(remove);
      }
      showLine(item, row);
      return row;
    }));
    updateControls();
    attribution();
    queueMicrotask(onLayout);
    if (focusAt === null) return;
    const input = panel.querySelectorAll('.row textarea')[focusAt];
    if (input && !input.disabled) { input.focus(); input.select(); }
  }

  // The lists a save of these lines writes: for each network they touch, every
  // line in order, with these lines as they are now and the rest as saved.
  function plan(chosen) {
    const touched = new Set();
    for (const item of chosen) {
      if (item.saved) touched.add(item.saved.scope);
      if (!item.removed && item.tag.trim()) touched.add(item.scope);
    }
    if (descriptionDirty()) touched.add(opened);
    const lists = new Map([...touched].map(scope => [scope, []]));
    for (const item of all()) {
      const now = chosen.includes(item) ? (item.removed || !item.tag.trim() ? null : { tag: item.tag.trim(), scope: item.scope }) : item.saved;
      if (now && lists.has(now.scope)) lists.get(now.scope).push(now.tag);
    }
    if (descriptionDirty() && !known(opened).tags.length && !lists.get(opened)?.length) {
      throw new Error(`Add a tag for ${scopeName(opened)} before a description.`);
    }
    // A tag moving to another network is written where it is going before it
    // is taken from where it was, so the page never shows the address bare in
    // between, and a save cut short leaves it in both lists rather than neither.
    return [...lists].filter(([scope, tags]) => !sameTags(tags, known(scope).tags) || scope === opened && descriptionDirty())
      .sort(([, one], [, two]) => (one.length ? 0 : 1) - (two.length ? 0 : 1))
      .map(([scope, tags]) => ({ scope, tags,
        ...(scope === opened && descriptionDirty() ? { description: normalizeDescription(description) } : {}) }));
  }
  // The version a write must match. After our own write the book's answer is
  // the new version; until it arrives, the copy this view holds says it.
  function versionOf(scope) {
    const mine = seen.get(scope);
    const held = findRecord(activeState.records, address, scope);
    if (mine?.ours && held && matchesDraft(held, mine)) return held.version || null;
    return mine?.version ?? null;
  }
  // What a successful save leaves: the saved lines are plain again, removed
  // ones are gone, and a new tag becomes a line with a fresh blank under it.
  function settle(chosen, written) {
    const scopes = new Set(written.map(entry => entry.scope));
    lines = lines.filter(item => !(chosen.includes(item) && (item.removed || !item.tag.trim())));
    for (const item of lines) {
      if (chosen.includes(item)) { item.tag = item.tag.trim(); item.saved = { tag: item.tag, scope: item.scope }; item.moved = false; }
      else if (item.saved && scopes.has(item.saved.scope)) item.moved = false;
    }
    if (chosen.includes(fresh) && fresh.tag.trim()) { lines.push(line(fresh.tag.trim(), fresh.scope)); fresh = blank(); }
    adding = false;
  }
  let retry = null;
  async function commit(chosen, { next = false } = {}) {
    if (closed || activeState.readOnly || phase !== 'idle' || activeState.activeBook !== book || (!chosen.length && !descriptionDirty())) return;
    let writes;
    try { writes = plan(chosen).map(entry => ({ ...entry, tags: normalizeTags(entry.tags) })); }
    catch (error) { get('.notice').textContent = error.message; queueMicrotask(onLayout); return; }
    retry = () => commit(chosen);
    const rows = chosen.map(item => rowOf(item)).filter(Boolean);
    phase = 'saving';
    guard();
    let at = null;
    try {
      for (const entry of writes) {
        at = entry.scope;
        // A suggestion rewritten before it was ever saved is a name composed by
        // hand, and carries no origin. The book keeps the origin of a record
        // that already has one, so this only ever names a record being created.
        const source = prefill && !known(entry.scope).version && entry.tags[0] === prefill.name ? prefill.source : undefined;
        await save({ book, address, ...entry, version: versionOf(entry.scope), source });
        seen.set(entry.scope, { ...known(entry.scope), ...entry, description: entry.tags.length ? entry.description ?? known(entry.scope).description ?? '' : '', version: versionOf(entry.scope), ours: true });
      }
      if (closed) return;
      if (writes.some(entry => entry.scope === opened)) description = known(opened).description || '';
      settle(chosen, writes);
      phase = 'saved';
      guard();
      // Confirm the write first; a small local animation never determines
      // whether a save succeeded. Each saved line's tick draws itself on in
      // green while a ring leaves it. Brief enough to be over before anyone waits.
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      await Promise.all(rows.map(row => {
        const tick = row.querySelector('.mark');
        tick.innerHTML = COPIED_ICON;
        tick.classList.add('confirmed');
        row.classList.add('saved');
        return tick.animate(still ? [{ opacity: 1 }, { opacity: 1 }] : [
          { transform: 'scale(.6)', opacity: 0, boxShadow: '0 0 0 0 var(--0xtagger-success-pulse, transparent)' },
          { transform: 'scale(1.12)', opacity: 1, offset: .45 },
          { transform: 'scale(1)', opacity: 1, boxShadow: '0 0 0 7px transparent' },
        ], { duration: 320, easing: 'cubic-bezier(.2,.9,.3,1)' }).finished.catch(() => {});
      }));
      if (!still) await new Promise(resolve => setTimeout(resolve, 140));
      // A tag added with "+" and saved with Enter opens the next blank line, on
      // the same network, so several can be added in a row; Enter on that
      // blank closes.
      // Otherwise nothing left to save closes the editor, and anything still
      // waiting keeps it open.
      if (next) { adding = true; fresh.scope = next; }
      else if (!all().some(pending)) { finish(); return; }
      phase = 'idle';
      renderLines(next ? lines.length : null);
      guard();
    } catch (error) {
      if (closed) return;
      phase = 'idle';
      get('.notice').textContent = error.message;
      // A book that answered with something else puts its own panel on screen,
      // which is answer enough; anything else is said by the notice and by the
      // lines that were not saved.
      if (error.status !== 409) {
        for (const row of rows) row.animate(matchMedia('(prefers-reduced-motion: reduce)').matches ? REFUSED_STILL : REFUSED,
          { duration: 300, easing: 'ease-out' });
      }
      // A refusal only ever means the book now says something else for one
      // network. Show what it says and offer the two answers, each one click.
      if (error.status === 409 && at) {
        const scope = at;
        const theirs = { tags: error.current?.tags || [], version: error.current?.version || null, description: error.current?.description || '' };
        const box = get('.conflict');
        box.hidden = false;
        const take = element('button', 'Use these', { type: 'button', class: 'quiet' });
        take.onclick = () => {
          seen.set(scope, theirs);
          if (scope === opened) description = theirs.description;
          const first = lines.findIndex(item => item.saved?.scope === scope);
          const kept = lines.filter(item => item.saved?.scope !== scope);
          kept.splice(first < 0 ? kept.length : first, 0, ...theirs.tags.map(tag => line(tag, scope)));
          lines = kept;
          box.hidden = true; get('.notice').textContent = ''; renderLines(null);
        };
        const keep = element('button', 'Keep mine', { type: 'button', class: 'quiet' });
        // The other button beside it only changes what the lines show, as every
        // other control in this panel does. This one writes, so it answers to the
        // same rule as Enter: a website script sharing this page must not be able
        // to settle a conflict in favour of a draft nobody confirmed.
        keep.onclick = event => {
          if (!event.isTrusted) return;
          if (scope === opened && !Object.hasOwn(writes.find(entry => entry.scope === scope) || {}, 'description')) description = theirs.description;
          seen.set(scope, theirs);
          box.hidden = true; get('.notice').textContent = ''; retry?.();
        };
        box.replaceChildren(element('p', `${scopeName(scope)}: ${theirs.tags.join(' · ') || 'No tags'}`), take, keep);
        if (descriptions && theirs.description) box.prepend(element('p', theirs.description));
      }
      updateControls();
      queueMicrotask(onLayout);
    }
  }
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    // Enter saves every line with something to save, from a tag or from the
    // control that just marked one for removal; with nothing waiting, it closes.
    if (event.isTrusted && event.key === 'Enter' && event.target.matches('.row textarea, .remove') && !event.isComposing) {
      event.preventDefault(); event.stopPropagation();
      const waiting = all().filter(pending);
      // After "+", Enter keeps adding; naming a new address is usually one tag.
      const more = adding && event.target.closest('.row.fresh') && fresh.tag.trim() ? fresh.scope : false;
      if (waiting.length || descriptionDirty()) commit(waiting, { next: more });
      else finish();
    }
  });
  guard();
  renderLines();
  return {
    focus, updateVisibility,
    // Saved and showing its tick: about to close, so opening its tag again
    // starts a fresh editor rather than focusing this one.
    get confirming() { return phase === 'saved'; },
    // Opening another address, or clicking this one's tag again, is leaving:
    // the draft is saved first. A draft that cannot be saved here stays open.
    async leave(trusted = true) {
      // A save already sent (or confirming) needs nothing more from this view.
      if ((phase !== 'idle' || !edited() || activeState.activeBook === book) && await leave(trusted)) return true;
      if (!closed) {
        pageNotice = 'Press Enter to save this draft, or Cancel it.';
        guard(); focus();
      }
      return closed;
    },
    // Lines nobody has touched follow the book, so a name saved in another tab
    // or window is simply what you see rather than a conflict waiting to
    // happen. A draft with typing in it is never overwritten.
    updateState(next) {
      activeState = next;
      for (const [scope, mine] of seen) {
        const held = findRecord(next.records, address, scope);
        if (mine.ours && held && matchesDraft(held, mine)) seen.set(scope, { tags: held.tags, version: held.version || null, description: held.description || '' });
        else if (mine.ours && !held && !mine.tags.length) seen.delete(scope);
      }
      if (phase === 'idle' && !edited()) {
        const held = next.records.filter(item => item.address === address);
        const same = held.length === seen.size && held.every(item => sameTags(item.tags, known(item.scope).tags) && (item.version || null) === known(item.scope).version);
        if (!same) {
          const inputs = [...panel.querySelectorAll('.row textarea')];
          const here = inputs.indexOf(panel.getRootNode().activeElement);
          read(next);
          renderLines(here >= 0 ? here : null);
        }
      }
      guard();
    },
    detach(message = 'The page integration paused. Your draft is still safe to save to the book.') { pageNotice = message; guard(); },
    close: finish,
  };
}
