import type { AddressSuggestion } from '../types/address.js';
import { MAX_POINTS, MIN_POINTS } from '../types/api.js';
import type { LngLat } from '../types/geo.js';
import { isSamePlace } from './geo.js';

/** One less than MAX_POINTS: the user's own position takes a place in the matrix. */
export const MAX_STOPS = 7;
export const MIN_STOPS_FOR_ROUTE = 2;

export interface StopItem {
  readonly id: string;
  readonly address: AddressSuggestion;
  readonly completed: boolean;
}

// Nothing here changes its arguments. When an operation is impossible (the list is full, no such stop,
// the edge of the list), the same array is returned, so `result === stops` means "nothing happened".

type Stops = readonly StopItem[];

/** The caller makes the id: a pure function cannot. */
export const addStop = (stops: Stops, id: string, address: AddressSuggestion): Stops =>
  insert(stops, { id, address, completed: false }, stops.length);

export const updateStopAddress = (stops: Stops, id: string, address: AddressSuggestion): Stops =>
  replace(stops, id, (stop) => ({ ...stop, address }));

export const toggleStopCompleted = (stops: Stops, id: string): Stops =>
  replace(stops, id, (stop) => ({ ...stop, completed: !stop.completed }));

/** `removed` and `index` are for `restoreStop`; when there is no such stop, they are null and -1. */
export function removeStop(stops: Stops, id: string): { stops: Stops; removed: StopItem | null; index: number } {
  const index = stops.findIndex((stop) => stop.id === id);
  const removed = stops[index];
  return removed ? { stops: stops.toSpliced(index, 1), removed, index } : { stops, removed: null, index };
}

/** Undo of `removeStop`. Does nothing when the stop is already back or the list has been filled meanwhile. */
export const restoreStop = (stops: Stops, removed: StopItem, index: number): Stops =>
  insert(stops, removed, Math.min(Math.max(index, 0), stops.length));

export const moveStop = (stops: Stops, index: number, delta: -1 | 1): Stops => reorderStop(stops, index, index + delta);

/** `toIndex` is the position of the stop in the new list. */
export function reorderStop(stops: Stops, fromIndex: number, toIndex: number): Stops {
  const moved = stops[fromIndex];
  if (!moved || !stops[toIndex] || fromIndex === toIndex) return stops;
  return stops.toSpliced(fromIndex, 1).toSpliced(toIndex, 0, moved);
}

function insert(stops: Stops, stop: StopItem, index: number): Stops {
  if (stops.length >= MAX_STOPS || stops.some(({ id }) => id === stop.id)) return stops;
  return stops.toSpliced(index, 0, stop);
}

const replace = (stops: Stops, id: string, change: (stop: StopItem) => StopItem): Stops =>
  stops.some((stop) => stop.id === id) ? stops.map((stop) => (stop.id === id ? change(stop) : stop)) : stops;

const samePlace = (a: StopItem, b: StopItem) => isSamePlace(a.address.location, b.address.location);

export const hasDuplicateConsecutive = (stops: Stops): boolean =>
  stops.some((stop, i) => i > 0 && samePlace(stops[i - 1]!, stop));

export const hasAnyDuplicate = (stops: Stops): boolean =>
  stops.some((stop, i) => stops.slice(i + 1).some((other) => samePlace(stop, other)));

export interface OptimizationInputs {
  uncompleted: Stops;
  completed: Stops;
  /** For POST /api/matrix: the GPS position, if any, and then the uncompleted stops. */
  points: readonly LngLat[];
  /** Not null: /api/matrix would reject these points, do not send them. */
  problem: 'too_few_points' | 'too_many_points' | null;
}

export function getOptimizationInputs(stops: Stops, gpsStart: LngLat | null): OptimizationInputs {
  const uncompleted = stops.filter((stop) => !stop.completed);
  const points = [...(gpsStart ? [gpsStart] : []), ...uncompleted.map((stop) => stop.address.location)];
  return {
    uncompleted,
    completed: stops.filter((stop) => stop.completed),
    points,
    problem: points.length < MIN_POINTS ? 'too_few_points' : points.length > MAX_POINTS ? 'too_many_points' : null,
  };
}
