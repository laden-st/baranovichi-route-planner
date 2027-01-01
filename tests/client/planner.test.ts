import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { START_FAR_FROM_ROADS } from '../../src/core/route-view.js';
import { addStop, moveStop, removeStop, reorderStop, toggleStopCompleted, updateStopAddress } from '../../src/core/stops.js';
import { ApiClientError, type fetchDirections, type fetchMatrix } from '../../src/services/api.js';
import { createPlanner } from '../../src/services/planner.js';
import type { DirectionsResponse, MatrixResponse, RouteRequest } from '../../src/types/api.js';
import type { LngLat } from '../../src/types/geo.js';
import { addressAt, stopsAt } from '../stops-fixture.js';

const HOME: LngLat = [26, 53.13];
/** Points on a straight road: `at(3)` is 3 km from home. */
const at = (km: number): LngLat => [26 + km / 100, 53.13];
const kmOf = ([lng]: LngLat) => Math.round((lng - 26) * 100);

const routeAnswer = ({ points }: RouteRequest): DirectionsResponse => ({
  provider: 'valhalla', totalDistanceM: 1, totalDurationS: 1, geometry: [...points],
  legs: points.slice(1).map(() => ({ distanceM: 1, durationS: 1 })),
  waypoints: points.map((point) => ({ requested: point, snapped: point, snappedDistanceM: 0 })),
});
const matrixAnswer = ({ points }: RouteRequest): MatrixResponse => ({
  provider: 'valhalla', matrixShortestGuaranteed: true,
  distancesM: points.map((from) => points.map((to) => Math.abs(kmOf(from) - kmOf(to)) * 1000)),
  snappedDistancesM: points.map(() => 0),
  snappedLocations: [...points],
});

/** Stops a, b, c... at the given kilometres. Every request takes 100 ms and ends early when it is cancelled. */
function setup(...km: number[]) {
  const log: string[] = [];
  let running = 0;
  let most = 0;
  const wait = (signal?: AbortSignal) => {
    most = Math.max(most, ++running);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        running--;
        signal?.removeEventListener('abort', cancel);
        resolve();
      }, 100);
      const cancel = () => {
        running--;
        clearTimeout(timer);
        reject(signal!.reason);
      };
      signal?.addEventListener('abort', cancel);
    });
  };
  const describeCall = (name: string, { mode, points }: RouteRequest) => log.push(`${name} ${mode[0]} ${points.map(kmOf).join('-')}`);
  const directions = vi.fn<typeof fetchDirections>(async (request, signal) => {
    describeCall('route', request);
    await wait(signal);
    return routeAnswer(request);
  });
  const matrix = vi.fn<typeof fetchMatrix>(async (request, signal) => {
    describeCall('matrix', request);
    await wait(signal);
    return matrixAnswer(request);
  });
  const onChange = vi.fn();
  const planner = createPlanner({ onChange, directions, matrix });
  planner.changeStops(() => stopsAt(km.map(at)));
  return { planner, directions, matrix, onChange, log, mostAtOnce: () => most, order: () => planner.state.stops.map(({ id }) => id).join('') };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const failure = (code: 'POINT_UNREACHABLE' | 'NO_ROUTE' | 'UPSTREAM_ERROR' | 'RATE_LIMITED', status: number, pointIndexes?: number[]) =>
  new ApiClientError(code, status, 'от сервера', { pointIndexes });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('building a route', () => {
  it('asks for nothing until the user does', async () => {
    const { planner, log, onChange } = setup(0, 1, 2);
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    planner.setMode('driving-car');
    planner.setStart(HOME);
    await pass(5000);
    expect(log).toEqual([]);
    expect(planner.state).toMatchObject({ activity: 'idle', route: null, start: null, isModeHintShown: false });
    expect(onChange).toHaveBeenLastCalledWith(planner.state);
  });

  it('builds at once on demand, without completed stops', async () => {
    const { planner, log } = setup(1, 2, 3);
    planner.changeStops((stops) => toggleStopCompleted(stops, 'b'));
    planner.build(null);
    expect(planner.state.activity).toBe('routing');
    await pass(100);
    expect(log).toEqual(['route f 1-3']);
    expect(planner.state).toMatchObject({ activity: 'idle', error: null });
    expect(planner.state.route!.points.map(({ key }) => key)).toEqual(['a', 'c']);
  });

  it('one stop is enough with a GPS start, and the saved start does not follow the user', async () => {
    const { planner, log } = setup(5);
    planner.build(HOME);
    await pass(100);
    planner.changeStops((stops) => addStop(stops, 'x', addressAt(at(6))));
    await pass(1100);
    expect(log).toEqual(['route f 0-5', 'route f 0-5-6']);
  });
});

