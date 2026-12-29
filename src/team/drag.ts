import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

/**
 * Drag to a new place in a list, by mouse, pen or finger. A line shows where the item will land; the items move only
 * when it is let go. Escape cancels. The list scrolls when the pointer is near its edge. `items` are the elements in
 * order, each with its id in `data-move`. `drop` gets the id of the item it was put in front of, null for the end.
 */
export function useDrag({ axis, box, items, drop }: {
  axis: 'x' | 'y'; box: () => HTMLElement | null; items: () => HTMLElement[]; drop: (id: string, before: string | null) => void;
}) {
  const now = useRef({ box, items, drop });
  useEffect(() => { now.current = { box, items, drop }; });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0 || !e.isPrimary || stop.current) return;
    const { pointerId, clientX: x0, clientY: y0 } = e;
    let x = x0, y = y0, line: HTMLDivElement | null = null, el: HTMLElement | undefined, at = -1, frame = 0;
    const [lo, hi] = axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);

    const place = () => {
      const l = now.current.items(), b = now.current.box()!.getBoundingClientRect(), p = axis === 'x' ? x : y;
      let a = 0, z = l.length;                          // the first item whose middle is past the pointer
      while (a < z) { const m = (a + z) >> 1, r = l[m].getBoundingClientRect(); if ((r[lo] + r[hi]) / 2 > p) z = m; else a = m + 1; }
      const own = l.findIndex((n) => n.dataset.move === id);
      at = a === own || a === own + 1 ? -1 : a;
      const pos = Math.max(b[lo], Math.min(b[hi], a < l.length ? l[a].getBoundingClientRect()[lo] : l[l.length - 1].getBoundingClientRect()[hi]));
      Object.assign(line!.style, axis === 'x' ? { left: `${pos - 1}px`, top: `${b.top}px`, height: `${b.height}px`, width: '3px' } : { top: `${pos - 1}px`, left: `${b.left}px`, width: `${b.width}px`, height: '3px' });
      line!.hidden = at < 0;
    };
    const roll = () => {
      const c = now.current.box()!, b = c.getBoundingClientRect(), p = axis === 'x' ? x : y, edge = 44;
      const start = Math.max(b[lo], 0), end = Math.min(b[hi], axis === 'x' ? innerWidth : innerHeight);
      const v = p < start + edge ? -Math.min(16, (start + edge - p) / 3) : p > end - edge ? Math.min(16, (p - end + edge) / 3) : 0;
      if (v) {
        if (axis === 'x') c.scrollLeft += v;
        else { const was = c.scrollTop; c.scrollTop += v; if (c.scrollTop === was) scrollBy(0, v); }     // on a phone the page scrolls, not the table
        place();
      }
      frame = requestAnimationFrame(roll);
    };
    const move = (m: PointerEvent) => {
      if (m.pointerId !== pointerId) return;
      x = m.clientX; y = m.clientY;
      if (!line) {
        if (Math.hypot(x - x0, y - y0) < 5) return;
        el = now.current.items().find((n) => n.dataset.move === id);
        if (!el) { end(); return; }
        line = document.createElement('div');
        line.className = 'tm-dropline';
        document.body.append(line);
        document.body.classList.add('tm-dragging');
        el.dataset.dragged = '';
        frame = requestAnimationFrame(roll);
      }
      m.preventDefault();
      place();
    };
    const end = () => {
      cancelAnimationFrame(frame);
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel);
      removeEventListener('keydown', key, true);
      line?.remove(); document.body.classList.remove('tm-dragging');
      if (el) delete el.dataset.dragged;
      stop.current = null;
    };
    const cancel = (m: PointerEvent) => { if (m.pointerId === pointerId) end(); };
    const up = (m: PointerEvent) => {
      if (m.pointerId !== pointerId) return;
      const moved = !!line, to = at >= 0 ? now.current.items()[at]?.dataset.move ?? null : undefined;
      end();
      if (!moved) return;
      const click = (c: Event) => { c.preventDefault(); c.stopPropagation(); };          // letting go is not a click on the handle
      addEventListener('click', click, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', click, { capture: true }), 0);
      if (to !== undefined) now.current.drop(id, to);
    };
    const key = (k: KeyboardEvent) => { if (k.key === 'Escape' && line) { k.preventDefault(); k.stopPropagation(); end(); } };
    addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', up); addEventListener('pointercancel', cancel);
    addEventListener('keydown', key, true);
    stop.current = end;
  };
}
