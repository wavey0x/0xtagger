// The palette's single source. Run `npm run assets` after changing colors.
// Stylesheets and exported icons are checked in, so using the extension needs no build.
const white = '#ffffff';
const black = '#000000';
const tint = (color, percent) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
const accent = '#5b21b6';
const lavender = '#bfa9ff';
const warning = '#88510e';
const warningDark = '#ffca82';
const successFill = '#13734f';

// Text accents change with the surface. Filled buttons always carry white
// type, so their dark-mode purple stays deep. Chrome has one toolbar icon for
// both surfaces and needs an intermediate purple.
export const COLORS = Object.freeze({
  accent, accentFill: accent, onAccent: white,
  iconAccent: '#8b5cf6', iconIdle: '#7e8794',
  warningBadge: '#c88315', switchOff: '#71717e',
  success: '#a8f7c8', successFill, successPulse: tint(successFill, 22),
  sheen: tint(white, 4), inset: tint(white, 9),
});

const accents = (color, caution) => ({
  accent: color, accentSoft: tint(color, 10), accentHover: tint(color, 7),
  accentPulse: tint(color, 19), warning: caution, warningPulse: tint(caution, 22),
});

export const THEMES = Object.freeze({
  light: {
    ...accents(accent, warning),
    accentHoverInk: '#7133c5', accentFill: accent, error: '#b32632',
    canvas: '#f6f6f9', panel: white, ink: '#1b1a22', muted: '#646371',
    glass: tint(white, 97), soft: tint('#30254c', 4), line: tint('#30254c', 11),
    backdrop: tint('#181225', 26),
    shadow: `0 12px 32px ${tint('#1b122b', 13)}, 0 2px 7px ${tint('#1b122b', 6)}`,
  },
  dark: {
    ...accents(lavender, warningDark),
    accentHoverInk: '#d8caff', accentFill: '#7037cf', error: '#ff909b',
    canvas: '#111115', panel: '#1c1c22', ink: '#f6f5fb', muted: '#b6b5c1',
    glass: tint('#1c1c22', 98), soft: tint(white, 5), line: tint(white, 11),
    backdrop: tint(black, 48),
    shadow: `0 12px 32px ${tint(black, 32)}, 0 2px 7px ${tint(black, 16)}`,
  },
});

// How a tag is painted on a website. A colour is chosen once and has to be
// read on whatever page it lands on, so each choice becomes a pair: a version
// for light pages and one for dark pages, each moved only as far in lightness
// as it needs to clear 4.5:1 there. Hue and saturation stay the person's own.
const toLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
const relative = (r, g, b) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
export const brightness = ([r, g, b]) => relative(r / 255, g / 255, b / 255);
export const luminance = hex => relative(...channels(hex));
export const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};
function oklch(hex) {
  const [r, g, b] = channels(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return { L, C: Math.hypot(A, B), H: Math.atan2(B, A) };
}
function linearRGB(L, C, H) {
  const A = C * Math.cos(H), B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
// The nearest colour a screen can show: saturation gives way before hue does.
function hex({ L, C, H }) {
  const fits = c => linearRGB(L, c, H).every(v => v >= -1e-4 && v <= 1 + 1e-4);
  let low = 0, high = C;
  if (!fits(C)) for (let step = 0; step < 24; step++) { const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid; }
  else low = C;
  return '#' + linearRGB(L, low, H).map(v => Math.round(Math.min(1, Math.max(0, toGamma(v))) * 255)
    .toString(16).padStart(2, '0')).join('');
}
// The surfaces a choice is held to. Dark pages are rarely as dark as black, so
// the dark side is checked against a raised grey rather than the deepest one.
const LIGHT_PAGE = '#e5e5e9';
const DARK_PAGE = '#393940';
const LEGIBLE = 5.65;
// Move lightness towards `end` only until the colour reads on `page`.
function legible(color, page, end) {
  const start = oklch(color);
  if (contrast(color, page) >= LEGIBLE) return color;
  let low = start.L, high = end;
  for (let step = 0; step < 14; step++) {
    const mid = (low + high) / 2;
    if (contrast(hex({ ...start, L: mid }), page) >= LEGIBLE) high = mid; else low = mid;
  }
  return hex({ ...start, L: high });
}
// A colour from a turn of the hue wheel, at a lightness and strength that read
// well before any page has to adjust them.
export const fromHue = degrees => hex({ L: 0.58, C: 0.17, H: degrees * Math.PI / 180 });
export const hueOf = color => Math.round(((oklch(color).H * 180 / Math.PI) + 360) % 360);
export const isTagColor = value => /^#[0-9a-f]{6}$/.test(value);
// The picker shows the hue as chosen. On the page the light version is
// deeper, and the dark version is a softer, less saturated companion.
const swatches = {
  [accent]: ['Amethyst', lavender],
  '#2459cc': ['Cobalt', '#95bcff'],
  '#007f7b': ['Teal', '#6bd9d1'],
  '#287b45': ['Fern', '#8cdaa1'],
  '#ad6305': ['Amber', '#ffca78'],
  '#c13d30': ['Coral', '#ffa695'],
  '#b22c6e': ['Berry', '#ffa2ce'],
};
export const DEFAULT_TAG_COLOR = accent;
export const TAG_SWATCHES = Object.freeze(Object.fromEntries(
  Object.entries(swatches).map(([color, [name]]) => [color, name])));
export const TAG_COLORS = Object.freeze({ ink: 'Ink' });

export function tagPalette(color) {
  if (color === 'ink') {
    return { light: { tag: '#201f29', glyph: '#53525e' }, dark: { tag: '#f4f3fb', glyph: '#c5c3d1' } };
  }
  const light = legible(color, LIGHT_PAGE, 0);
  const dark = swatches[color]?.[1] || legible(color, DARK_PAGE, 1);
  return { light: { tag: light, glyph: light }, dark: { tag: dark, glyph: dark } };
}

// Prism lays a colour's neighbouring hues through the letters as one loop, so
// it tiles without a seam. Every stop is held to the same page as a single
// colour is. Ink has no hue to fan, so it takes the whole wheel: one even turn
// on dark pages, and on light ones a sweep that skips the yellows and greens
// which cannot be both bright and dark enough to read.
const turn = degrees => degrees * Math.PI / 180;
const loop = stops => [...stops, ...stops.slice(0, -1).reverse()];
export function tagPrism(color) {
  const { light, dark } = tagPalette(color);
  const fan = (tag, page, end) => {
    const { L, C, H } = oklch(tag);
    return loop([-55, 0, 55].map(by => legible(hex({ L, C: C * 1.1 + .03, H: H + turn(by) }), page, end)));
  };
  if (color !== 'ink') return { light: fan(light.tag, LIGHT_PAGE, 0), dark: fan(dark.tag, DARK_PAGE, 1) };
  const sweep = [[195, .1], [255, .16], [300, .19], [350, .19], [30, .17]];
  const wheel = [25, 70, 115, 160, 205, 250, 295, 340, 25];
  return {
    light: loop(sweep.map(([H, C]) => legible(hex({ L: .52, C, H: turn(H) }), LIGHT_PAGE, 0))),
    dark: wheel.map(H => legible(hex({ L: .82, C: .12, H: turn(H) }), DARK_PAGE, 1)),
  };
}
