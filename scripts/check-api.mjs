// Live check of both route providers and of the four /api functions on real addresses in Baranavichy.
// Run: npm run check:api      Takes up to a minute; exits with code 1 when a check fails.
// The key is read from ORS_API_KEY, sent only to api.heigit.org and never printed.
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';

const KEY = process.env.ORS_API_KEY?.trim();
if (!KEY) {
  console.error('ORS_API_KEY is not set. Create .env from .env.example and run: npm run check:api');
  process.exit(1);
}

const VALHALLA = 'https://valhalla1.openstreetmap.de';
const ORS = 'https://api.heigit.org/openrouteservice/v2';
const MODES = { 'foot-walking': 'pedestrian', 'cycling-regular': 'bicycle', 'driving-car': 'auto' };
// Buildings from OSM: centre, Borovki, Yuzhny, Tekstilny, Severny, Vostochny, and a GPS start.
const POINTS = [
  [26.02582, 53.13238], [26.01468, 53.13428], [25.99597, 53.10962], [26.03316, 53.11855],
  [26.0487, 53.14681], [26.00101, 53.15252], [26.0773, 53.13186], [26.0139, 53.1327],
];
// Not buildings on a street, but places 50-150 m away from the nearest suitable road.
const OFF_ROAD = {
  auto: [25.9983, 53.1252], // the middle of the Old Park
  pedestrian: [26.0279, 53.1305], // a yard near Tsimirazeva street
};
const LAKE = [25.93, 52.69]; // Vyhanashchanskaye lake, about 3 km from the nearest road
const MINSK = [27.5615, 53.9023];
const WARSAW = [21.01, 52.23];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mask = (value) => String(value).split(KEY).join('<KEY>');
const checks = [];
const check = (name, ok, details = '') => checks.push({ ok, name, details: mask(details) });

const realFetch = globalThis.fetch;
let valhallaIsDown = false;
const valhallaPaths = [];
// The dev server runs the /api functions in this process, so this also covers their requests.
globalThis.fetch = async (input, init) => {
  const isValhalla = String(input).startsWith(VALHALLA);
  if (isValhalla && valhallaIsDown) return new Response('{}', { status: 429 });
  if (isValhalla) {
    valhallaPaths.push(new URL(input).pathname);
    await sleep(1_100); // public server: about one request per second
  }
  return realFetch(input, init);
};

async function send(url, { body, headers } = {}) {
  const started = performance.now();
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...headers },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(40_000),
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json, ms: Math.round(performance.now() - started) };
}

const valhalla = (path, body) =>
  send(VALHALLA + path, { body, headers: { 'User-Agent': 'baranovichi-route-planner/0.1', 'X-Client-Id': 'baranovichi-route-planner' } });
const locations = (points, limits = { search_cutoff: 350 }) => points.map(([lon, lat]) => ({ lon, lat, ...limits }));
const options = (costing) => ({ costing, costing_options: { [costing]: { shortest: true } }, units: 'kilometers' });
const metres = ([lng1, lat1], [lng2, lat2]) =>
  Math.hypot((lng1 - lng2) * Math.cos((lat1 * Math.PI) / 180), lat1 - lat2) * 111_195;

// ---------- providers ----------
const comparison = [];
for (const [mode, costing] of Object.entries(MODES)) {
  const all = locations(POINTS);
  const matrix = await valhalla('/sources_to_targets', { sources: all, targets: all, ...options(costing) });
  const route = await valhalla('/route', { locations: all, ...options(costing), directions_type: 'none' });
  const ors = await send(`${ORS}/directions/${mode}/geojson`, {
    headers: { Authorization: KEY },
    body: { coordinates: POINTS, preference: 'shortest', instructions: false },
  });
  const km = matrix.json?.sources_to_targets?.map((row) => row.map((cell) => cell.distance));
  const legs = route.json?.trip?.legs.map((leg) => leg.summary.length);
  if (!km || !legs) {
    check(`Valhalla ${mode}: matrix and route`, false, `HTTP ${matrix.status} / ${route.status}`);
    continue;
  }
  const worstLeg = Math.max(...legs.map((length, i) => Math.abs(length - km[i][i + 1]) * 1000));
  const asymmetry = Math.max(...km.flatMap((row, i) => row.map((d, j) => Math.abs(d - km[j][i]) * 1000)));
  const total = Math.round(legs.reduce((sum, d) => sum + d, 0) * 1000);
  const orsTotal = Math.round(ors.json?.features?.[0]?.properties.summary.distance ?? NaN);
  comparison.push({
    mode, matrixMs: matrix.ms - 1100, emptyCells: km.flat().filter((d) => d === null).length, units: matrix.json.units,
    asymmetryM: Math.round(asymmetry), legDiffM: Math.round(worstLeg), valhallaM: total, orsShortestM: orsTotal,
  });
  check(`Valhalla ${mode}: 8x8 matrix is complete`, km.length === 8 && km.flat().every((d) => d !== null));
  check(`Valhalla ${mode}: route legs match the matrix within 10 m`, worstLeg <= 10, `${worstLeg.toFixed(0)} m`);
  check(`Valhalla ${mode}: total is within 5 % of the shortest ORS route`, Math.abs(total / orsTotal - 1) < 0.05, `${total} / ${orsTotal} m`);
}
check('Valhalla: the car matrix is not symmetric', comparison.find((r) => r.mode === 'driving-car')?.asymmetryM > 1);

