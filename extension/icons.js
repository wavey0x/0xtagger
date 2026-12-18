import { COLORS, THEMES } from './colors.js';
import { chainLogos } from './vendor/chain-logos.js';

// Shared brand source: the tag button the extension paints on pages (TAG_ICON),
// at toolbar weight, so the icon in the toolbar and the control on the page are
// one tag. `npm run assets` exports the SVG and Chrome's PNG sizes.
//
// One drawing serves every size: at 16px the stroke is still 1.7px and the
// eyelet 2.3px across, so nothing has to be dropped for the toolbar.
const TAG = '<path d="M4 4H16L28 16 16 28 4 16Z" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round"/>'
  + '<circle cx="10" cy="10" r="2.3" fill="currentColor"/>';
const mark = attributes => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"${attributes}</svg>`;
export const brandMark = (color = COLORS.accent) => mark(` color="${color}">${TAG}`);

// The popup and the book show the mark through <img>, which cannot reach the
// custom properties on the surface around it, so the file carries the switch.
export const THEMED_MARK = mark(`>
  <style>svg { color: ${COLORS.accent} } @media (prefers-color-scheme: dark) { svg { color: ${THEMES.dark.accent} } }</style>
  ${TAG}
`);

// The editor paints onto websites, where the surface is settled at run time and
// may be overridden, so its mark follows the property rather than a fixed hex.
export const EDITOR_MARK = mark(` style="color:var(--0xtagger-accent)">${TAG}`);

// Small outline glyphs shared by 0xtagger's UI.
export const TAG_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="tag-body" d="M2 2h5l7 7-5 5-7-7Z"/><circle cx="5" cy="5" r=".8"/></svg>';
export const COPY_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="8" height="10" rx="1.5"/><path d="M10 12v1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h3"/></svg>';
// Where a book is kept, at a glance: a screen for this device, stacked platters
// for a server.
export const DEVICE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="3" width="12.4" height="8" rx="1.3"/><path d="M5.5 13.5h5"/></svg>';
export const SERVER_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="3.6" rx="5.2" ry="2.1"/><path d="M2.8 3.6v8.8c0 1.16 2.33 2.1 5.2 2.1s5.2-.94 5.2-2.1V3.6"/><path d="M2.8 8c0 1.16 2.33 2.1 5.2 2.1s5.2-.94 5.2-2.1"/></svg>';

// Whether the page shows your tags or the website's own names for an address.
export const EYE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/></svg>';
export const EYE_OFF_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2l12 12M6.6 3.7A6 6 0 0 1 8 3.5c4 0 6.5 4.5 6.5 4.5a12 12 0 0 1-1.9 2.4M4.2 4.9C2.5 6.1 1.5 8 1.5 8S4 12.5 8 12.5a6 6 0 0 0 2.6-.6"/></svg>';
export const GLOBE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2.6 4 2.6 6S10 12 8 14M8 2C6 4 5.4 6 5.4 8S6 12 8 14"/></svg>';
export const CHEVRON_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';
export const CLOSE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>';
export const PLUS_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
export const GRIP_ICON = '<svg viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="3" r="1.2"/><circle cx="7" cy="3" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="11" r="1.2"/><circle cx="7" cy="11" r="1.2"/></svg>';
export const PENCIL_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.3 2.7a1.6 1.6 0 0 1 2.3 2.3L6 12.6l-3 .7.7-3Z"/></svg>';
export const TRASH_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 4.3h10.8M6.4 4.3V3a1 1 0 0 1 1-1h1.2a1 1 0 0 1 1 1v1.3"/><path d="M4.1 4.3l.6 8.2a1.1 1.1 0 0 0 1.1 1h4.4a1.1 1.1 0 0 0 1.1-1l.6-8.2"/></svg>';

const COPIED_CHECK_MS = 1500;

// Drawn in whatever colour the button already writes in: it confirms on a
// quiet button and on a filled one, and on the filled one it used to be the
// accent on the accent — a tick nobody could see. The dash length is the path
// length, so a stylesheet can draw it on rather than flash it into place.
export const COPIED_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8 3 3 7-7" stroke-dasharray="14.2" stroke-dashoffset="0"/></svg>';