describe('following the list', () => {
  async function built(...km: number[]) {
    const all = setup(...km);
    all.planner.build(null);
    await pass(100);
    all.log.length = 0;
    return all;
  }

  it('waits for a second of silence: three changes make one request', async () => {
    const { planner, log } = await built(1, 2, 3, 4);
    for (const index of [0, 1, 2]) {
      planner.changeStops((stops) => moveStop(stops, index, 1));
      expect(planner.state.activity).toBe('waiting');
      await pass(400);
    }
    expect(log).toEqual([]);
    expect(planner.state.route).not.toBeNull();
    await pass(600);
    expect(log).toEqual(['route f 2-3-4-1']);
  });

  it('cancels the request that is already running', async () => {
    const { planner, directions, log } = await built(1, 2, 3);
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    await pass(1050);
    expect(planner.state.activity).toBe('routing');
    planner.changeStops((stops) => moveStop(stops, 1, 1));
    expect(directions.mock.lastCall![1]!.aborted).toBe(true);
    await pass(1100);
    expect(log).toEqual(['route f 2-1-3', 'route f 2-3-1']);
    expect(planner.state.route!.points.map(({ key }) => key).join('')).toBe('bca');
  });

  it('sends nothing when the route is still right', async () => {
    const { planner, log } = await built(1, 2, 3);
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    expect(planner.state.activity).toBe('idle');
    await pass(3000);
    expect(log).toEqual([]);
  });

  it('removes the route when fewer than two points are left, and brings it back with the second one', async () => {
    const { planner, log } = await built(1, 2);
    planner.changeStops((stops) => toggleStopCompleted(stops, 'a'));
    await pass(3000);
    expect(planner.state).toMatchObject({ route: null, activity: 'idle', error: null });
    expect(log).toEqual([]);
    planner.changeStops((stops) => toggleStopCompleted(stops, 'a'));
    await pass(1100);
    expect(log).toEqual(['route f 1-2']);
  });

  it('a new mode is used at once, in the same order, with an offer to optimize', async () => {
    const { planner, log, order } = await built(3, 1, 2);
    planner.changeStops((stops) => moveStop(stops, 0, 1)); // its request must not follow
    planner.setMode('driving-car');
    expect(planner.state).toMatchObject({ isModeHintShown: true, activity: 'routing' });
    expect(planner.state.route).not.toBeNull();
    await pass(3000);
    expect(log).toEqual(['route d 1-3-2']);
    expect(order()).toBe('bac');
    planner.hideModeHint();
    expect(planner.state.isModeHintShown).toBe(false);
  });

  it('takes another start at once', async () => {
    const { planner, log } = await built(1, 2);
    planner.setStart(HOME);
    await pass(100);
    planner.setStart(null);
    await pass(100);
    expect(log).toEqual(['route f 0-1-2', 'route f 1-2']);
  });

  it('clear forgets everything except the mode, and the next list waits for the button again', async () => {
    const { planner, log } = await built(1, 2);
    planner.setMode('cycling-regular');
    planner.clear();
    planner.changeStops(() => stopsAt([at(1), at(2)]));
    await pass(3000);
    expect(log).toEqual(['route c 1-2']);
    expect(planner.state).toMatchObject({ mode: 'cycling-regular', route: null, isWanted: false, isModeHintShown: false });
  });

  it('destroy cancels what is waiting and what is running', async () => {
    const { planner, directions, log } = await built(1, 2, 3);
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    planner.destroy();
    await pass(3000);
    expect(log).toEqual([]);
    planner.build(null);
    planner.destroy();
    expect(directions.mock.lastCall![1]!.aborted).toBe(true);
  });
});

