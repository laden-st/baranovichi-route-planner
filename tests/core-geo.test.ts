import { describe, expect, it } from 'vitest';
import { distanceM } from '../api/_lib/geometry.js';
import { analyzeSnap, haversineM, isSamePlace } from '../src/core/geo.js';
import type { LngLat } from '../src/types/geo.js';

const A: LngLat = [26.02582, 53.13238];
const B: LngLat = [26.01468, 53.13428];
/** A point `metres` to the north of A. */
const northOfA = (metres: number): LngLat => [A[0], A[1] + metres / 111_195.08];

describe('haversineM', () => {
  it('is zero for the same point and symmetric', () => {
    expect(haversineM(A, A)).toBe(0);
    expect(haversineM(A, B)).toBe(haversineM(B, A));
  });

  it('matches known distances', () => {
    expect(haversineM([26, 53], [26, 54])).toBeCloseTo(111_195, 0);
    expect(haversineM([0, 0], [180, 0])).toBeCloseTo(Math.PI * 6_371_008.8, 3);
    expect(haversineM([10, 45], [-170, -45])).toBeCloseTo(Math.PI * 6_371_008.8, 3);
  });

  it('agrees with the function of the server, which rounds to 0.1 m', () => {
    expect(distanceM(A, B)).toBe(Math.round(haversineM(A, B) * 10) / 10);
  });
});

describe('isSamePlace', () => {
  it('uses 15 m by default', () => {
    expect(isSamePlace(A, A)).toBe(true);
    expect(isSamePlace(A, northOfA(14.9))).toBe(true);
    expect(isSamePlace(A, northOfA(15.1))).toBe(false);
  });

  it('accepts another threshold', () => {
    expect(isSamePlace(A, northOfA(40), 50)).toBe(true);
    expect(isSamePlace(A, northOfA(1), 0)).toBe(false);
  });
});

describe('analyzeSnap', () => {
  it.each([
    [0, false, false],
    [25, false, false],
    [25.1, true, false],
    [50, true, false],
    [50.1, true, true],
  ])('%d m from the road: line %s, warning %s', (metres, showConnector, warn) => {
    expect(analyzeSnap(A, B, metres)).toEqual({ distanceM: metres, showConnector, warn });
  });

  it('warns about a point without a road and draws no line', () => {
    expect(analyzeSnap(A, null, null)).toEqual({ distanceM: null, showConnector: false, warn: true });
  });

  it('measures the distance itself when it is not given', () => {
    const { distanceM: metres, ...rest } = analyzeSnap(A, northOfA(30), null);
    expect(metres).toBeCloseTo(30, 1);
    expect(rest).toEqual({ showConnector: true, warn: false });
  });
});
