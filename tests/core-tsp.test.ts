import { describe, expect, it } from 'vitest';
import { applyOptimizationOrder, optimizeOrder, type DistanceMatrix, type OptimizationMode } from '../src/core/tsp.js';
import type { LngLat } from '../src/types/geo.js';
import { stopsAt } from './stops-fixture.js';

const GPS: OptimizationMode = { kind: 'from-gps' };
const FREE: OptimizationMode = { kind: 'from-list', startPolicy: 'free' };
const FIXED: OptimizationMode = { kind: 'from-list', startPolicy: 'fixed-first' };

/** Places about 670 m apart. */
const place = (i: number): LngLat => [26 + i / 100, 53.13];
const apart = (count: number) => stopsAt(Array.from({ length: count }, (_, i) => place(i)));
/** The last stop is the first one again. */
const ring = (count: number) => stopsAt(Array.from({ length: count }, (_, i) => place(i % (count - 1))));
const freeze = (matrix: (number | null)[][]): DistanceMatrix => Object.freeze(matrix.map((row) => Object.freeze(row)));

/** Places on a straight road, in metres from its beginning. The matrix is symmetric. */
const onLine = (...at: number[]) => freeze(at.map((from) => at.map((to) => Math.abs(from - to))));

/** Small seeded generator (mulberry32): the same matrices in every run. */
function generator(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
function randomMatrix(size: number, random: () => number, emptyShare = 0): DistanceMatrix {
  const cell = () => (random() < emptyShare ? null : Math.round(100 + random() * 9_900));
  return freeze(Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => (i === j ? 0 : cell()))));
}

const permutations = (items: number[]): number[][] =>
  items.length ? items.flatMap((item, i) => permutations(items.toSpliced(i, 1)).map((rest) => [item, ...rest])) : [[]];
const lengthOf = (d: DistanceMatrix, order: readonly number[]) =>
  order.slice(1).reduce((sum, to, i) => sum + (d[order[i]!]![to] ?? Infinity), 0);
/** The honest answer: tries all orders. */
function bruteForce(d: DistanceMatrix, first: number | null, last: number | null): number {
  const all = d.map((_, i) => i);
  const middle = all.filter((i) => i !== first && i !== last);
  const ends = (order: number[]) => [...(first === null ? [] : [first]), ...order, ...(last === null ? [] : [last])];
  return Math.min(...permutations(middle).map((order) => lengthOf(d, ends(order))));
}

function solve(stops: ReturnType<typeof apart>, d: DistanceMatrix, mode: OptimizationMode) {
  const result = optimizeOrder(stops, d, mode);
  if (!result.ok) throw new Error(result.reason);
  return { ...result, order: result.orderedIds.join('') };
}

describe('modes', () => {
  it('from-gps: starts at the user and visits all stops', () => {
    // The user stands at 0; a is at 300, b at 100, c at 200.
    expect(optimizeOrder(apart(3), onLine(0, 300, 100, 200), GPS)).toEqual({
      ok: true,
      orderedIds: ['b', 'c', 'a'],
      currentDistanceM: 600,
      optimalDistanceM: 300,
      savedM: 300,
      ringDetected: false,
      hasInternalDuplicates: false,
    });
  });

  it('from-list, free: chooses both ends', () => {
    expect(solve(apart(4), onLine(200, 0, 300, 100), FREE)).toMatchObject({ order: 'bdac', currentDistanceM: 700, optimalDistanceM: 300 });
  });

  it('from-list, fixed-first: keeps the first stop', () => {
    const result = solve(apart(4), onLine(100, 400, 0, 300), FIXED);
    expect(result).toMatchObject({ order: 'acdb', optimalDistanceM: 500, ringDetected: false });
  });

  it('ring of 3: nothing to reorder', () => {
    const d = freeze([[0, 500, 0], [700, 0, 700], [0, 500, 0]]);
    for (const mode of [FREE, FIXED]) {
      expect(solve(ring(3), d, mode)).toMatchObject({ order: 'abc', savedM: 0, optimalDistanceM: 1200, ringDetected: true, hasInternalDuplicates: false });
    }
  });

  it('ring of 7: keeps both ends and orders the rest', () => {
    const at = [0, 500, 100, 400, 200, 300, 0];
    const result = solve(ring(7), onLine(...at), FREE);
    expect(result).toMatchObject({ ringDetected: true, hasInternalDuplicates: false, optimalDistanceM: 1000 });
    expect([result.order[0], result.order.at(-1)]).toEqual(['a', 'g']);
  });

  it('GPS turns the ring off: the two ends are ordinary stops in one place', () => {
    const d = onLine(0, 100, 200, 300, 100);
    expect(solve(ring(4), d, GPS)).toMatchObject({ order: 'adbc', ringDetected: false, hasInternalDuplicates: true, optimalDistanceM: 300 });
  });
});

