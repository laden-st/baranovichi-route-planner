import { describe, expect, it } from 'vitest';
import { decodePolyline6, distanceM } from '../api/_lib/geometry.js';

describe('decodePolyline6', () => {
  it('decodes a shape returned by Valhalla for Baranavichy, longitude first', () => {
    const [first, second] = decodePolyline6('c}|idB}tnsp@Fd^');
    expect(first).toEqual([26.025823, 53.132258]);
    expect(second).toEqual([26.025324, 53.132254]);
  });

  it('returns no points for an empty shape', () => {
    expect(decodePolyline6('')).toEqual([]);
  });

  it.each(['c}|idB', 'c}|idB}tnsp', 'c}|idB}tns p@'])('throws on a broken shape %j', (shape) => {
    expect(() => decodePolyline6(shape)).toThrow(RangeError);
  });
});

describe('distanceM', () => {
  it('is zero for the same point and symmetric', () => {
    expect(distanceM([26, 53], [26, 53])).toBe(0);
    expect(distanceM([26, 53], [26.1, 53.1])).toBe(distanceM([26.1, 53.1], [26, 53]));
  });

  it('matches the length of one degree of latitude', () => {
    expect(distanceM([26, 53], [26, 54])).toBeCloseTo(111_195, -1);
  });
});
