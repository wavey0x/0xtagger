// The same order for a handle drag and Alt + an arrow. Keep the real fields
// still during the gesture. The held line tracks the pointer and its neighbours
// slide out of its way. Only a completed drop changes the draft.
export function reorderTags(list, move) {
  const scroller = list.parentElement;
  const rows = () => [...list.querySelectorAll('.row:not(.fresh)')];
  // A network change can leave unrelated lines between two names. Skip
  // those lines, and any marked for removal, when choosing a destination.
  const positions = (fields, row) => fields.flatMap((field, index) =>
    field.dataset.scope === row.dataset.scope && !field.classList.contains('removed') ? [index] : []);
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  let drag;

  function apply(from, to) {
    const before = rows();
    if (from === to || to < 0 || to >= before.length) return;
    const starts = motion.matches && before.map(row => row.getBoundingClientRect().top);
    const field = before[from].querySelector('textarea');
    const selection = [field.selectionStart, field.selectionEnd, field.selectionDirection];
    move(from, to);
    const after = rows();
    after[to].querySelector('textarea').setSelectionRange(...selection);
    if (!starts) return;
    starts.splice(to, 0, ...starts.splice(from, 1));
    // Read the new geometry once, including any scroll needed for the focus.
    const offsets = after.map((row, index) => starts[index] - row.getBoundingClientRect().top);
    after.forEach((row, index) => {
      if (Math.abs(offsets[index]) < 1) return;
      row.style.setProperty('--0xtagger-travel', `${offsets[index]}px`);
      row.classList.add('settling');
    });
  }

  function preview(time = performance.now()) {
    const { fields, boxes, from, places, start, y, scroll, bounds, gap } = drag;
    // Continue scrolling only while held near an edge of a longer list.
    const elapsed = Math.max(0, Math.min(32, time - drag.last));
    drag.last = time;
    const edge = Math.min(24, bounds.height / 3);
    const speed = Math.min(1, Math.max(-1, (Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y)) / edge));
    const first = boxes[places[0]], last = boxes[places.at(-1)];
    const delta = scroller.scrollTop - scroll;
    if (speed && (speed < 0 ? first.top - delta < bounds.top : last.bottom - delta > bounds.bottom)) {
      scroller.scrollTop += speed * elapsed * .75;
      if (!drag.frame) drag.frame = requestAnimationFrame(now => { drag.frame = null; preview(now); });
    }
    const held = boxes[from];
    const dy = Math.min(last.bottom - held.bottom, Math.max(first.top - held.top, y - start + scroller.scrollTop - scroll));
    let index = places.indexOf(from);
    while (index > 0 && held.top + dy < boxes[places[index - 1]].middle) index--;
    while (index + 1 < places.length && held.bottom + dy > boxes[places[index + 1]].middle) index++;
    const to = places[index];
    fields[from].style.translate = `0 ${dy}px`;
    if (drag.to === to) return;
    drag.to = to;
    for (const [index, row] of fields.entries()) {
      if (index === from) continue;
      const direction = index >= to && index < from ? 1 : index <= to && index > from ? -1 : 0;
      row.style.translate = `0 ${direction * (held.height + gap)}px`;
    }
  }

  function end(commit = false) {
    if (!drag) return;
    const { from, to, fields, frame, id } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
    if (commit && from !== to) apply(from, to);
    list.classList.remove('sorting');
    fields[from].classList.remove('dragging');
    for (const row of fields) row.style.removeProperty('translate');
  }

  list.addEventListener('pointerdown', event => {
    const grip = event.target.closest('.grip');
    if (!grip || !event.isTrusted || drag || !event.isPrimary || event.button !== 0) return;
    const row = grip.closest('.row');
    const field = row.querySelector('textarea');
    if (field.disabled) return;
    event.preventDefault();
    field.focus({ preventScroll: true });
    const fields = rows();
    const from = fields.indexOf(row);
    const places = positions(fields, row);
    if (places.length < 2) return;
    for (const node of fields) node.classList.remove('settling');
    const boxes = fields.map(node => {
      const { top, bottom, height } = node.getBoundingClientRect();
      return { top, bottom, height, middle: top + height / 2 };
    });
    drag = { fields, boxes, places, from, to: from, start: event.clientY, y: event.clientY, last: performance.now(),
      id: event.pointerId, gap: boxes[1].top - boxes[0].bottom,
      scroll: scroller.scrollTop, bounds: scroller.getBoundingClientRect() };
    list.setPointerCapture(drag.id);
    row.classList.add('dragging');
    list.classList.add('sorting');
  });
  list.addEventListener('pointermove', event => {
    if (!drag || !event.isTrusted || event.pointerId !== drag.id) return;
    drag.y = event.clientY;
    preview();
  });
  list.addEventListener('pointerup', event => {
    if (event.isTrusted && event.pointerId === drag?.id) end(true);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) list.addEventListener(type, event => {
    if (event.pointerId === drag?.id) end();
  });
  list.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing) return;
    if (drag) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') end();
      return;
    }
    const step = event.altKey && { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!step || !event.target.matches('textarea:enabled')) return;
    const fields = rows();
    const row = event.target.closest('.row');
    const from = fields.indexOf(row);
    if (from < 0) return;
    event.preventDefault();
    const places = positions(fields, row);
    const to = places[places.indexOf(from) + step];
    if (to !== undefined) apply(from, to);
  });
  return () => end();
}
