import { describe, expect, it } from 'vitest';
import { autoScrollStep, clampOffset, dropIndex, rowShift, type RowBox } from '../../src/components/drag-sort.js';

// Dragging itself is checked by hand in a browser, see the report of phase 4.

/** Rows one under another with a gap of 8px. */
function stack(...heights: number[]): RowBox[] {
  let top = 0;
  return heights.map((height) => {
    const row = { top, height };
    top += height + 8;
    return row;
  });
}
const equal = stack(50, 50, 50, 50); // tops: 0, 58, 116, 174

describe('dropIndex', () => {
  it.each([
    ['does not move', 1, 0, 1],
    ['stays until its edge passes the middle of the next row', 0, 33, 0],
    ['goes one down after that', 0, 34, 1],
    ['goes down over several rows', 0, 100, 2],
    ['goes to the very end', 0, 174, 3],
    ['stays until its edge passes the middle of the previous row', 3, -33, 3],
    ['goes one up after that', 3, -34, 2],
    ['goes to the very beginning', 3, -174, 0],
    ['ends at the last row, however far the pointer is', 1, 10_000, 3],
    ['ends at the first row, however far the pointer is', 2, -10_000, 0],
  ])('%s', (_, from, offset, to) => expect(dropIndex(equal, from, offset)).toBe(to));

  it('takes the heights of the rows into account', () => {
    const rows = stack(50, 200, 50); // middles: 25, 158, 291
    expect(dropIndex(rows, 0, 100)).toBe(0);
    expect(dropIndex(rows, 0, 109)).toBe(1);
    // A tall row has to move only a little.
    expect(dropIndex(rows, 1, 33)).toBe(1);
    expect(dropIndex(rows, 1, 34)).toBe(2);
    expect(dropIndex(rows, 1, -34)).toBe(0);
  });

  it('survives a list with one row and a row that does not exist', () => {
    expect(dropIndex(stack(50), 0, 500)).toBe(0);
    expect(dropIndex(equal, 9, 10)).toBe(9);
    expect(dropIndex([], 0, 10)).toBe(0);
  });
});

describe('clampOffset', () => {
  it('keeps the row inside the list', () => {
    expect(clampOffset(equal, 1, 20)).toBe(20);
    expect(clampOffset(equal, 1, -500)).toBe(-58);
    expect(clampOffset(equal, 1, 500)).toBe(116);
    expect(clampOffset(stack(50, 200), 0, 500)).toBe(208);
    expect(clampOffset([], 0, 500)).toBe(0);
  });

  it('lets a row of any height reach both ends', () => {
    const rows = stack(50, 200, 90, 60);
    rows.forEach((_, from) => {
      expect(dropIndex(rows, from, clampOffset(rows, from, -Infinity))).toBe(0);
      expect(dropIndex(rows, from, clampOffset(rows, from, Infinity))).toBe(3);
    });
  });
});

describe('rowShift', () => {
  const shifts = (rows: RowBox[], from: number, to: number) => rows.map((_, i) => rowShift(rows, from, to, i));

  it('moves only the rows between the old and the new place', () => {
    expect(shifts(equal, 0, 2)).toEqual([0, -58, -58, 0]);
    expect(shifts(equal, 3, 1)).toEqual([0, 58, 58, 0]);
    expect(shifts(equal, 2, 2)).toEqual([0, 0, 0, 0]);
  });

  it('makes room as tall as the dragged row', () => {
    expect(shifts(stack(50, 200, 50), 1, 0)).toEqual([208, 0, 0]);
    expect(shifts(stack(50, 200, 50), 0, 2)).toEqual([0, -58, -58]);
  });
});

describe('autoScrollStep', () => {
  it.each([
    ['in the middle', 300, 0],
    ['just outside the edges', 156, 0],
    ['near the top', 128, -6],
    ['at the top', 100, -12],
    ['above the list', 0, -12],
    ['near the bottom', 472, 6],
    ['below the list', 900, 12],
  ])('%s', (_, pointerY, step) => expect(autoScrollStep(pointerY, 100, 500)).toBe(step));

  it('does not scroll when the visible part is so low that both edges are equally near', () => {
    expect(autoScrollStep(120, 100, 140)).toBe(0);
  });
});
