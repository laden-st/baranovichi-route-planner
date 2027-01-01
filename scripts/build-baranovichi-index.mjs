// Builds public/data/baranovichi-addresses.json from OpenStreetMap (Overpass API).
// Run: npm run build:index      Another Overpass server: set OVERPASS_URL.
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { brotliCompressSync, gzipSync } from 'node:zlib';
// Node 24 runs TypeScript files directly. The search in the browser uses the same function.
import { normalizeHouseNumber } from '../src/core/house-number.ts';

const OVERPASS_URL = process.env.OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter';
const CITY_RELATION = 3629362;
const CITY_NAME = 'Баранавічы';
const OUT_DIR = new URL('../public/data/', import.meta.url);
const OUT_FILE = new URL('baranovichi-addresses.json', OUT_DIR);
const REQUEST_TIMEOUT_MS = 90_000;
const RETRY_DELAYS_MS = [5_000, 20_000];
/** Two buildings with the same address farther apart than this are both kept. */
const SAME_ADDRESS_M = 150;
/** A smaller result means a broken response: keep the old file. */
const MIN_ADDRESSES = 5_000;
const MIN_STREETS = 300;

const QUERY = `[out:json][timeout:80];
rel(${CITY_RELATION})->.city;
.city out tags bb;
.city map_to_area->.area;
nwr(area.area)["addr:housenumber"];
out tags center qt;
way(area.area)[highway][name];
out tags qt;`;

