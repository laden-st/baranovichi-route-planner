import {
  activeRoutingStops,
  describeOptimization,
  describeOptimizationFailure,
  describeRouteError,
  isRouteCurrent,
  START_FAR_FROM_ROADS,
  type BuiltRoute,
  type RoutingPoint,
} from '../core/route-view.js';
import type { StopItem } from '../core/stops.js';
import { applyOptimizationOrder, optimizeOrder } from '../core/tsp.js';
import { MIN_POINTS, type RouteRequest } from '../types/api.js';
import type { LngLat, TravelMode } from '../types/geo.js';
import { ApiClientError, fetchDirections, fetchMatrix } from './api.js';
import { createDebouncedTask } from './debounce.js';

// The list of stops and the route for it. Knows nothing about Solid and the DOM, so that Node can test
// when requests are sent: the public Valhalla server allows about one per second.

/** Several changes of the list in a row make one request. */
const RECALCULATION_DELAY_MS = 1000;

type Stops = readonly StopItem[];

export interface PlannerState {
  readonly stops: Stops;
  readonly mode: TravelMode;
  /** GPS position at the moment when the route was asked for. It does not move with the user. null: start from the list. */
  readonly start: LngLat | null;
  /** The user has asked for a route. From now on it follows the list. */
  readonly isWanted: boolean;
  /** `waiting`: the list has just changed, the request will be sent soon. */
  readonly activity: 'idle' | 'waiting' | 'routing' | 'optimizing';
  /** Can belong to an older list while the new route is loading or after an error: see `isRouteCurrent`. */
  readonly route: BuiltRoute | null;
  readonly error: { readonly text: string; readonly canRetry: boolean } | null;
  /** Result of the last optimization. */
  readonly summary: readonly string[] | null;
  /** The list before the optimization. null when there is nothing to go back to. */
  readonly previousStops: Stops | null;
  /** The mode was changed, and the order may no longer be the best. */
  readonly isModeHintShown: boolean;
}

const INITIAL: PlannerState = {
  stops: [],
  mode: 'foot-walking',
  start: null,
  isWanted: false,
  activity: 'idle',
  route: null,
  error: null,
  summary: null,
  previousStops: null,
  isModeHintShown: false,
};

export interface PlannerDeps {
  onChange: (state: PlannerState) => void;
  matrix?: typeof fetchMatrix;
  directions?: typeof fetchDirections;
}

export interface Planner {
  readonly state: PlannerState;
  /** Any change made by the user. The result of the last optimization is forgotten. */
  changeStops(change: (stops: Stops) => Stops): void;
  setMode(mode: TravelMode): void;
  build(start: LngLat | null): void;
  /** Finds the best order, then builds the route. `startPolicy` matters only without `start`. */
  optimize(start: LngLat | null, startPolicy: 'free' | 'fixed-first'): void;
  /** Another start for the route that is already wanted. */
  setStart(start: LngLat | null): void;
  /** Repeats what has failed. */
  retry(): void;
  restoreOrder(): void;
  hideModeHint(): void;
  /** Empties the list and forgets the route. The mode stays. */
  clear(): void;
  destroy(): void;
}

