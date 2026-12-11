import { DEFAULT_TAG_COLOR, TAG_COLORS, isTagColor, tagPalette } from './colors.js';

// How tags look on websites, as three separate choices: the style a name is
// set in, its colour, and how heavily it is set. Any colour goes with any style.
export const TAG_STYLES = Object.freeze({ plain: 'Plain', underline: 'Underline', terminal: 'Terminal', marker: 'Marker' });
// L is the original weight; S and M step it back for pages where tags should
// sit closer to the site's own text.
export const TAG_WEIGHTS = Object.freeze({ s: 'Thin', m: 'Regular', l: 'Bold' });
export const DEFAULT_LOOK = Object.freeze({ style: 'plain', color: DEFAULT_TAG_COLOR, weight: 'l' });

export function normalizeLook(value) {
  const color = typeof value?.color === 'string' ? value.color.toLowerCase() : '';
  return {
    style: Object.hasOwn(TAG_STYLES, value?.style) ? value.style : DEFAULT_LOOK.style,
    color: Object.hasOwn(TAG_COLORS, color) || isTagColor(color) ? color : DEFAULT_LOOK.color,
    weight: Object.hasOwn(TAG_WEIGHTS, value?.weight) ? value.weight : DEFAULT_LOOK.weight,
  };
}

const variables = set => Object.entries({ tag: set.tag, 'tag-hover': set.tagHover, 'tag-glyph': set.glyph,
  'tag-glyph-hover': set.glyphHover, 'tag-glow': set.glow, 'tag-mark': set.mark, 'tag-paint': set.paint })
  .map(([name, value]) => `  --0xtagger-${name}: ${value};`).join('\n');

// The colour variables for one choice, for a page and for the glyphs' shadow
// roots alike. Laid after colors.css, with the same selectors, so they win.
export function lookCSS(look) {
  const { light, dark } = tagPalette(normalizeLook(look).color);
  return `:root, :host {
${variables(light)}
}
@media (prefers-color-scheme: dark) {
  :root:not([data-0xtagger-surface="light"]) {
${variables(dark)}
  }
}
:root[data-0xtagger-surface="dark"], :host([data-dark]) {
${variables(dark)}
}
`;
}
