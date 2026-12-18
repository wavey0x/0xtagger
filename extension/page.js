import { adapters } from './adapters.js';
import { addressAt } from './detect.js';
import { applyChange, indexBook, parseAddress, query, recordKey, normalizeScope, scanDelay, usableName, UI, UI_ATTRIBUTE, UNSAFE_HOST } from './shared.js';
import { createEditor } from './editor.js';
import { createOverlay } from './overlay.js';
import { TAG_ICON } from './icons.js';
import { tagAppearance, normalizeLook } from './look.js';
import { checksumAddress } from './checksum.js';

const ADDRESS = 'data-0xtagger-address';
const TAG = 'data-0xtagger-tag';
const ON = 'data-0xtagger-on';
const CLIP = 'data-0xtagger-clip';
const TEXT = 'data-0xtagger-text';
const ANCHOR = 'data-0xtagger-anchor';
// The address kept beside a name on the one display a page is about.
const SHORT = 'data-0xtagger-short';
// How tags look: set on the page root for the names, and on each glyph's own
// shadow host, which the palette does not reach past. PAINT marks a colour laid
// through the letters rather than one ink.
const STYLE = 'data-0xtagger-style';
const WEIGHT = 'data-0xtagger-weight';
const PAINT = 'data-0xtagger-paint';
const abbreviate = address => `${address.slice(0, 6)}…${address.slice(-4)}`;
const layoutParent = element => element.assignedSlot?.parentElement || element.parentElement || element.getRootNode().host;

async function componentStyles() {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(await (await fetch(new URL('page.css', import.meta.url))).text());
  return sheet;
}

