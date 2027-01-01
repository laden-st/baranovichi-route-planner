import { isSamePlace } from './geo.js';
import type { StopItem } from './stops.js';

/** The work grows as 2^N. The app itself never has more than MAX_STOPS. */
const MAX_SOLVER_STOPS = 8;
/** Orders that differ by less are equal: the user's own order stays. */
const MIN_GAIN_M = 1;

/** distancesM[from][to] in metres, null when there is no path. Never the other way round: streets can be one-way. */
export type DistanceMatrix = readonly (readonly (number | null)[])[];

export type OptimizationMode =
  /** The route starts at the user's position: row and column 0 of the matrix, stops follow from 1. */
  | { readonly kind: 'from-gps' }
  /** The matrix has only the stops. `fixed-first` keeps the first of them in its place. */
  | { readonly kind: 'from-list'; readonly startPolicy: 'free' | 'fixed-first' };

export type OptimizationResult =
  | {
      ok: true;
      orderedIds: string[];
      /** Length of the order given by the user; null when it has a pair without a path. */
      currentDistanceM: number | null;
      /** Length of `orderedIds`. */
      optimalDistanceM: number;
      savedM: number | null;
      /** The first and the last stop are one place: both stay where they are. */
      ringDetected: boolean;
      /** Some stops are one place, not counting the ends of a ring. They are kept. */
      hasInternalDuplicates: boolean;
    }
  /** These stops cannot be part of any route in this mode. */
  | { ok: false; reason: 'unreachable_points'; unreachableStopIds: string[] }
  /** Every stop has some paths, but no order connects them all. The same when the GPS position is far from roads. */
  | { ok: false; reason: 'no_valid_path' };

/** Finds the order with the smallest total distance: exact, not approximate (Held-Karp). */
export function optimizeOrder(
  uncompletedStops: readonly StopItem[],
  distancesM: DistanceMatrix,
  mode: OptimizationMode,
): OptimizationResult {
  const count = uncompletedStops.length;
  if (count > MAX_SOLVER_STOPS) throw new RangeError(`At most ${MAX_SOLVER_STOPS} stops, got ${count}`);
  const fromGps = mode.kind === 'from-gps';
  /** Position of the first stop in the matrix. */
  const offset = fromGps ? 1 : 0;
  const size = count + offset;
  // A single point needs no matrix, and /api/matrix does not accept it.
  if (size > 1 && (distancesM.length !== size || distancesM.some((row) => row.length !== size))) {
    throw new RangeError(`The matrix must be ${size}x${size}`);
  }

  const locations = uncompletedStops.map((stop) => stop.address.location);
  const same = (i: number, j: number) => isSamePlace(locations[i]!, locations[j]!);
  const ringDetected = !fromGps && count >= 3 && same(0, count - 1);
  const hasInternalDuplicates = locations.some((_, i) =>
    locations.some((_, j) => i < j && same(i, j) && !(ringDetected && i === 0 && j === count - 1)),
  );

  const original = Array.from({ length: size }, (_, i) => i);
  const currentDistanceM = pathLength(distancesM, original);
  const result = (order: readonly number[], optimalDistanceM: number): OptimizationResult => ({
    ok: true,
    orderedIds: order.slice(offset).map((i) => uncompletedStops[i - offset]!.id),
    currentDistanceM,
    optimalDistanceM,
    savedM: currentDistanceM === null ? null : currentDistanceM - optimalDistanceM,
    ringDetected,
    hasInternalDuplicates,
  });

  const nothingToReorder = count <= 1 || (!fromGps && count === 2 && hasInternalDuplicates);
  if (nothingToReorder && currentDistanceM !== null) return result(original, currentDistanceM);

  const start = fromGps || ringDetected || (mode.kind === 'from-list' && mode.startPolicy === 'fixed-first') ? 0 : null;
  const end = ringDetected ? size - 1 : null;

  const unreachableStopIds = uncompletedStops
    .filter((_, k) => !canBeVisited(distancesM, k + offset, offset, start, end))
    .map((stop) => stop.id);
  if (unreachableStopIds.length) return { ok: false, reason: 'unreachable_points', unreachableStopIds };

  const order = shortestOrder(distancesM, start, end);
  if (!order) return { ok: false, reason: 'no_valid_path' };
  const optimalDistanceM = pathLength(distancesM, order)!;
  return currentDistanceM !== null && currentDistanceM - optimalDistanceM < MIN_GAIN_M
    ? result(original, currentDistanceM)
    : result(order, optimalDistanceM);
}