export function createPlanner({ onChange, matrix = fetchMatrix, directions = fetchDirections }: PlannerDeps): Planner {
  let state = INITIAL;
  // One task at a time: a new one cancels the old one, so /api/matrix and /api/directions never run together.
  const task = createDebouncedTask(RECALCULATION_DELAY_MS);
  let repeat = () => {};

  function update(change: Partial<PlannerState>): void {
    state = { ...state, ...change };
    onChange(state);
  }

  const activePoints = () => activeRoutingStops(state.stops, state.start);
  const isUpToDate = () => state.route !== null && isRouteCurrent(state.route, activePoints(), state.mode);
  const requestFor = (points: readonly RoutingPoint[]): RouteRequest => ({ mode: state.mode, points: points.map(({ location }) => location) });

  function fail(error: unknown, points: readonly RoutingPoint[]): void {
    const isKnown = error instanceof ApiClientError;
    // 4xx: the same question would get the same answer. 429 is about the number of requests, not about the question.
    // By the status, not by the code: the firewall of the hosting platform answers 429 without our RATE_LIMITED.
    const canRetry = !isKnown || error.status < 400 || error.status >= 500 || error.status === 429;
    update({
      activity: 'idle',
      error: { text: isKnown ? describeRouteError(error, points, state.stops) : 'Что-то пошло не так. Попробуйте ещё раз.', canRetry },
    });
  }

  async function buildRoute(signal: AbortSignal): Promise<void> {
    repeat = () => refresh('runNow');
    const points = activePoints();
    const { mode } = state;
    update({ activity: 'routing' });
    try {
      const response = await directions(requestFor(points), signal);
      signal.throwIfAborted();
      update({ activity: 'idle', route: { response, points, mode } });
    } catch (error) {
      signal.throwIfAborted();
      fail(error, points);
      // There is no such route, so the old line would only mislead. After a network error it stays.
      if (!state.error?.canRetry) update({ route: null });
    }
  }

  /** Brings the route in line with the list, the mode and the start. */
  function refresh(when: 'schedule' | 'runNow'): void {
    if (!state.isWanted) return;
    if (activePoints().length < MIN_POINTS) {
      task.cancel();
      update({ activity: 'idle', route: null, error: null, isModeHintShown: false });
    } else if (isUpToDate()) {
      // For example, a stop was moved and then put back.
      task.cancel();
      update({ activity: 'idle', error: null });
    } else {
      update({ activity: when === 'schedule' ? 'waiting' : 'routing', error: null });
      task[when](buildRoute);
    }
  }

  function optimize(start: LngLat | null, startPolicy: 'free' | 'fixed-first'): void {
    repeat = () => optimize(start, startPolicy);
    update({ isWanted: true, start, error: null, summary: null, isModeHintShown: false });
    const { stops } = state;
    const uncompleted = stops.filter(({ completed }) => !completed);
    const points = activePoints();
    if (points.length < MIN_POINTS || uncompleted.length < 2) {
      refresh('runNow');
      if (uncompleted.length === 1) update({ summary: ['Осталась одна точка — переставлять нечего'] });
      return;
    }

    update({ activity: 'optimizing' });
    task.runNow(async (signal) => {
      try {
        const answer = await matrix(requestFor(points), signal);
        signal.throwIfAborted();
        // `optimizeOrder` does not know which point is the user: it would blame the addresses.
        if (start && answer.snappedLocations[0] === null) {
          return update({ activity: 'idle', error: { text: START_FAR_FROM_ROADS, canRetry: false } });
        }
        const result = optimizeOrder(uncompleted, answer.distancesM, start ? { kind: 'from-gps' } : { kind: 'from-list', startPolicy });
        if (!result.ok) {
          return update({ activity: 'idle', error: { text: describeOptimizationFailure(result, stops), canRetry: false } });
        }
        update({ summary: describeOptimization(result, answer.matrixShortestGuaranteed) });
        // When the order stays, the earlier one can still be restored.
        if (result.orderedIds.some((id, i) => id !== uncompleted[i]!.id)) {
          update({ stops: applyOptimizationOrder(stops, result.orderedIds), previousStops: stops });
        }
      } catch (error) {
        signal.throwIfAborted();
        return fail(error, points);
      }
      if (isUpToDate()) return update({ activity: 'idle' });
      // In the same task: the second request starts when the first one has ended, without the delay.
      await buildRoute(signal);
    });
  }

  return {
    get state() {
      return state;
    },

    changeStops(change) {
      const stops = change(state.stops);
      if (stops === state.stops) return;
      update({ stops, summary: null, previousStops: null });
      refresh('schedule');
    },

    setMode(mode) {
      if (mode === state.mode) return;
      // The savings were about the other mode. The order is still the optimized one, so it can be restored.
      update({ mode, summary: null, isModeHintShown: state.isWanted && state.stops.filter(({ completed }) => !completed).length > 1 });
      refresh('runNow');
    },

    build(start) {
      update({ isWanted: true, start });
      refresh('runNow');
    },

    optimize,

    setStart(start) {
      if (!state.isWanted) return;
      update({ start, summary: null });
      refresh('runNow');
    },

    retry: () => repeat(),

    restoreOrder() {
      if (!state.previousStops) return;
      update({ stops: state.previousStops, previousStops: null, summary: null });
      refresh('schedule');
    },

    hideModeHint: () => update({ isModeHintShown: false }),

    clear() {
      task.cancel();
      update({ ...INITIAL, mode: state.mode });
    },

    destroy: () => task.cancel(),
  };
}