export async function createPageController({
  url = () => new URL(location.href), state: initialState, look: initialLook,
  save, report = () => {}, resume = () => {}, framed,
}) {
  const doc = document;
  const win = doc.defaultView;
  // Whether this document is one a page embedded. Comparing the two window
  // references touches nothing a cross-origin parent would withhold.
  const embedded = framed ?? (win.top !== win);
  let state = initialState;
  let look = normalizeLook(initialLook);
  let book = indexBook(state.records);
  let adapter;
  let observed;
  let appearance;
  let health = { status: 'waiting' };
  let href = '';
  let stopped = false;
  let paused = false;
  let timer;
  // What the last scan cost, in milliseconds: it paces the next one.
  let cost = 0;
  let grace;
  let probing = false;
  let reported = false;
  let editor;
  let editorTarget;
  let contextTarget;
  const targets = new Map();
  const buttonOwners = new WeakMap();
  let nextAnchor = 0;
  const dirty = new Set();
  // Temporary comparisons belong to this page and chain, never the saved book.
  const hiddenTags = new Set();
  const watchers = new Set();

  const [overlay, pageSheet] = await Promise.all([createOverlay(doc, win), componentStyles()]);
  const components = new Map();
  // Keep the editor beside the row it belongs to, while there still is one.
  // The editor sits by the tag that opened it, which on a long row can be far
  // from where the address starts.
  const tagOf = target => (target && targets.get(target.element))?.editButton || target?.editButton;
  const position = (fit = false) => { if (editor) overlay.position(editorTarget?.element, fit, tagOf(editorTarget)); };
  const abort = new AbortController();
  const listen = (target, type, callback, options = {}) => target.addEventListener(type, callback, { ...options, signal: abort.signal });

  function markSurface(target) {
    const mode = appearance.on(target.level);
    const shown = shownOn(target);
    if (shown.getAttribute(ON) !== mode) shown.setAttribute(ON, mode);
    const slot = target.editButton;
    if (slot) {
      if (slot.getAttribute(ON) !== mode) slot.setAttribute(ON, mode);
      slot.toggleAttribute('data-dark', target.level < .179);
      markLook(slot);
    }
  }
  function markLook(element) {
    if (element.getAttribute(STYLE) !== look.style) element.setAttribute(STYLE, look.style);
    if (element.getAttribute(WEIGHT) !== look.weight) element.setAttribute(WEIGHT, look.weight);
    element.toggleAttribute(PAINT, look.color === 'rainbow');
  }
  const lookSheet = new win.CSSStyleSheet();
  doc.adoptedStyleSheets.push(lookSheet);
  overlay.shadow.adoptedStyleSheets.push(lookSheet);
  function setLook(next) {
    look = normalizeLook(next);
    appearance = tagAppearance(look);
    lookSheet.replaceSync(appearance.css);
    markLook(doc.documentElement);
    for (const target of targets.values()) markSurface(target);
  }
  setLook(look);
  function row(parent) {
    if (!parent) return false;
    const style = win.getComputedStyle(parent);
    return style.display.includes('flex') && !style.flexDirection.startsWith('column');
  }
  // An adapter matches the element that proves identity, which on some sites is
  // only a wrapper: a search suggestion matches the link, whose address sits two
  // boxes further in. Annotating the wrapper gives the name and the glyph a line
  // of their own under the row, because the wrapper's content is block-level. So
  // follow the address down to the innermost box that still holds all of it, and
  // annotate that. Where the match already is that box, nothing moves.
  function displayBox(element, address) {
    const shows = box => box.textContent.toLowerCase().replace(/\s/g, '').includes(address);
    for (let box = element; ; ) {
      const inside = [...box.children].filter(child => !child.matches(UI) && child.textContent.trim());
      // Follow the address wherever exactly one child still shows it: a row that
      // sets a site's name above the address keeps the two on separate lines,
      // and only one of those lines is the one being annotated. Failing that,
      // follow a child that holds everything this box holds.
      const showing = inside.filter(shows);
      const next = showing.length === 1 ? showing[0]
        : inside.length === 1 && inside[0].textContent.trim() === box.textContent.trim() ? inside[0] : null;
      // An inline child shares the line it was given, so the annotation is
      // already on the right one. Only a block-level child takes a line of its
      // own, and that is the line the name and the glyph have to follow it onto.
      // A box holding the name beside something that is not text — an icon a
      // site draws from a pseudo-element of its own — is not all name. Standing
      // in for the whole box would take that icon down with the text it hides,
      // so the name is followed into the child that holds it even there.
      const decorated = box.children.length > inside.length;
      if (!next || (!decorated && win.getComputedStyle(next).display.startsWith('inline'))) return box;
      box = next;
    }
  }
  // A rescan replaces the box whenever the site rebuilds it; until one happens,
  // the match itself is always still there to fall back on.
  const shownOn = target => (target.display?.isConnected ? target.display : target.element);
  function buttonPosition(target) {
    // The glyph may follow the display wherever it stays on the same line: in
    // inline flow, or as the next item on a flex row. Anything else — a block,
    // a cell, a column or a grid — would give it a line of its own, so there it
    // goes inside the box that shows the address. Its SVG lives in a shadow
    // root and so contributes no text to the site's own copy sources.
    const shown = shownOn(target);
    const anchor = shown === target.element ? (target.element.closest('a[href]') || target.element) : shown;
    // A control an adapter vouched for is still a control: putting our own
    // button inside it would nest one button in another, and hand its presses
    // to whatever the control does. It goes after the control, wherever that
    // leaves it.
    const vouched = adapter.allowed ? anchor.closest(adapter.allowed) : null;
    if (vouched) return { after: vouched };
    // A new grid item displaces the site's next control. Stay in the
    // cell for text; beside a link, anchor a sibling outside the grid flow
    // so a press on either control still belongs to that control alone.
    const parent = layoutParent(anchor);
    if (adapter.textOnly && parent && win.getComputedStyle(parent).display.includes('grid')) {
      return anchor.matches('a[href]') ? { beside: anchor } : { inside: anchor };
    }
    if (adapter.textOnly && anchor.matches('td,th,li')) return { inside: anchor };
    // A box that clips what overflows it — a truncating cell — would swallow the
    // glyph, so there it goes beside the box rather than inside it.
    const carries = box => {
      const style = win.getComputedStyle(box);
      return style.display.startsWith('inline') || style.overflow !== 'visible' || row(layoutParent(box));
    };
    // Annotating a name inside a link leaves the glyph inside the link, which
    // is a button nested in one more thing that answers a press. Where the row
    // can carry it beside the link, that is where it goes. Where it cannot, a
    // glyph on a line of its own is the worse of the two, so it stays put.
    const link = anchor.closest('a[href]');
    if (link && link !== anchor && carries(link)) return { after: link };
    if (carries(anchor)) return { after: anchor };
    return adapter.textOnly && link ? { beside: link } : { inside: anchor };
  }
  function addEditButton(target) {
    const slot = doc.createElement('span');
    slot.setAttribute(UI_ATTRIBUTE, '');
    slot.setAttribute('data-0xtagger-edit', '');
    slot.style.cssText = 'all:initial;display:inline-flex;vertical-align:middle;flex-shrink:0;width:20px;height:20px;margin-inline-start:3px;font-size:14px;';
    const root = slot.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = overlay.shadow.adoptedStyleSheets;
    const button = doc.createElement('button');
    button.type = 'button'; button.className = 'inline-tag';
    button.setAttribute('aria-label', 'Edit wallet tags'); button.title = 'Edit tags';
    button.innerHTML = TAG_ICON;
    // Keep a suggestion's search field focused until activation. Otherwise its
    // blur handler can hide this button before the browser delivers the click.
    button.onpointerdown = event => { event.preventDefault(); event.stopPropagation(); };
    button.onanimationend = event => {
      if (event.animationName === 'tagger-pop') button.classList.remove('is-popping');
    };
    button.onclick = event => {
      event.preventDefault(); event.stopPropagation();
      // Restart the small payoff on every activation, including keyboard clicks.
      // The effect is visual only; opening the editor never waits for it.
      button.classList.remove('is-popping');
      if (!win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        void button.offsetWidth;
        button.classList.add('is-popping');
      }
      open(targets.get(target.element), { toggle: true, trusted: event.isTrusted });
    };
    root.append(button);
    target.editButton = slot;
    buttonOwners.set(slot, target.element);
  }
  function placeButton(target, position) {
    if (!target.editButton) addEditButton(target);
    const slot = target.editButton;
    if (target.nameLine) {
      if (slot.parentNode !== target.nameLine) target.nameLine.append(slot);
      return;
    }
    if (!position) return;
    if (target.anchor && target.anchor !== position.beside) {
      releaseAnchor(target.anchor);
      target.anchor = null;
      slot.style.removeProperty('position-anchor');
      slot.removeAttribute(ANCHOR);
    }
    if (position.beside) {
      const link = position.beside;
      const name = target.anchor ? slot.style.getPropertyValue('position-anchor') : `--0xtagger-wallet-${++nextAnchor}`;
      link.toggleAttribute(ANCHOR, true);
      if (link.style.getPropertyValue('--0xtagger-anchor') !== name) link.style.setProperty('--0xtagger-anchor', name);
      slot.toggleAttribute(ANCHOR, true);
      slot.style.setProperty('position-anchor', name);
      target.anchor = link;
    }
    const after = position.after || position.beside;
    if (after) {
      if (after.slot && slot.slot !== after.slot) slot.slot = after.slot;
      else if (!after.slot) slot.removeAttribute('slot');
      if (after.nextSibling !== slot) after.after(slot);
    } else if (slot.parentNode !== position.inside) {
      slot.removeAttribute('slot');
      position.inside.append(slot);
    }
  }
  function releaseAnchor(link) {
    if (!link) return;
    link.removeAttribute(ANCHOR);
    link.style.removeProperty('--0xtagger-anchor');
    if (!link.style.length) link.removeAttribute('style');
  }
  function restore(box) {
    if (!box) return;
    for (const name of [TAG, SHORT, CLIP, TEXT, ON]) box.removeAttribute(name);
    if (box.style.getPropertyValue('--0xtagger-size')) {
      box.style.removeProperty('--0xtagger-size');
      if (!box.style.length) box.removeAttribute('style');
    }
  }
  function remove(element) {
    const target = targets.get(element);
    if (!target) return;
    // The name may have been painted on a box further in, and a rescan may have
    // moved it since, so clear both candidates rather than guessing.
    restore(element);
    if (target.display !== element) restore(target.display);
    releaseAnchor(target.anchor);
    target.nameLine?.remove();
    element.removeAttribute(ADDRESS);
    if (target.description && element.getAttribute('aria-description') === target.description) element.removeAttribute('aria-description');
    targets.delete(element);
    target.editButton?.remove();
  }
  function clear() {
    for (const root of components.keys()) forgetComponent(root);
    for (const element of targets.keys()) remove(element);
    for (const node of doc.querySelectorAll('[data-0xtagger-name-line],[data-0xtagger-edit]')) node.remove();
    editor?.updateVisibility();
  }
  function recordFor(target) {
    return target.network && book.get(recordKey(target.address, target.network)) || book.get(recordKey(target.address));
  }
  // Measure a whole batch before touching the DOM. Reading display or overflow
  // after inserting each glyph forces the browser to lay out a long table once
  // per row. Only clipping depends on the adapter's *annotated* styles.
  function prepare(target, read) {
    const tag = target.naming !== false && !hiddenTags.has(recordKey(target.address, target.network)) &&
      recordFor(target)?.tags[0];
    const separate = tag && target.nameBefore?.isConnected;
    if (!separate && target.nameLine) target.display = displayBox(target.element, target.address);
    const place = !state.readOnly && !separate && (adapter.textOnly || !target.editButton?.isConnected || target.nameLine)
      ? buttonPosition(target) : null;
    const trailer = tag && adapter.subject && target.element.matches(adapter.subject)
      ? abbreviate(checksumAddress(target.address)) : null;
    const shown = shownOn(target);
    target.level = read(separate ? target.nameBefore : shown);
    const size = trailer && !shown.style.getPropertyValue('--0xtagger-size') && win.getComputedStyle(shown).fontSize;
    return { target, tag, separate, place, trailer, size };
  }
  function paint(items) {
    const read = overlay.surfaces(editorTarget?.element);
    const batch = Array.from(items, target => prepare(target, read));
    for (const item of batch) annotate(item);
    // A clipping box's own ellipsis has zero font size. Give the name its
    // own ellipsis there, leaving names clipped by an ancestor inline.
    const clips = batch.map(({ target, tag, trailer }) => {
      if (!tag || trailer) return null;
      const shown = shownOn(target);
      const style = win.getComputedStyle(shown);
      if (style.display.startsWith('table-') || style.display === 'list-item') return null;
      const parent = layoutParent(shown);
      const constrained = adapter.textOnly && parent && /flex|grid/.test(win.getComputedStyle(parent).display);
      if (!constrained && !['hidden', 'clip'].includes(style.overflowX)) return null;
      return shown.getAttribute(CLIP) || (style.display.startsWith('inline') ? 'inline' : 'block');
    });
    batch.forEach(({ target }, index) => {
      const shown = shownOn(target);
      if (!clips[index]) shown.removeAttribute(CLIP);
      else if (shown.getAttribute(CLIP) !== clips[index]) shown.setAttribute(CLIP, clips[index]);
    });
  }
  function annotate({ target, tag, separate, place, trailer, size }) {
    if (target.element.getAttribute(ADDRESS) !== target.address) target.element.setAttribute(ADDRESS, target.address);
    if (separate) {
      if (!target.nameLine?.isConnected) {
        // A site may copy its row's HTML while rebuilding it. That copies our
        // visible line but not the edit button's shadow root, so replace any
        // such orphan before putting a working line back in the same slot.
        for (const orphan of target.nameBefore.parentElement.querySelectorAll(':scope > [data-0xtagger-name-line]')) orphan.remove();
        const line = doc.createElement('div');
        line.setAttribute(UI_ATTRIBUTE, '');
        line.setAttribute('data-0xtagger-name-line', '');
        target.nameBefore.before(line);
        target.nameLine = line;
      }
      target.display = target.nameLine;
    } else if (target.nameLine) {
      target.nameLine.remove();
      target.nameLine = null;
    }
    if (state.readOnly) {
      releaseAnchor(target.anchor);
      target.anchor = null;
      target.editButton?.remove();
      target.editButton = null;
    } else placeButton(target, place);
    const shown = shownOn(target);
    if (shown !== target.element) restore(target.element);
    markSurface(target);
    shown.toggleAttribute(TEXT, Boolean(adapter.textOnly && (tag || target.editButton)));
    const button = target.editButton?.shadowRoot.querySelector('button');
    if (button) {
      button.title = tag ? `${tag}\nEdit tags` : 'Edit tags';
      if (tag) button.setAttribute('aria-description', tag);
      else button.removeAttribute('aria-description');
    }
    if (tag) {
      if (size) shown.style.setProperty('--0xtagger-size', size);
      // Preserve native nodes and copy sources; CSS substitutes only their
      // visible glyphs with the shared custom-tag typography.
      if (shown.getAttribute(TAG) !== tag) shown.setAttribute(TAG, tag);
      if (trailer) { if (shown.getAttribute(SHORT) !== trailer) shown.setAttribute(SHORT, trailer); }
      else shown.removeAttribute(SHORT);
      const description = `0xtagger: ${tag}`;
      if (!target.element.hasAttribute('aria-description') || target.description === target.element.getAttribute('aria-description')) {
        if (target.element.getAttribute('aria-description') !== description) target.element.setAttribute('aria-description', description);
        target.description = description;
      }
    } else {
      shown.removeAttribute(TAG);
      shown.removeAttribute(SHORT);
      shown.removeAttribute(CLIP);
      if (target.description && target.element.getAttribute('aria-description') === target.description) target.element.removeAttribute('aria-description');
      target.description = null;
    }
  }
  function validate(item) {
    const element = item.element;
    const address = parseAddress(item.address);
    const host = element.closest(UNSAFE_HOST);
    if (!address || !(element instanceof win.HTMLElement) || !element.isConnected ||
        (host && !(adapter.allowed && host.matches(adapter.allowed))) ||
        element.querySelector('input,textarea,select,button,a[href],[role="button"],[contenteditable]:not([contenteditable="false"])')) return null;
    const style = win.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || !element.getClientRects().length) return null;
    // A native prefix remains authoritative. Never fight the site's pseudo-element.
    const nativePrefix = win.getComputedStyle(element, '::before').content;
    if (!element.hasAttribute(TAG) && nativePrefix && !['none', 'normal', '""'].includes(nativePrefix)) return null;
    const network = item.network || health.network;
    if (network) { normalizeScope(network); if (network === 'global') throw new Error('adapter-network-invalid'); }
    return { element, address, network, naming: item.naming !== false,
      display: displayBox(element, address), nameBefore: adapter.nameBefore?.(element) };
  }
  function scan(root, refresh) {
    // Frameworks can clone our host but not its shadow button. An empty clone
    // still takes space beside the name; only the live control should remain.
    for (const slot of query(root, '[data-0xtagger-edit]')) if (!slot.shadowRoot) slot.remove();
    // cloneNode also copies a previous row's label. It may now show a
    // different address, or no wallet at all. Validate the original display.
    for (const copy of query(root, `[${ADDRESS}]`)) {
      if (targets.has(copy)) continue;
      copy.removeAttribute(ADDRESS);
      if (copy.hasAttribute(ANCHOR)) releaseAnchor(copy);
      for (const shown of query(copy, `[${TAG}]`)) {
        if (copy.getAttribute('aria-description') === `0xtagger: ${shown.getAttribute(TAG)}`) copy.removeAttribute('aria-description');
        restore(shown);
      }
      restore(copy);
    }
    const claims = new Map();
    for (const item of adapter.scan(root, { document: doc, url: url() })) {
      const target = validate(item);
      if (!target) continue;
      const prior = claims.get(target.element);
      if (prior && (prior.address !== target.address || prior.network !== target.network)) throw new Error('duplicate-target-identity');
      claims.set(target.element, target);
    }
    // Nested claims would show the name twice. Prefer the innermost address.
    for (const element of claims.keys()) {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) if (claims.has(parent)) claims.delete(parent);
    }
    // Only targets this branch covers can have gone stale. Disconnected ones
    // are swept once per batch in run(), whatever branch they were found in.
    for (const element of query(root, `[${ADDRESS}]`)) {
      if (!claims.has(element)) remove(element);
    }
    const tree = root.getRootNode();
    if (claims.size && components.has(tree)) {
      for (const sheet of [pageSheet, lookSheet]) if (!tree.adoptedStyleSheets.includes(sheet)) tree.adoptedStyleSheets.push(sheet);
    }
    for (const [element, target] of claims) {
      const previous = targets.get(element);
      if (previous && previous.address === target.address && previous.network === target.network) {
        target.description = previous.description; target.editButton = previous.editButton;
        target.nameLine = previous.nameLine;
        target.anchor = previous.anchor;
      }
      else if (previous) remove(element);
      // What the display said when the adapter last vouched for it, so a repaint
      // that writes the same text back can be told from one that does not.
      target.text = element.textContent.trim();
      targets.set(element, target);
      refresh.add(element);
    }
  }
  // The names this website keeps about addresses, for the trusted view to
  // review. Nothing is written from here: this answers a question and the
  // decision is made somewhere a website cannot reach.
  function harvest() {
    return health.status === 'ready' && adapter.harvest ? adapter.harvest(win) : [];
  }
  // Only the open popup asks for totals. Count each address/network once,
  // even if it appears in multiple rows. Use the actual annotated display,
  // including a site's separate name line, without querying the DOM again.
  function reportCounts() {
    if (!watchers.size || health.status !== 'ready' || dirty.has(doc)) return;
    const wallets = new Set(), tagged = new Set(), hidden = new Set();
    for (const target of targets.values()) {
      if (!target.naming || !target.element.isConnected) continue;
      const key = recordKey(target.address, target.network);
      wallets.add(key);
      if (shownOn(target).hasAttribute(TAG)) tagged.add(key);
      else if (hiddenTags.has(key) && recordFor(target)) hidden.add(key);
    }
    const counts = { book: state.activeBook, total: wallets.size, tagged: tagged.size, hidden: hidden.size };
    for (const watcher of watchers) watcher(counts);
  }
  function setHealth(next, reason) {
    const changed = health.status !== next.status || health.network !== next.network;
    health = { adapter: adapter?.id || 'This site', imports: Boolean(adapter?.harvest), ...next };
    if (changed || reason || !reported) {
      reported = true;
      report(health);
    }
    if (reason) console.warn(`0xtagger ${adapter?.id}: ${reason}`);
  }
  function fail(reason) {
    paused = true;
    clear();
    if (editor) { editorTarget = null; editor.detach(); }
    setHealth({ status: 'stale' }, reason);
  }
  function probe(force = false) {
    const nextURL = url();
    const routed = nextURL.href !== href;
    if (routed) {
      hiddenTags.clear();
      clear();
      if (editor) { editorTarget = null; editor.detach(); }
      href = nextURL.href;
      adapter = adapters.find(candidate => candidate.matches(nextURL)) || adapters.at(-1);
      if (adapter !== observed) { observed = adapter; observe(); overlay.applyStyles(adapter.styles); }
      reported = false;
      paused = false;
      probing = false;
      clearTimeout(grace);
    }
    if (paused && !force) return false;
    if (force) { paused = false; probing = false; clearTimeout(grace); }
    const next = adapter.probe({ document: doc, url: nextURL, embedded });
    if (next.status === 'stale') {
      clear();
      if (probing || force) fail(next.reason);
      else {
        probing = true;
        setHealth({ status: 'waiting' });
        grace = setTimeout(() => { if (!stopped) run(true); }, 1000);
      }
      return false;
    }
    probing = false;
    clearTimeout(grace);
    const wasReady = health.status === 'ready';
    setHealth(next);
    if (next.status !== 'ready') { clear(); return false; }
    if (routed || force || !wasReady) dirty.add(doc);
    return true;
  }
  function run(force = false) {
    timer = null;
    if (stopped) return;
    const began = win.performance.now();
    try {
      if (!probe(force)) { dirty.clear(); return; }
      if (!doc.adoptedStyleSheets.includes(lookSheet)) doc.adoptedStyleSheets.push(lookSheet);
      const roots = new Set(dirty);
      dirty.clear();
      // Drop branches an ancestor branch already covers. Walking up to a dirty
      // ancestor costs the tree depth; comparing every pair of branches does not
      // scale, and it was that cost, not scanning, which forced a whole-page
      // rescan as soon as a page changed in many places at once.
      const branches = roots.has(doc) ? [doc] : [...roots].filter(root => {
        if (!root.isConnected) return false;
        for (let parent = root.parentNode; parent; parent = parent.parentNode || parent.host) if (roots.has(parent)) return false;
        return true;
      });
      const refresh = new Set();
      for (const root of branches) {
        scan(root, refresh);
        if (adapter.textOnly) scanComponents(root, refresh);
      }
      for (const root of components.keys()) if (!root.host.isConnected) forgetComponent(root);
      paint([...refresh].map(element => targets.get(element)).filter(Boolean));
      for (const element of [...targets.keys()]) if (!element.isConnected) remove(element);
      if (editorTarget) {
        const live = targets.get(editorTarget.element);
        if (!live || live.address !== editorTarget.address || live.network !== editorTarget.network) {
          const hidden = editorTarget.element?.isConnected && !editorTarget.element.getClientRects().length;
          editorTarget = null;
          editor.detach(hidden ? '' : 'This row changed. Your draft still belongs to the address above.');
        }
      }
      editor?.updateVisibility();
      position();
      reportCounts();
    } catch (error) { fail(error.message); }
    finally { cost = win.performance.now() - began; }
  }
  function schedule(root = doc) {
    dirty.add(adapter?.scanRoot?.(root) || root);
    // Far more branches than this and the whole document is the cheaper scan.
    if (dirty.size > 256) { dirty.clear(); dirty.add(doc); }
    if (!timer) timer = setTimeout(run, scanDelay(cost));
  }
  function handleChanges(changes) {
    for (const change of changes) {
      const element = change.target.nodeType === 1 ? change.target : change.target.parentElement || change.target.host;
      if (!element || element.closest(UI)) continue;
      if (change.type === 'childList') {
        const nodes = [...change.addedNodes, ...change.removedNodes];
        if (nodes.length && nodes.every(node => node.nodeType === 1 && node.matches(UI))) {
          // A framework may discard just the line we inserted while keeping
          // its address node. Put that line back on the next scan.
          for (const node of change.removedNodes) {
            if (node.matches('[data-0xtagger-name-line]')) schedule(element);
            const owner = buttonOwners.get(node);
            if (!node.isConnected && targets.get(owner)?.editButton === node) schedule(owner);
          }
          continue;
        }
      }
      if (change.type === 'attributes' && (change.attributeName.startsWith('data-0xtagger') || change.attributeName === 'aria-description')) continue;
      if (change.type === 'attributes' && change.oldValue === element.getAttribute(change.attributeName)) continue;
      const existing = element.closest(`[${ADDRESS}]`);
      // Hover styling and tooltip text do not change a verified wallet identity.
      const presentation = change.type === 'attributes' &&
        (PRESENTATION.includes(change.attributeName) ||
         ['title', 'aria-label'].includes(change.attributeName) &&
         (!parseAddress(element.getAttribute(change.attributeName)) || parseAddress(element.getAttribute(change.attributeName)) === targets.get(existing)?.address));
      // A framework repainting a live panel writes the same text back into the
      // same row. That is not a change of identity, and tearing the annotation
      // down for it — to rebuild it a frame later — is what makes the panel
      // flicker. Anything that genuinely reads differently, and every change to
      // an attribute identity rests on, still clears at once.
      const rewritten = change.type !== 'attributes' && existing &&
        targets.get(existing)?.text === existing.textContent.trim();
      if (!presentation) {
        // Targets are never nested, so the annotation attribute is their index.
        // An ancestor is found by one lookup; descendants by a scoped query.
        if (existing && !rewritten) remove(existing);
        if (change.type === 'childList') {
          for (const node of change.removedNodes) {
            if (node.nodeType === 1) for (const gone of query(node, `[${ADDRESS}]`)) remove(gone);
          }
        } else if (!existing) {
          for (const inside of query(element, `[${ADDRESS}]`)) remove(inside);
        }
      }
      // A tooltip added to the page root needs only its own branch scanned.
      if (change.type === 'childList' && (element === doc.body || element === doc.documentElement)) {
        for (const node of [...change.addedNodes, ...change.removedNodes]) if (node.nodeType === 1 && !node.matches(UI)) schedule(node);
      } else schedule(existing || element);
    }
  }
  // Links and presentation always matter; the active adapter adds the
  // attributes its own site keeps address evidence in.
  const PRESENTATION = ['class', 'hidden', 'style', 'data-theme', 'data-color-scheme', 'data-mode', 'data-dark', 'dark'];
  const WATCHED = ['href', 'contenteditable', 'inert', 'role', ...PRESENTATION];
  const observer = new MutationObserver(handleChanges);
  function observe(tree = doc.documentElement, watcher = observer) {
    watcher.observe(tree, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true,
      attributeFilter: [...new Set([...WATCHED, ...(adapter?.watch || [])])] });
  }
  // Open components have their own mutation, event and CSS boundaries.
  // Discover them only in the changed branch. Never enter our own controls
  // or modify the site's component prototypes.
  const trackScroll = () => position();
  const trackSlot = event => schedule(event.currentTarget.host);
  function scanComponents(branch, refresh) {
    const walker = doc.createTreeWalker(branch, NodeFilter.SHOW_ELEMENT);
    for (let node = branch; node; node = walker.nextNode()) {
      const tree = node.shadowRoot;
      if (!(tree instanceof win.ShadowRoot) || node.closest(UI)) continue;
      if (!components.has(tree)) {
        const watcher = new MutationObserver(handleChanges);
        observe(tree, watcher);
        tree.addEventListener('scroll', trackScroll, { capture: true, passive: true });
        tree.addEventListener('slotchange', trackSlot);
        components.set(tree, watcher);
      }
      scan(tree, refresh);
      scanComponents(tree, refresh);
    }
  }
  function forgetComponent(tree) {
    components.get(tree).disconnect();
    components.delete(tree);
    tree.removeEventListener('scroll', trackScroll, true);
    tree.removeEventListener('slotchange', trackSlot);
    for (const sheet of [pageSheet, lookSheet]) {
      const index = tree.adoptedStyleSheets.indexOf(sheet);
      if (index >= 0) tree.adoptedStyleSheets.splice(index, 1);
    }
  }
  observe();

  async function open(target, { toggle = false, trusted = true } = {}) {
    if (!target || state.readOnly) return;
    // The tag that opened the editor closes it again, as a click away would:
    // a draft is saved first, and one that cannot be stays open. Asked for
    // from the context menu, the editor already open is simply brought back.
    if (editor && !editor.confirming && editorTarget?.address === target.address && editorTarget.network === target.network &&
        editorTarget.book === state.activeBook) {
      editorTarget = { ...target, book: state.activeBook };
      if (!toggle || !(await editor.leave(trusted))) { position(true); editor?.focus(); }
      return;
    }
    if (editor && !(await editor.leave(trusted))) { position(true); return; }
    if (editor) return;
    editorTarget = { ...target, book: state.activeBook };
    // About to edit is the moment a stale copy becomes a conflict, so this is
    // worth an ask. It is conditional and rate limited in the worker.
    resume();
    overlay.show();
    overlay.surfaces(target.element);
    const book = state.activeBook;
    const key = recordKey(target.address, target.network);
    const visibility = () => {
      const live = targets.get(editorTarget?.element);
      return {
        available: target.naming !== false && Boolean(recordFor(target)), hidden: hiddenTags.has(key),
        enabled: state.activeBook === book && health.status === 'ready' && href === url().href &&
          live?.element.isConnected && live.address === target.address && live.network === target.network,
      };
    };
    // What this website calls this address, read now rather than during a
    // scan: a suggestion is only ever worth anything once someone is looking
    // at the editor, and reading every row to prepare one nobody opens is work
    // for nothing.
    // An address reached through the context menu has no display behind it, so
    // there is nothing for a site to be calling it.
    const display = target.element ? shownOn(target) : null;
    const offered = display && adapter.names && adapter.source
      ? usableName(adapter.names(display, { address: target.address, url: url() })) : null;
    const suggestion = offered ? { name: offered, source: adapter.source } : null;
    // Existing tags keep their scope. New tags start on all networks,
    // including names suggested by the website.
    const scope = recordFor(target)?.scope || 'global';
    editor = createEditor(overlay.box, { address: target.address, scope, newScope: 'global', state, save,
      suggestion,
      visibility,
      toggleVisibility: () => {
        const view = visibility();
        if (!view.available || !view.enabled) return;
        if (view.hidden) hiddenTags.delete(key); else hiddenTags.add(key);
        paint([...targets.values()].filter(item => recordKey(item.address, item.network) === key));
        reportCounts();
        position();
      },
      onLayout: position,
      close: () => {
        editor = null;
        editorTarget = null;
        overlay.hide();
        // Focus goes back to the tag only if it was still in the editor: a
        // click away that saved first has already put it somewhere else.
        const holder = doc.activeElement;
        const stray = !holder || holder === doc.body || holder.matches?.(`[${UI_ATTRIBUTE}]`) || holder.closest?.(`[${UI_ATTRIBUTE}]`);
        if (stray && target.element?.isConnected && targets.has(target.element)) {
          target.element.focus({ preventScroll: true });
        }
      },
    });
    position();
  }
  listen(doc, 'contextmenu', event => {
    const element = event.composedPath().find(node => targets.has(node));
    contextTarget = targets.get(element);
  });
  // Only independently scrolling panels need a correction. The page itself
  // scrolls the absolute editor in the same browser frame as its address.
  listen(doc, 'scroll', event => { if (event.target !== doc) position(); }, { capture: true, passive: true });
  listen(win, 'resize', () => {
    position(true);
    // CSS breakpoints can move a display between a grid and an inline row.
    if (adapter?.textOnly) schedule();
  }, { passive: true });
  // A system scheme change can repaint a website without touching its DOM, so
  // nothing else would tell us the surface our tags sit on has moved.
  listen(doc, 'transitionend', event => {
    if (event.propertyName === 'background-color' && !event.target.closest(UI)) schedule(event.target);
  });
  listen(win.matchMedia('(prefers-color-scheme: dark)'), 'change', () => schedule());
  listen(win, 'popstate', () => schedule());
  listen(win, 'hashchange', () => schedule());
  listen(doc, 'visibilitychange', () => { if (!doc.hidden) { schedule(); resume(); } });
  listen(win, 'pageshow', () => { schedule(); resume(); });
  const routeCheck = setInterval(() => { if (url().href !== href) schedule(); }, 1000);

  function updateState(next) {
    if (!next || !Number.isSafeInteger(next.stateRevision)) return;
    if (next.stateRevision < state.stateRevision) return;
    const switched = next.activeBook !== state.activeBook;
    if (switched) hiddenTags.clear();
    state = next;
    book = indexBook(next.records);
    if (editor) editor.updateState(next);
    if (switched) { clear(); schedule(); }
    else if (!paused && health.status === 'ready') {
      paint(targets.values());
      reportCounts();
    }
  }
  // One record, applied to the index this page already holds: no book to rebuild
  // and only the addresses it names to repaint. A view that has fallen behind
  // says so, and the caller asks for the whole book instead.
  function patch(message) {
    const next = applyChange(state, message);
    if (!next) return false;
    state = next;
    const { address, scope, record } = message.change;
    const key = recordKey(address, scope);
    if (record) book.set(key, record); else book.delete(key);
    if (editor) editor.updateState(state);
    if (!paused && health.status === 'ready') {
      paint([...targets.values()].filter(target => target.address === address));
      reportCounts();
    }
    return true;
  }
  function stop() {
    stopped = true;
    clearTimeout(timer); clearTimeout(grace);
    clearInterval(routeCheck);
    observer.disconnect(); abort.abort(); watchers.clear(); clear();
    if (editor) editor.close();
    overlay.destroy();
    const index = doc.adoptedStyleSheets.indexOf(lookSheet);
    if (index >= 0) doc.adoptedStyleSheets.splice(index, 1);
    for (const name of [STYLE, WEIGHT, PAINT]) doc.documentElement.removeAttribute(name);
  }
  dirty.add(doc);
  run();
  return {
    updateState, patch, stop, harvest, setLook,
    watchCounts(watcher) {
      watchers.add(watcher);
      reportCounts();
      return () => watchers.delete(watcher);
    },
    retry() { dirty.add(doc); run(true); },
    openEditor(info = {}) {
      if (contextTarget) {
        const target = targets.get(contextTarget.element);
        return open(target?.address === contextTarget.address ? contextTarget : { ...contextTarget, element: null });
      }
      const address = parseAddress(info.selection?.trim()) || (info.link && addressAt(info.link)?.address);
      if (address) open({ address, network: health.network, element: null });
    },
    get health() { return health; },
  };
}