describe('optimization', () => {
  it('asks for the matrix, then at once for the route, never for both together', async () => {
    const { planner, log, order, mostAtOnce } = setup(3, 1, 2);
    planner.optimize(HOME, 'free');
    expect(planner.state.activity).toBe('optimizing');
    await pass(100);
    expect(order()).toBe('bca');
    expect(planner.state.activity).toBe('routing');
    await pass(100);
    expect(planner.state).toMatchObject({ activity: 'idle', start: HOME, summary: ['Было 6,0 км → стало 3,0 км (−3,0 км)'] });
    await pass(5000);
    expect(log).toEqual(['matrix f 0-3-1-2', 'route f 0-1-2-3']);
    expect(mostAtOnce()).toBe(1);
  });

  it('replaces a recalculation that was waiting', async () => {
    const { planner, log, mostAtOnce } = setup(3, 1, 2);
    planner.build(null);
    await pass(100);
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    await pass(1020); // the recalculation is running
    planner.optimize(null, 'free');
    await pass(5000);
    expect(log).toEqual(['route f 3-1-2', 'route f 1-3-2', 'matrix f 1-3-2', 'route f 1-2-3']);
    expect(mostAtOnce()).toBe(1);
  });

  it('keeps the first stop when told so', async () => {
    const { planner, order } = setup(3, 1, 2);
    planner.optimize(null, 'fixed-first');
    await pass(200);
    expect(order()).toBe('acb');
  });

  it('sends no second request when the order was already the best and the route is there', async () => {
    const { planner, log } = setup(1, 2, 3);
    planner.build(null);
    await pass(100);
    planner.optimize(null, 'free');
    await pass(5000);
    expect(log).toEqual(['route f 1-2-3', 'matrix f 1-2-3']);
    expect(planner.state).toMatchObject({ summary: ['Порядок уже оптимален'], previousStops: null, activity: 'idle' });
  });

  it('snappedLocations[0] === null: blames the position of the user and not the addresses', async () => {
    const { planner, matrix, log, order } = setup(3, 1, 2);
    matrix.mockImplementationOnce(async (request) => {
      const answer = matrixAnswer(request);
      const noWay = (from: number, to: number) => from === 0 || to === 0;
      return {
        ...answer,
        distancesM: answer.distancesM.map((row, from) => row.map((metres, to) => (noWay(from, to) ? null : metres))),
        snappedLocations: answer.snappedLocations.with(0, null),
      };
    });
    planner.optimize(HOME, 'free');
    await pass(3000);
    expect(planner.state.error).toEqual({ text: START_FAR_FROM_ROADS, canRetry: false });
    expect(planner.state.activity).toBe('idle');
    expect(order()).toBe('abc');
    expect(log).toEqual([]);
  });

  it('names a stop that no road leads to', async () => {
    const { planner, matrix } = setup(3, 1, 2);
    matrix.mockImplementationOnce(async (request) => {
      const answer = matrixAnswer(request);
      return { ...answer, distancesM: answer.distancesM.map((row, from) => row.map((metres, to) => (from === 2 || to === 2 ? null : metres))) };
    });
    planner.optimize(HOME, 'free');
    await pass(3000);
    expect(planner.state.error!.text).toContain('Точка 2');
  });

  it('one stop and GPS: nothing to reorder, but the route is built', async () => {
    const { planner, log } = setup(3);
    planner.optimize(HOME, 'free');
    await pass(3000);
    expect(log).toEqual(['route f 0-3']);
    expect(planner.state.summary).toEqual(['Осталась одна точка — переставлять нечего']);
  });

  it('warns when the distances come from the reserve service', async () => {
    const { planner, matrix } = setup(3, 1, 2);
    matrix.mockImplementationOnce(async (request) => ({ ...matrixAnswer(request), provider: 'ors', matrixShortestGuaranteed: false }));
    planner.optimize(null, 'free');
    await pass(3000);
    expect(planner.state.summary![1]).toContain('Резервный сервис ORS');
  });

  it('a change of the list in the meantime cancels the optimization', async () => {
    const { planner, order, log } = setup(3, 1, 2);
    planner.optimize(null, 'free');
    await pass(50);
    planner.changeStops((stops) => reorderStop(stops, 0, 1));
    await pass(5000);
    expect(order()).toBe('bac');
    expect(log).toEqual(['matrix f 3-1-2', 'route f 1-3-2']);
  });
});

