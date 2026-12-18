// The palette's single source. Run `npm run assets` after changing colors.
// Stylesheets and exported icons are checked in, so using the extension needs no build.
const white = '#ffffff';
const black = '#000000';
const tint = (color, percent) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
const accent = '#5b21b6';
// Deep purple reads at 2.1:1 on a dark surface, far short of the 4.5:1 a
// tag needs. Lightened for dark websites only; the tints stay as they are.
const accentOnDark = '#a78bfa';
// The accent does two jobs. As a text colour on a dark website it has to be
// light to be read at all, which is what accentOnDark is for. As a fill with
// words on top it has to be dark enough for them: white on the lightened
// purple is 2.72:1, so a filled control in the dark theme keeps a deeper
// purple of its own, where white reads at 7.1:1. Both themes then put the
// same white on the same kind of surface, which is what a filled button and a
// switch look like they should do.
const accentFillDark = '#6d28d9';
// Chrome never tells an extension whether its toolbar is light or dark, so the
// active icon cannot switch the way a surface does: one purple has to clear 3:1
// both ways. The deep accent is 1.55:1 on a dark toolbar, the lightened one
// 2.41:1 on a light toolbar; this sits between them at 3.29:1 and 3.76:1, the
// same compromise iconIdle already makes.
const iconAccent = '#8b5cf6';
// The ink a refusal is written in, and the ring a failed save wears for a
// moment: one colour saying one thing in two places.
const warning = '#b5760d';

export const COLORS = Object.freeze({
  accent,
  accentFill: accent,
  onAccent: white,
  iconAccent,
  iconIdle: '#7e8794',
  error: '#b91c1c',
  warning,
  warningBadge: '#c88315',
  switchOff: '#777777',
  // The tick confirming a write, drawn on the filled accent rather than on a
  // panel: 5.2:1 on the deep purple and 4.1:1 on the lighter fill the dark
  // theme uses, both clear of the 3:1 an icon needs.
  success: '#4ade80',
  accentSoft: tint(accent, 8),
  accentHover: tint(accent, 6),
  accentWash: tint(accent, 7),
  accentCanvas: tint(accent, 4),
  accentGlow: tint(accent, 50),
  accentPulse: tint(accent, 20),
  warningPulse: tint(warning, 25),
  sheen: tint(white, 6),
  inset: tint(white, 12.5),
  backdrop: tint(black, 19),
});

