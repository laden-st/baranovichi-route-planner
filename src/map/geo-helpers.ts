import { analyzeSnap, EARTH_RADIUS_M } from '../core/geo.js';
import type { RouteWaypoint } from '../types/api.js';
import type { LngLat } from '../types/geo.js';

// Pure functions without WebGL and DOM, so that Node can test them.

const DEGREE = Math.PI / 180;

/** A circle whose radius is in metres on the ground. null when the radius is unknown or not positive. */
export function buildAccuracyPolygon([lng, lat]: LngLat, radiusM: number, steps = 48): GeoJSON.Feature<GeoJSON.Polygon> | null {
  if (!(radiusM > 0) || !Number.isFinite(radiusM)) return null;
  const angle = radiusM / EARTH_RADIUS_M;
  const centerLat = lat * DEGREE;
  // The point at this distance in every direction. At 53° a degree of longitude is much shorter than one of latitude.
  const ring = Array.from({ length: steps }, (_, i): GeoJSON.Position => {
    const bearing = (-2 * Math.PI * i) / steps; // counterclockwise, as GeoJSON wants
    const pointLat = Math.asin(Math.sin(centerLat) * Math.cos(angle) + Math.cos(centerLat) * Math.sin(angle) * Math.cos(bearing));
    const deltaLng = Math.atan2(
      Math.sin(bearing) * Math.sin(angle) * Math.cos(centerLat),
      Math.cos(angle) - Math.sin(centerLat) * Math.sin(pointLat),
    );
    return [lng + deltaLng / DEGREE, pointLat / DEGREE];
  });
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]!]] } };
}

/** Empty when there are fewer than two points. */
export const buildRouteFeature = (geometry: readonly LngLat[]): GeoJSON.FeatureCollection<GeoJSON.LineString> =>
  lines(geometry.length < 2 ? [] : [geometry]);

/** Lines from the requested points to the road, only where the road is far enough to need an explanation. */
export const buildSnapConnectors = (waypoints: readonly RouteWaypoint[]): GeoJSON.FeatureCollection<GeoJSON.LineString> =>
  lines(
    waypoints.flatMap(({ requested, snapped, snappedDistanceM }) =>
      snapped && analyzeSnap(requested, snapped, snappedDistanceM).showConnector ? [[requested, snapped]] : [],
    ),
  );

/** [south-west, north-east], or null without points. */
export function computeBounds(points: readonly LngLat[]): [LngLat, LngLat] | null {
  const [first] = points;
  if (!first) return null;
  let [west, south] = first;
  let [east, north] = first;
  // Not Math.min(...lngs): a long route has more points than a call can take arguments.
  for (const [lng, lat] of points) {
    west = Math.min(west, lng);
    south = Math.min(south, lat);
    east = Math.max(east, lng);
    north = Math.max(north, lat);
  }
  return [
    [west, south],
    [east, north],
  ];
}

const lines = (all: readonly (readonly LngLat[])[]): GeoJSON.FeatureCollection<GeoJSON.LineString> => ({
  type: 'FeatureCollection',
  features: all.map((line) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: line.map(([lng, lat]) => [lng, lat]) },
  })),
});
