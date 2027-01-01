import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as directions } from '../api/directions.js';
import { GET as geocode } from '../api/geocode.js';
import { POST as matrix } from '../api/matrix.js';
import { POST as reverse } from '../api/reverse.js';

const KEY = 'test-key';
const A = [26.02582, 53.13238];
const B = [26.01468, 53.13428];
const LAKE = [25.93, 52.69];
const SHAPE = 'c}|idB}tnsp@Fd^'; // [26.025823, 53.132258] -> [26.025324, 53.132254]

type Reply = { status?: number; body?: unknown } | Error;
interface Call {
  url: URL;
  headers: Headers;
  body: any;
}
let calls: Call[];

/** Replaces the network: each rule is a part of the URL and the replies for its successive calls. */
function network(rules: Record<string, Reply | Reply[]>) {
  const queues = Object.entries(rules).map(([part, replies]) => [part, [replies].flat()] as const);
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    calls.push({ url, headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = queues.find(([part]) => input.includes(part))?.[1];
    const reply = queue && (queue.length > 1 ? queue.shift() : queue[0]);
    if (!reply) throw new Error(`Unexpected request to ${url.host}${url.pathname}`);
    if (reply instanceof Error) throw reply;
    return Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
  });
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://app.test/api/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const get = (query: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`https://app.test/api/x?${new URLSearchParams(query)}`, { headers });
const read = async (response: Response) => ({ status: response.status, body: (await response.json()) as any });

const cell = (km: number | null) => ({ distance: km, time: km });
const source = ([lon, lat]: number[]) => ({ lon, lat });
const valhallaMatrix = { body: { sources_to_targets: [[cell(0), cell(1.884)], [cell(1.61), cell(0)]], sources: [A, B].map(source) } };
const valhallaRoute = { body: { trip: { legs: [{ shape: SHAPE, summary: { length: 1.884, time: 274.904 } }] } } };
const orsMatrix = {
  body: {
    distances: [[0, 940.61], [950.4, 0]],
    sources: [
      { location: A, snapped_distance: 9.06 },
      { location: B, snapped_distance: 12.5 },
    ],
  },
};
const orsRoute = {
  body: {
    features: [
      {
        geometry: { coordinates: [A, [26.02, 53.133], B] },
        properties: { segments: [{ distance: 920.8, duration: 663.4 }], way_points: [0, 2] },
      },
    ],
  },
};
const walk = { mode: 'foot-walking', points: [A, B] };
const noSuitableEdges = { status: 400, body: { error_code: 171, error: 'No suitable edges near location' } };

beforeEach(() => {
  calls = [];
  vi.stubEnv('ORS_API_KEY', KEY);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST /api/matrix', () => {
  it('uses Valhalla with the shortest option and converts kilometres to metres', async () => {
    network({ valhalla1: valhallaMatrix });
    const { status, body } = await read(await matrix(post({ ...walk, mode: 'driving-car', radiusM: 200 })));
    expect(status).toBe(200);
    expect(body).toMatchObject({ provider: 'valhalla', matrixShortestGuaranteed: true, snappedDistancesM: [0, 0], snappedLocations: [A, B] });
    expect(body.distancesM).toEqual([[0, 1884], [1610, 0]]);
    expect(body).not.toHaveProperty('fallbackReason');
    expect(calls[0]!.body).toMatchObject({ costing: 'auto', costing_options: { auto: { shortest: true } }, units: 'kilometers' });
    expect(calls[0]!.body.sources[0]).toEqual({ lon: A[0], lat: A[1], search_cutoff: 200 });
  });

  it('asks ORS about pairs without a path, and keeps null when ORS finds none either', async () => {
    const noPath = { sources_to_targets: [[cell(0), cell(null)], [cell(null), cell(0)]], sources: [A, B].map(source) };
    network({
      valhalla1: { body: noPath },
      'api.heigit.org': [orsMatrix, { body: { ...orsMatrix.body, distances: [[0, null], [null, 0]] } }],
    });
    const found = await read(await matrix(post(walk)));
    expect(found.body).toMatchObject({ provider: 'ors', fallbackReason: 'no_route', distancesM: [[0, 941], [950, 0]] });
    const notFound = await read(await matrix(post(walk)));
    expect(notFound.body.distancesM).toEqual([[0, null], [null, 0]]);
  });

  it('marks only the point without a road, and keeps the other distances', async () => {
    const edge = { correlated_lon: A[0], correlated_lat: A[1] };
    network({
      '/locate': { body: [{ edges: [edge] }, { edges: [] }, { edges: [edge] }] },
      '/sources_to_targets': [{ status: 400, body: { error_code: 170 } }, valhallaMatrix],
    });
    const { status, body } = await read(await matrix(post({ mode: 'foot-walking', points: [A, LAKE, B] })));
    expect(status).toBe(200);
    expect(body.provider).toBe('valhalla');
    expect(body.distancesM).toEqual([[0, null, 1884], [null, null, null], [1610, null, 0]]);
    expect(body.snappedLocations).toEqual([A, null, B]);
    expect(body.snappedDistancesM).toEqual([0, null, 0]);
  });

  it('does not ask for a second matrix when one point or none is left', async () => {
    const edge = { correlated_lon: 26.0259, correlated_lat: 53.1324 };
    const nowhere = { edges: [] };
    network({
      '/locate': [{ body: [nowhere, { edges: [edge] }, nowhere] }, { body: [nowhere, nowhere, nowhere] }],
      '/sources_to_targets': { status: 400, body: { error_code: 171 } },
    });
    const request = { mode: 'driving-car', points: [LAKE, A, LAKE] };
    const one = await read(await matrix(post(request)));
    expect(one).toMatchObject({ status: 200, body: { provider: 'valhalla', matrixShortestGuaranteed: true } });
    expect(one.body.distancesM).toEqual([[null, null, null], [null, 0, null], [null, null, null]]);
    expect(one.body.snappedLocations).toEqual([null, [26.0259, 53.1324], null]);
    expect(one.body.snappedDistancesM).toEqual([null, 5.8, null]);

    const none = await read(await matrix(post(request)));
    expect(none.body.distancesM.flat()).toEqual(Array(9).fill(null));
    expect(none.body.snappedLocations).toEqual([null, null, null]);
    expect(calls.map(({ url }) => url.pathname)).toEqual(['/sources_to_targets', '/locate', '/sources_to_targets', '/locate']);
  });

  it.each<[string, Reply, string]>([
    ['HTTP 429', { status: 429 }, 'rate_limited'],
    ['HTTP 503', { status: 503 }, 'upstream_error'],
    ['a network error', new TypeError('fetch failed'), 'network'],
    ['the distance limit of the public server', { status: 400, body: { error_code: 154 } }, 'limit_exceeded'],
    ['an unexpected answer', { body: { sources_to_targets: [] } }, 'upstream_error'],
  ])('falls back to ORS after %s', async (_, reply, fallbackReason) => {
    network({ valhalla1: reply, 'api.heigit.org': orsMatrix });
    const { status, body } = await read(await matrix(post(walk)));
    expect(status).toBe(200);
    expect(body).toMatchObject({ provider: 'ors', fallbackReason, matrixShortestGuaranteed: false, snappedDistancesM: [9.1, 12.5] });
    expect(body.distancesM).toEqual([[0, 941], [950, 0]]);
    const ors = calls.at(-1)!;
    expect(ors.url.pathname).toBe('/openrouteservice/v2/matrix/foot-walking');
    expect(ors.headers.get('authorization')).toBe(KEY);
    expect(ors.body).toEqual({ locations: [A, B], metrics: ['distance'], units: 'm' });
  });

  it('falls back to ORS when Valhalla does not answer in time', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => AbortSignal.abort(new DOMException('', 'TimeoutError')));
    network({ valhalla1: new DOMException('', 'TimeoutError'), 'api.heigit.org': orsMatrix });
    expect((await read(await matrix(post(walk)))).body).toMatchObject({ provider: 'ors', fallbackReason: 'timeout' });
  });

  it('applies the requested radius to ORS answers too', async () => {
    network({ valhalla1: { status: 500 }, 'api.heigit.org': orsMatrix });
    const { body } = await read(await matrix(post({ ...walk, radiusM: 10 })));
    expect(body.distancesM).toEqual([[0, null], [null, null]]);
    expect(body.snappedLocations).toEqual([A, null]);
  });

  it('reports an error without internal details when both providers fail', async () => {
    network({ valhalla1: { status: 500 }, 'api.heigit.org': { status: 403, body: { error: `disallowed ${KEY}` } } });
    const response = await matrix(post(walk));
    const text = await response.text();
    expect(response.status).toBe(502);
    expect(JSON.parse(text).error.code).toBe('UPSTREAM_ERROR');
    expect(text).not.toContain(KEY);
  });
});