export const THEMES = Object.freeze({
  light: {
    accent,
    accentHoverInk: '#7846c5',
    accentFill: accent,
    onAccent: white,
    canvas: '#f6f7fa', panel: white, ink: '#111111', muted: '#666666',
    glass: tint(white, 72), soft: tint(black, 2.75), line: tint(black, 6.25),
    shadow: `0 10px 28px ${tint(black, 12.5)}, 0 2px 8px ${tint(black, 4.7)}`,
  },
  dark: {
    accent: accentOnDark,
    accentHoverInk: '#c4b5fd',
    accentFill: accentFillDark,
    onAccent: white,
    error: '#f87171',
    canvas: '#101113', panel: '#18191c', ink: '#fafafa', muted: '#aaaaaa',
    glass: tint('#16171a', 60), soft: tint(white, 3.1), line: tint(white, 7.8),
    shadow: `0 10px 28px ${tint(black, 31.4)}, 0 2px 8px ${tint(black, 12.5)}`,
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
const LIGHT_PAGE = '#ffffff';
const DARK_PAGE = '#222222';
const LEGIBLE = 4.6;
// Move lightness towards `end` only until the colour reads on `page`.
function legible(color, page, end) {
  const start = oklch(color);
  if (contrast(hex(start), page) >= LEGIBLE) return { ...start, hex: hex(start) };
  let low = start.L, high = end;
  for (let step = 0; step < 24; step++) {
    const mid = (low + high) / 2;
    if (contrast(hex({ ...start, L: mid }), page) >= LEGIBLE) high = mid; else low = mid;
  }
  return { ...start, L: high, hex: hex({ ...start, L: high }) };
}
// A lighter step for the pointer, kept only while it still reads.
function lifted(shade, page, by) {
  const next = hex({ ...shade, L: Math.min(0.97, shade.L + by) });
  return contrast(next, page) >= LEGIBLE ? next : shade.hex;
}
// A colour from a turn of the hue wheel, at a lightness and strength that read
// well before any page has to adjust them.
export const fromHue = degrees => hex({ L: 0.58, C: 0.17, H: degrees * Math.PI / 180 });
export const hueOf = color => Math.round(((oklch(color).H * 180 / Math.PI) + 360) % 360);
export const isTagColor = value => /^#[0-9a-f]{6}$/.test(value);
// Rainbow keeps one perceived lightness, so no hue shouts over another, and
// tiles without a seam. On a dark page that is one even turn of the wheel at
// 80% lightness. On a light page yellow and green cannot be both bright and
// dark enough to read (at 55% lightness they turn olive), so it sweeps teal,
// blue, violet, pink and coral and back.
const spectrum = (alpha = 1) =>
  `linear-gradient(90deg in oklch longer hue, oklch(80% .12 25 / ${alpha}), oklch(80% .12 25 / ${alpha}))`;
const sweep = (alpha = 1) => {
  const hues = [[195, .1], [255, .16], [300, .19], [350, .19], [30, .17]];
  const stops = [...hues, ...hues.slice(0, -1).reverse()].map(([hue, chroma]) => `oklch(55% ${chroma} ${hue} / ${alpha})`);
  return `linear-gradient(90deg in oklch, ${stops.join(', ')})`;
};
const fill = color => `linear-gradient(${color}, ${color})`;
// A highlighter stroke sits under page-coloured text, so it is a wash of the
// colour rather than the colour itself, light enough for that text to read.
const MARK_LIGHT = 45;
const MARK_DARK = 38;

export const TAG_COLORS = Object.freeze({ ink: 'Ink', rainbow: 'Rainbow' });
export const DEFAULT_TAG_COLOR = accent;
// Named starting points beside the free choice. The first is the original.
export const TAG_SWATCHES = Object.freeze({
  [accent]: 'Amethyst', '#2563eb': 'Blue', '#0d9488': 'Teal', '#16a34a': 'Green',
  '#d97706': 'Amber', '#dc2626': 'Red', '#db2777': 'Pink',
});

// What every tag variable is for one colour choice, on each kind of page.
// `paint` is a gradient laid through the letters; `mark` is the highlighter.
export function tagPalette(color) {
  if (color === 'ink') {
    return {
      light: { tag: '#111111', tagHover: '#111111', glyph: '#5f6670', glyphHover: '#111111', glow: tint('#111111', 30), mark: fill(tint('#111111', 14)), paint: 'none' },
      dark: { tag: '#f4f4f5', tagHover: '#ffffff', glyph: '#9aa3ad', glyphHover: '#f4f4f5', glow: tint('#ffffff', 30), mark: fill(tint('#ffffff', 22)), paint: 'none' },
    };
  }
  if (color === 'rainbow') {
    return {
      light: { tag: '#7c3aed', tagHover: '#7c3aed', glyph: '#be185d', glyphHover: '#9d174d', glow: tint('#be185d', 50), mark: sweep(.35), paint: sweep() },
      dark: { tag: '#a78bfa', tagHover: '#a78bfa', glyph: '#f472b6', glyphHover: '#f9a8d4', glow: tint('#f472b6', 50), mark: spectrum(.32), paint: spectrum() },
    };
  }
  // The original purple keeps the exact pair it was tuned with, glow included.
  if (color === accent) {
    return {
      light: { tag: accent, tagHover: '#7846c5', glyph: accent, glyphHover: '#7846c5', glow: tint(accent, 50), mark: fill(tint(accent, MARK_LIGHT)), paint: 'none' },
      dark: { tag: accentOnDark, tagHover: '#c4b5fd', glyph: accentOnDark, glyphHover: '#c4b5fd', glow: tint(accent, 50), mark: fill(tint(accentOnDark, MARK_DARK)), paint: 'none' },
    };
  }
  const light = legible(color, LIGHT_PAGE, 0);
  const dark = legible(color, DARK_PAGE, 1);
  const lightHover = lifted(light, LIGHT_PAGE, 0.07);
  const darkHover = lifted(dark, DARK_PAGE, 0.08);
  return {
    light: { tag: light.hex, tagHover: lightHover, glyph: light.hex, glyphHover: lightHover, glow: tint(light.hex, 50), mark: fill(tint(color, MARK_LIGHT)), paint: 'none' },
    dark: { tag: dark.hex, tagHover: darkHover, glyph: dark.hex, glyphHover: darkHover, glow: tint(dark.hex, 50), mark: fill(tint(dark.hex, MARK_DARK)), paint: 'none' },
  };
}
