import {
  MAX_POINTS,
  MAX_SNAP_RADIUS_M,
  MIN_POINTS,
  type GeocodeScope,
  type ReverseRequest,
  type RouteRequest,
} from '../../src/types/api.js';
import { BELARUS_BBOX, TRAVEL_MODES, isInside, type LngLat } from '../../src/types/geo.js';
import { ApiError } from './errors.js';

const MIN_QUERY = 3;
const MAX_QUERY = 120;

const isLngLat = (value: unknown): value is LngLat =>
  Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

/** Fields of a JSON object, their values are still unchecked. */
function fieldsOf<T>(body: unknown): { [Key in keyof T]?: unknown } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('INVALID_JSON', 'Ожидается JSON-объект.');
  }
  return body;
}

export function parseRouteRequest(body: unknown): Required<RouteRequest> {
  const { mode: rawMode, points, radiusM = MAX_SNAP_RADIUS_M } = fieldsOf<RouteRequest>(body);

  const mode = TRAVEL_MODES.find((known) => known === rawMode);
  if (!mode) throw new ApiError('INVALID_MODE', `Неизвестный способ передвижения. Допустимо: ${TRAVEL_MODES.join(', ')}.`);

  if (!Array.isArray(points) || points.length < MIN_POINTS || points.length > MAX_POINTS) {
    throw new ApiError('INVALID_POINTS', `Нужно от ${MIN_POINTS} до ${MAX_POINTS} точек.`);
  }
  const malformed = indexesWhere(points, (p) => !isLngLat(p));
  if (malformed.length) {
    throw new ApiError('INVALID_POINTS', 'Каждая точка должна быть парой чисел [долгота, широта].', { pointIndexes: malformed });
  }
  const outside = indexesWhere(points as LngLat[], (p) => !isInside(p, BELARUS_BBOX));
  if (outside.length) throw new ApiError('POINT_OUT_OF_BOUNDS', 'Точка находится за пределами Беларуси.', { pointIndexes: outside });

  if (typeof radiusM !== 'number' || !(radiusM >= 1 && radiusM <= MAX_SNAP_RADIUS_M)) {
    throw new ApiError('INVALID_RADIUS', `Радиус должен быть от 1 до ${MAX_SNAP_RADIUS_M} метров.`);
  }
  return { mode, points: points as LngLat[], radiusM };
}

export function parseGeocodeQuery(params: URLSearchParams): { q: string; scope: GeocodeScope } {
  const q = (params.get('q') ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (q.length < MIN_QUERY || q.length > MAX_QUERY) {
    throw new ApiError('INVALID_QUERY', `Запрос должен содержать от ${MIN_QUERY} до ${MAX_QUERY} символов.`);
  }
  const scope = params.get('scope') ?? 'city';
  if (scope !== 'city' && scope !== 'country') throw new ApiError('INVALID_SCOPE', 'Допустимые значения scope: city, country.');
  return { q, scope };
}

export function parseReverseBody(body: unknown): LngLat {
  const { lng, lat } = fieldsOf<ReverseRequest>(body);
  const point: unknown = [lng, lat];
  if (!isLngLat(point)) throw new ApiError('INVALID_POINTS', 'Нужны числа lng и lat.');
  if (!isInside(point, BELARUS_BBOX)) throw new ApiError('POINT_OUT_OF_BOUNDS', 'Точка находится за пределами Беларуси.');
  return point;
}

const indexesWhere = <T>(items: readonly T[], test: (item: T) => boolean): number[] =>
  items.flatMap((item, i) => (test(item) ? [i] : []));
