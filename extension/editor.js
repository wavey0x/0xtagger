import { findRecord, MAX_DESCRIPTION_LENGTH, matchesDraft, normalizeDescription, normalizeTags, sameTags, sourceName, usableName } from './shared.js';
import { reorderTags } from './reorder.js';
import { addressIdentity } from './checksum.js';
import { compareScopes, quickNetworks, scopeName, scopeSymbol } from './networks.js';
import { EDITOR_MARK, COPY_ICON, COPIED_ICON, EYE_ICON, EYE_OFF_ICON, TRASH_ICON, CHEVRON_ICON, CLOSE_ICON, GRIP_ICON, PLUS_ICON, confirmCopied, networkMark, walletMark } from './icons.js';

const element = (tag, text, attrs = {}) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};

export async function editorStyles(root) {
  const sheet = new CSSStyleSheet();
  const styles = await Promise.all(['colors.css', 'editor.css', 'motion.css'].map(async file =>
    (await fetch(new URL(file, import.meta.url))).text()));
  sheet.replaceSync(styles.join('\n'));
  root.adoptedStyleSheets = [sheet];
}

// A short acknowledgement for explicit saves. Changing wallets and entering
// the next name both go straight through once the write succeeds.
const ACKNOWLEDGE_MS = 280;

// Shared by the page popover and book. The draft never follows a recycled row.
//
// Every tag is a line of its own with the network it is for. The book keeps one
// list per network, so a line's network says which list its tag is in, and
// saving a line rewrites that list (and the one it left, when it moved).
export function createEditor(container, { address, scope: opened, state, save, close, onLayout = () => {}, visibility, toggleVisibility, suggestion = null, modal = false, popup = false, newScope = opened, descriptions = false, focusTag }) {
  const book = state.activeBook;
  const bookName = modal || popup || state.multipleBooks ? state.bookName : '';
  const { display: displayAddress, seed } = addressIdentity(address);
  const own = findRecord(state.records, address, opened);
  // What each network's list said when the editor last read it, and the
  // version a save to it must match.
  const seen = new Map();
  const known = scope => seen.get(scope) || { tags: [], version: null };
  const line = (tag, scope) => ({ tag, scope, saved: { tag, scope }, removed: false, moved: false });
  let lines = [];
  let description = '';
  const read = from => {
    seen.clear();
    const held = from.records.filter(item => item.address === address).sort((a, b) => compareScopes(a.scope, b.scope, opened));
    for (const record of held) seen.set(record.scope, { tags: record.tags, version: record.version, description: record.description || '' });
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
  // Manual entry for a new network may already have tags on another.
  // Start on the requested blank line, leaving the existing names alone.
  const needsLine = () => !lines.length || (modal && !seen.has(opened));
  const all = () => (needsLine() || adding || fresh.tag.trim() ? [...lines, fresh] : [...lines]);
  // Compared as a save would store it, so a stray space is not an edit.
  const pending = item => !item.saved ? Boolean(item.tag.trim())
    : item.removed || item.moved || item.tag.trim() !== item.saved.tag || item.scope !== item.saved.scope;
  // A name this editor put in the field itself is not something anyone typed.
  // Treating it as an unsaved draft would make opening one address and then
  // another ask to save work nobody did.
  const untouched = () => Boolean(prefill) && !lines.length && fresh.tag.trim() === prefill.name;
  const descriptionDirty = () => descriptions && description.replace(/\r\n?/g, '\n').trim() !== (known(opened).description || '');
  const edited = () => (!untouched() && all().some(pending)) || descriptionDirty();
  const removingAddress = () => seen.size > 0 && all().every(item => item.removed || !item.tag.trim());
  let phase = 'idle';
  let closed = false;
  let confirmation;
  let activeState = state;
  let pageNotice = '';

  const panel = element(modal ? 'dialog' : 'section', undefined, { class: 'editor', role: 'dialog', 'aria-label': 'Edit wallet tags' });
  panel.innerHTML = `
    <header>
      ${modal || popup ? walletMark(seed) : `<span class="brand" role="img" aria-label="0xtagger">${EDITOR_MARK}</span>`}
      <code></code>
      <button type="button" class="quiet copy" aria-label="Copy">${COPY_ICON}</button>
      <span class="source"></span>
      ${visibility ? '<div class="visibility-group"><button type="button" class="quiet visibility" role="switch" aria-label="Show my tags for this address" aria-checked="true"></button></div>' : ''}
      <button type="button" class="quiet close" aria-label="Close editor" title="Close">${CLOSE_ICON}</button>
    </header>
    <div class="fields">
      <div class="lines"></div>
      <div class="extras">
        ${descriptions ? `<details class="description"><summary></summary><textarea autocomplete="off" data-bwignore="true"></textarea></details>` : ''}
        ${modal && own ? `<button type="button" class="quiet clear" title="Remove tags on every network">${TRASH_ICON}Remove all tags</button>` : ''}
      </div>
    </div>
    <p class="notice" role="status"></p><div class="conflict" hidden></div>
    <div class="foot">
      <button type="button" class="quiet add" aria-label="Add tag" title="Add tag (Shift + Enter)" aria-keyshortcuts="Shift+Enter">${PLUS_ICON}Add tag</button>
      <button type="button" class="quiet discard" title="Leave without saving (Esc)" hidden>Cancel</button>
      <button type="button" class="save" title="Save (Enter)">Save</button>
    </div>
    <div class="networks" role="listbox" aria-label="Save for" popover="manual"></div>`;
  if (popup) panel.classList.add('popup');
  container.replaceChildren(panel);
  const get = selector => panel.querySelector(selector);
  if (popup || modal) get('code').classList.add('whole');
  get('.save').onclick = event => { if (event.isTrusted) commit(all().filter(pending)); };
  // A description belongs to the network the editor was opened for. Like the
  // tags, it saves on leaving; Enter is a line break, so Cmd/Ctrl+Enter saves.
  if (descriptions) {
    const input = get('.description textarea');
    input.placeholder = 'Add context about this address';
    get('.description').open = Boolean(description);
    input.oninput = event => {
      // Cap the inserted portion, preserving the text after the caret.
      // Count characters like the book does, including supplementary ones.
      if (!event.isComposing && input.value.length > MAX_DESCRIPTION_LENGTH) {
        const end = input.selectionStart;
        const prefix = [...input.value.slice(0, end)];
        const room = MAX_DESCRIPTION_LENGTH - [...input.value.slice(end)].length;
        if (prefix.length > room) input.setRangeText('', prefix.slice(0, Math.max(0, room)).join('').length, end, 'end');
      }
      description = input.value; showDescription(); updateActions();
    };
    input.onkeydown = event => {
      if (!event.isComposing && event.isTrusted && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(all().filter(pending)); }
    };
  }
  function showDescription() {
    if (!descriptions) return;
    const summary = get('.description summary');
    const title = `${description ? 'Description' : 'Add description'} · ${scopeName(opened)}`;
    if (summary.textContent !== title) summary.textContent = title;
    const input = get('.description textarea');
    input.setAttribute('aria-label', `Description for ${scopeName(opened)}`);
    if (input.value !== description) input.value = description;
    input.disabled = phase !== 'idle' || activeState.readOnly === true || activeState.activeBook !== book;
    input.classList.toggle('dirty', descriptionDirty());
  }
  // The whole address is in the text, so selecting or reading it gives all of
  // it; only its middle is folded away on screen.
  get('code').append(element('span', displayAddress.slice(0, 6)), element('span', displayAddress.slice(6, -4), { class: 'fold' }), element('span', displayAddress.slice(-4)));
  get('code').title = displayAddress;
  const origin = modal && own?.source ? `Source: ${sourceName(own.source)}` : '';
  get('.source').textContent = bookName;
  if (origin) get('.source').append(element('small', origin));
  get('.source').title = [bookName ? `Saving to ${bookName}` : 'Saving to your address book', origin].filter(Boolean).join(' · ');
  get('.source').setAttribute('aria-label', get('.source').title);
  get('.copy').title = `Copy ${displayAddress}`;
  const menu = get('.networks');
  let menuFor = null;
  // A modal owns its backdrop. Wait for an actual tap there, so starting
  // a scroll outside the sheet cannot silently save the current draft.
  const outsideEvent = modal ? 'click' : 'pointerdown';
  function outside(event) {
    const path = event.composedPath();
    const box = modal && panel.getBoundingClientRect();
    const inside = path.includes(menu) || path.includes(panel) && (!modal || path[0] !== panel ||
      event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom);
    if (modal && menuFor && !inside) { closeMenu(); return; }
    if (menuFor && !path.includes(menu) && !path.includes(menuFor.button)) closeMenu();
    if (!popup && event.button === 0 && !inside && !path.some(node => node.matches?.('[data-0xtagger-edit]'))) leave(event.isTrusted);
  }
  // Clicking away keeps what was typed: anything waiting is saved, and the
  // editor closes once it is. A failed save leaves it open with the draft.
  // Escape is the way to leave without saving. A website script cannot save
  // by faking a click, so one leaves an edited draft where it is.
  async function leave(trusted) {
    // A book dialog keeps the only copy of a draft until the server
    // confirms it. A second tap must not swallow a failed save.
    if (modal && phase === 'saving') return false;
    // Removing the entire address also removes its descriptions. Only the
    // explicit Remove action or Enter in a field can confirm that decision.
    if (phase !== 'idle' || !edited() || removingAddress()) { finish(); return true; }
    if (!trusted) return false;
    await commit(all().filter(pending), { leaving: true });
    return closed;
  }
  // Dismiss before the browser focuses the clicked website control. The
  // composed path distinguishes panel content across its shadow boundary.
  panel.ownerDocument.addEventListener(outsideEvent, outside, true);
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
      clearTimeout(confirmation);
      panel.ownerDocument.removeEventListener(outsideEvent, outside, true);
      frame.removeEventListener('blur', blurred);
      cancelDrag();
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
    if (button.firstChild && button.getAttribute('aria-checked') === String(!view.hidden)) return;
    button.setAttribute('aria-checked', String(!view.hidden));
    button.innerHTML = view.hidden ? EYE_OFF_ICON : EYE_ICON;
    button.title = `${view.hidden ? 'Show my tags' : 'Show website original'} for this address on this page. Resets on refresh.`;
  }
  if (visibility) get('.visibility').onclick = () => { if (!closed) { toggleVisibility(); updateVisibility(); } };
  // The toolbar popup has explicit Save and Cancel actions. Closing it must
  // never issue a write. The book keeps its existing click-away behavior.
  if (popup) {
    get('.close').title = 'Close without saving';
    get('.close').onclick = finish;
  }
  else get('.close').onclick = event => leave(event.isTrusted);
  if (modal) panel.addEventListener('cancel', event => {
    event.preventDefault();
    if (menuFor) closeMenu();
    else if (phase !== 'saving') finish();
  });
  if (get('.clear')) get('.clear').onclick = () => {
    if (fresh.tag.trim()) { lines.push(fresh); fresh = blank(); }
    for (const item of lines) item.removed = true;
    adding = false;
    renderLines(null);
    get('.save').focus();
  };
  get('.copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(displayAddress);
      confirmCopied(get('.copy'));
    }
    catch { get('code').classList.add('whole'); get('.notice').textContent = 'Select the full address above to copy it.'; queueMicrotask(onLayout); }
  };

  // Menus on a site use the browser's top layer to escape clipping. A
  // toolbar popup sizes itself from its content, so its list opens in flow.
  if (popup) { menu.removeAttribute('popover'); menu.hidden = true; }
  const viewport = modal ? frame.visualViewport : null;
  function placeMenu() {
    if (popup || !menuFor) return;
    const at = menuFor.button.getBoundingClientRect();
    const wanted = Math.min(328, menu.scrollHeight + 2);
    const first = viewport?.offsetTop || 0;
    const last = first + (viewport?.height || frame.innerHeight);
    const below = last - at.bottom - 12;
    const above = at.top - first - 12;
    const down = below >= wanted || below >= above;
    const height = Math.min(wanted, Math.max(104, down ? below : above), last - first - 16);
    const top = down ? at.bottom + 4 : at.top - height - 4;
    const width = menu.offsetWidth;
    menu.style.maxHeight = `${height}px`;
    menu.style.left = `${Math.max(8, Math.min(at.right - width, frame.innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(first + 8, Math.min(top, last - height - 8))}px`;
  }
  function focusOption(option) {
    option.focus({ preventScroll: true });
    // Scrolling a list must never drag the host page along with it.
    const scroller = popup ? get('.fields') : menu;
    const rect = option.getBoundingClientRect(), bounds = scroller.getBoundingClientRect();
    if (rect.bottom > bounds.bottom - 5) scroller.scrollTop += rect.bottom - bounds.bottom + 5;
    if (rect.top < bounds.top + 5) scroller.scrollTop += rect.top - bounds.top - 5;
  }
  function openMenu(item, button) {
    closeMenu();
    const choices = ['global', ...quickNetworks.map(network => `eip155:${network.chain}`)];
    if (!choices.includes(item.scope)) choices.push(item.scope);
    menu.replaceChildren(...choices.map(choice => {
      const option = element('button', undefined, { type: 'button', role: 'option', 'aria-selected': String(choice === item.scope), 'data-scope': choice, tabindex: '-1' });
      option.innerHTML = networkMark(choice);
      option.append(element('span', scopeName(choice), { class: 'name' }));
      const named = choice !== 'global' && known(choice).tags.join(', ');
      if (named) { option.append(element('i', undefined, { class: 'own', 'aria-label': 'Has tags' })); option.title = named; }
      const symbol = scopeSymbol(choice);
      if (!scopeName(choice).endsWith(symbol)) option.append(element('span', symbol, { class: 'symbol' }));
      option.onclick = () => {
        closeMenu();
        item.scope = choice;
        // Before the first tag exists, its network also owns the new
        // description. Existing notes always stay tied to their record.
        if (modal && !seen.size && !lines.length) opened = newScope = choice;
        showLine(item);
        updateControls();
        rowOf(item).querySelector('textarea').focus({ preventScroll: true });
      };
      return option;
    }));
    menuFor = { item, button, letters: '', typedAt: 0 };
    if (popup) {
      button.closest('.row').after(menu);
      menu.hidden = false;
    } else {
      menu.showPopover();
      placeMenu();
      frame.addEventListener('resize', placeMenu, { passive: true });
      frame.addEventListener('scroll', placeMenu, { capture: true, passive: true });
      // On iOS the keyboard can finish closing after the menu opens.
      viewport?.addEventListener('resize', placeMenu);
      viewport?.addEventListener('scroll', placeMenu);
      get('.fields').addEventListener('scroll', placeMenu, { passive: true });
    }
    button.setAttribute('aria-expanded', 'true');
    focusOption(menu.querySelector('[aria-selected="true"]'));
  }
  function closeMenu() {
    if (!menuFor) return;
    menuFor.button.setAttribute('aria-expanded', 'false');
    menuFor = null;
    if (popup) {
      menu.hidden = true;
      panel.append(menu);
    } else {
      menu.hidePopover();
      frame.removeEventListener('resize', placeMenu);
      frame.removeEventListener('scroll', placeMenu, { capture: true });
      viewport?.removeEventListener('resize', placeMenu);
      viewport?.removeEventListener('scroll', placeMenu);
      get('.fields').removeEventListener('scroll', placeMenu);
    }
  }
  menu.addEventListener('keydown', event => {
    if (!menuFor || event.isComposing) return;
    const options = [...menu.children];
    const at = options.indexOf(menu.getRootNode().activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    let destination;
    if (step) destination = options[(at + step + options.length) % options.length];
    else if (event.key === 'Home' || event.key === 'End') destination = options.at(event.key === 'Home' ? 0 : -1);
    else if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      const { button } = menuFor;
      closeMenu();
      button.focus({ preventScroll: true });
    } else if (!event.metaKey && !event.ctrlKey && !event.altKey && /^[a-z0-9]$/i.test(event.key)) {
      const letter = event.key.toLowerCase();
      menuFor.letters = (event.timeStamp - menuFor.typedAt < 650 ? menuFor.letters : '') + letter;
      menuFor.typedAt = event.timeStamp;
      const matches = text => options.find(option => scopeName(option.dataset.scope).toLowerCase().startsWith(text));
      destination = matches(menuFor.letters) || matches(letter);
    }
    if (destination) { event.preventDefault(); focusOption(destination); }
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
    if (get('.notice').textContent !== notice) get('.notice').textContent = phase === 'saved' ? '' : notice;
  }
  // Typing does no layout work of its own; only a name wrapping onto another
  // line, or back, changes the panel's height and moves it.
  const wraps = new ResizeObserver(() => { if (!closed) onLayout(); });
  wraps.observe(panel);
  const rowOf = item => [...panel.querySelectorAll('.row')][all().indexOf(item)];
  // One line's state, said on the line: tinted while it has something to save,
  // plain once it is saved.
  function showLine(item, row = rowOf(item)) {
    if (!row) return;
    const waiting = pending(item);
    row.classList.toggle('dirty', waiting);
    row.classList.toggle('removed', item.removed);
    row.dataset.scope = item.scope;
    row.querySelector('.network-mark').innerHTML = networkMark(item.scope);
    const symbol = scopeSymbol(item.scope);
    row.querySelector('.symbol').textContent = symbol.length > 7 ? symbol.slice(0, 2) + '…' + symbol.slice(-3) : symbol;
    row.querySelector('.save-scope').textContent = scopeName(item.scope);
    row.querySelector('.network').title = `Network: ${scopeName(item.scope)}`;
    row.querySelector('.network').classList.toggle('everywhere', item.scope === 'global');
    const remove = row.querySelector('.remove');
    if (remove) {
      const index = Number(row.dataset.index) + 1;
      // A removed line says what will happen and offers the way back in words.
      if (item.removed) remove.textContent = 'Undo'; else remove.innerHTML = CLOSE_ICON;
      remove.setAttribute('aria-label', `${item.removed ? 'Undo removal of' : 'Remove'} tag ${index}`);
      remove.title = item.removed ? 'Undo removal' : 'Remove tag';
    }
  }
  function updateControls() {
    updateVisibility();
    showDescription();
    const items = all();
    const busy = phase !== 'idle' || activeState.readOnly === true || activeState.activeBook !== book;
    if (panel.dataset.phase !== phase) panel.dataset.phase = phase;
    // Priority only has meaning among names on the same network.
    const counts = new Map();
    for (const item of lines) if (!item.removed) counts.set(item.scope, (counts.get(item.scope) || 0) + 1);
    // Keep the saved lines in place while their confirmation is visible.
    if (phase !== 'saved') get('.lines').classList.toggle('ranked', [...counts.values()].some(count => count > 1));
    panel.querySelectorAll('.row').forEach((row, index) => {
      const item = items[index];
      const input = row.querySelector('textarea');
      input.disabled = busy || item.removed;
      const grip = row.querySelector('.grip');
      if (grip && phase !== 'saved') {
        grip.hidden = item.removed || counts.get(item.scope) < 2;
        if (grip.hidden) input.removeAttribute('aria-keyshortcuts');
        else input.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
      }
      row.querySelector('.network').disabled = busy;
      const remove = row.querySelector('.remove');
      if (remove) remove.disabled = busy;
    });
    get('.add').disabled = busy;
    get('.discard').disabled = phase !== 'idle';
    get('.close').disabled = (popup && phase !== 'idle') || (modal && phase === 'saving');
    if (get('.clear')) get('.clear').disabled = busy || !lines.some(item => !item.removed);
    updateActions();
  }
  // Typing updates only this line and the actions. Never rebuild icons or
  // reassign disabled states on every other field at the keyboard repeat rate.
  function updateActions() {
    const changed = edited();
    const removing = changed && removingAddress();
    panel.classList.toggle('removing', removing);
    if (descriptions) get('.description textarea').readOnly = removing;
    get('.add').hidden = (needsLine() || adding) && !fresh.tag.trim();
    get('.discard').hidden = !popup && !changed;
    if (!popup) {
      const closeButton = get('.close');
      const title = changed && !removing ? 'Save and close' : 'Close';
      if (closeButton.title !== title) {
        closeButton.title = title;
        closeButton.setAttribute('aria-label', `${title} editor`);
        closeButton.innerHTML = changed && !removing ? COPIED_ICON : CLOSE_ICON;
      }
    }
    const submit = get('.save');
    submit.disabled = phase !== 'idle' || activeState.readOnly || activeState.activeBook !== book || !(changed || untouched());
    const label = phase === 'saving' ? 'Saving…' : phase === 'saved' ? 'Saved' : removing ? 'Remove' : 'Save';
    submit.title = removing ? 'Remove all tags and descriptions' : 'Save (Enter)';
    if (submit.textContent !== label) submit.textContent = label;
  }
  const cancelDrag = reorderTags(get('.lines'), (from, to) => {
    const [moved] = lines.splice(from, 1);
    lines.splice(to, 0, moved);
    // Only order within a network is stored. Moving a line back to its
    // original place cancels the change, including the pending write.
    const ranks = new Map();
    for (const item of lines) {
      if (!item.saved) continue;
      const { scope, tag } = item.saved;
      const index = ranks.get(scope) || 0;
      item.moved = tag !== known(scope).tags[index];
      ranks.set(scope, index + 1);
    }
    renderLines(to);
  });
  // "+" opens the new line; pressed again with a tag in it, that tag becomes a
  // line of its own and a new blank opens under it.
  get('.discard').onclick = () => finish();
  get('.add').onclick = addTag;
  function addTag() {
    if (get('.add').hidden || get('.add').disabled) return;
    if (fresh.tag.trim()) { lines.push(fresh); fresh = blank('', fresh.scope); }
    adding = true;
    renderLines(lines.length);
    rowOf(fresh)?.classList.add('arriving');
  }
  function renderLines(focusAt = 0) {
    cancelDrag();
    closeMenu();
    const items = all();
    get('.lines').replaceChildren(...items.map((item, index) => {
      const row = element('div', undefined, { class: item === fresh ? 'row fresh' : 'row' });
      // A tag is one line of text, but a long one wraps so the whole name is
      // always in view; Enter saves, so it never holds a line break.
      // Validate length in code points on save. HTML maxlength counts
      // UTF-16 units and cuts a pasted emoji label short without warning.
      const input = element('textarea', undefined, { rows: 1, name: `0xtagger-tag-${index + 1}`, 'aria-label': `Tag ${index + 1}`, 'aria-multiline': 'false', autocomplete: 'off', 'data-bwignore': 'true', spellcheck: 'false' });
      if (item === fresh) input.placeholder = lines.length ? 'Add a tag' : 'Name this address';
      input.value = item.tag;
      // A pasted line break becomes a space, in place, so the caret stays put.
      input.oninput = () => {
        if (/[\r\n]/.test(input.value)) { const at = input.selectionStart; input.value = input.value.replace(/[\r\n]/g, ' '); input.setSelectionRange(at, at); }
        item.tag = input.value;
        row.classList.remove('refused');
        if (row.classList.contains('saved')) clearConfirmation(row);
        row.classList.toggle('dirty', pending(item));
        if (item === fresh) attribution();
        updateActions();
      };
      // Order is priority: within one network, the first is the one a page
      // shows. A row is dragged by its handle, or moved with Alt and an arrow.
      if (item !== fresh && lines.length > 1) {
        const grip = element('span', undefined, { class: 'grip', title: 'Reorder on this network · Drag or press Alt + ↑ / ↓', 'aria-hidden': 'true' });
        grip.innerHTML = GRIP_ICON;
        row.prepend(grip);
      }
      row.dataset.index = index;
      const network = element('button', undefined, { type: 'button', class: 'network', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' });
      network.innerHTML = `<span class="network-mark"></span><span class="symbol" aria-hidden="true"></span><span class="save-scope"></span>${CHEVRON_ICON}`;
      network.onkeydown = event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openMenu(item, network); }
      };
      network.onclick = () => { if (menuFor?.item === item) closeMenu(); else openMenu(item, network); };
      // The tick that confirms a save, shown on the line's corner only then.
      const mark = element('span', undefined, { class: 'mark', 'aria-hidden': 'true' });
      row.append(input, network, mark);
      if (item !== fresh) {
        const remove = element('button', undefined, { type: 'button', class: 'quiet remove' });
        // A line never saved has nothing to keep: removing it is immediate.
        remove.onclick = () => {
          if (!item.saved && !item.removed) { lines.splice(lines.indexOf(item), 1); renderLines(Math.max(0, index - 1)); return; }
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
    if (input && !input.disabled) {
      input.focus({ preventScroll: true });
      input.select();
      const fields = get('.fields');
      if (fields.scrollHeight > fields.clientHeight) {
        const bounds = fields.getBoundingClientRect();
        const active = input.closest('.row').getBoundingClientRect();
        if (active.bottom > bounds.bottom) fields.scrollTop += active.bottom - bounds.bottom;
        else if (active.top < bounds.top) fields.scrollTop += active.top - bounds.top;
      }
    }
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
    if (mine?.ours && held && matchesDraft(held, mine)) return held.version;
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
  function confirmRow(row) {
    const tick = row.querySelector('.mark');
    tick.innerHTML = COPIED_ICON;
    tick.classList.add('confirmed');
    row.classList.add('saved');
  }
  function clearConfirmation(row) {
    row.classList.remove('saved');
    row.querySelector('.mark').classList.remove('confirmed');
  }
  let retry = null;
  async function commit(chosen, { next = false, leaving = false } = {}) {
    if (closed || activeState.readOnly || phase !== 'idle' || activeState.activeBook !== book || (!chosen.length && !descriptionDirty())) return;
    let writes;
    try { writes = plan(chosen).map(entry => ({ ...entry, tags: normalizeTags(entry.tags) })); }
    catch (error) { get('.notice').textContent = error.message; queueMicrotask(onLayout); return; }
    retry = () => commit(chosen);
    const rows = chosen.map(item => rowOf(item)).filter(Boolean);
    phase = 'saving';
    for (const row of rows) row.classList.remove('refused');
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
      if (leaving) { finish(); return; }
      if (next || all().some(pending)) {
        if (next) { adding = true; fresh.scope = next; }
        phase = 'idle';
        renderLines(next ? lines.length : null);
        guard();
        if (next) {
          rowOf(fresh)?.classList.add('arriving');
          const added = rowOf(lines.at(-1));
          confirmRow(added);
          confirmation = setTimeout(() => clearConfirmation(added), ACKNOWLEDGE_MS);
        }
        return;
      }
      phase = 'saved';
      guard();
      for (const row of rows) confirmRow(row);
      confirmation = setTimeout(finish, ACKNOWLEDGE_MS);
    } catch (error) {
      if (closed) return;
      phase = 'idle';
      get('.notice').textContent = error.message;
      if (error.status !== 409) for (const row of rows) row.classList.add('refused');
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
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (!modal || phase !== 'saving') finish();
    }
    // Enter saves from a tag field. On buttons, keep native activation,
    // especially when the action under the keyboard is Undo.
    if (event.isTrusted && event.key === 'Enter' && event.target.matches('.row textarea')) {
      event.preventDefault(); event.stopPropagation();
      if (event.shiftKey) {
        addTag();
        return;
      }
      const waiting = all().filter(pending);
      // After "+", Enter keeps adding; naming a new address is usually one tag.
      const more = !event.ctrlKey && !event.metaKey && adding && event.target.closest('.row.fresh') && fresh.tag.trim() ? fresh.scope : false;
      if (waiting.length || descriptionDirty()) commit(waiting, { next: more });
      else finish();
    }
  });
  if (modal) panel.showModal();
  guard();
  const matched = lines.findIndex(item => item.scope === opened && item.tag === focusTag);
  renderLines(needsLine() ? lines.length : Math.max(0, matched));
  return {
    address, focus, updateVisibility,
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
      if (next.activeBook !== book) { guard(); return; }
      for (const [scope, mine] of seen) {
        const held = findRecord(next.records, address, scope);
        if (mine.ours && held && matchesDraft(held, mine)) seen.set(scope, { tags: held.tags, version: held.version, description: held.description || '' });
        else if (mine.ours && !held && !mine.tags.length) seen.delete(scope);
      }
      if (phase === 'idle' && !edited()) {
        const held = next.records.filter(item => item.address === address);
        const same = held.length === seen.size && held.every(item => sameTags(item.tags, known(item.scope).tags) && item.version === known(item.scope).version);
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
