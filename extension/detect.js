import { parseAddress, query, UI } from './shared.js';
import { explorerNetwork, scopeOf } from './networks.js';

// Exempt only the recognized host. An editable or hidden ancestor still
// disqualifies a wallet, even if the wallet itself is an approved button.
function excludedHosts({ allowed, visibleWhenInert } = {}) {
  const buttons = allowed ? `:is(button,[role="button"]):not(${allowed})` : 'button,[role="button"]';
  const inert = visibleWhenInert ? `[inert]:not(${visibleWhenInert})` : '[inert]';
  return 'input,textarea,select,script,style,[hidden],.sr-only,[aria-hidden="true"],' +
    `[contenteditable]:not([contenteditable="false"]),${UI},${buttons},${inert}`;
}
export const UNSAFE_HOST = excludedHosts();

// Block explorers and wallet apps address a wallet the same way.
const ADDRESS_PATH = /^\/address\/([^/]+)\/?$/;
const FRAGMENT = /^(?:[a-z]+:)?(0x[0-9a-f]+)[.…]+([0-9a-f]+)$/;

// A display may split its prefix and suffix into styled runs. Only climb
// through text formatting, never across cells, controls or whole cards.
const RUN = 'span,b,strong,em,i,small,mark,bdi,code,samp,wbr';
const SHORT_ADDRESS = /^(0x[0-9a-f]{2,})(?:…|\.{2,3})([0-9a-f]{2,})$/i;
const MAX_RUNS = 48;
const MAX_DEPTH = 4;
const canJoin = element => element?.matches?.(RUN) && element.parentElement &&
  !element.parentElement.matches('html,body,main,section,article,nav,header,footer') &&
  element.parentElement.childNodes.length <= MAX_RUNS;

// A suffix can arrive after its prefix. Recheck the same small group even
// when the changed node alone wouldn't start a search.
export function addressGroup(element) {
  for (let depth = 0; depth < MAX_DEPTH && canJoin(element); depth++) {
    element = element.parentElement;
  }
  return element;
}

function displayText(element) {
  if (element.childNodes.length > MAX_RUNS || element.matches('html,body,head')) return null;
  if (element.childElementCount) {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT);
    let count = 0;
    for (let child = walker.nextNode(); child; child = walker.nextNode()) {
      if (++count > MAX_RUNS) return null;
      if (child.matches(UI) || child.matches('img,svg,svg *') && !child.textContent.trim()) continue;
      if (!child.matches(RUN) || child.matches(UNSAFE_HOST) || child.matches('[tabindex],[role]')) return null;
      if (child.textContent.trim() && !child.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
    }
  }
  return element.textContent.trim().toLowerCase();
}

// An abbreviation can corroborate a link, never identify a wallet by itself.
// On an unknown site require a real, known explorer destination; an unrelated
// /address/ route or a mismatched abbreviation just skips this one display.
function explorerDisplay(element, value) {
  const match = value.match(SHORT_ADDRESS);
  if (!match || match[1].length + match[2].length >= 42) return false;
  const link = element.closest('a[href]');
  if (link?.protocol !== 'https:' || link.port || link.username || link.password) return false;
  const wallet = addressAt(link.href);
  return wallet?.network && wallet.address.startsWith(match[1]) && wallet.address.endsWith(match[2]);
}

// Start only at a possible prefix. The common case is one text node. Keep the
// innermost complete display, without joining unrelated text around it.
export function addressText(root) {
  const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found = new Set();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!/^\s*0(?:x|\s*$)/i.test(node.data)) continue;
    let box = node.parentElement;
    for (let depth = 0; box && depth <= MAX_DEPTH; depth++) {
      if (found.has(box) || box.closest(UNSAFE_HOST)) break;
      const value = displayText(box);
      if (!value || !/^0(?:x[0-9a-f.…]*)?$/.test(value)) break;
      if (parseAddress(value) || explorerDisplay(box, value)) {
        // An address-sized prefix of a split transaction hash is not a wallet.
        let next = box.nextSibling;
        while (next?.nodeType === 8 || next?.matches?.(`wbr,${UI}`)) next = next.nextSibling;
        const continuation = box.matches(RUN) && (next?.nodeType === 3 || next?.matches?.(RUN)) &&
          /^[0-9a-f]+$/i.test(next.textContent);
        if (!continuation) found.add(box);
        break;
      }
      if (!canJoin(box)) break;
      box = box.parentElement;
    }
  }
  return [...found];
}

