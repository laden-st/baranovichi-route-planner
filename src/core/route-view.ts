import { MAX_SNAP_RADIUS_M, type ApiErrorBody, type DirectionsResponse, type RouteLeg } from '../types/api.js';
import type { LngLat, TravelMode } from '../types/geo.js';
import { formatDeltaDistance, formatDistance, formatDuration } from './format.js';
import { analyzeSnap } from './geo.js';
import type { StopItem } from './stops.js';
import type { OptimizationResult } from './tsp.js';

// What the user sees about a route, as data and Russian texts. No DOM and no network, so that Node can test it.

type Stops = readonly StopItem[];

/** Takes the place of a stop id for the start that is not in the list. */
export const START_KEY = 'gps-start';
const START_NAME = 'Старт (GPS)';

export const START_FAR_FROM_ROADS = `Текущее местоположение далеко от дорог (нет пути в радиусе ${MAX_SNAP_RADIUS_M} м) — выберите старт из списка.`;

export interface RoutingPoint {
  /** Id of the stop or START_KEY. */
  readonly key: string;
  readonly location: LngLat;
}

/** The answer together with the question: while the list is changing, the two can belong to different lists. */
export interface BuiltRoute {
  readonly response: DirectionsResponse;
  readonly points: readonly RoutingPoint[];
  readonly mode: TravelMode;
}

/** The points of a request: the start, if any, and the stops that are not completed. */
export const activeRoutingStops = (stops: Stops, virtualStart: LngLat | null): RoutingPoint[] => [
  ...(virtualStart ? [{ key: START_KEY, location: virtualStart }] : []),
  ...stops.filter(({ completed }) => !completed).map(({ id, address }) => ({ key: id, location: address.location })),
];

// An edited stop keeps its id, and a new GPS start keeps its key, so the place is compared too.
const samePoint = (a: RoutingPoint | undefined, b: RoutingPoint | undefined): boolean =>
  a !== undefined && b !== undefined && a.key === b.key && a.location[0] === b.location[0] && a.location[1] === b.location[1];

/** The route answers exactly these points in this mode. */
export const isRouteCurrent = ({ points, mode }: BuiltRoute, wanted: readonly RoutingPoint[], wantedMode: TravelMode): boolean =>
  mode === wantedMode && points.length === wanted.length && points.every((point, i) => samePoint(point, wanted[i]));

/**
 * Legs for the points as they are now, by the key of the point where the leg ends. A pair of neighbours that the route
 * does not have gets nothing: the numbers of another pair would be a lie.
 */
export function alignLegs(route: BuiltRoute, points: readonly RoutingPoint[], mode: TravelMode): ReadonlyMap<string, RouteLeg> {
  const legs = new Map<string, RouteLeg>();
  if (route.mode !== mode) return legs;
  for (let i = 1; i < points.length; i++) {
    const known = route.points.findIndex((point, j) => samePoint(point, points[i - 1]) && samePoint(route.points[j + 1], points[i]));
    const leg = route.response.legs[known];
    if (leg) legs.set(points[i]!.key, leg);
  }
  return legs;
}

export const formatLeg = ({ distanceM, durationS }: RouteLeg): string => `${formatDistance(distanceM)} · ${formatDuration(durationS)}`;

/** The line above every stop: the way to it from the previous point, or why there is none. By the id of the stop. */
export function describeRows(
  stops: Stops,
  virtualStart: LngLat | null,
  route: BuiltRoute | null,
  mode: TravelMode,
): ReadonlyMap<string, string> {
  const points = activeRoutingStops(stops, virtualStart);
  const legs = route ? alignLegs(route, points, mode) : new Map<string, RouteLeg>();
  const firstId = points.find(({ key }) => key !== START_KEY)?.key;
  const rows = new Map<string, string>();
  for (const { id, completed } of stops) {
    const leg = legs.get(id);
    if (completed) rows.set(id, 'Пройдена, не в маршруте');
    else if (virtualStart && id === firstId) rows.set(id, leg ? `${START_NAME} → ${formatLeg(leg)}` : START_NAME);
    else if (leg) rows.set(id, formatLeg(leg));
  }
  return rows;
}

// ---------- texts ----------