/** Puts completed stops first, in their old order, and the rest after them in the new one. */
export function applyOptimizationOrder(
  allStops: readonly StopItem[],
  orderedUncompletedIds: readonly string[],
): readonly StopItem[] {
  const uncompleted = new Map(allStops.filter((stop) => !stop.completed).map((stop) => [stop.id, stop]));
  const ordered = [...new Set(orderedUncompletedIds)].flatMap((id) => uncompleted.get(id) ?? []);
  // The user changed the list while the matrix was loading: the answer is about another list.
  if (ordered.length !== uncompleted.size || ordered.length !== orderedUncompletedIds.length) return allStops;
  return [...allStops.filter((stop) => stop.completed), ...ordered];
}

function pathLength(distancesM: DistanceMatrix, order: readonly number[]): number | null {
  let total = 0;
  for (let i = 1; i < order.length; i++) {
    const distance = distancesM[order[i - 1]!]![order[i]!] ?? null;
    if (distance === null) return null;
    total += distance;
  }
  return total;
}

/** A stop needs a way in unless it can be the first, and a way out unless it can be the last. */
function canBeVisited(d: DistanceMatrix, stop: number, offset: number, start: number | null, end: number | null): boolean {
  const others = d.map((_, i) => i).filter((i) => i !== stop);
  const hasWayIn = others.some((from) => d[from]![stop] !== null);
  // A way back to the GPS position is of no use.
  const hasWayOut = others.some((to) => to >= offset && d[stop]![to] !== null);
  const canBeFirst = start === null || start === stop;
  const canBeLast = end === null ? start !== stop : end === stop;
  return hasWayIn ? hasWayOut || canBeLast : hasWayOut && canBeFirst;
}

/** Visits every point once. `start` and `end` fix the ends, null leaves them free. Returns null when there is no such path. */
function shortestOrder(d: DistanceMatrix, start: number | null, end: number | null): number[] | null {
  const n = d.length;
  const everyone = (1 << n) - 1;
  // rest[visited * n + last]: the shortest way from `last` through all points that are not in the set `visited`.
  const rest = new Float64Array((everyone + 1) * n).fill(Infinity);
  const isVisited = (visited: number, point: number) => (visited & (1 << point)) !== 0;
  const via = (visited: number, last: number, next: number) =>
    isVisited(visited, next) ? Infinity : (d[last]![next] ?? Infinity) + rest[(visited | (1 << next)) * n + next]!;

  for (let last = 0; last < n; last++) if (end === null || end === last) rest[everyone * n + last] = 0;
  for (let visited = everyone - 1; visited > 0; visited--) {
    for (let last = 0; last < n; last++) {
      if (!isVisited(visited, last)) continue;
      let best = Infinity;
      for (let next = 0; next < n; next++) best = Math.min(best, via(visited, last, next));
      rest[visited * n + last] = best;
    }
  }

  // Of equally short orders this takes the one closest to the user's: the smallest index wins at every step.
  const cheapest = (cost: (point: number) => number) => {
    const costs = Array.from({ length: n }, (_, point) => cost(point));
    return costs.indexOf(Math.min(...costs));
  };
  let last = start ?? cheapest((point) => rest[(1 << point) * n + point]!);
  let visited = 1 << last;
  if (rest[visited * n + last] === Infinity) return null;
  const order = [last];
  while (visited !== everyone) {
    const from = last;
    const seen = visited;
    last = cheapest((next) => via(seen, from, next));
    visited |= 1 << last;
    order.push(last);
  }
  return order;
}