describe('POST /api/directions', () => {
  it('returns the normalised Valhalla route', async () => {
    network({ valhalla1: valhallaRoute });
    const { body } = await read(await directions(post(walk)));
    expect(body).toMatchObject({ provider: 'valhalla', totalDistanceM: 1884, totalDurationS: 275, legs: [{ distanceM: 1884, durationS: 275 }] });
    expect(body.geometry).toEqual([[26.025823, 53.132258], [26.025324, 53.132254]]);
    expect(body.waypoints[0]).toEqual({ requested: A, snapped: [26.025823, 53.132258], snappedDistanceM: 13.6 });
  });

  it('joins legs without repeating the shared point', async () => {
    const leg = { shape: SHAPE, summary: { length: 1, time: 60 } };
    network({ valhalla1: { body: { trip: { legs: [leg, leg] } } } });
    const { body } = await read(await directions(post({ ...walk, points: [A, B, A] })));
    expect(body.geometry).toHaveLength(3);
    expect(body.waypoints).toHaveLength(3);
    expect(body.totalDistanceM).toBe(2000);
  });

  it('falls back to the shortest ORS route', async () => {
    network({ valhalla1: { status: 429 }, 'api.heigit.org': orsRoute });
    const { body } = await read(await directions(post({ ...walk, radiusM: 100 })));
    expect(body).toMatchObject({ provider: 'ors', fallbackReason: 'rate_limited', totalDistanceM: 921, totalDurationS: 663 });
    expect(body.waypoints[1]).toEqual({ requested: B, snapped: B, snappedDistanceM: 0 });
    const ors = calls.at(-1)!;
    expect(ors.url.pathname).toBe('/openrouteservice/v2/directions/foot-walking/geojson');
    expect(ors.headers.get('accept')).toContain('application/geo+json');
    expect(ors.body).toMatchObject({ preference: 'shortest', radiuses: [100, 100] });
  });

  it('names the point without a road, whichever provider found it', async () => {
    const edge = { correlated_lon: A[0], correlated_lat: A[1] };
    const request = { mode: 'driving-car', points: [A, LAKE] };
    network({ '/route': noSuitableEdges, '/locate': { body: [{ edges: [edge] }, { edges: null }] } });
    const fromValhalla = await read(await directions(post(request)));
    expect(fromValhalla.status).toBe(422);
    expect(fromValhalla.body.error).toMatchObject({ code: 'POINT_UNREACHABLE', pointIndexes: [1] });
    expect(fromValhalla.body.error.waypoints[1]).toEqual({ requested: LAKE, snapped: null, snappedDistanceM: null, unreachable: true });

    const message = 'Could not find routable point within a radius of 350.0 meters of specified coordinate 1: 25.9300000 52.6900000.';
    network({ valhalla1: { status: 502 }, 'api.heigit.org': { status: 404, body: { error: { code: 2010, message } } } });
    const fromOrs = await read(await directions(post(request)));
    expect(fromOrs.status).toBe(422);
    expect(fromOrs.body.error).toMatchObject({ code: 'POINT_UNREACHABLE', pointIndexes: [1] });
    expect(JSON.stringify(fromOrs.body)).not.toContain('25.93');
  });

  it('answers NO_ROUTE when neither provider finds a path', async () => {
    network({
      valhalla1: { status: 400, body: { error_code: 442 } },
      'api.heigit.org': { status: 404, body: { error: { code: 2009, message: '' } } },
    });
    expect(await read(await directions(post(walk)))).toMatchObject({ status: 422, body: { error: { code: 'NO_ROUTE' } } });
  });
});

