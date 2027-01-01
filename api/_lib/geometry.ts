import type { RouteWaypoint } from '../../src/types/api.js';
import type { LngLat } from '../../src/types/geo.js';

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in metres, rounded to 0.1 m. */
export function distanceM([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a)) * 10) / 10;
}

export const toWaypoint = (requested: LngLat, snapped: LngLat | null): RouteWaypoint =>
  snapped
    ? { requested, snapped, snappedDistanceM: distanceM(requested, snapped) }
    : { requested, snapped: null, snappedDistanceM: null, unreachable: true };

/** Decodes Valhalla's shape: Google polyline with 6 decimal places, latitude first. */
export function decodePolyline6(encoded: string): LngLat[] {
  const points: LngLat[] = [];
  let position = 0;
  let lat = 0;
  let lng = 0;
  const readDelta = () => {
    let result = 0;
    let shift = 0;
    let chunk: number;
    do {
      chunk = encoded.charCodeAt(position++) - 63;
      if (!(chunk >= 0 && chunk < 64)) throw new RangeError('Malformed polyline');
      result |= (chunk & 31) << shift;
      shift += 5;
    } while (chunk >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (position < encoded.length) {
    lat += readDelta();
    lng += readDelta();
    points.push([lng / 1e6, lat / 1e6]);
  }
  return points;
}
