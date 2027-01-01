import { describe, expect, it } from 'vitest';
import { formatDeltaDistance, formatDistance, formatDuration, formatSpeed } from '../src/core/format.js';

describe('formatDistance', () => {
  it.each([
    [0, '0 м'],
    [0.4, '0 м'],
    [4, '4 м'],
    [650, '650 м'],
    [654.5, '655 м'],
    [999.4, '999 м'],
    [999.5, '1,0 км'], // never "1000 м"
    [1000, '1,0 км'],
    [1049, '1,0 км'],
    [1050, '1,1 км'],
    [1350, '1,4 км'],
    [1999, '2,0 км'],
    [28_013, '28,0 км'],
    [99_949, '99,9 км'],
    [99_950, '100 км'], // never "100,0 км"
    [146_214, '146 км'],
    [146_500, '147 км'],
    [NaN, '—'],
    [Infinity, '—'],
  ])('%d -> %s', (metres, text) => {
    expect(formatDistance(metres)).toBe(text);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0 мин'],
    [0.5, '< 1 мин'],
    [29.9, '< 1 мин'],
    [30, '1 мин'],
    [89, '1 мин'],
    [90, '2 мин'],
    [480, '8 мин'],
    [3569, '59 мин'],
    [3570, '1 ч'], // never "60 мин"
    [3600, '1 ч'],
    [3629, '1 ч'],
    [3630, '1 ч 1 мин'],
    [4320, '1 ч 12 мин'],
    [7170, '2 ч'], // never "1 ч 60 мин"
    [90_000, '25 ч'],
    [NaN, '—'],
  ])('%d s -> %s', (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });
});

describe('formatSpeed', () => {
  it.each([
    [null, '—'],
    [NaN, '—'],
    [0, '0 км/ч'],
    [14, '14 км/ч'],
    [13.6, '14 км/ч'],
  ])('%s -> %s', (kmh, text) => {
    expect(formatSpeed(kmh)).toBe(text);
  });
});

describe('formatDeltaDistance', () => {
  it.each([
    [1600, '\u22121,6 км'],
    [450, '\u2212450 м'],
    [1, '\u22121 м'],
    [0.99, '0 м'],
    [0, '0 м'],
    [-0.99, '0 м'],
    [-450, '+450 м'],
    [NaN, '—'],
  ])('saved %d m -> %s', (savedM, text) => {
    expect(formatDeltaDistance(savedM)).toBe(text);
  });
});
