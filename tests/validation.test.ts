import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/_lib/errors.js';
import { parseGeocodeQuery, parseReverseBody, parseRouteRequest } from '../api/_lib/validation.js';

const A = [26.02582, 53.13238];
const B = [26.01468, 53.13428];
const WARSAW = [21.01, 52.23];

function errorOf(run: () => unknown): { code: string; pointIndexes?: number[] } {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return { code: error.code, ...error.details };
  }
  throw new Error('ApiError expected');
}

describe('parseRouteRequest', () => {
  it('accepts a valid request and fills in the default radius', () => {
    expect(parseRouteRequest({ mode: 'foot-walking', points: [A, B] })).toEqual({ mode: 'foot-walking', points: [A, B], radiusM: 350 });
  });

  it.each([null, 'text', 5, [[]], [[{ mode: 'foot-walking', points: [A, B] }]]])('rejects body %j', (body) => {
    expect(errorOf(() => parseRouteRequest(body)).code).toBe('INVALID_JSON');
  });

  it.each(['driving-hgv', 'auto', undefined, 'toString'])('rejects mode %j', (mode) => {
    expect(errorOf(() => parseRouteRequest({ mode, points: [A, B] })).code).toBe('INVALID_MODE');
  });

  it.each([[undefined], [[]], [[A]], [Array(9).fill(A)]])('rejects a wrong number of points: %j', (points) => {
    expect(errorOf(() => parseRouteRequest({ mode: 'foot-walking', points })).code).toBe('INVALID_POINTS');
  });

  it.each([[['26', 53]], [[26]], [[26, 53, 1]], [[NaN, 53]], [[26, Infinity]], [null], [{ lng: 26, lat: 53 }]])(
    'names the malformed point %j',
    (bad) => {
      expect(errorOf(() => parseRouteRequest({ mode: 'foot-walking', points: [A, bad, B] }))).toEqual({
        code: 'INVALID_POINTS',
        pointIndexes: [1],
      });
    },
  );

  it('names points outside Belarus, including swapped coordinates', () => {
    const swapped = [53.13, 26.02];
    expect(errorOf(() => parseRouteRequest({ mode: 'driving-car', points: [WARSAW, A, swapped] }))).toEqual({
      code: 'POINT_OUT_OF_BOUNDS',
      pointIndexes: [0, 2],
    });
  });

  it.each([0, 351, -1, NaN, '100', null])('rejects radius %j', (radiusM) => {
    expect(errorOf(() => parseRouteRequest({ mode: 'foot-walking', points: [A, B], radiusM })).code).toBe('INVALID_RADIUS');
  });
});

describe('parseGeocodeQuery', () => {
  const parse = (query: Record<string, string>) => parseGeocodeQuery(new URLSearchParams(query));

  it('trims the text and searches the city by default', () => {
    expect(parse({ q: '  Ленина \n 12 ' })).toEqual({ q: 'Ленина 12', scope: 'city' });
    expect(parse({ q: 'Минск', scope: 'country' }).scope).toBe('country');
  });

  it.each(['', 'ab', '  а  ', 'я'.repeat(121)])('rejects query %j', (q) => {
    expect(errorOf(() => parse({ q })).code).toBe('INVALID_QUERY');
  });

  it('rejects an unknown scope', () => {
    expect(errorOf(() => parse({ q: 'Ленина', scope: 'world' })).code).toBe('INVALID_SCOPE');
  });
});

describe('parseReverseBody', () => {
  it('accepts a point in Belarus', () => {
    expect(parseReverseBody({ lng: 26.0139, lat: 53.1327 })).toEqual([26.0139, 53.1327]);
  });

  it.each([null, 'text', 5, [[]], [[26.0139, 53.1327]]])('rejects body %j', (body) => {
    expect(errorOf(() => parseReverseBody(body)).code).toBe('INVALID_JSON');
  });

  it.each([
    {},
    { lng: 26 },
    { lng: '26.0139', lat: '53.1327' },
    { lng: null, lat: 53 },
    { lng: NaN, lat: 53 },
    { lng: 26, lat: Infinity },
    { lng: [26], lat: 53 },
  ])('rejects %j', (body) => {
    expect(errorOf(() => parseReverseBody(body)).code).toBe('INVALID_POINTS');
  });

  it.each([{ lng: 21.01, lat: 52.23 }, { lng: 53.1327, lat: 26.0139 }])('rejects a point outside Belarus: %j', (body) => {
    expect(errorOf(() => parseReverseBody(body)).code).toBe('POINT_OUT_OF_BOUNDS');
  });
});
