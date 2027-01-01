import type { DirectionsResponse, MatrixResponse, RouteRequest } from '../../src/types/api.js';
import type { LngLat, TravelMode } from '../../src/types/geo.js';
import { ProviderError, pointUnreachable } from './errors.js';
import { decodePolyline6, distanceM, toWaypoint } from './geometry.js';
import { fetchUpstream } from './http.js';

const BASE_URL = 'https://valhalla1.openstreetmap.de';
/** Shared by all Valhalla calls of one request, so that ORS still has time to answer. */
const TIMEOUT_MS = 8_000;
const COSTING: Record<TravelMode, string> = {
  'foot-walking': 'pedestrian',
  'cycling-regular': 'bicycle',
  'driving-car': 'auto',
};

/** "Locations are in unconnected regions" and "No suitable edges near location". */
const SNAPPING_ERRORS = new Set([170, 171]);
const NO_PATH_ERRORS = new Set([441, 442]);
/** Too many points or too long a distance for this public server (walking matrix: 30 km). */
const LIMIT_ERRORS = new Set([150, 154]);

interface Location {
  lat: number;
  lon: number;
}
interface MatrixBody {
  sources_to_targets: { distance: number | null }[][];
  sources: Location[];
}
interface RouteBody {
  trip: { legs: { shape: string; summary: { length: number; time: number } }[] };
}
type LocateBody = { edges: { correlated_lat: number; correlated_lon: number }[] | null }[];

type Query = Required<RouteRequest>;
type Result<T> = { ok: true; body: T } | { ok: false; code: number };

const clientId = () => {
  const id = process.env.VALHALLA_CLIENT_ID ?? '';
  return /^[\w.:/-]{1,100}$/.test(id) ? id : 'baranovichi-route-planner';
};

async function call<T>(path: string, body: object, signal: AbortSignal): Promise<Result<T>> {
  const response = await fetchUpstream(BASE_URL + path, { signal, body, headers: { 'X-Client-Id': clientId() } });
  if (response.status === 200) return { ok: true, body: response.body as T };
  return { ok: false, code: Number((response.body as { error_code?: unknown } | null)?.error_code) };
}

// `radius` does not limit the distance to a road: it only widens the choice of roads.
// `search_cutoff` is the real limit.
const toLocations = (points: readonly LngLat[], radiusM: number) =>
  points.map(([lon, lat]) => ({ lon, lat, search_cutoff: radiusM }));

const costingOptions = (mode: TravelMode) => ({
  costing: COSTING[mode],
  costing_options: { [COSTING[mode]]: { shortest: true } },
  units: 'kilometers',
});

const kmToM = (km: number) => Math.round(km * 1000);

function failure(code: number): ProviderError {
  if (NO_PATH_ERRORS.has(code) || SNAPPING_ERRORS.has(code)) return new ProviderError('no_route');
  return new ProviderError(LIMIT_ERRORS.has(code) ? 'limit_exceeded' : 'upstream_error');
}

/**
 * Valhalla does not say which point is far from roads, so ask about each of them.
 * Returns the place on the road for every point, or null when there is none within the radius.
 */
async function locate({ mode, points, radiusM }: Query, signal: AbortSignal): Promise<(LngLat | null)[]> {
  const result = await call<LocateBody>(
    '/locate',
    { locations: toLocations(points, radiusM), costing: COSTING[mode], verbose: false },
    signal,
  );
  if (!result.ok) throw failure(result.code);
  return points.map((_, i) => {
    const edge = result.body[i]?.edges?.[0];
    return edge ? [edge.correlated_lon, edge.correlated_lat] : null;
  });
}

function requestMatrix({ mode, points, radiusM }: Query, signal: AbortSignal): Promise<Result<MatrixBody>> {
  const locations = toLocations(points, radiusM);
  // The short form (`verbose: false`) has no snapped coordinates.
  return call('/sources_to_targets', { sources: locations, targets: locations, ...costingOptions(mode), verbose: true }, signal);
}