// Confirm a copy on the button that did it, then put the button back. The
// first call remembers the resting state, so repeated copies keep showing the
// check for the full interval rather than restoring an already-swapped icon.
const resting = new WeakMap();
export function resetCopy(button) {
  const state = resting.get(button);
  if (!state) return;
  clearTimeout(state.timer);
  resting.delete(button);
  button.innerHTML = state.icon;
  button.classList.remove('confirmed');
  if (state.tag === null) button.removeAttribute('aria-label');
  else button.setAttribute('aria-label', state.tag);
  button.title = state.title;
}
export function confirmCopied(button, tag = 'Copied') {
  if (!resting.has(button)) {
    resting.set(button, { icon: button.innerHTML, tag: button.getAttribute('aria-label'), title: button.title });
  }
  const state = resting.get(button);
  clearTimeout(state.timer);
  button.innerHTML = COPIED_ICON;
  button.classList.add('confirmed');
  button.setAttribute('aria-label', tag);
  if (state.title) button.title = tag;
  state.timer = setTimeout(() => resetCopy(button), COPIED_CHECK_MS);
}

export const networkMark = scope => scope === 'global' ? GLOBE_ICON : chainLogos[scope.slice(7)] || '<i class="dot"></i>';

// Symmetric, locally drawn address cues. The checksum beside each mark is
// still the address to verify and the only value a copy button writes.
export function walletMark(seed) {
  // Two paths keep a long book from creating a DOM node per pixel.
  const pixels = ['', ''];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const column = Math.min(x, 4 - x);
      const bits = (seed[y] >> (column * 2)) & 3;
      if (bits) pixels[bits === 1 ? 0 : 1] += `M${5.5 + 4 * x} ${5.5 + 4 * y}h3v3h-3Z`;
    }
  }
  const hue = Math.round(seed[5] * 360 / 256);
  return `<svg class="wallet-mark" viewBox="0 0 30 30" fill="currentColor" aria-hidden="true" style="color:light-dark(oklch(51% .125 ${hue}),oklch(79% .115 ${hue}))">
    <rect width="30" height="30" rx="9" opacity=".13"/>
    <path stroke="currentColor" stroke-linejoin="round" opacity=".3" d="${pixels[0]}"/>
    <path stroke="currentColor" stroke-linejoin="round" d="${pixels[1]}"/></svg>`;
}

const outline = (d, weight = 1.45) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const SEARCH_ICON = outline('M11.8 6.8a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM10.5 10.5l3.7 3.7');
export const BOOK_ICON = outline('M5 2h7a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 12 14H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 2ZM2 5h3M2 8h3M2 11h3M8 5h3');
export const IMPORT_ICON = outline('M8 10V1.8M4.7 5.2 8 1.8l3.3 3.4M2 10v2.5A1.5 1.5 0 0 0 3.5 14h9a1.5 1.5 0 0 0 1.5-1.5V10');
export const EXPORT_ICON = outline('M8 1.8V10M4.7 6.7 8 10l3.3-3.3M2 10v2.5A1.5 1.5 0 0 0 3.5 14h9a1.5 1.5 0 0 0 1.5-1.5V10');
export const BACK_ICON = outline('m7.5 3-5 5 5 5M3 8h10.5');
export const PHONE_ICON = outline('M5 1.5h6a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 13V3A1.5 1.5 0 0 1 5 1.5ZM7 12h2');
export const QR_ICON = outline('M2 2h4v4H2zM10 2h4v4h-4zM2 10h4v4H2zM10 10h1v1h-1zM14 10v2M10 14h2M14 14h.1');
export const SHARE_ICON = outline('M8 10V1.5M5 4.5l3-3 3 3M5 7H3.5a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1H11');
export const INSTALL_ICON = outline('M3.5 1.8h9a1.7 1.7 0 0 1 1.7 1.7v9a1.7 1.7 0 0 1-1.7 1.7h-9a1.7 1.7 0 0 1-1.7-1.7v-9a1.7 1.7 0 0 1 1.7-1.7ZM5 8h6M8 5v6');
export const MORE_ICON = outline('M3 8h.05M8 8h.05M13 8h.05', 2.6);
export const PASTE_ICON = outline('M5.5 3H4a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 4 14h8a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 12 3h-1.5M6 1.5h4a.5.5 0 0 1 .5.5v2a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5ZM5.5 8h5M5.5 11h3');
export const LOCK_ICON = outline('M5 7V5a3 3 0 0 1 6 0v2M4 7h8a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM8 10v1');
export const FILTER_ICON = outline('M1.5 4h13M4 8h8M6.5 12h3');
export const NOTE_ICON = outline('M3 3a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v6l-5 5H4a1 1 0 0 1-1-1ZM8 14v-4a1 1 0 0 1 1-1h4M6 5.5h4');
