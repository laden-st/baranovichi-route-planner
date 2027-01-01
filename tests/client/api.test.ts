import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, fetchDirections, fetchGeocode, fetchMatrix, fetchReverse, isAbortError } from '../../src/services/api.js';
import type { RouteRequest } from '../../src/types/api.js';

const REQUEST: RouteRequest = { mode: 'foot-walking', points: [[26.01, 53.13], [26.02, 53.14]], radiusM: 200 };
const fetchMock = vi.fn<typeof fetch>();
const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method));

beforeEach(() => void vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const answer = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => expect.unreachable('the request must fail'),
    (error: unknown) => error,
  );

describe('requests', () => {
  it.each([
    ['matrix', fetchMatrix],
    ['directions', fetchDirections],
  ] as const)('POST /api/%s', async (path, send) => {
    answer({ provider: 'valhalla' });
    const { signal } = new AbortController();
    await expect(send(REQUEST, signal)).resolves.toEqual({ provider: 'valhalla' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/${path}`);
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' }, signal });
    expect(JSON.parse(String(init?.body))).toEqual(REQUEST);
  });

  it('GET /api/geocode escapes the query', async () => {
    answer({ suggestions: [] });
    await fetchGeocode('Ленина 12 & к=1', 'country');
    const url = new URL(String(fetchMock.mock.calls[0]![0]), 'http://localhost');
    expect(url.pathname).toBe('/api/geocode');
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'Ленина 12 & к=1', scope: 'country' });
    expect(fetchMock.mock.calls[0]![1]?.method ?? 'GET').toBe('GET');
  });

  it('POST /api/reverse keeps the coordinates out of the URL', async () => {
    answer({ suggestion: null });
    await expect(fetchReverse([26.0139, 53.1327])).resolves.toEqual({ suggestion: null });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/reverse');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ lng: 26.0139, lat: 53.1327 });
  });
});

describe('errors', () => {
  it('passes on the error of the API with its details', async () => {
    const waypoints = [{ requested: [26, 53], snapped: null, snappedDistanceM: null, unreachable: true }];
    answer({ error: { code: 'POINT_UNREACHABLE', message: 'Рядом с точкой нет подходящей дороги.', pointIndexes: [0], waypoints } }, 422);
    const error = await failure(fetchDirections(REQUEST));
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      name: 'ApiClientError', code: 'POINT_UNREACHABLE', status: 422, message: 'Рядом с точкой нет подходящей дороги.', pointIndexes: [0], waypoints,
    });
  });

  it('leaves out the details that the API did not send', async () => {
    answer({ error: { code: 'RATE_LIMITED', message: 'Подождите.' } }, 429);
    const error = await failure(fetchMatrix(REQUEST));
    expect(error).toMatchObject({ code: 'RATE_LIMITED', pointIndexes: undefined, waypoints: undefined });
  });

  it.each([
    ['HTML', new Response('<html>502</html>', { status: 502 }), 502],
    ['an empty body', new Response('', { status: 500 }), 500],
    ['an error of the hosting platform', Response.json({ error: { code: '504', message: 'An error occurred' } }, { status: 504 }), 504],
    ['a name from Object.prototype as the code', Response.json({ error: { code: 'toString', message: 'x' } }, { status: 500 }), 500],
    ['JSON that is not an object', Response.json(null, { status: 500 }), 500],
    ['a page instead of JSON with status 200', new Response('<!doctype html>'), 200],
  ])('turns %s into UPSTREAM_ERROR with a Russian message', async (_, response, status) => {
    fetchMock.mockResolvedValueOnce(response);
    const error = await failure(fetchMatrix(REQUEST));
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ code: 'UPSTREAM_ERROR', status, message: 'Сервис временно недоступен. Попробуйте позже.' });
  });

  it('reports a lost connection with status 0', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const error = await failure(fetchMatrix(REQUEST));
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ code: 'UPSTREAM_ERROR', status: 0, message: expect.stringMatching(/^Нет связи/) });
  });
});

describe('cancellation', () => {
  it('rejects with AbortError, not with ApiClientError', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce((_, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))));
    const result = failure(fetchGeocode('Ленина', 'city', controller.signal));
    controller.abort();
    const error = await result;
    expect(error).not.toBeInstanceOf(ApiClientError);
    expect(isAbortError(error)).toBe(true);
  });

  it('recognises AbortError without a signal', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('stopped', 'AbortError'));
    expect(isAbortError(await failure(fetchMatrix(REQUEST)))).toBe(true);
  });

  it('wins over a network error and over an answer that has already come', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      controller.abort();
      if (fetchMock.mock.calls.length === 1) throw new TypeError('Failed to fetch');
      return Response.json({ suggestions: [] });
    });
    expect(isAbortError(await failure(fetchGeocode('Ленина', 'city', controller.signal)))).toBe(true);
    expect(isAbortError(await failure(fetchGeocode('Ленина', 'city', controller.signal)))).toBe(true);
  });
});
