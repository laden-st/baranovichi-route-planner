import { describe, expect, it } from 'vitest';
import {
  activeRoutingStops,
  alignLegs,
  describeOptimization,
  describeOptimizationFailure,
  describeRouteError,
  describeRows,
  describeSnaps,
  isRouteCurrent,
  START_FAR_FROM_ROADS,
  START_KEY,
  type BuiltRoute,
} from '../src/core/route-view.js';
import { reorderStop, toggleStopCompleted, updateStopAddress, type StopItem } from '../src/core/stops.js';
import type { LngLat, TravelMode } from '../src/types/geo.js';
import { addressAt, stopsAt } from './stops-fixture.js';

const place = (i: number): LngLat => [26 + i / 100, 53.13];
const GPS: LngLat = [26.5, 53.5];
const WALK: TravelMode = 'foot-walking';
const abcd = stopsAt([place(0), place(1), place(2), place(3)]);
const keys = (stops: readonly StopItem[], start: LngLat | null = null) => activeRoutingStops(stops, start).map(({ key }) => key);

/** The leg number i is i + 1 kilometres long. `snaps`: metres from every point to the road, null without a road. */
function routeFor(stops: readonly StopItem[], start: LngLat | null = null, snaps: (number | null)[] = []): BuiltRoute {
  const points = activeRoutingStops(stops, start);
  const legs = points.slice(1).map((_, i) => ({ distanceM: (i + 1) * 1000, durationS: (i + 1) * 600 }));
  return {
    points,
    mode: WALK,
    response: {
      provider: 'valhalla', totalDistanceM: 0, totalDurationS: 0, geometry: [], legs,
      waypoints: points.map(({ location }, i) => {
        const distance = snaps[i] === undefined ? 0 : snaps[i]!;
        return { requested: location, snapped: distance === null ? null : location, snappedDistanceM: distance };
      }),
    },
  };
}
const legKm = (route: BuiltRoute, stops: readonly StopItem[], start: LngLat | null = null, mode: TravelMode = WALK) =>
  Object.fromEntries([...alignLegs(route, activeRoutingStops(stops, start), mode)].map(([key, { distanceM }]) => [key, distanceM / 1000]));

describe('activeRoutingStops', () => {
  it('leaves completed stops out and puts the GPS start first', () => {
    const stops = toggleStopCompleted(abcd, 'b');
    expect(keys(stops)).toEqual(['a', 'c', 'd']);
    expect(activeRoutingStops(stops, GPS)[0]).toEqual({ key: START_KEY, location: GPS });
    expect(keys(stops, GPS)).toEqual([START_KEY, 'a', 'c', 'd']);
    expect(keys([], null)).toEqual([]);
  });
});

describe('alignLegs', () => {
  it('gives every leg to the stop where it ends, past the completed ones', () => {
    const stops = toggleStopCompleted(abcd, 'b');
    expect(legKm(routeFor(stops), stops)).toEqual({ c: 1, d: 2 });
    expect(legKm(routeFor(stops, GPS), stops, GPS)).toEqual({ a: 1, c: 2, d: 3 });
  });

  it('does not stick old legs to a new order: only pairs that are still neighbours keep theirs', () => {
    const route = routeFor(abcd); // a-b 1, b-c 2, c-d 3
    expect(legKm(route, reorderStop(abcd, 0, 3))).toEqual({ c: 2, d: 3 }); // b c d a
    expect(legKm(route, abcd.toReversed())).toEqual({}); // the way back is another way
    expect(legKm(route, toggleStopCompleted(abcd, 'b'))).toEqual({ d: 3 }); // a-c was never measured
  });

  it('forgets the legs of a stop whose address was edited, although its id is the same', () => {
    expect(legKm(routeFor(abcd), updateStopAddress(abcd, 'b', addressAt(place(9))))).toEqual({ d: 3 });
  });

  it('forgets the first leg when the GPS start has moved or was turned off', () => {
    const route = routeFor(abcd, GPS);
    expect(legKm(route, abcd, [26.51, 53.5])).toEqual({ b: 2, c: 3, d: 4 });
    expect(legKm(route, abcd)).toEqual({ b: 2, c: 3, d: 4 });
  });

  it('shows nothing from another mode: the time would be wrong', () => {
    expect(legKm(routeFor(abcd), abcd, null, 'driving-car')).toEqual({});
  });
});

describe('isRouteCurrent', () => {
  const route = routeFor(abcd);
  const isCurrent = (stops: readonly StopItem[], start: LngLat | null = null, mode: TravelMode = WALK) =>
    isRouteCurrent(route, activeRoutingStops(stops, start), mode);

  it('is true only for the same points in the same order, mode and start', () => {
    expect(isCurrent(abcd)).toBe(true);
    expect(isCurrent(abcd, null, 'driving-car')).toBe(false);
    expect(isCurrent(abcd, GPS)).toBe(false);
    expect(isCurrent(reorderStop(abcd, 0, 1))).toBe(false);
    expect(isCurrent(abcd.slice(0, 3))).toBe(false);
    expect(isCurrent(updateStopAddress(abcd, 'a', addressAt(place(8))))).toBe(false);
  });

  it('does not care where completed stops stand', () => {
    const done = toggleStopCompleted(abcd, 'b');
    const built = routeFor(done);
    expect(isRouteCurrent(built, activeRoutingStops(reorderStop(done, 1, 3), null), WALK)).toBe(true);
  });
});

