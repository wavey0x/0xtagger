import { DEFAULT_TAG_COLOR, TAG_COLORS, isTagColor, luminance, tagPalette } from './colors.js';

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

// One sheet for the page, every open component, and the buttons' own shadows.
// The site can have several backgrounds in view at once. On a middle grey or
// a saturated badge where neither chosen shade reads, use high-contrast ink.
export function tagAppearance(look) {
  const { light, dark } = tagPalette(normalizeLook(look).color);
  const inks = set => [set.tag, set.tagHover, set.glyph, set.glyphHover].map(luminance);
  const minLight = 4.5 * (Math.max(...inks(light)) + .05) - .05;
  const maxDark = (Math.min(...inks(dark)) + .05) / 4.5 - .05;
  const solid = ink => ({ tag: ink, tagHover: ink, glyph: ink, glyphHover: ink, glow: 'transparent', mark: 'none', paint: 'none' });
  const palettes = { light, dark, black: solid('#000000'), white: solid('#ffffff') };
  const css = Object.entries(palettes).map(([id, set]) => {
    const selector = `[data-0xtagger-on="${id}"]`;
    const muted = { light: '#555462', dark: '#bec1cc', black: '#000000', white: '#ffffff' };
    return `${selector}, :host(${selector}) {
${variables(set)}
  --0xtagger-trailer: ${muted[id]};
}`;
  }).join('\n');
  return { css, on: level => level >= minLight ? 'light' : level <= maxDark ? 'dark' : level < .179 ? 'white' : 'black' };
}
