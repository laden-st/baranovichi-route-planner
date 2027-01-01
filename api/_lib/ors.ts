import type { AddressSuggestion } from '../../src/types/address.js';
import type { DirectionsResponse, GeocodeScope, MatrixResponse, RouteRequest } from '../../src/types/api.js';
import { BARANOVICHI_BBOX, BARANOVICHI_CENTER, type LngLat } from '../../src/types/geo.js';
import { ApiError, ProviderError, pointUnreachable } from './errors.js';
import { toWaypoint } from './geometry.js';
import { fetchUpstream } from './http.js';

const BASE_URL = 'https://api.heigit.org';
const TIMEOUT_MS = 8_000;
const MAX_SUGGESTIONS = 8;

const ROUTE_NOT_FOUND = 2009;
const POINT_NOT_FOUND = 2010;

type Query = Required<RouteRequest>;
type OrsPoint = { location: LngLat; snapped_distance: number } | null;

interface MatrixBody {
  distances: (number | null)[][];
  sources: OrsPoint[];
}
interface DirectionsBody {
  features: {
    geometry: { coordinates: LngLat[] };
    properties: { segments: { distance: number; duration: number }[]; way_points: number[] };
  }[];
}
interface ErrorBody {
  error?: { code?: number; message?: string };
}
interface PhotonBody {
  features: {
    geometry: { coordinates: LngLat };
    properties: Partial<Record<'osm_type' | 'type' | 'name' | 'street' | 'housenumber' | 'city', string>> & { osm_id?: number };
  }[];
}

function call(path: string, body?: object): Promise<{ status: number; body: unknown }> {
  const key = process.env.ORS_API_KEY?.trim();
  if (!key) throw new ApiError('SERVER_MISCONFIGURED', 'Сервер не настроен: нет ключа сервиса карт.');
  return fetchUpstream(BASE_URL + path, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Authorization: key }, body });
}

/** Lengths of ordinary routes: ORS Matrix cannot optimise for distance. */
export async function orsMatrix({ mode, points, radiusM }: Query): Promise<MatrixResponse> {
  const response = await call(`/openrouteservice/v2/matrix/${mode}`, { locations: points, metrics: ['distance'], units: 'm' });
  if (response.status !== 200) throw new ProviderError('upstream_error');
  const { distances, sources } = response.body as MatrixBody;
  if (distances?.length !== points.length || sources?.length !== points.length) throw new ProviderError('upstream_error');

  // ORS Matrix has no radius parameter, so points beyond the requested radius are removed here.
  const snapped = sources.map((point) => (point && point.snapped_distance <= radiusM ? point : null));
  return {
    provider: 'ors',
    matrixShortestGuaranteed: false,
    distancesM: distances.map((row, from) =>
      row.map((metres, to) => (metres !== null && snapped[from] && snapped[to] ? Math.round(metres) : null)),
    ),
    snappedDistancesM: snapped.map((point) => point && Math.round(point.snapped_distance * 10) / 10),
    snappedLocations: snapped.map((point) => point && point.location),
  };
}

export async function orsDirections({ mode, points, radiusM }: Query): Promise<DirectionsResponse> {
  const response = await call(`/openrouteservice/v2/directions/${mode}/geojson`, {
    coordinates: points,
    preference: 'shortest',
    radiuses: points.map(() => radiusM),
    // Without instructions ORS omits `segments`, the lengths of separate legs.
    instructions: true,
  });
  if (response.status !== 200) {
    const { code, message = '' } = (response.body as ErrorBody | null)?.error ?? {};
    if (code === POINT_NOT_FOUND) throw pointUnreachable([...message.matchAll(/coordinate (\d+):/g)].map((m) => Number(m[1])));
    throw new ProviderError(code === ROUTE_NOT_FOUND ? 'no_route' : 'upstream_error');
  }
  const route = (response.body as DirectionsBody).features?.[0];
  const segments = route?.properties.segments;
  const wayPoints = route?.properties.way_points;
  if (!route || segments?.length !== points.length - 1 || wayPoints?.length !== points.length) {
    throw new ProviderError('upstream_error');
  }
  const geometry = route.geometry.coordinates;
  // ORS leaves out zero values.
  const legs = segments.map(({ distance = 0, duration = 0 }) => ({ distanceM: Math.round(distance), durationS: Math.round(duration) }));
  return {
    provider: 'ors',
    totalDistanceM: legs.reduce((sum, leg) => sum + leg.distanceM, 0),
    totalDurationS: legs.reduce((sum, leg) => sum + leg.durationS, 0),
    geometry,
    legs,
    waypoints: points.map((point, i) => toWaypoint(point, geometry[wayPoints[i]!] ?? null)),
  };
}

export function photonSearch(q: string, scope: GeocodeScope): Promise<AddressSuggestion[]> {
  const [lon, lat] = BARANOVICHI_CENTER;
  const params = new URLSearchParams({ q, countrycode: 'BY', lon: `${lon}`, lat: `${lat}`, limit: `${MAX_SUGGESTIONS}` });
  if (scope === 'city') params.set('bbox', BARANOVICHI_BBOX.join(','));
  return photon('api', params);
}

export async function photonReverse([lon, lat]: LngLat): Promise<AddressSuggestion | null> {
  const params = new URLSearchParams({ lon: `${lon}`, lat: `${lat}`, layer: 'house', limit: '1' });
  return (await photon('reverse', params))[0] ?? null;
}

async function photon(endpoint: 'api' | 'reverse', params: URLSearchParams): Promise<AddressSuggestion[]> {
  const response = await call(`/photon/v1/${endpoint}?${params}`);
  const features = (response.body as PhotonBody | null)?.features;
  if (response.status !== 200 || !Array.isArray(features)) throw new ProviderError('upstream_error');
  return features.map(({ geometry, properties: p }) => {
    const street = p.street ?? (p.type === 'street' ? p.name : undefined) ?? null;
    const houseNumber = p.housenumber ?? null;
    const address = street && [street, houseNumber].filter(Boolean).join(' ');
    return {
      id: `photon:${p.osm_type}${p.osm_id}`,
      source: 'photon',
      kind: houseNumber ? 'house' : p.type === 'street' ? 'street' : 'place',
      // A street repeats its name in `address`, hence the Set.
      label: [...new Set([p.name, address, p.city])].filter(Boolean).join(', '),
      street,
      houseNumber,
      city: p.city ?? null,
      location: geometry.coordinates,
    };
  });
}
