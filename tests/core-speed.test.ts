import { describe, expect, it } from 'vitest';
import { filterSpeedKmh } from '../src/core/speed.js';

describe('filterSpeedKmh', () => {
  it.each([null, NaN, Infinity, -0.1, -1])('does not know the speed when the phone reports %s', (speed) => {
    expect(filterSpeedKmh({ speed, accuracy: 5 })).toBeNull();
  });

  it.each([null, NaN, Infinity, 25.1, 1000])('does not trust the speed when the accuracy is %s', (accuracy) => {
    expect(filterSpeedKmh({ speed: 5, accuracy })).toBeNull();
  });

  it.each([
    [5, 25, 18],
    [0, 5, 0],
    [0.49, 5, 0],
    [0.5, 5, 2],
    [1.4, 5, 5],
    [3.75, 5, 14], // 13.5 is rounded up
    [13.9, 5, 50],
  ])('%d m/s with accuracy %d m is %d km/h', (speed, accuracy, kmh) => {
    expect(filterSpeedKmh({ speed, accuracy })).toBe(kmh);
  });
});