/** "Точка 3", with the number that the list and the map show now. null when the stop is no longer in the list. */
function nameOf(key: string, stops: Stops): string | null {
  if (key === START_KEY) return START_NAME;
  const index = stops.findIndex(({ id }) => id === key);
  return index === -1 ? null : `Точка ${index + 1}`;
}

function fullNameOf(key: string, stops: Stops): string | null {
  const name = nameOf(key, stops);
  const stop = stops.find(({ id }) => id === key);
  return name && stop ? `${name} «${stop.address.label}»` : name;
}

const fullNames = (keys: readonly string[], stops: Stops) => keys.flatMap((key) => fullNameOf(key, stops) ?? []).join(', ');

/** Points that the route only comes near to. Skips those that were moved or removed after the route was built. */
export function describeSnaps(route: BuiltRoute, stops: Stops, virtualStart: LngLat | null): string[] {
  const points = activeRoutingStops(stops, virtualStart);
  return route.response.waypoints.flatMap(({ requested, snapped, snappedDistanceM }, i) => {
    const point = route.points[i];
    const name = point && points.some((current) => samePoint(current, point)) ? nameOf(point.key, stops) : null;
    const { distanceM, warn } = analyzeSnap(requested, snapped, snappedDistanceM);
    if (!name || !warn) return [];
    const isStart = point?.key === START_KEY;
    const unavailable = `${name} ${isStart ? 'недоступен' : 'недоступна'} напрямую`;
    if (distanceM === null) return [`${unavailable} — рядом нет дороги`];
    return [`${unavailable} — маршрут ${isStart ? 'начинается от ближайшей дороги' : 'доведён до ближайшей дороги'} (~${formatDistance(distanceM)})`];
  });
}

/** `points` are those of the failed request: the error names them by their indexes. */
export function describeRouteError(
  { code, message, pointIndexes = [] }: Pick<ApiErrorBody['error'], 'code' | 'message' | 'pointIndexes'>,
  points: readonly RoutingPoint[],
  stops: Stops,
): string {
  const keys = pointIndexes.flatMap((i) => points[i]?.key ?? []);
  const names = fullNames(keys.filter((key) => key !== START_KEY), stops);
  const isStartBad = keys.includes(START_KEY);
  if (code === 'POINT_UNREACHABLE' && keys.length) {
    const aboutStops = names && `Нет подходящей дороги в радиусе ${MAX_SNAP_RADIUS_M} м: ${names}. Измените адрес или способ передвижения.`;
    return [isStartBad && START_FAR_FROM_ROADS, aboutStops].filter(Boolean).join(' ');
  }
  if (code === 'POINT_OUT_OF_BOUNDS' && keys.length) {
    const aboutStops = names && `За пределами Беларуси: ${names}.`;
    return [isStartBad && 'Вы за пределами Беларуси — выберите старт из списка.', aboutStops].filter(Boolean).join(' ');
  }
  if (code === 'NO_ROUTE') return `${message} Попробуйте другой способ или измените точки.`;
  return message;
}

/** The first line is the result, the others explain it. */
export function describeOptimization(
  { currentDistanceM, optimalDistanceM, savedM, ringDetected, hasInternalDuplicates }: OptimizationResult & { ok: true },
  isShortestGuaranteed: boolean,
): string[] {
  const now = formatDistance(optimalDistanceM);
  return [
    currentDistanceM === null || savedM === null
      ? `Прежний порядок был недостижим — найден рабочий путь: ${now}`
      : savedM === 0
        ? 'Порядок уже оптимален'
        : `Было ${formatDistance(currentDistanceM)} → стало ${now} (${formatDeltaDistance(savedM)})`,
    ...(ringDetected ? ['Обнаружен возврат в исходную точку — маршрут оптимизирован как кольцо'] : []),
    ...(hasInternalDuplicates ? ['В маршруте есть повторяющиеся адреса — они сохранены'] : []),
    ...(isShortestGuaranteed ? [] : ['Резервный сервис ORS: порядок может быть не строго минимальным по расстоянию']),
  ];
}

export const describeOptimizationFailure = (result: OptimizationResult & { ok: false }, stops: Stops): string =>
  result.reason === 'unreachable_points'
    ? `Нет пути для выбранного способа: ${fullNames(result.unreachableStopIds, stops)}. Измените адрес или способ передвижения.`
    : 'Ни в каком порядке нельзя обойти все точки выбранным способом. Измените точки или способ передвижения.';
