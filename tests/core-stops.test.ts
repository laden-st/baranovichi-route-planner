import { describe, expect, it } from 'vitest';
import {
  MAX_STOPS,
  addStop,
  getOptimizationInputs,
  hasAnyDuplicate,
  hasDuplicateConsecutive,
  moveStop,
  removeStop,
  reorderStop,
  restoreStop,
  toggleStopCompleted,
  updateStopAddress,
  type StopItem,
} from '../src/core/stops.js';
import { MAX_POINTS } from '../src/types/api.js';
import type { LngLat } from '../src/types/geo.js';
import { addressAt, stopsAt } from './stops-fixture.js';

const FAR_APART: LngLat[] = Array.from({ length: MAX_STOPS }, (_, i) => [26 + i / 100, 53.13]);
const GPS: LngLat = [26.1, 53.1];
const ids = (stops: readonly StopItem[]) => stops.map(({ id }) => id).join('');
/** Three stops a, b, c; frozen, so that any attempt to change them throws. */
const abc = stopsAt(FAR_APART.slice(0, 3));
const full = stopsAt(FAR_APART);

describe('the list of stops', () => {
  it('adds a stop to the end, up to seven', () => {
    const four = addStop(abc, 'x', addressAt(GPS));
    expect(ids(four)).toBe('abcx');
    expect(four[3]).toEqual({ id: 'x', address: addressAt(GPS), completed: false });
    expect(full).toHaveLength(7);
    expect(addStop(full, 'x', addressAt(GPS))).toBe(full);
    expect(addStop(abc, 'a', addressAt(GPS))).toBe(abc); // the id is taken
  });

  it('leaves room for the GPS position in the matrix', () => {
    expect(MAX_STOPS + 1).toBe(MAX_POINTS);
  });

  it('changes the address and keeps the id and the completed mark', () => {
    const done = toggleStopCompleted(abc, 'b');
    const changed = updateStopAddress(done, 'b', addressAt(GPS));
    expect(changed[1]).toEqual({ id: 'b', address: addressAt(GPS), completed: true });
    expect(changed[0]).toBe(abc[0]);
    expect(updateStopAddress(abc, 'x', addressAt(GPS))).toBe(abc);
  });

  it('switches the completed mark there and back', () => {
    const done = toggleStopCompleted(abc, 'b');
    expect(done.map(({ completed }) => completed)).toEqual([false, true, false]);
    expect(toggleStopCompleted(done, 'b')).toEqual(abc);
    expect(toggleStopCompleted(abc, 'x')).toBe(abc);
  });

  it.each(['a', 'b', 'c'])('removes %s and puts it back in the same place', (id) => {
    const { stops, removed, index } = removeStop(abc, id);
    expect(stops).toHaveLength(2);
    expect(removed?.id).toBe(id);
    expect(restoreStop(stops, removed!, index)).toEqual(abc);
  });

  it('does not remove an unknown stop', () => {
    expect(removeStop(abc, 'x')).toEqual({ stops: abc, removed: null, index: -1 });
  });

  it('restores carefully when the list has changed meanwhile', () => {
    const { stops, removed, index } = removeStop(abc, 'c');
    expect(ids(restoreStop(stops.slice(0, 1), removed!, index))).toBe('ac'); // the list became shorter
    expect(restoreStop(abc, removed!, index)).toBe(abc); // Undo pressed twice
    const sixLeft = removeStop(full, 'a');
    const refilled = addStop(sixLeft.stops, 'x', addressAt(GPS));
    expect(restoreStop(refilled, sixLeft.removed!, sixLeft.index)).toBe(refilled); // no room
  });

  it('moves a stop by one place', () => {
    expect(ids(moveStop(abc, 0, 1))).toBe('bac');
    expect(ids(moveStop(abc, 2, -1))).toBe('acb');
    expect(moveStop(abc, 0, -1)).toBe(abc);
    expect(moveStop(abc, 2, 1)).toBe(abc);
  });

  it.each([
    [0, 2, 'bca'],
    [2, 0, 'cab'],
    [0, 1, 'bac'],
    [1, 2, 'acb'],
  ])('moves a stop from %d to %d', (from, to, expected) => {
    expect(ids(reorderStop(abc, from, to))).toBe(expected);
  });

  it.each([[1, 1], [0, 3], [3, 0], [-1, 0], [0, -1], [0.5, 1]])('ignores a move from %d to %d', (from, to) => {
    expect(reorderStop(abc, from, to)).toBe(abc);
  });
});

describe('duplicates', () => {
  const [A, B, C] = FAR_APART as [LngLat, LngLat, LngLat];
  const nearA: LngLat = [A[0], A[1] + 0.0001]; // 11 m
  const notA: LngLat = [A[0], A[1] + 0.0002]; // 22 m

  it.each([
    ['none', [A, B, C], false, false],
    ['neighbours', [A, nearA, B], true, true],
    ['the ends of a ring', [A, B, nearA], false, true],
    ['farther than 15 m', [A, notA, B], false, false],
    ['an empty list', [], false, false],
    ['one stop', [A], false, false],
  ] as [string, LngLat[], boolean, boolean][])('%s', (_, locations, consecutive, any) => {
    expect(hasDuplicateConsecutive(stopsAt(locations))).toBe(consecutive);
    expect(hasAnyDuplicate(stopsAt(locations))).toBe(any);
  });
});

describe('getOptimizationInputs', () => {
  it('separates completed stops and puts the GPS position first', () => {
    const stops = toggleStopCompleted(abc, 'b');
    const inputs = getOptimizationInputs(stops, GPS);
    expect(ids(inputs.uncompleted)).toBe('ac');
    expect(ids(inputs.completed)).toBe('b');
    expect(inputs.points).toEqual([GPS, FAR_APART[0], FAR_APART[2]]);
    expect(inputs.problem).toBeNull();
    expect(getOptimizationInputs(stops, null).points).toEqual([FAR_APART[0], FAR_APART[2]]);
  });

  it('checks the limits of /api/matrix: from 2 to 8 points', () => {
    expect(getOptimizationInputs([], null).problem).toBe('too_few_points');
    expect(getOptimizationInputs(abc.slice(0, 1), null).problem).toBe('too_few_points');
    expect(getOptimizationInputs(abc.slice(0, 1), GPS).problem).toBeNull();
    expect(getOptimizationInputs(full, GPS)).toMatchObject({ points: { length: 8 }, problem: null });
    const eight = stopsAt([...FAR_APART, [26.2, 53.13]]);
    expect(getOptimizationInputs(eight, null).problem).toBeNull();
    expect(getOptimizationInputs(eight, GPS).problem).toBe('too_many_points');
  });
});
