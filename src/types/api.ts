import type { AddressSuggestion } from './address.js';
import type { LngLat, TravelMode } from './geo.js';

export const MIN_POINTS = 2;
export const MAX_POINTS = 8;
/** Farthest distance from a point to a road, in metres. The ORS public API allows no more. */
export const MAX_SNAP_RADIUS_M = 350;

export type RouteProvider = 'valhalla' | 'ors';

/** Why Valhalla's answer was not used. */
export type FallbackReason = 'timeout' | 'network' | 'rate_limited' | 'limit_exceeded' | 'upstream_error' | 'no_route';

/** Body of POST /api/matrix and POST /api/directions. */
export interface RouteRequest {
  mode: TravelMode;
  /** 2 to 8 points inside Belarus. */
  points: readonly LngLat[];
  /** 1 to 350, default 350. */
  radiusM?: number;
}

export interface MatrixResponse {
  provider: RouteProvider;
  /** Present only when provider is 'ors'. */
  fallbackReason?: FallbackReason;
  /**
   * true: distances were optimised for length (Valhalla `shortest`).
   * false: these are lengths of ordinary routes (ORS Matrix), a shorter path may exist.
   */
  matrixShortestGuaranteed: boolean;
  /** distancesM[from][to]; null means that no path was found. Not symmetric for cars and bicycles. */
  distancesM: (number | null)[][];
  snappedDistancesM: (number | null)[];
  snappedLocations: (LngLat | null)[];
}

export interface RouteLeg {
  distanceM: number;
  durationS: number;
}

export interface RouteWaypoint {
  requested: LngLat;
  snapped: LngLat | null;
  snappedDistanceM: number | null;
  /** true: no suitable road within radiusM. */
  unreachable?: boolean;
}

export interface DirectionsResponse {
  provider: RouteProvider;
  /** Present only when provider is 'ors'. */
  fallbackReason?: FallbackReason;
  totalDistanceM: number;
  totalDurationS: number;
  geometry: LngLat[];
  /** One leg between each pair of neighbouring points. */
  legs: RouteLeg[];
  waypoints: RouteWaypoint[];
}

export type GeocodeScope = 'city' | 'country';

/** GET /api/geocode?q=...&scope=city|country (default: city) */
export interface GeocodeResponse {
  suggestions: AddressSuggestion[];
}

/** Body of POST /api/reverse: a point inside Belarus. */
export interface ReverseRequest {
  lng: number;
  lat: number;
}

/** POST /api/reverse */
export interface ReverseResponse {
  suggestion: AddressSuggestion | null;
}

export type ApiErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_MODE'
  | 'INVALID_POINTS'
  | 'POINT_OUT_OF_BOUNDS'
  | 'INVALID_RADIUS'
  | 'INVALID_QUERY'
  | 'INVALID_SCOPE'
  | 'FORBIDDEN_ORIGIN'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'POINT_UNREACHABLE'
  | 'NO_ROUTE'
  | 'RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'SERVER_MISCONFIGURED'
  | 'INTERNAL';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** Russian text that can be shown to the user. */
    message: string;
    /** Zero-based indexes of the points that caused the error. */
    pointIndexes?: number[];
    /** POINT_UNREACHABLE from Valhalla only: all requested points, the bad ones have `unreachable: true`. */
    waypoints?: RouteWaypoint[];
  };
}