describe('describeRows', () => {
  const rows = (...args: Parameters<typeof describeRows>) => Object.fromEntries(describeRows(...args));

  it('shows the legs, the GPS start and the completed stops', () => {
    const stops = toggleStopCompleted(abcd, 'a');
    expect(rows(stops, GPS, routeFor(stops, GPS), WALK)).toEqual({
      a: 'Пройдена, не в маршруте', b: 'Старт (GPS) → 1,0 км · 10 мин', c: '2,0 км · 20 мин', d: '3,0 км · 30 мин',
    });
  });

  it('keeps the GPS start without numbers while the route is loading, and nothing else', () => {
    expect(rows(abcd, GPS, null, WALK)).toEqual({ a: 'Старт (GPS)' });
    expect(rows(abcd, null, null, WALK)).toEqual({});
  });
});

describe('describeSnaps', () => {
  it('warns about points farther than 50 m from the road, by their numbers in the list', () => {
    const stops = toggleStopCompleted(abcd, 'a');
    expect(describeSnaps(routeFor(stops, null, [50, 85.4, 3]), stops, null)).toEqual([
      'Точка 3 недоступна напрямую — маршрут доведён до ближайшей дороги (~85 м)',
    ]);
  });

  it('calls the GPS start by its name', () => {
    expect(describeSnaps(routeFor(abcd, GPS, [131, 0, 51]), abcd, GPS)).toEqual([
      'Старт (GPS) недоступен напрямую — маршрут начинается от ближайшей дороги (~131 м)',
      'Точка 2 недоступна напрямую — маршрут доведён до ближайшей дороги (~51 м)',
    ]);
  });

  it('follows the new numbers after a reorder and is silent about a stop that was moved or removed', () => {
    const route = routeFor(abcd, null, [90, 90]);
    expect(describeSnaps(route, reorderStop(abcd, 0, 3), null).map((text) => text.slice(0, 7))).toEqual(['Точка 4', 'Точка 1']);
    expect(describeSnaps(route, updateStopAddress(abcd.slice(1), 'b', addressAt(place(7))), null)).toEqual([]);
  });

  it('says so when there is no road at all', () => {
    expect(describeSnaps(routeFor(abcd, null, [null]), abcd, null)).toEqual(['Точка 1 недоступна напрямую — рядом нет дороги']);
  });
});

describe('describeRouteError', () => {
  const named = stopsAt([place(0), place(1), place(2)]).map((stop, i) => ({ ...stop, address: { ...stop.address, label: `дом ${i + 1}` } }));
  const unreachable = (...pointIndexes: number[]) => ({ code: 'POINT_UNREACHABLE' as const, message: 'от сервера', pointIndexes });
  const explain = (error: Parameters<typeof describeRouteError>[0], stops: readonly StopItem[] = named, start: LngLat | null = null) =>
    describeRouteError(error, activeRoutingStops(stops, start), stops);

  it('names the stops, counting the completed ones in the list', () => {
    expect(explain(unreachable(1))).toBe('Нет подходящей дороги в радиусе 350 м: Точка 2 «дом 2». Измените адрес или способ передвижения.');
    expect(explain(unreachable(0, 1), toggleStopCompleted(named, 'a'))).toContain('Точка 2 «дом 2», Точка 3 «дом 3»');
  });

  it('with a GPS start index 0 is the user, not the first address', () => {
    expect(explain(unreachable(0), named, GPS)).toBe(START_FAR_FROM_ROADS);
    expect(explain(unreachable(1), named, GPS)).toContain('Точка 1 «дом 1»');
    const both = explain(unreachable(0, 3), named, GPS);
    expect(both).toContain(START_FAR_FROM_ROADS);
    expect(both).toContain('Точка 3 «дом 3»');
  });

  it('a user abroad is told to start from the list', () => {
    const abroad = { code: 'POINT_OUT_OF_BOUNDS' as const, message: 'от сервера', pointIndexes: [0] };
    expect(explain(abroad, named, GPS)).toBe('Вы за пределами Беларуси — выберите старт из списка.');
    expect(explain(abroad)).toBe('За пределами Беларуси: Точка 1 «дом 1».');
  });

  it('keeps the text of the server when there is nothing to add', () => {
    expect(explain({ code: 'POINT_UNREACHABLE', message: 'от сервера' })).toBe('от сервера');
    expect(explain({ code: 'UPSTREAM_ERROR', message: 'от сервера' })).toBe('от сервера');
    expect(explain({ code: 'NO_ROUTE', message: 'Нет пути.' })).toBe('Нет пути. Попробуйте другой способ или измените точки.');
  });
});

describe('describeOptimization', () => {
  const result = {
    ok: true as const, orderedIds: [], currentDistanceM: 6400, optimalDistanceM: 4800, savedM: 1600, ringDetected: false, hasInternalDuplicates: false,
  };

  it('tells what was saved', () => {
    expect(describeOptimization(result, true)).toEqual(['Было 6,4 км → стало 4,8 км (−1,6 км)']);
    expect(describeOptimization({ ...result, savedM: 0 }, true)).toEqual(['Порядок уже оптимален']);
    expect(describeOptimization({ ...result, currentDistanceM: null, savedM: null }, true)).toEqual([
      'Прежний порядок был недостижим — найден рабочий путь: 4,8 км',
    ]);
  });

  it('adds the ring, the duplicates and the reserve service', () => {
    expect(describeOptimization({ ...result, ringDetected: true, hasInternalDuplicates: true }, false).slice(1)).toEqual([
      'Обнаружен возврат в исходную точку — маршрут оптимизирован как кольцо',
      'В маршруте есть повторяющиеся адреса — они сохранены',
      'Резервный сервис ORS: порядок может быть не строго минимальным по расстоянию',
    ]);
  });

  it('names the stops without a way', () => {
    expect(describeOptimizationFailure({ ok: false, reason: 'unreachable_points', unreachableStopIds: ['c'] }, abcd)).toContain('Точка 3 «');
    expect(describeOptimizationFailure({ ok: false, reason: 'no_valid_path' }, abcd)).toContain('Ни в каком порядке');
  });
});