// `sources` must be places on roads, not a copy of the request. Next to a road the two are hard to tell apart.
const snapping = [];
for (const [costing, point] of Object.entries(OFF_ROAD)) {
  const both = locations([POINTS[0], point]);
  const matrix = await valhalla('/sources_to_targets', { sources: both, targets: both, ...options(costing), verbose: true });
  const located = await valhalla('/locate', { locations: locations([point]), costing, verbose: false });
  const source = matrix.json?.sources?.[1];
  const edge = located.json?.[0]?.edges?.[0];
  if (!source || !edge) {
    check(`Valhalla ${costing}: snapping of a point off the road`, false, `HTTP ${matrix.status} / ${located.status}`);
    continue;
  }
  const at = [source.lon, source.lat];
  const movedM = metres(point, at);
  const differenceM = metres(at, [edge.correlated_lon, edge.correlated_lat]);
  snapping.push({ costing, requested: point.join(' '), sources: at.join(' '), movedM: Math.round(movedM), fromLocateM: differenceM.toFixed(1) });
  check(`Valhalla ${costing}: matrix sources are snapped to the road, 50-150 m away`, movedM >= 50 && movedM <= 150, `${movedM.toFixed(0)} m`);
  check(`Valhalla ${costing}: /locate gives the same place`, differenceM < 1, `${differenceM.toFixed(1)} m`);
}

const withRadius = await valhalla('/locate', { locations: locations([LAKE], { radius: 350 }), costing: 'auto', verbose: false });
const withCutoff = await valhalla('/locate', { locations: locations([LAKE]), costing: 'auto', verbose: false });
check('Valhalla: radius 350 still accepts a point in a lake', withRadius.json?.[0]?.edges?.length > 0);
check('Valhalla: search_cutoff 350 rejects it', withCutoff.status === 200 && !withCutoff.json?.[0]?.edges?.length);

// ---------- our /api functions, through the same dev server as `npm run dev` ----------
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 5199 } });
await server.listen();
const app = `http://127.0.0.1:${server.httpServer.address().port}/api`;
const endpoints = [];
async function api(name, path, body, headers) {
  const result = await send(app + path, { body, headers });
  endpoints.push({ request: name, status: result.status, ms: result.ms, answer: describe(result.json) });
  return result;
}
function describe(json) {
  if (json?.error) return `${json.error.code} ${json.error.pointIndexes ? `points ${json.error.pointIndexes}` : ''}`.trim();
  if (json?.suggestions) return `${json.suggestions.length} results: ${json.suggestions[0]?.label ?? '-'}`;
  if (json && 'suggestion' in json) return json.suggestion?.label ?? 'nothing';
  const size = json?.distancesM ? `${json.distancesM.length}x${json.distancesM.length}` : `${json?.totalDistanceM} m, ${json?.geometry?.length} points`;
  return `${json?.provider}${json?.fallbackReason ? ` (${json.fallbackReason})` : ''} ${size}`;
}