describe('duplicates inside the route', () => {
  const withDuplicate = stopsAt([place(0), place(1), place(2), place(1), place(3)]);

  it.each([FREE, FIXED])('are kept and reported: %j', (mode) => {
    const result = solve(withDuplicate, onLine(0, 100, 200, 100, 300), mode);
    expect(result).toMatchObject({ hasInternalDuplicates: true, ringDetected: false, order: 'abdce', optimalDistanceM: 300 });
  });

  it('are reported next to a ring only when they are not its ends', () => {
    const stops = stopsAt([place(0), place(1), place(0), place(2), place(0)]);
    expect(solve(stops, onLine(0, 100, 0, 200, 0), FREE)).toMatchObject({ ringDetected: true, hasInternalDuplicates: true });
  });

  it('two stops in one place stay as they are, even if the way back is shorter', () => {
    const d = freeze([[0, 400], [10, 0]]);
    expect(solve(ring(2), d, FREE)).toMatchObject({ order: 'ab', savedM: 0, optimalDistanceM: 400, ringDetected: false, hasInternalDuplicates: true });
  });
});

describe('one-way streets', () => {
  it('never uses a distance in the opposite direction', () => {
    // a -> b -> c costs 2000, c -> b -> a costs 200. Reading [to][from] would keep the order.
    const d = freeze([[0, 1000, 5000], [100, 0, 1000], [5000, 100, 0]]);
    expect(solve(apart(3), d, FREE)).toMatchObject({ order: 'cba', currentDistanceM: 2000, optimalDistanceM: 200, savedM: 1800 });
    const transposed = freeze(d.map((row, i) => row.map((_, j) => d[j]![i]!)));
    expect(solve(apart(3), transposed, FREE)).toMatchObject({ order: 'abc', savedM: 0 });
  });

  it('chooses the direction of a ring', () => {
    // Clockwise 300, counterclockwise 3000.
    const d = freeze([[0, 1000, 100, 0], [100, 0, 1000, 100], [1000, 100, 0, 1000], [0, 1000, 100, 0]]);
    expect(solve(ring(4), d, FREE)).toMatchObject({ order: 'acbd', currentDistanceM: 3000, optimalDistanceM: 300 });
  });
});

describe('is never worse than trying all orders', () => {
  const random = generator(20270101);
  for (let count = 2; count <= 7; count++) {
    it(`${count} stops`, () => {
      for (let round = 0; round < (count === 7 ? 5 : 20); round++) {
        // Every fourth matrix has missing pairs.
        const emptyShare = round % 4 === 3 ? 0.3 : 0;
        const withGps = randomMatrix(count + 1, random, emptyShare);
        const listOnly = randomMatrix(count, random, emptyShare);
        const cases: [ReturnType<typeof apart>, DistanceMatrix, OptimizationMode, number | null, number | null][] = [
          [apart(count), withGps, GPS, 0, null],
          [apart(count), listOnly, FREE, null, null],
          [apart(count), listOnly, FIXED, 0, null],
        ];
        if (count >= 3) cases.push([ring(count), listOnly, FREE, 0, count - 1]);
        for (const [stops, d, mode, first, last] of cases) {
          const expected = bruteForce(d, first, last);
          const result = optimizeOrder(stops, d, mode);
          if (!result.ok) {
            expect(expected).toBe(Infinity);
            continue;
          }
          expect(result.optimalDistanceM).toBe(expected);
          // The order itself has that length, contains every stop once and respects the fixed ends.
          const offset = mode.kind === 'from-gps' ? 1 : 0;
          const order = result.orderedIds.map((id) => stops.findIndex((stop) => stop.id === id) + offset);
          expect(lengthOf(d, offset ? [0, ...order] : order)).toBe(expected);
          expect(order.toSorted()).toEqual(stops.map((_, i) => i + offset));
          if (!offset && first !== null) expect(order[0]).toBe(first);
          if (last !== null) expect(order.at(-1)).toBe(last);
        }
      }
    });
  }
});

describe('pairs without a path', () => {
  it('names a stop that has no paths at all', () => {
    const d = freeze([[0, 100, null, 200], [100, 0, null, 100], [null, null, null, null], [200, 100, null, 0]]);
    expect(optimizeOrder(apart(4), d, FREE)).toEqual({ ok: false, reason: 'unreachable_points', unreachableStopIds: ['c'] });
    // The same matrix with GPS: row 2 is the second stop.
    expect(optimizeOrder(apart(3), d, GPS)).toEqual({ ok: false, reason: 'unreachable_points', unreachableStopIds: ['b'] });
    expect(optimizeOrder(apart(1), freeze([[0, null], [null, null]]), GPS)).toMatchObject({ unreachableStopIds: ['a'] });
  });

  it('a one-way dead end is not an error when it can be the last stop', () => {
    // Nothing leads out of b.
    const d = freeze([[0, 100, 300], [null, 0, null], [300, 100, 0]]);
    expect(solve(apart(3), d, FREE)).toMatchObject({ order: 'acb', currentDistanceM: null });
    // In a ring b must be left again.
    const inRing = freeze([[0, 100, 300, 0], [null, 0, null, null], [300, 100, 0, 300], [0, 100, 300, 0]]);
    expect(optimizeOrder(ring(4), inRing, FREE)).toEqual({ ok: false, reason: 'unreachable_points', unreachableStopIds: ['b'] });
  });

  it('a stop without a way in can only be the first', () => {
    const d = freeze([[0, null, 100], [100, 0, 100], [100, null, 0]]);
    expect(solve(apart(3), d, FREE).order).toBe('bac');
    expect(optimizeOrder(apart(3), d, FIXED)).toMatchObject({ reason: 'unreachable_points', unreachableStopIds: ['b'] });
  });

  it('says so when every stop has neighbours but no order connects them', () => {
    // Two separate islands: a-b and c-d.
    const d = freeze([[0, 1, null, null], [1, 0, null, null], [null, null, 0, 1], [null, null, 1, 0]]);
    expect(optimizeOrder(apart(4), d, FREE)).toEqual({ ok: false, reason: 'no_valid_path' });
  });

  it('finds an order even when the current one is impossible', () => {
    const d = freeze([[0, null, 100], [100, 0, 100], [100, 100, 0]]);
    expect(solve(apart(3), d, FREE)).toMatchObject({ order: 'acb', currentDistanceM: null, savedM: null, optimalDistanceM: 200 });
  });
});

