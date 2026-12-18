import { editorStyles } from './editor.js';
import { brightness } from './colors.js';
import { UI_ATTRIBUTE } from './shared.js';

const stopAtBoundary = event => event.stopPropagation();
// A site's bubbling shortcuts should still work everywhere outside our UI.
// Suppress propagation here, after the control received the event. Keep
// browser defaults such as text selection, Tab and clipboard operations.
export function isolateControls(root, editor = false) {
  const types = ['keydown', 'keyup', 'keypress', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
  if (editor) types.push('pointerdown', 'beforeinput', 'input', 'change', 'paste', 'copy', 'cut', 'drop',
    'compositionstart', 'compositionupdate', 'compositionend');
  for (const type of types) root.addEventListener(type, stopAtBoundary);
}

// A website can put a dark sidebar on a light page, or the reverse. Composite
// each solid background over its ancestors once per paint batch. Observe the
// composed tree so that slotted content sees the card it actually sits on.
function surfaces(doc, win) {
  const scheme = win.getComputedStyle(doc.documentElement).colorScheme;
  const dark = scheme.includes('dark') && (!scheme.includes('light') ||
    win.matchMedia('(prefers-color-scheme: dark)').matches);
  const canvas = dark ? [18, 18, 18] : [255, 255, 255];
  const cache = new WeakMap(), colors = new Map();
  let context;
  function channels(css) {
    if (colors.has(css)) return colors.get(css);
    let rgba;
    if (css.startsWith('rgb')) rgba = css.match(/[\d.]+/g).map(Number);
    else {
      // Let the browser convert OKLCH, Display P3 and other CSS colour spaces
      // to sRGB. This swatch contains just the computed colour, no site pixels.
      context ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      rgba = [r, g, b, a / 255];
    }
    colors.set(css, rgba);
    return rgba;
  }
  function background(node) {
    if (!node) return canvas;
    if (cache.has(node)) return cache.get(node);
    const [r, g, b, alpha = 1] = channels(win.getComputedStyle(node).backgroundColor);
    let result = [r, g, b];
    if (alpha < 1) {
      const base = background(node.assignedSlot || node.parentElement || node.getRootNode().host);
      result = alpha === 0 ? base : result.map((channel, i) => channel * alpha + base[i] * (1 - alpha));
    }
    cache.set(node, result);
    return result;
  }
  return node => brightness(background(node || doc.body || doc.documentElement));
}

// Everything 0xtagger draws on a website, and where it sits. One UI root outside
// website-owned component trees; shadow DOM isolates our styles from the site's.
export async function createOverlay(doc, win) {
  const host = doc.createElement('div');
  host.setAttribute(UI_ATTRIBUTE, '');
  host.style.cssText = 'all:initial;position:absolute;left:0;top:0;z-index:2147483647;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'open' });
  isolateControls(shadow, true);
  // The root is open, so a website script can reach the editor's controls and
  // dispatch events at them. Nothing inside hears an event no person made:
  // otherwise a script could type a draft, or mark a tag for removal, and leave
  // it for the next genuine click away to save.
  for (const type of ['input', 'click', 'keydown', 'pointerdown', 'pointerup', 'dragstart', 'dragover', 'dragend']) {
    shadow.addEventListener(type, event => { if (!event.isTrusted) event.stopImmediatePropagation(); }, true);
  }
  await editorStyles(shadow);
  const box = doc.createElement('div');
  box.style.cssText = 'position:fixed;pointer-events:auto;display:none;';
  shadow.append(box);
  doc.documentElement.append(host);
  // Rules an adapter needs applied to the website's own elements, which the
  // shadow root cannot reach. Only the active adapter's styles are present.
  const siteStyles = doc.createElement('style');
  siteStyles.setAttribute(UI_ATTRIBUTE, '');
  (doc.head || doc.documentElement).append(siteStyles);
  let anchor = null;

  return {
    box, shadow,
    applyStyles(css) { siteStyles.textContent = css || ''; },
    surfaces(near) {
      const read = surfaces(doc, win);
      const mode = read() < .179 ? 'dark' : 'light';
      if (doc.documentElement.getAttribute('data-0xtagger-surface') !== mode) {
        doc.documentElement.setAttribute('data-0xtagger-surface', mode);
      }
      host.toggleAttribute('data-dark', near?.isConnected ? read(near) < .179 : mode === 'dark');
      return read;
    },
    show() {
      box.style.position = 'fixed';
      box.style.display = 'block';
      box.style.left = '10px';
      box.style.top = '10px';
      anchor = null;
    },
    hide() {
      box.replaceChildren();
      box.style.display = 'none';
    },
    // Keep the editor beside `element`, or merely on screen once its row is gone.
    position(element, fit = false, tag = null) {
      const size = box.getBoundingClientRect();
      if (!element?.isConnected) {
        box.style.position = 'fixed';
        box.style.left = `${Math.max(10, Math.min(win.innerWidth - size.width - 10, size.left))}px`;
        box.style.top = `${Math.max(10, Math.min(win.innerHeight - size.height - 10, size.top))}px`;
        anchor = null;
        return;
      }
      const rect = element.getBoundingClientRect();
      const next = { left: rect.left + win.scrollX, bottom: rect.bottom + win.scrollY, width: size.width, height: size.height };
      box.style.position = 'absolute';
      if (fit || !anchor || size.width !== anchor.width || size.height !== anchor.height) {
        // It hangs from the tag's left, just below it: close to where the eye
        // already is, while the tags of the rows below stay clear to click.
        // With no room on that side it starts where the address does.
        const beside = tag?.isConnected ? tag.getBoundingClientRect().left - 4 - size.width : -1;
        box.style.left = `${win.scrollX + Math.max(10, Math.min(win.innerWidth - size.width - 10, beside >= rect.left ? beside : rect.left))}px`;
        const below = rect.bottom + 8;
        box.style.top = `${win.scrollY + Math.max(10, Math.min(win.innerHeight - size.height - 10, below + size.height < win.innerHeight ? below : rect.top - size.height - 8))}px`;
      } else {
        // Follow layout shifts and inner scrollers without changing the chosen gap
        // or side. Ordinary page scrolling is handled entirely by the browser.
        box.style.left = `${parseFloat(box.style.left) + next.left - anchor.left}px`;
        box.style.top = `${parseFloat(box.style.top) + next.bottom - anchor.bottom}px`;
      }
      anchor = next;
    },
    destroy() {
      host.remove();
      siteStyles.remove();
      doc.documentElement.removeAttribute('data-0xtagger-surface');
    },
  };
}