// addr:street values that match no street line in OSM. Checked by hand on 2027-01-01.
const MANUAL_STREETS = new Map([
  ['вуліца Фраленкова', 'улица Фроленкова'], // the line is spelled "вуліца Фралянкова"
  ['вуліца Валошына', 'улица Александра Волошина'], // odd houses 7-17 stand on that street
  ['вуліца Эрнста Тэльмана', 'улица Тельмана'], // house 104А is next to 104Б
  ['3-ы завулак Дамейки', '3-й переулок Домейко'], // the 2nd and 4th lanes have lines
  ['плошча Леніна', 'площадь Ленина'], // literal translation, no line in OSM
  ['Юбілейны завулак', 'Юбилейный переулок'], // literal translation, no line in OSM
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clean = (s) => s.replace(/\s+/g, ' ').trim();
const round5 = (n) => Math.round(n * 1e5) / 1e5;
const byRussian = new Intl.Collator('ru', { numeric: true }).compare;

function metres([lng1, lat1], [lng2, lat2]) {
  const k = Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot((lng1 - lng2) * k, lat1 - lat2) * 111_320;
}

async function requestOverpass() {
  const response = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'User-Agent': 'baranovichi-route-planner/0.1 (address index build)' },
    body: new URLSearchParams({ data: QUERY }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Overpass answered HTTP ${response.status}`);
  const json = await response.json();
  // Overpass reports its own timeouts with HTTP 200 and a "remark".
  if (json.remark) throw new Error(`Overpass: ${json.remark}`);
  return json;
}

async function download() {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOverpass();
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw new Error(`Overpass is unavailable: ${error.message}`, { cause: error });
      console.error(`${error.message}. Retrying in ${delay / 1000} s`);
      await sleep(delay);
    }
  }
}

function buildStreets(lines) {
  const names = new Map(); // Belarusian name -> Russian names
  for (const { tags } of lines) {
    if (!tags['name:ru']) continue;
    const be = clean(tags.name);
    names.set(be, (names.get(be) ?? new Set()).add(clean(tags['name:ru'])));
  }
  for (const [be, ru] of names) {
    if (ru.size > 1) console.warn(`Several Russian names for "${be}": ${[...ru].join(', ')}`);
  }
  const withoutRussian = new Set(lines.map(({ tags }) => clean(tags.name)).filter((be) => !names.has(be)));
  const streets = new Map([...names].map(([be, ru]) => [be, [...ru][0]]));
  for (const [be, ru] of MANUAL_STREETS) {
    if (streets.has(be)) console.warn(`Manual name for "${be}" is no longer needed: OSM has the line`);
    else streets.set(be, ru);
  }
  return { streets, withoutRussian };
}

function pickAddresses(objects, streets) {
  const groups = new Map(); // street and number -> candidates
  const unmatched = [];
  let withoutStreet = 0;
  for (const object of objects) {
    const { tags } = object;
    if (!tags['addr:street']) {
      withoutStreet++;
      continue;
    }
    const be = clean(tags['addr:street']);
    const number = normalizeHouseNumber(tags['addr:housenumber']);
    if (!streets.has(be)) {
      unmatched.push(`${object.type}/${object.id}  ${be}, ${number}`);
      continue;
    }
    const at = [round5(object.lon ?? object.center.lon), round5(object.lat ?? object.center.lat)];
    const key = `${be}|${number}`;
    if (!groups.has(key)) groups.set(key, { be, number, candidates: [] });
    groups.get(key).candidates.push({ at, id: object.id, building: Boolean(tags.building) });
  }

  const addresses = [];
  let distantDuplicates = 0;
  for (const { be, number, candidates } of groups.values()) {
    const buildings = candidates.filter((c) => c.building);
    const kept = [];
    for (const { at } of (buildings.length ? buildings : candidates).sort((a, b) => a.id - b.id)) {
      if (kept.every((other) => metres(at, other) > SAME_ADDRESS_M)) kept.push(at);
    }
    distantDuplicates += kept.length - 1;
    for (const at of kept) addresses.push({ be, number, at });
  }
  return { addresses, unmatched, withoutStreet, distantDuplicates };
}

const osm = await download();
const city = osm.elements.find((e) => e.type === 'relation' && e.id === CITY_RELATION);
if (city?.tags?.name !== CITY_NAME) {
  throw new Error(`OSM relation ${CITY_RELATION} is not ${CITY_NAME}: ${city?.tags?.name}`);
}

const { streets, withoutRussian } = buildStreets(osm.elements.filter((e) => e.tags?.highway && e.tags.name));
const { addresses, unmatched, withoutStreet, distantDuplicates } = pickAddresses(
  // A street line with a house number comes twice; the copy from "out tags" has no coordinates.
  osm.elements.filter((e) => e.tags?.['addr:housenumber'] && (e.center || e.lon !== undefined)),
  streets,
);
if (addresses.length < MIN_ADDRESSES || streets.size < MIN_STREETS) {
  throw new Error(`Too little data: ${addresses.length} addresses, ${streets.size} streets. The old file is kept`);
}

const streetRows = [...streets].map(([be, ru]) => [ru, be]).sort((a, b) => byRussian(a[0], b[0]) || byRussian(a[1], b[1]));
const streetIndex = new Map(streetRows.map(([, be], i) => [be, i]));
const addressRows = addresses
  .map(({ be, number, at }) => [streetIndex.get(be), number, ...at])
  .sort((a, b) => a[0] - b[0] || byRussian(a[1], b[1]) || a[2] - b[2]);

const { minlon, minlat, maxlon, maxlat } = city.bounds;
const meta = {
  version: 1,
  source: `OpenStreetMap, relation ${CITY_RELATION}, via Overpass API`,
  attribution: '© OpenStreetMap contributors',
  license: 'ODbL',
  licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
  generatedAt: new Date().toISOString(),
  osmTimestamp: osm.osm3s.timestamp_osm_base,
  bbox: [minlon, minlat, maxlon, maxlat].map(round5),
};
const rows = (list) => `[\n${list.map((row) => JSON.stringify(row)).join(',\n')}\n]`;
const text = `${JSON.stringify(meta, null, 1).slice(0, -2)},\n "streets": ${rows(streetRows)},\n "addresses": ${rows(addressRows)}\n}\n`;
JSON.parse(text);

await mkdir(OUT_DIR, { recursive: true });
const temporary = new URL(`${OUT_FILE.href}.tmp`);
await writeFile(temporary, text);
await rename(temporary, OUT_FILE);

const list = (items) => items.map((item) => `\n  ${item}`).join('');
console.log(`OSM data as of ${meta.osmTimestamp}, bbox ${meta.bbox.join(', ')}
Streets: ${streetRows.length} (${new Set(addressRows.map((a) => a[0])).size} with addresses)
Street lines without name:ru: ${withoutRussian.size}${list([...withoutRussian])}
Addresses: ${addressRows.length}, including ${distantDuplicates} second buildings more than ${SAME_ADDRESS_M} m away
Skipped, no addr:street: ${withoutStreet}
Skipped, no Russian street name: ${unmatched.length}${list(unmatched)}
Size: raw ${Buffer.byteLength(text)}, gzip ${gzipSync(text, { level: 9 }).length}, brotli ${brotliCompressSync(text).length} bytes`);
