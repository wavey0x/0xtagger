// The same order for a handle drag and Alt + an arrow. Keep the real fields
// still during the gesture. The held line tracks the pointer and its neighbours
// slide out of its way. Only a completed drop changes the draft.
export function reorderTags(list, move) {
  const scroller = list.parentElement;
  const rows = () => [...list.querySelectorAll('.row:not(.fresh)')];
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
    const { fields, boxes, from, start, y, scroll, bounds, gap } = drag;
    // Continue scrolling only while held near an edge of a longer list.
    const elapsed = Math.max(0, Math.min(32, time - drag.last));
    drag.last = time;
    const edge = Math.min(24, bounds.height / 3);
    const speed = Math.min(1, Math.max(-1, (Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y)) / edge));
    if (speed && (speed < 0 ? scroller.scrollTop > 0 : scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight)) {
      scroller.scrollTop += speed * elapsed * .75;
      if (!drag.frame) drag.frame = requestAnimationFrame(now => { drag.frame = null; preview(now); });
    }
    const held = boxes[from];
    const dy = Math.min(boxes.at(-1).bottom - held.bottom, Math.max(boxes[0].top - held.top, y - start + scroller.scrollTop - scroll));
    let to = from;
    while (to > 0 && held.top + dy < boxes[to - 1].middle) to--;
    while (to + 1 < boxes.length && held.bottom + dy > boxes[to + 1].middle) to++;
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
    for (const node of fields) node.classList.remove('settling');
    const boxes = fields.map(node => {
      const { top, bottom, height } = node.getBoundingClientRect();
      return { top, bottom, height, middle: top + height / 2 };
    });
    drag = { fields, boxes, from, to: from, start: event.clientY, y: event.clientY, last: performance.now(),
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
    const from = rows().indexOf(event.target.closest('.row'));
    if (from < 0) return;
    event.preventDefault();
    apply(from, from + step);
  });
  return () => end();
}
