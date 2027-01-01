import { describe, expect, it } from 'vitest';
import { haversineM } from '../../src/core/geo.js';
import { buildAccuracyPolygon, buildRouteFeature, buildSnapConnectors, computeBounds } from '../../src/map/geo-helpers.js';
import type { RouteWaypoint } from '../../src/types/api.js';
import { BARANOVICHI_CENTER, type LngLat } from '../../src/types/geo.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const A: LngLat = [26.01, 53.13];
const B: LngLat = [26.02, 53.14];

describe('buildAccuracyPolygon', () => {
  const ringOf = (radiusM: number, steps?: number) => buildAccuracyPolygon(BARANOVICHI_CENTER, radiusM, steps)!.geometry.coordinates[0]! as unknown as LngLat[];

  it.each([5, 30, 1500, 50_000])('every point is %d m from the centre', (radiusM) => {
    for (const point of ringOf(radiusM)) expect(haversineM(BARANOVICHI_CENTER, point) / radiusM).toBeCloseTo(1, 6);
  });

  it('is wider than high in degrees, by 1/cos(53°)', () => {
    const [[west, south], [east, north]] = computeBounds(ringOf(100))!;
    expect((east - west) / (north - south)).toBeCloseTo(1 / Math.cos((53.1323 * Math.PI) / 180), 3);
  });

  it('is a closed counterclockwise ring', () => {
    const ring = ringOf(100);
    expect(ring).toHaveLength(49);
    expect(ring.at(-1)).toEqual(ring[0]);
    expect(ringOf(100, 12)).toHaveLength(13);
    const doubleArea = ring.slice(1).reduce((sum, [x, y], i) => sum + (ring[i]![0] * y - x * ring[i]![1]), 0);
    expect(doubleArea).toBeGreaterThan(0);
  });

  it.each([0, -5, NaN, Infinity])('is null for the radius %d', (radiusM) => {
    expect(buildAccuracyPolygon(A, radiusM)).toBeNull();
  });
});

describe('buildRouteFeature', () => {
  it('is empty without a line to draw', () => {
    expect(buildRouteFeature([])).toEqual(EMPTY);
    expect(buildRouteFeature([A])).toEqual(EMPTY);
  });

  it('keeps the order of the points and copies them', () => {
    const { features } = buildRouteFeature([B, A, B]);
    expect(features).toHaveLength(1);
    expect(features[0]!.geometry).toEqual({ type: 'LineString', coordinates: [B, A, B] });
    expect(features[0]!.geometry.coordinates[0]).not.toBe(B);
  });
});

describe('buildSnapConnectors', () => {
  const waypoint = (snappedDistanceM: number | null, snapped: LngLat | null = B): RouteWaypoint => ({ requested: A, snapped, snappedDistanceM });

  it('draws a line only when the road is farther than 25 m', () => {
    const { features } = buildSnapConnectors([waypoint(25), waypoint(25.1), waypoint(0), waypoint(null, null), waypoint(300)]);
    expect(features.map(({ geometry }) => geometry.coordinates)).toEqual([[A, B], [A, B]]);
  });

  it('measures the distance itself when the API did not', () => {
    expect(buildSnapConnectors([waypoint(null), waypoint(null, A)]).features).toHaveLength(1);
  });

  it('is empty without points', () => expect(buildSnapConnectors([])).toEqual(EMPTY));
});

describe('computeBounds', () => {
  it('returns the south-west and north-east corners', () => {
    expect(computeBounds([[26.02, 53.1], [25.9, 53.17], [26, 53]])).toEqual([[25.9, 53], [26.02, 53.17]]);
  });

  it('handles one point, no points and a very long route', () => {
    expect(computeBounds([A])).toEqual([A, A]);
    expect(computeBounds([])).toBeNull();
    expect(computeBounds(Array.from({ length: 300_000 }, (_, i) => (i % 2 ? A : B)))).toEqual([A, B]);
  });
});
