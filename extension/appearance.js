import { TAG_COLORS, TAG_SWATCHES, fromHue, hueOf, isTagColor, tagPalette } from './colors.js';
import { DEFAULT_LOOK, TAG_STYLES, TAG_WEIGHTS, normalizeLook, tagAppearance } from './look.js';
import { TAG_ICON, COPIED_ICON, CHEVRON_ICON } from './icons.js';
import { $, rpc } from './ui.js';

const colors = { ...TAG_SWATCHES, ...TAG_COLORS };
const same = (a, b) => Object.keys(DEFAULT_LOOK).every(key => a[key] === b?.[key]);

export function appearancePanel({ tell, onReloadNeeded }) {
  const panel = $('#look'), hue = $('#look-hue'), hex = $('#look-hex');
  let saved = DEFAULT_LOOK;
  let look = saved;
  let preview;

  // Native radio groups give the same one-tab, arrow-key interaction to
  // typography and colours. Compute each swatch just once, outside the drag.
  function choices(parent, key, values) {
    for (const [value, name] of Object.entries(values)) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = key;
      input.value = value;
      input.onchange = () => choose({ [key]: value });
      const sample = document.createElement('span');
      if (key === 'color') {
        const { light, dark } = tagPalette(value);
        label.style.setProperty('--sample', `light-dark(${light.tag}, ${dark.tag})`);
        label.title = name;
        input.setAttribute('aria-label', name);
        sample.innerHTML = COPIED_ICON;
      } else if (key === 'style') {
        const chip = document.createElement('em');
        chip.textContent = name;
        sample.append(chip);
      } else sample.textContent = name;
      label.append(input, sample);
      parent.append(label);
    }
  }
  function open() {
    if (!preview) {
      preview = new CSSStyleSheet();
      document.adoptedStyleSheets.push(preview);
      for (const sample of panel.querySelectorAll('.sample')) sample.insertAdjacentHTML('beforeend', TAG_ICON);
      choices($('#look-style'), 'style', TAG_STYLES);
      choices($('#look-weight'), 'weight', TAG_WEIGHTS);
      choices($('#look-swatches'), 'color', colors);
      $('#custom-color summary').insertAdjacentHTML('beforeend', CHEVRON_ICON);
    }
    $('#home').hidden = true;
    panel.hidden = false;
    $('#custom-color').open = !colors[look.color];
    render();
    $('#look-back').focus();
  }
  function close() {
    panel.hidden = true;
    $('#home').classList.add('returning');
    $('#home').hidden = false;
    $('#lookup').focus();
  }
  function render(choice = look) {
    if (panel.hidden) return;
    preview.replaceSync(tagAppearance(choice).css);
    for (const radio of panel.querySelectorAll('[type=radio]')) radio.checked = choice[radio.name] === radio.value;
    for (const group of panel.querySelectorAll('.segments')) {
      // Seven styles wrap onto a second row; the marker follows in both axes.
      const selected = [...group.children].indexOf(group.querySelector('input:checked').parentElement);
      const second = selected >= 4;
      const columns = group.children.length === 3 || second ? 3 : 4;
      group.style.setProperty('--columns', columns);
      group.style.setProperty('--selected', `${(second ? selected - 4 : selected) * 100}%`);
      group.style.setProperty('--selected-row', second ? '100%' : '0%');
    }
    $('#color-name').textContent = colors[choice.color] || choice.color;
    $('#look-reset').disabled = same(choice, DEFAULT_LOOK);
    const custom = isTagColor(choice.color);
    if (document.activeElement !== hue) hue.value = custom ? hueOf(choice.color) : 0;
    hue.style.setProperty('--sample', custom ? choice.color : 'var(--0xtagger-ink)');
    if (document.activeElement !== hex) hex.value = custom ? choice.color : '';
    hex.removeAttribute('aria-invalid');
    $('#hex-error').hidden = true;
  }

  // An unpacked popup can be newer than its running worker. Never silently
  // replace part of the person's choice when that worker cannot store it.
  function receive(value) {
    const normalized = normalizeLook(value);
    const missing = !same(normalized, value);
    $('#appearance').disabled = missing;
    if (missing && !panel.hidden) close();
    onReloadNeeded(missing);
    if (!missing) {
      saved = look = normalized;
      render();
    }
  }
  async function choose(change) {
    const submitted = look = normalizeLook({ ...look, ...change });
    tell('');
    render();
    try {
      const result = await rpc({ type: 'Look', look: submitted });
      if (submitted === look) receive(result?.look);
      else if (same(submitted, result?.look)) saved = submitted;
    } catch (error) {
      if (submitted !== look) return;
      look = saved;
      render();
      tell(error);
    }
  }

  $('#appearance').onclick = open;
  $('#look-back').onclick = close;
  $('#look-reset').onclick = () => choose(DEFAULT_LOOK);
  hue.oninput = () => render({ ...look, color: fromHue(Number(hue.value)) });
  hue.onchange = () => choose({ color: fromHue(Number(hue.value)) });
  // Preview a shorthand hex as well. Commit it on Enter or blur so typing
  // the first three digits of a six-digit colour never repaints open tabs.
  function hexValue() {
    const value = hex.value.trim().toLowerCase().replace(/^#?/, '#');
    return /^#[0-9a-f]{3}$/.test(value) ? '#' + [...value.slice(1)].map(c => c + c).join('') : value;
  }
  hex.oninput = () => {
    const color = hexValue();
    render(isTagColor(color) ? { ...look, color } : look);
  };
  hex.onchange = () => {
    const color = hexValue();
    if (isTagColor(color)) {
      hex.value = color;
      choose({ color });
    } else {
      hex.setAttribute('aria-invalid', 'true');
      $('#hex-error').hidden = false;
    }
  };
  return { close, receive };
}