try {
  for (const mode of Object.keys(MODES)) {
    const matrix = await api(`matrix ${mode}`, '/matrix', { mode, points: POINTS });
    const route = await api(`directions ${mode}`, '/directions', { mode, points: POINTS });
    const legs = route.json?.legs ?? [];
    check(
      `/api ${mode}: Valhalla answers and the leg lengths match the matrix`,
      matrix.json?.provider === 'valhalla' && route.json?.provider === 'valhalla' && legs.length === 7 &&
        legs.every((leg, i) => Math.abs(leg.distanceM - matrix.json.distancesM[i][i + 1]) <= 10),
    );
    check(`/api ${mode}: points are snapped within 350 m`, matrix.json?.snappedDistancesM?.every((d) => d !== null && d <= 350));
  }

  const [a, b] = POINTS;
  const lakeMatrix = await api('matrix, lake in the middle', '/matrix', { mode: 'driving-car', points: [a, LAKE, b] });
  const d = lakeMatrix.json?.distancesM;
  check('/api/matrix: a point in a lake gives null only in its row and column',
    d?.[1].every((x) => x === null) && d[0][1] === null && d[2][1] === null && d[0][2] > 0 && d[2][0] > 0);
  const callsBefore = valhallaPaths.length;
  const single = await api('matrix, only one point near a road', '/matrix', { mode: 'driving-car', points: [OFF_ROAD.auto, LAKE] });
  check('/api/matrix: the only reachable point gets 0 and its place on the road, without a second matrix request',
    JSON.stringify(single.json?.distancesM) === '[[0,null],[null,null]]' && single.json.snappedDistancesM[0] >= 50 &&
      single.json.snappedLocations[1] === null && valhallaPaths.slice(callsBefore).join() === '/sources_to_targets,/locate',
    `${single.json?.snappedDistancesM?.[0]} m`);
  const lakeRoute = await api('directions, lake in the middle', '/directions', { mode: 'driving-car', points: [a, LAKE, b] });
  check('/api/directions: a point in a lake is named', lakeRoute.status === 422 && String(lakeRoute.json?.error.pointIndexes) === '1');

  const minsk = await api('matrix, car to Minsk', '/matrix', { mode: 'driving-car', points: [a, MINSK] });
  check('/api/matrix: a pair that Valhalla leaves empty gets its distance from ORS',
    minsk.json?.provider === 'ors' && minsk.json.distancesM[0][1] > 100_000, `${minsk.json?.distancesM?.[0][1]} m`);

  valhallaIsDown = true;
  const orsMatrix = await api('matrix, Valhalla answers 429', '/matrix', { mode: 'foot-walking', points: POINTS });
  const orsRoute = await api('directions, Valhalla answers 429', '/directions', { mode: 'foot-walking', points: POINTS });
  const orsLake = await api('directions, lake, Valhalla answers 429', '/directions', { mode: 'foot-walking', points: [a, LAKE, b] });
  valhallaIsDown = false;
  check('/api/matrix: falls back to ORS',
    orsMatrix.json?.provider === 'ors' && orsMatrix.json.fallbackReason === 'rate_limited' && orsMatrix.json.matrixShortestGuaranteed === false);
  check('/api/directions: falls back to ORS', orsRoute.json?.provider === 'ors' && orsRoute.json.legs.length === 7);
  check('/api/directions: ORS names the point in a lake too', orsLake.status === 422 && String(orsLake.json?.error.pointIndexes) === '1');

  const house = await api('geocode "Ленина 12"', `/geocode?${new URLSearchParams({ q: 'Ленина 12' })}`);
  check('/api/geocode: finds the house', house.json?.suggestions?.[0]?.houseNumber === '12');
  const country = await api('geocode "Минск", country', `/geocode?${new URLSearchParams({ q: 'Минск', scope: 'country' })}`);
  check('/api/geocode: scope=country returns results', country.json?.suggestions?.length > 0);
  const yard = await api('reverse, yard', '/reverse', { lng: 26.049, lat: 53.1463 });
  check('/api/reverse: finds a house near a yard', Boolean(yard.json?.suggestion?.houseNumber));
  const oldReverse = await send(`${app}/reverse?lng=26.049&lat=53.1463`);
  check('/api/reverse: does not accept coordinates in the URL', oldReverse.status === 405);

  const { buildLocalAddressIndex, translatePhotonSuggestion } = await server.ssrLoadModule('/src/core/address.ts');
  const { beToRu } = buildLocalAddressIndex(JSON.parse(await readFile('public/data/baranovichi-addresses.json', 'utf8')));
  const translated = [house.json?.suggestions?.[0], yard.json?.suggestion].map((s) => s && translatePhotonSuggestion(s, beToRu).label);
  check('src/core: real Photon answers about the city are translated into Russian',
    translated.every((label) => label?.endsWith('Барановичи') && !/[іў]|вуліца/i.test(label)), translated.join('; '));

  const badMode = await api('unknown mode', '/matrix', { mode: 'plane', points: [a, b] });
  const abroad = await api('point in Warsaw', '/directions', { mode: 'foot-walking', points: [a, WARSAW] });
  const large = await api('body of 5 KB', '/reverse', { lng: 26, lat: 53, padding: 'x'.repeat(5_000) });
  const foreign = await api('another website', '/geocode?q=test', undefined, { Origin: 'https://example.com' });
  check('/api: rejects a bad mode, a point abroad, a large body and another website',
    badMode.json?.error.code === 'INVALID_MODE' && abroad.json?.error.code === 'POINT_OUT_OF_BOUNDS' &&
      large.status === 413 && foreign.status === 403);
} finally {
  await server.close();
}

function table(title, rows) {
  const columns = Object.keys(rows[0]);
  const widths = columns.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  const line = (values) => values.map((v, i) => String(v).padEnd(widths[i])).join('  ').trimEnd();
  console.log(mask(`\n${title}\n${line(columns)}\n${line(widths.map((w) => '-'.repeat(w)))}\n${rows.map((r) => line(columns.map((c) => r[c]))).join('\n')}`));
}
if (comparison.length) table('PROVIDERS, route through all 8 points', comparison);
if (snapping.length) table('SNAPPING, points off the road', snapping);
table('OUR API', endpoints);
console.log('\nCHECKS');
for (const { ok, name, details } of checks) console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${details ? ` (${details})` : ''}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed} of ${checks.length} passed`);
process.exit(failed ? 1 : 0);