describe('going back to the earlier order', () => {
  async function optimized() {
    const all = setup(3, 1, 2);
    all.planner.optimize(null, 'free');
    await pass(200);
    expect(all.order()).toBe('acb');
    all.log.length = 0;
    return all;
  }

  it('restores it and builds its route', async () => {
    const { planner, order, log } = await optimized();
    planner.restoreOrder();
    expect(order()).toBe('abc');
    expect(planner.state).toMatchObject({ previousStops: null, summary: null });
    await pass(1100);
    expect(log).toEqual(['route f 3-1-2']);
    planner.restoreOrder();
    expect(order()).toBe('abc');
  });

  it.each<[string, (planner: ReturnType<typeof createPlanner>) => void]>([
    ['a stop is moved', (planner) => planner.changeStops((stops) => moveStop(stops, 0, 1))],
    ['a stop is removed', (planner) => planner.changeStops((stops) => removeStop(stops, 'a').stops)],
    ['a stop is completed', (planner) => planner.changeStops((stops) => toggleStopCompleted(stops, 'a'))],
    ['an address is edited', (planner) => planner.changeStops((stops) => updateStopAddress(stops, 'a', addressAt(at(9))))],
  ])('is no longer offered after %s', async (_, change) => {
    const { planner } = await optimized();
    change(planner);
    expect(planner.state).toMatchObject({ previousStops: null, summary: null });
  });

  it('is still offered after a change of the mode and after a second optimization without changes', async () => {
    const { planner, order } = await optimized();
    planner.optimize(null, 'free');
    await pass(200);
    expect(planner.state.summary).toEqual(['Порядок уже оптимален']);
    planner.setMode('driving-car');
    expect(planner.state.summary).toBeNull();
    planner.restoreOrder();
    expect(order()).toBe('abc');
  });
});

describe('errors', () => {
  it('422 removes the old line, names the point and is not repeated', async () => {
    const { planner, directions } = setup(1, 2, 3);
    planner.build(HOME);
    await pass(100);
    directions.mockRejectedValueOnce(failure('POINT_UNREACHABLE', 422, [0]));
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    await pass(1100);
    expect(planner.state).toMatchObject({ route: null, activity: 'idle', error: { text: START_FAR_FROM_ROADS, canRetry: false } });
    // The next change tries again by itself and takes the message away.
    planner.changeStops((stops) => moveStop(stops, 0, 1));
    expect(planner.state.error).toBeNull();
    await pass(1100);
    expect(planner.state.route).not.toBeNull();
  });

  it.each([failure('UPSTREAM_ERROR', 0), failure('UPSTREAM_ERROR', 502), failure('RATE_LIMITED', 429), failure('UPSTREAM_ERROR', 429)])(
    'a problem of the service ($code, $status) keeps the old line and can be retried',
    async (error) => {
      const { planner, directions } = setup(1, 2, 3);
      planner.build(null);
      await pass(100);
      directions.mockRejectedValueOnce(error);
      planner.changeStops((stops) => moveStop(stops, 0, 1));
      await pass(1100);
      expect(planner.state).toMatchObject({ error: { text: 'от сервера', canRetry: true }, activity: 'idle' });
      expect(planner.state.route).not.toBeNull();
      planner.retry();
      await pass(100);
      expect(planner.state.error).toBeNull();
      expect(planner.state.route!.points.map(({ key }) => key).join('')).toBe('bac');
    },
  );

  it('retries the optimization, not only the route, when the matrix has failed', async () => {
    const { planner, matrix, order } = setup(3, 1, 2);
    matrix.mockRejectedValueOnce(failure('UPSTREAM_ERROR', 502));
    planner.optimize(null, 'free');
    await pass(100);
    expect(planner.state.error).toMatchObject({ canRetry: true });
    planner.retry();
    await pass(300);
    expect(order()).toBe('acb');
    expect(planner.state.error).toBeNull();
  });
});