// A URL naming a full address in its path. A known explorer host also names
// the chain. Malformed input names nothing, which is the only answer it can
// honestly give.
export function addressAt(href, base) {
  let url;
  try { url = new URL(href, base); }
  catch { return null; }
  const address = parseAddress(url.pathname.match(ADDRESS_PATH)?.[1]);
  return address ? { address, network: scopeOf(explorerNetwork(url.hostname)) } : null;
}

// A link naming a full address.
export function addressLink(element, url) {
  const link = element.closest('a[href]');
  return link ? addressAt(link.getAttribute('href'), url) : null;
}

// The site-neutral identity kernel. An adapter describes where a site keeps its
// evidence; these rules decide whether that evidence names exactly one wallet.
// Only complete sources establish identity. A fragment is used solely to check it.
//
//   attributes  hold a full address, read on the element and its parent
//   identifies  attributes that, on the element itself, prove it displays that wallet
//   anchors     selector for elements that likewise identify themselves
//   named       selector for displays allowed to show a name instead of an address
//   denied      selector that withholds a name display however good the evidence
//   keeps       selector for displays whose own name stands: a wallet to know,
//               never a name to replace
//   allowed     selector for an interactive host that is nonetheless a display
//               of one wallet, and nothing else: a control whose whole job is
//               to present an address. Nothing but a site's own adapter can
//               say that of a site, so nothing but an adapter may say it.
//   sources     extra addresses to check against the display
//   resolve     a widget that requires its own proof of address and network.
//               Returning null disqualifies the widget, even if it has a link.
function identify(element, url, { attributes = [], identifies = [], anchors, named, denied, keeps, sources, resolve }) {
  const wallet = resolve?.(element);
  if (resolve && !wallet) return null;
  const shown = element.textContent.trim().toLowerCase().replace(/\s/g, '');
  const fullShown = parseAddress(shown);
  const link = addressLink(element, url);
  if (wallet?.network && link?.network && wallet.network !== link.network) return null;
  const extra = sources?.(element, url) || [];
  const values = [fullShown, link?.address, wallet?.address, ...extra];
  for (const host of [element, element.parentElement]) {
    if (!host) continue;
    for (const key of attributes) values.push(parseAddress(host.getAttribute(key)));
  }
  // Contradictory evidence disqualifies just this display. A changed
  // abbreviation still pauses the page for a fresh adapter check.
  const address = values.find(Boolean);
  if (!address || values.some(value => value && value !== address)) return null;
  const fragment = shown.match(FRAGMENT);
  if (fragment && (!address.startsWith(fragment[1]) || !address.endsWith(fragment[2]))) throw new Error('address-fragment-changed');
  const anchored = wallet || (anchors && element.matches(anchors)) ||
    identifies.some(key => parseAddress(element.getAttribute(key)));
  // A name may stand in for the address only where identity came from a
  // canonical source. Navigation cards are never tagged.
  const namedWidget = named && element.matches(named) && (link || anchored || extra.some(Boolean)) &&
    !(denied && element.closest(denied));
  const showsAddress = Boolean(fullShown || fragment);
  if (!showsAddress && !namedWidget && !anchored) return null;
  // Knowing which wallet a display is about is a separate matter from naming
  // it. Where the site's own name stands, the address is still identified, so
  // it can still be edited; a display of the address itself has nothing to keep.
  const naming = showsAddress || !(keeps && element.closest(keeps));
  return { address, network: wallet?.network || link?.network, naming };
}

// Identify every candidate an adapter's rules select within a changed branch.
export function collect(root, url, rules) {
  const candidates = rules.candidates ? rules.candidates(root) : query(root, rules.targets);
  const excluded = excludedHosts(rules);
  const found = [];
  for (const element of candidates) {
    if (element.closest(excluded) || rules.skip?.(element)) continue;
    const identity = identify(element, url, rules);
    if (identity) found.push({ element, ...identity });
  }
  return found;
}
