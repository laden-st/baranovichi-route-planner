// Sorting a list by dragging with Pointer Events: one code for the mouse and the finger.
// HTML5 drag and drop does not work with touch on phones.

// ---------- geometry, without the DOM ----------

/** Place of a row in the list before the drag, in px. Rows can have different heights. */
export interface RowBox {
  top: number;
  height: number;
}

const bottomOf = ({ top, height }: RowBox) => top + height;
const middleOf = ({ top, height }: RowBox) => top + height / 2;

/** The dragged row cannot leave the list. */
export function clampOffset(rows: readonly RowBox[], from: number, offset: number): number {
  const dragged = rows[from];
  if (!dragged) return 0;
  return Math.min(Math.max(offset, rows[0]!.top - dragged.top), bottomOf(rows.at(-1)!) - bottomOf(dragged));
}

/** New index of the row `from` moved by `offset`: a row gives way when the edge of the dragged one passes its middle. */
export function dropIndex(rows: readonly RowBox[], from: number, offset: number): number {
  const dragged = rows[from];
  if (!dragged) return from;
  let to = from;
  // One direction only: a tall row covers the middles of several others, and the second loop would undo the first.
  if (offset > 0) while (rows[to + 1] && bottomOf(dragged) + offset > middleOf(rows[to + 1]!)) to++;
  else while (rows[to - 1] && dragged.top + offset < middleOf(rows[to - 1]!)) to--;
  return to;
}

/** How far the row `index` moves to make room while the row `from` is over the place `to`. */
export function rowShift(rows: readonly RowBox[], from: number, to: number, index: number): number {
  const dragged = rows[from];
  if (!dragged || index === from) return 0;
  const gap = rows.length > 1 ? rows[1]!.top - bottomOf(rows[0]!) : 0;
  if (index > from && index <= to) return -(dragged.height + gap);
  if (index < from && index >= to) return dragged.height + gap;
  return 0;
}

const SCROLL_EDGE = 56;
const SCROLL_MAX = 12;

/** Pixels per frame, negative upwards. The closer the pointer is to the edge of the visible part, the faster. */
export function autoScrollStep(pointerY: number, top: number, bottom: number): number {
  const speed = (distance: number) => Math.ceil(SCROLL_MAX * Math.min(1, Math.max(0, 1 - distance / SCROLL_EDGE)));
  return speed(bottom - pointerY) - speed(pointerY - top);
}

// ---------- pointer ----------

export interface DragSortOptions {
  /** Its children are the rows. While dragging it has `data-sorting`, and the dragged row has `data-dragged`. */
  list: HTMLElement;
  /** The container with the scroll bar. */
  scroller: HTMLElement;
  /** Not called when nothing has changed or the drag was cancelled. */
  onDrop: (from: number, to: number) => void;
}

/**
 * Call from `pointerdown` on the handle of a row; the handle needs `touch-action: none`.
 * Escape and `pointercancel` put everything back. Returns a function that cancels the drag.
 */
export function startDragSort(event: PointerEvent, handle: HTMLElement, { list, scroller, onDrop }: DragSortOptions): () => void {
  const rows = [...list.children] as HTMLElement[];
  const from = rows.findIndex((row) => row.contains(handle));
  const isBusy = 'sorting' in list.dataset;
  if (isBusy || !event.isPrimary || event.button !== 0 || from === -1 || rows.length < 2) return () => {};
  // No text selection with the mouse.
  event.preventDefault();

  const { pointerId, clientY: startY } = event;
  const startScroll = scroller.scrollTop;
  const listTop = list.getBoundingClientRect().top;
  const boxes = rows.map((row): RowBox => {
    const { top, height } = row.getBoundingClientRect();
    return { top: top - listTop, height };
  });
  let pointerY = startY;
  let to = from;
  let frame = 0;

  function draw(): void {
    const offset = clampOffset(boxes, from, pointerY - startY + scroller.scrollTop - startScroll);
    to = dropIndex(boxes, from, offset);
    rows.forEach((row, i) => {
      row.style.transform = `translateY(${i === from ? offset : rowShift(boxes, from, to, i)}px)`;
    });
  }

  function autoScroll(): void {
    const { top, bottom } = scroller.getBoundingClientRect();
    const step = autoScrollStep(pointerY, top, bottom);
    if (step) {
      scroller.scrollBy({ top: step, behavior: 'instant' });
      draw();
    }
    frame = requestAnimationFrame(autoScroll);
  }

  // Aborting removes all the listeners at once. It is also the sign that the drag is over.
  const listening = new AbortController();

  function finish(isDropped: boolean): void {
    if (listening.signal.aborted) return;
    listening.abort();
    cancelAnimationFrame(frame);
    // The browser has usually released it already, and releasing twice is an error.
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    delete list.dataset.sorting;
    delete rows[from]!.dataset.dragged;
    for (const row of rows) row.style.transform = '';
    if (isDropped && to !== from) onDrop(from, to);
  }

  function listen<Type extends keyof HTMLElementEventMap>(type: Type, listener: (event: HTMLElementEventMap[Type]) => void): void {
    handle.addEventListener(type, listener, { signal: listening.signal });
  }
  const ours = (listener: () => void) => (next: PointerEvent) => {
    if (next.pointerId !== pointerId) return;
    pointerY = next.clientY;
    listener();
  };
  listen('pointermove', ours(draw));
  listen('pointerup', ours(() => {
    draw();
    finish(true);
  }));
  listen('pointercancel', ours(() => finish(false)));
  listen('lostpointercapture', ours(() => finish(false)));
  window.addEventListener(
    'keydown',
    (next) => {
      if (next.key !== 'Escape') return;
      // Otherwise the same key would also close the panel.
      next.preventDefault();
      next.stopPropagation();
      finish(false);
    },
    { capture: true, signal: listening.signal },
  );

  handle.setPointerCapture(pointerId);
  list.dataset.sorting = '';
  rows[from]!.dataset.dragged = '';
  frame = requestAnimationFrame(autoScroll);
  return () => finish(false);
}
