import type { LngLat } from '../types/geo.js';

export const EARTH_RADIUS_M = 6_371_008.8;
/** Two addresses closer than this are treated as one place. */
export const SAME_PLACE_M = 15;
/** Farther from the road than this: draw a thin dashed line between the point and the road. */
export const SNAP_LINE_THRESHOLD_M = 25;
/** Farther from the road than this: warn the user. */
export const SNAP_WARN_THRESHOLD_M = 50;

const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversineM([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  // For opposite points rounding can push `a` above 1, and asin would give NaN.
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, a)));
}

export const isSamePlace = (a: LngLat, b: LngLat, thresholdM = SAME_PLACE_M): boolean => haversineM(a, b) <= thresholdM;

export interface SnapAnalysis {
  /** null: there is no road near the point. */
  distanceM: number | null;
  showConnector: boolean;
  warn: boolean;
}

/** Takes the fields of RouteWaypoint or MatrixResponse. A point without a road gets a warning and no line. */
export function analyzeSnap(requested: LngLat, snapped: LngLat | null, snappedDistanceM: number | null): SnapAnalysis {
  if (!snapped) return { distanceM: null, showConnector: false, warn: true };
  const distanceM = snappedDistanceM ?? haversineM(requested, snapped);
  return { distanceM, showConnector: distanceM > SNAP_LINE_THRESHOLD_M, warn: distanceM > SNAP_WARN_THRESHOLD_M };
}
