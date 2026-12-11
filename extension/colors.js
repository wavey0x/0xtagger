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

// How a tag is painted on a website. Each theme gives a name colour, the
// colour it turns under the pointer, the edit glyph's two colours, and
// optionally a highlighter stroke or a paint laid through the letters. The
// light set sits on light websites and the dark set on dark ones; every name
// colour clears 4.5:1 on the surface it is drawn for.
const tagTheme = (label, light, dark) => ({ label, light, dark });
const solid = (tag, tagHover, glyph, glyphHover = tagHover) => ({ tag, tagHover, glyph, glyphHover, glow: tint(glyphHover, 50) });
// Rainbow keeps one perceived lightness, so no hue shouts over another, and
// tiles without a seam. On a dark page that is one even turn of the wheel at
// 80% lightness, 10:1 on near-black. On a light page yellow and green cannot be
// both bright and dark enough to read (at 55% lightness they turn olive), so
// it sweeps teal, blue, violet, pink and coral and back, all 4.9:1 on white.
const spectrum = (lightness, chroma) =>
  `linear-gradient(90deg in oklch longer hue, oklch(${lightness}% ${chroma} 25), oklch(${lightness}% ${chroma} 25))`;
const sweep = hues => {
  const stops = [...hues, ...hues.slice(0, -1).reverse()].map(([hue, chroma]) => `oklch(55% ${chroma} ${hue})`);
  return `linear-gradient(90deg in oklch, ${stops.join(', ')})`;
};

export const TAG_THEMES = Object.freeze({
  // The glow under the glyph stays the deep purple on either surface, as it
  // always has; the other themes glow in their own hover colour.
  amethyst: tagTheme('Amethyst',
    { ...solid(accent, '#7846c5', accent), glow: tint(accent, 50) },
    { ...solid(accentOnDark, '#c4b5fd', accentOnDark), glow: tint(accent, 50) }),
  ink: tagTheme('Ink',
    solid('#111111', '#111111', '#5f6670', '#111111'),
    solid('#f4f4f5', '#ffffff', '#9aa3ad', '#f4f4f5')),
  terminal: tagTheme('Terminal',
    solid('#15803d', '#166534', '#15803d', '#166534'),
    solid('#4ade80', '#86efac', '#4ade80', '#86efac')),
  marker: tagTheme('Marker',
    { ...solid('#111111', '#111111', '#a16207', '#854d0e'), mark: tint('#facc15', 55) },
    { ...solid('#fafafa', '#ffffff', '#facc15', '#fde047'), mark: tint('#ca8a04', 50) }),
  rainbow: tagTheme('Rainbow',
    { ...solid('#7c3aed', '#7c3aed', '#be185d', '#9d174d'), paint: sweep([[195, .1], [255, .16], [300, .19], [350, .19], [30, .17]]) },
    { ...solid('#a78bfa', '#a78bfa', '#f472b6', '#f9a8d4'), paint: spectrum(80, .12) }),
});
export const DEFAULT_TAG_THEME = 'amethyst';
