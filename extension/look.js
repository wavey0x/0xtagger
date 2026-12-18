import { DEFAULT_TAG_COLOR, TAG_COLORS, isTagColor, luminance, tagPalette } from './colors.js';

export const TAG_STYLES = Object.freeze({ plain: 'Plain', underline: 'Underline', tint: 'Tint', mono: 'Mono' });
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
export function tagAppearance(value) {
  const { style, color, weight } = normalizeLook(value);
  const { light, dark } = tagPalette(color);
  const ratio = style === 'tint' ? 5.6 : 4.5;
  const trailer = { light: '#53525e', dark: '#c5c3d1' };
  const minLight = ratio * (Math.max(luminance(light.tag), luminance(light.glyph), luminance(trailer.light)) + .05) - .05;
  const maxDark = (Math.min(luminance(dark.tag), luminance(dark.glyph), luminance(trailer.dark)) + .05) / ratio - .05;
  const palettes = {
    light, dark, black: { tag: '#000000', glyph: '#000000' }, white: { tag: '#ffffff', glyph: '#ffffff' },
  };
  const css = Object.entries(palettes).map(([id, { tag, glyph }]) => {
    const selector = `[data-0xtagger-on="${id}"]`;
    const end = id === 'dark' || id === 'white' ? 'white' : 'black';
    const tint = style === 'tint' && (id === 'light' || id === 'dark');
    return `${selector}, :host(${selector}) {
  --0xtagger-tag: ${tag};
  --0xtagger-tag-hover: color-mix(in srgb, ${tag} 83%, ${end});
  --0xtagger-tag-glyph: ${glyph};
  --0xtagger-tag-glyph-hover: color-mix(in srgb, ${glyph} 78%, ${end});
  --0xtagger-tag-weight: ${{ s: 480, m: 640, l: 760 }[weight]};
  --0xtagger-tag-font: ${style === 'mono' ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'system-ui, sans-serif'};
  --0xtagger-underline: ${style === 'underline' ? 'underline' : 'none'};
  --0xtagger-tint: ${tint ? 'color-mix(in srgb, ' + tag + ' 8%, transparent)' : 'transparent'};
  --0xtagger-inset-x: ${tint ? '.28em' : '0'};
  --0xtagger-trailer: ${trailer[id] || tag};
}`;
  }).join('\n');
  // On middle greys or saturated backgrounds where neither chosen shade
  // reads, pick the higher-contrast of black and white.
  return { css, on: level => level >= minLight ? 'light' : level <= maxDark ? 'dark' : level < .179 ? 'white' : 'black' };
}