describe('GET /api/geocode and POST /api/reverse', () => {
  const feature = {
    geometry: { coordinates: A },
    properties: { osm_type: 'W', osm_id: 1, type: 'house', street: 'вуліца Леніна', housenumber: '12', city: 'Баранавічы' },
  };

  it('limits a city search to the city and normalises the answer', async () => {
    network({ 'api.heigit.org': { body: { features: [feature] } } });
    const { body } = await read(await geocode(get({ q: 'Ленина 12' })));
    expect(body.suggestions).toEqual([
      { id: 'photon:W1', source: 'photon', kind: 'house', label: 'вуліца Леніна 12, Баранавічы', street: 'вуліца Леніна', houseNumber: '12', city: 'Баранавічы', location: A },
    ]);
    const { url } = calls[0]!;
    expect(url.pathname).toBe('/photon/v1/api');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: 'Ленина 12', countrycode: 'BY', bbox: '25.9025,53.0797,26.1058,53.1738' });
  });

  it('does not limit a country search to the city', async () => {
    network({ 'api.heigit.org': { body: { features: [] } } });
    await geocode(get({ q: 'Минск', scope: 'country' }));
    expect(calls[0]!.url.searchParams.has('bbox')).toBe(false);
  });

  it('asks only for houses in a reverse search', async () => {
    network({ 'api.heigit.org': [{ body: { features: [feature] } }, { body: { features: [] } }] });
    const point = { lng: 26.0139, lat: 53.1327 };
    expect((await read(await reverse(post(point)))).body.suggestion.houseNumber).toBe('12');
    expect((await read(await reverse(post(point)))).body).toEqual({ suggestion: null });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toMatchObject({ lon: '26.0139', lat: '53.1327', layer: 'house' });
  });

  it('takes the reverse search point only from a valid JSON body', async () => {
    network({});
    const code = async (body: unknown, headers?: Record<string, string>) => (await read(await reverse(post(body, headers)))).body.error.code;
    expect(await code([26.0139, 53.1327])).toBe('INVALID_JSON');
    expect(await code({ lng: '26.0139', lat: '53.1327' })).toBe('INVALID_POINTS');
    expect(await code({ lng: 21.01, lat: 52.23 })).toBe('POINT_OUT_OF_BOUNDS');
    expect(await code({ lng: 26, lat: 53 }, { 'Content-Type': 'text/plain' })).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(await import('../api/reverse.js')).not.toHaveProperty('GET');
    expect(calls).toHaveLength(0);
  });

  it('reports a missing key without calling anyone', async () => {
    vi.stubEnv('ORS_API_KEY', '');
    network({});
    expect(await read(await geocode(get({ q: 'Ленина' })))).toMatchObject({ status: 500, body: { error: { code: 'SERVER_MISCONFIGURED' } } });
    expect(calls).toHaveLength(0);
  });
});

