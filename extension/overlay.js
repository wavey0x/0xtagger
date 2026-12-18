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
  let above = null;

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
      box.style.display = 'block';
      box.style.left = '10px';
      box.style.top = '10px';
      above = null;
    },
    hide() {
      box.replaceChildren();
      box.style.display = 'none';
    },
    // Work in viewport coordinates for ordinary rows, sticky headings
    // and nested scrollers alike. Hold the chosen side during a scroll so
    // the field never jumps across its anchor. Keep a detached draft in view.
    position(element, fit = false, tag = null) {
      const size = box.getBoundingClientRect();
      const view = win.visualViewport;
      const left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
      const right = left + (view?.width || doc.documentElement.clientWidth);
      const bottom = top + (view?.height || win.innerHeight);
      const rect = element?.isConnected && element.getBoundingClientRect();
      let x = size.left, y = size.top;
      if (rect && (rect.width || rect.height)) {
        const beside = tag?.isConnected ? tag.getBoundingClientRect().left - 4 - size.width : -Infinity;
        x = Math.max(rect.left, beside);
        const below = rect.bottom + 8;
        if (fit || above === null) above = below + size.height > bottom - 10 && rect.top - top > bottom - rect.bottom;
        y = above ? rect.top - size.height - 8 : below;
      } else above = null;
      const nextX = `${Math.max(left + 10, Math.min(right - size.width - 10, x))}px`;
      const nextY = `${Math.max(top + 10, Math.min(bottom - size.height - 10, y))}px`;
      if (box.style.left !== nextX) box.style.left = nextX;
      if (box.style.top !== nextY) box.style.top = nextY;
    },
    destroy() {
      host.remove();
      siteStyles.remove();
      doc.documentElement.removeAttribute('data-0xtagger-surface');
    },
  };
}