describe('keeps the order of the user', () => {
  it('when all orders are equally long', () => {
    const equal = freeze(Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => (i === j ? 0 : 100))));
    expect(solve(apart(5), equal, FREE)).toMatchObject({ order: 'abcde', savedM: 0 });
    expect(solve(apart(4), equal, GPS)).toMatchObject({ order: 'abcd', savedM: 0 });
  });

  it('when the reverse order has the same length', () => {
    expect(solve(apart(3), onLine(200, 100, 0), FREE)).toMatchObject({ order: 'abc', savedM: 0 });
  });

  it('when the gain is less than a metre', () => {
    const d = (back: number) => freeze([[0, 100], [back, 0]]);
    expect(solve(apart(2), d(99.1), FREE)).toMatchObject({ order: 'ab', optimalDistanceM: 100, savedM: 0 });
    expect(solve(apart(2), d(99), FREE)).toMatchObject({ order: 'ba', optimalDistanceM: 99, savedM: 1 });
  });
});

describe('size of the task', () => {
  it('accepts a list with nothing to reorder', () => {
    const nothing = { savedM: 0, currentDistanceM: 0, optimalDistanceM: 0 };
    for (const mode of [GPS, FREE, FIXED]) expect(solve(apart(0), [], mode)).toMatchObject({ order: '', ...nothing });
    expect(solve(apart(1), [], FREE)).toMatchObject({ order: 'a', ...nothing });
    expect(solve(apart(1), onLine(0, 250), GPS)).toMatchObject({ order: 'a', savedM: 0, optimalDistanceM: 250 });
  });

  it('refuses a matrix of another size and more than 8 stops', () => {
    expect(() => optimizeOrder(apart(3), onLine(0, 1, 2), GPS)).toThrow(RangeError);
    expect(() => optimizeOrder(apart(2), freeze([[0, 1], [1]]), FREE)).toThrow(RangeError);
    expect(() => optimizeOrder(apart(9), randomMatrix(9, generator(1)), FREE)).toThrow(RangeError);
    expect(optimizeOrder(apart(8), randomMatrix(9, generator(1)), GPS).ok).toBe(true);
  });

  it('solves 100 tasks with GPS and 7 stops in less than a second', () => {
    const random = generator(7);
    const tasks = Array.from({ length: 100 }, () => randomMatrix(8, random));
    const started = performance.now();
    for (const d of tasks) optimizeOrder(apart(7), d, GPS);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('gives the same answer every time', () => {
    const d = randomMatrix(8, generator(3));
    expect(optimizeOrder(apart(7), d, GPS)).toEqual(optimizeOrder(apart(7), d, GPS));
  });
});

describe('applyOptimizationOrder', () => {
  const done = (...completed: string[]) => Object.freeze(apart(5).map((stop) => ({ ...stop, completed: completed.includes(stop.id) })));
  const apply = (stops: ReturnType<typeof done>, ids: string[]) => applyOptimizationOrder(stops, ids).map(({ id }) => id).join('');

  it('leaves completed stops at the beginning in their order', () => {
    expect(apply(done('a', 'b'), ['e', 'c', 'd'])).toBe('abecd');
  });

  it('moves completed stops from the middle to the beginning', () => {
    expect(apply(done('b', 'd'), ['e', 'a', 'c'])).toBe('bdeac');
  });

  it('keeps the same stop objects', () => {
    const stops = done('a');
    const result = applyOptimizationOrder(stops, ['e', 'd', 'c', 'b']);
    expect(result).toHaveLength(5);
    expect(result.every((stop) => stops.includes(stop))).toBe(true);
  });

  it.each([
    ['a stop was added', ['c', 'b', 'a', 'd']],
    ['a stop was removed', ['f', 'e', 'd', 'c', 'b', 'a']],
    ['an id is repeated', ['a', 'a', 'b', 'c', 'd', 'e']],
  ])('ignores an outdated answer: %s', (_, ids) => {
    const stops = done();
    expect(applyOptimizationOrder(stops, ids)).toBe(stops);
  });
});
