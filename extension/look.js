import { DEFAULT_TAG_COLOR, TAG_COLORS, contrast, isTagColor, luminance, tagPalette, tagPrism } from './colors.js';

export const TAG_STYLES = Object.freeze({
  plain: 'Plain', underline: 'Underline', tint: 'Tint', mono: 'Mono', marker: 'Marker', prism: 'Prism', solid: 'Solid',
});
export const TAG_WEIGHTS = Object.freeze({ s: 'Regular', m: 'Medium', l: 'Bold' });
export const DEFAULT_LOOK = Object.freeze({ style: 'plain', color: DEFAULT_TAG_COLOR, weight: 'm' });

export function normalizeLook(value) {
  const color = typeof value?.color === 'string' ? value.color.toLowerCase() : '';
  return {
    style: Object.hasOwn(TAG_STYLES, value?.style) ? value.style : DEFAULT_LOOK.style,
    color: Object.hasOwn(TAG_COLORS, color) || isTagColor(color) ? color : DEFAULT_LOOK.color,
    weight: Object.hasOwn(TAG_WEIGHTS, value?.weight) ? value.weight : DEFAULT_LOOK.weight,
  };
}

// One sheet for the page, previews, open components and each button's own
// shadow. Both pointer states move towards higher contrast. Keep extra room
// for Tint, which puts a little of the text colour behind the name.
//
// Three styles paint more than the letters. Marker sets the name in the
// page's ink over a stroke of the colour, which floods the name under the
// pointer. Prism lays the colour's neighbouring hues through the letters and
// slides them along. Solid is a filled chip whose words are read against the
// chip, not the page. On a surface where only black or white reads, Marker and
// Prism fall back to the plain name. Mono and Solid are set a little smaller,
// so neither takes more of a row than Plain does.
const INK = { light: '#1b1a22', dark: '#f4f3fb' };
const over = fill => contrast('#ffffff', fill) >= 4.5 ? '#ffffff' : '#16131f';
const mix = (color, percent, other = 'transparent') => `color-mix(in srgb, ${color} ${percent}%, ${other})`;

export function tagAppearance(value) {
  const { style, color, weight } = normalizeLook(value);
  const { light, dark } = tagPalette(color);
  const prism = style === 'prism' ? tagPrism(color) : { light: [], dark: [] };
  const ratio = style === 'tint' ? 5.6 : 4.5;
  const trailer = { light: '#53525e', dark: '#c5c3d1' };
  const inks = id => [{ light, dark }[id].tag, { light, dark }[id].glyph, trailer[id], ...prism[id]].map(luminance);
  const minLight = ratio * (Math.max(...inks('light')) + .05) - .05;
  const maxDark = (Math.min(...inks('dark')) + .05) / ratio - .05;
  const palettes = {
    light, dark, black: { tag: '#000000', glyph: '#000000' }, white: { tag: '#ffffff', glyph: '#ffffff' },
  };
  const css = Object.entries(palettes).map(([id, { tag, glyph }]) => {
    const selector = `[data-0xtagger-on="${id}"]`;
    const end = id === 'dark' || id === 'white' ? 'white' : 'black';
    const own = id === 'light' || id === 'dark';
    const hover = mix(tag, 83, end);
    let text = tag, textHover = hover, back = 'transparent', backHover = back, clip = 'border-box', fill = 'currentColor', inset = '0';
    if (style === 'tint' && own) {
      back = backHover = mix(tag, 8);
      inset = '.28em';
    } else if (style === 'marker' && own) {
      const stroke = `linear-gradient(${mix(tag, 50)} 0 0) no-repeat left`;
      text = textHover = INK[id];
      back = `${stroke} 94% / 100% 36%`;
      backHover = `${stroke} 50% / 100% 100%`;
    } else if (style === 'prism' && own) {
      const hues = `linear-gradient(90deg in oklch, ${prism[id].join(', ')})`;
      back = `${hues} 0 0 / 11em 100%`;
      backHover = `${hues} -3.5em 0 / 11em 100%`;
      clip = 'text';
      fill = 'transparent';
    } else if (style === 'solid') {
      text = textHover = over(tag);
      back = tag;
      backHover = hover;
      inset = '.5em';
    }
    const compact = style === 'mono' || style === 'solid';
    return `${selector}, :host(${selector}) {
  --0xtagger-tag: ${tag};
  --0xtagger-tag-hover: ${hover};
  --0xtagger-tag-text: ${text};
  --0xtagger-tag-text-hover: ${textHover};
  --0xtagger-tag-fill: ${fill};
  --0xtagger-tag-back: ${back};
  --0xtagger-tag-back-hover: ${backHover};
  --0xtagger-tag-clip: ${clip};
  --0xtagger-tag-glyph: ${glyph};
  --0xtagger-tag-glyph-hover: ${mix(glyph, 78, end)};
  --0xtagger-tag-weight: ${{ s: 480, m: 640, l: 760 }[weight]};
  --0xtagger-tag-font: ${style === 'mono' ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'system-ui, sans-serif'};
  --0xtagger-tag-scale: ${compact ? 13 / 14 : 1};
  --0xtagger-tag-tracking: ${style === 'mono' ? '-.04em' : 'normal'};
  --0xtagger-underline: ${style === 'underline' ? 'underline' : 'none'};
  --0xtagger-inset-x: ${inset};
  --0xtagger-trailer: ${trailer[id] || tag};
}`;
  }).join('\n');
  // On middle greys or saturated backgrounds where neither chosen shade
  // reads, pick the higher-contrast of black and white.
  return { css, on: level => level >= minLight ? 'light' : level <= maxDark ? 'dark' : level < .179 ? 'white' : 'black' };
}