export async function valhallaMatrix(query: Query): Promise<MatrixResponse> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const { points } = query;
  let reachable = points.map(() => true);
  let result = await requestMatrix(query, signal);

  if (!result.ok && SNAPPING_ERRORS.has(result.code)) {
    const onRoad = await locate(query, signal);
    if (!onRoad.includes(null)) throw failure(result.code);
    const rest = points.filter((_, i) => onRoad[i]);
    // No pairs are left to ask about, and /locate has already found the place on the road.
    if (rest.length <= 1) return matrixResponse(points, onRoad, (from, to) => (from === to && onRoad[from] ? 0 : null));
    reachable = onRoad.map(Boolean);
    result = await requestMatrix({ ...query, points: rest }, signal);
  }
  if (!result.ok) throw failure(result.code);

  const { sources_to_targets: cells, sources } = result.body;
  // Position of each point in the answer, or -1 when it was left out.
  let next = 0;
  const position = reachable.map((ok) => (ok ? next++ : -1));
  if (cells?.length !== next || sources?.length !== next || cells.some((row) => row.length !== next)) {
    throw new ProviderError('upstream_error');
  }
  // For cars this server answers null beyond about 100 km (Baranavichy to Minsk) although a road exists.
  // ORS checks such pairs; its null is final.
  if (cells.flat().some((cell) => cell.distance === null)) throw new ProviderError('no_route');

  // `sources` are places on roads, not a copy of the request: `npm run check:api` checks it on points far from roads.
  const snappedLocations = position.map((i): LngLat | null => {
    const source = sources[i];
    return source ? [source.lon, source.lat] : null;
  });
  return matrixResponse(points, snappedLocations, (from, to) => {
    const km = cells[position[from]!]?.[position[to]!]?.distance;
    return typeof km === 'number' ? kmToM(km) : null;
  });
}

const matrixResponse = (
  points: readonly LngLat[],
  snappedLocations: (LngLat | null)[],
  metres: (from: number, to: number) => number | null,
): MatrixResponse => ({
  provider: 'valhalla',
  matrixShortestGuaranteed: true,
  distancesM: points.map((_, from) => points.map((_, to) => metres(from, to))),
  snappedDistancesM: snappedLocations.map((at, i) => at && distanceM(points[i]!, at)),
  snappedLocations,
});

export async function valhallaDirections(query: Query): Promise<DirectionsResponse> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const { mode, points, radiusM } = query;
  const result = await call<RouteBody>(
    '/route',
    { locations: toLocations(points, radiusM), ...costingOptions(mode), directions_type: 'none' },
    signal,
  );
  if (!result.ok) {
    if (SNAPPING_ERRORS.has(result.code)) {
      const onRoad = await locate(query, signal);
      if (onRoad.includes(null)) {
        throw pointUnreachable(
          onRoad.flatMap((at, i) => (at ? [] : [i])),
          points.map((point, i) => toWaypoint(point, onRoad[i] ?? null)),
        );
      }
    }
    throw failure(result.code);
  }

  const legs = result.body.trip?.legs;
  if (legs?.length !== points.length - 1) throw new ProviderError('upstream_error');
  const shapes = legs.map((leg) => decodeShape(leg.shape));
  // Each leg starts at the snapped point; `trip.locations` only repeats the request.
  const snapped = [...shapes.map((shape) => shape[0]!), shapes.at(-1)!.at(-1)!];
  const legResults = legs.map(({ summary }) => ({ distanceM: kmToM(summary.length), durationS: Math.round(summary.time) }));
  return {
    provider: 'valhalla',
    totalDistanceM: legResults.reduce((sum, leg) => sum + leg.distanceM, 0),
    totalDurationS: legResults.reduce((sum, leg) => sum + leg.durationS, 0),
    // The first point of a leg repeats the last point of the previous one.
    geometry: shapes.flatMap((shape, i) => (i === 0 ? shape : shape.slice(1))),
    legs: legResults,
    waypoints: points.map((point, i) => toWaypoint(point, snapped[i]!)),
  };
}

function decodeShape(shape: string): LngLat[] {
  try {
    const points = decodePolyline6(shape);
    if (points.length) return points;
  } catch {
    // Falls through to the error below.
  }
  throw new ProviderError('upstream_error');
}