describe('protection', () => {
  it('sends no personal headers of the visitor to external services', async () => {
    network({ valhalla1: { status: 500 }, 'api.heigit.org': orsMatrix });
    const personal = { Cookie: 'a=1', Authorization: 'Bearer visitor', 'X-Forwarded-For': '1.2.3.4', 'User-Agent': 'Phone', Referer: 'https://app.test/' };
    await matrix(post(walk, personal));
    expect(calls).toHaveLength(2);
    for (const { headers } of calls) {
      expect(headers.get('user-agent')).toBe('baranovichi-route-planner/0.1');
      for (const name of ['cookie', 'x-forwarded-for', 'referer']) expect(headers.has(name)).toBe(false);
    }
    expect(calls[0]!.headers.has('authorization')).toBe(false);
    expect(calls[1]!.headers.get('authorization')).toBe(KEY);
  });

  it.each<Record<string, string>>([
    { Origin: 'https://evil.test' },
    { Origin: 'null' },
    { Origin: 'http://app.test:81' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'same-site' },
  ])('rejects a request from another site: %j', async (headers) => {
    network({});
    expect(await read(await geocode(get({ q: 'Ленина' }, headers)))).toMatchObject({
      status: 403,
      body: { error: { code: 'FORBIDDEN_ORIGIN' } },
    });
    expect(calls).toHaveLength(0);
  });

  it.each<Record<string, string>>([{ Origin: 'https://app.test' }, { 'Sec-Fetch-Site': 'same-origin' }, {}])('accepts own pages: %j', async (headers) => {
    network({ valhalla1: valhallaMatrix });
    expect((await matrix(post(walk, headers))).status).toBe(200);
  });

  it('compares Origin with the Host header, as on localhost and preview deployments', async () => {
    network({ valhalla1: valhallaMatrix });
    expect((await matrix(post(walk, { Host: 'localhost:5173', Origin: 'http://localhost:5173' }))).status).toBe(200);
  });

  it('rejects bad input before any external call', async () => {
    network({});
    const code = async (request: Request) => (await read(await matrix(request))).body.error.code;
    expect(await code(post('{'))).toBe('INVALID_JSON');
    expect(await code(post([walk]))).toBe('INVALID_JSON');
    expect(await code(post('x'.repeat(5000)))).toBe('PAYLOAD_TOO_LARGE');
    expect(await code(post(walk, { 'Content-Type': 'text/plain' }))).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(await code(post({ ...walk, mode: 'plane' }))).toBe('INVALID_MODE');
    expect(await code(post({ ...walk, points: [A, [21.01, 52.23]] }))).toBe('POINT_OUT_OF_BOUNDS');
    expect(calls).toHaveLength(0);
  });

  it('refuses a large body by its Content-Length, without reading it', async () => {
    network({});
    const request = post(walk, { 'Content-Length': '4097' });
    expect(await read(await matrix(request))).toMatchObject({ status: 413, body: { error: { code: 'PAYLOAD_TOO_LARGE' } } });
    expect(request.bodyUsed).toBe(false);
  });

  it('measures the body in bytes, whatever Content-Length says', async () => {
    network({ valhalla1: valhallaMatrix });
    const padded = (padding: string) => JSON.stringify({ ...walk, padding });
    const free = 4096 - padded('').length;
    // A Cyrillic letter takes two bytes.
    expect((await matrix(post(padded('я'.repeat(Math.floor(free / 2)))))).status).toBe(200);
    const tooLarge = padded('я'.repeat(Math.floor(free / 2) + 1));
    expect(tooLarge.length).toBeLessThan(4096);
    for (const length of ['10', 'text', '']) expect((await matrix(post(tooLarge, { 'Content-Length': length }))).status).toBe(413);
    expect((await matrix(post(tooLarge))).status).toBe(413);
    expect(calls).toHaveLength(1);
  });

  it('forbids caching of routes and coordinates', async () => {
    network({ valhalla1: valhallaMatrix, 'api.heigit.org': { body: { features: [] } } });
    expect((await matrix(post(walk))).headers.get('cache-control')).toBe('no-store');
    expect((await reverse(post({ lng: 26, lat: 53 }))).headers.get('cache-control')).toBe('no-store');
    expect((await geocode(get({ q: 'Ленина' }))).headers.get('cache-control')).toBe('private, max-age=3600');
  });
});