export async function startPage() {
  const rpc = async message => {
    let response;
    try { response = await chrome.runtime.sendMessage(message); }
    catch (error) {
      if (error?.message === 'Extension context invalidated.') {
        throw new Error('0xtagger was reloaded. Copy any unsaved edits, then refresh this page.');
      }
      throw error;
    }
    if (!response?.ok) { const error = new Error(response?.error || 'The extension could not respond. Try reopening this page.'); Object.assign(error, { status: response?.status, current: response?.current }); throw error; }
    return response.result;
  };
  const initial = await rpc({ type: 'State' });
  if (!initial.enabled) { globalThis.__oxtaggerStarting = false; return; }
  let controller;
  let latest;
  let look = initial.look;
  let missed = false;
  let disabled = false;
  const resync = () => rpc({ type: 'State' })
    .then(result => { if (result?.state) controller?.updateState(result.state); })
    .catch(() => {});
  function connect(port) {
    if (port.name !== 'popup-counts' || port.sender?.url !== chrome.runtime.getURL('popup.html')) return;
    let last;
    const unsubscribe = controller.watchCounts(counts => {
      if (last && counts.book === last.book && counts.total === last.total &&
          counts.tagged === last.tagged && counts.hidden === last.hidden) return;
      last = counts;
      try { port.postMessage(counts); } catch { /* Popup closed during a scan. */ }
    });
    port.onDisconnect.addListener(unsubscribe);
  }
  function message(value, _sender, reply) {
    if (value.type === 'Updated') {
      if (value.state) { latest = value.state; controller?.updateState(value.state); }
      else if (!controller) missed = true;
      else if (!controller.patch(value)) resync();
    }
    if (value.type === 'Look') { look = value.look; controller?.setLook(value.look); }
    if (value.type === 'Status') reply?.({ health: controller?.health });
    if (value.type === 'Harvest') reply?.({ records: controller?.harvest() || [] });
    if (value.type === 'Retry') { controller?.retry(); reply?.({ health: controller?.health }); }
    if (value.type === 'OpenEditor') controller?.openEditor(value);
    if (value.type === 'Recheck') rpc({ type: 'State' }).then(result => { if (!result.enabled) message({ type: 'Disable' }); }).catch(() => {});
    if (value.type === 'Disable') {
      chrome.runtime.onConnect.removeListener(connect);
      disabled = true; controller?.stop(); chrome.runtime.onMessage.removeListener(message); globalThis.__oxtaggerStarting = false;
    }
  }
  chrome.runtime.onMessage.addListener(message);
  controller = await createPageController({ state: initial.state, look,
    save: draft => rpc({ type: 'Save', draft }),
    report: value => rpc({ type: 'Health', ...value }).catch(() => {}),
    resume: () => rpc({ type: 'Resume' }).catch(() => {}),
  });
  if (latest) controller.updateState(latest);
  if (look !== initial.look) controller.setLook(look);
  if (disabled) controller.stop();
  else {
    if (window.top === window) chrome.runtime.onConnect.addListener(connect);
    if (missed) await resync();
    rpc({ type: 'Resume' }).catch(() => {});
  }
}
