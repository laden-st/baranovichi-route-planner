import type { AddressSuggestion, LocalAddressIndex } from '../types/address.js';
import { BARANOVICHI_BBOX, isInside, type LngLat } from '../types/geo.js';
import { haversineM } from './geo.js';
import { normalizeHouseNumber } from './house-number.js';

export { normalizeHouseNumber };

export const CITY = 'Барановичи';
const CITY_BE = 'Баранавічы';
const MIN_QUERY_CHARS = 2;
const MAX_QUERY_CHARS = 120;

const STREET_TYPES = new Map(
  Object.entries({
    улица: ['ул'],
    переулок: ['пер'],
    проспект: ['пр', 'пр-т', 'просп'],
    площадь: ['пл'],
    бульвар: ['бул', 'б-р'],
    проезд: ['пр-д'],
    шоссе: ['ш'],
  }).flatMap(([type, short]) => [type, ...short].map((word) => [word, type] as const)),
);
const CITY_WORDS = new Set([CITY.toLowerCase(), CITY_BE.toLowerCase()]);
const NOISE_WORDS = new Set(['г', 'город', 'д', 'дом']);

export interface IndexedHouse {
  number: string;
  /** The number without spaces and in one case, for comparison: "16 к2" -> "16К2". */
  key: string;
  location: LngLat;
  /** Set when OSM has distant buildings with the same address: tells them apart, e.g. "северный дом". */
  twin: string | null;
}

export interface IndexedStreet {
  name: string;
  type: string | null;
  /** The name as `normalizeQuery` gives it, without the type. */
  words: readonly string[];
  /** Empty for a street that has no addresses in OSM. */
  houses: readonly IndexedHouse[];
}

export interface AddressSearchIndex {
  streets: readonly IndexedStreet[];
  /** Belarusian street name as in OSM -> Russian name. */
  beToRu: ReadonlyMap<string, string>;
}

// ---------- text ----------

function splitWords(text: string): string[] {
  return text
    .normalize()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(\d)\s*-?\s*(?:ый|ий|ой|й)(?![\p{L}\d])/gu, '$1-й') // 1ый, 1 й -> 1-й
    .replace(/(\d)-(\p{L})(?![\p{L}\d])/gu, (all, digit, letter) => (letter === 'й' ? all : digit + letter)) // 101-а -> 101а
    .replace(/(\d\p{L}?)\s*(?:корпус|корп|к|k)[\s.]*(?=\d)/gu, '$1к') // 16 корп. 2 -> 16к2
    .replace(/\s*\/\s*/g, '/')
    .replace(/(\p{L}{3})-(?=\p{L}{3}|\d)/gu, '$1 ') // Салтыкова-Щедрина, Ленина-12, but not пр-т
    .split(/[^\p{L}\d/-]+/u)
    .filter((word) => /[\p{L}\d]/u.test(word));
}

/** Separates the words that identify an address from the type of the street and the city. */
function parseText(text: string): { words: string[]; type: string | null } {
  const all = splitWords(text);
  let type: string | null = null;
  const words = all.filter((word, i) => {
    if (CITY_WORDS.has(word) || (word === 'г' && CITY_WORDS.has(all[i + 1] ?? ''))) return false;
    // "12 д" is house 12Д, not an abbreviation.
    if (word.length === 1 && /\d$/.test(all[i - 1] ?? '')) return true;
    const streetType = STREET_TYPES.get(word);
    type ??= streetType ?? null;
    return !streetType && !NOISE_WORDS.has(word);
  });
  return { words, type };
}

/** "г. Барановичи, ул. Ленина, д. 12" -> "ленина 12". */
export const normalizeQuery = (text: string): string => parseText(text).words.join(' ');

// ---------- index ----------

export function buildLocalAddressIndex(raw: LocalAddressIndex): AddressSearchIndex {
  // Several Belarusian spellings of a street share one Russian name, so the name is the key.
  const housesOf = new Map<string, { number: string; location: LngLat }[]>(raw.streets.map(([name]) => [name, []]));
  for (const [street, number, lng, lat] of raw.addresses) {
    housesOf.get(raw.streets[street]?.[0] ?? '')?.push({ number, location: [lng, lat] });
  }

  const byNumber = new Intl.Collator('ru', { numeric: true }).compare;
  const streets = [...housesOf].map(([name, houses]): IndexedStreet => {
    const locations = new Map<string, LngLat[]>();
    for (const { number, location } of houses) locations.set(number, [...(locations.get(number) ?? []), location]);
    return {
      name,
      ...parseText(name),
      houses: houses
        .map(({ number, location }) => ({ number, key: houseKey(number), location, twin: describeTwin(location, locations.get(number)!) }))
        .sort((a, b) => byNumber(a.number, b.number)),
    };
  });
  // "Ленина" without a type means the street rather than the square.
  const rank = ({ type }: IndexedStreet) => (type === 'улица' ? 0 : 1);
  return { streets: streets.sort((a, b) => rank(a) - rank(b)), beToRu: new Map(raw.streets.map(([ru, be]) => [be, ru])) };
}

const houseKey = (number: string) => normalizeHouseNumber(number).replaceAll(' ', '').toUpperCase();

function describeTwin(at: LngLat, all: readonly LngLat[]): string | null {
  const [other, ...more] = all.filter((location) => location !== at);
  if (!other) return null;
  if (more.length) return `${at[1]}, ${at[0]}`;
  const eastWestM = haversineM(at, [other[0], at[1]]);
  const northSouthM = haversineM(at, [at[0], other[1]]);
  if (eastWestM > northSouthM) return at[0] > other[0] ? 'восточный дом' : 'западный дом';
  return at[1] > other[1] ? 'северный дом' : 'южный дом';
}

function toSuggestion({ name }: IndexedStreet, { number, location, twin }: IndexedHouse): AddressSuggestion {
  return {
    id: `local:${name}|${number}${twin ? `|${location}` : ''}`,
    source: 'local',
    kind: 'house',
    label: `${name}, ${number}${twin ? ` (${twin})` : ''}, ${CITY}`,
    street: name,
    houseNumber: number,
    city: CITY,
    location,
  };
}

// ---------- search ----------

/** Penalties: the lower the sum, the higher the address is in the list. */
const COST = {
  incompleteWord: 1,
  missingWord: 2,
  otherStreetType: 10,
  slashInsteadOfCorpus: 1,
  /** 12 -> 12А, 12/1 */
  sameNumberWithSuffix: 3,
  /** 12 -> 120 */
  longerNumber: 4,
};

interface Reading {
  street: string[];
  house: string | null;
}

/** Any number can be the house or a part of the name: "12 Ленина", "50 лет БССР", "17 Сентября 2". */
function readingsOf(words: readonly string[]): Reading[] {
  const readings: Reading[] = [{ street: [...words], house: null }];
  words.forEach((word, i) => {
    if (!/^\d/.test(word)) return;
    readings.push({ street: words.toSpliced(i, 1), house: houseKey(word) });
    const letter = words[i + 1];
    if (letter && /^\p{L}$/u.test(letter)) readings.push({ street: words.toSpliced(i, 2), house: houseKey(word + letter) });
  });
  // A number that belongs to the name never stands last: in "Шевченко 1" it is the house, not "1-й переулок Шевченко".
  return readings.filter(({ street }) => street.length === 1 || (street.length > 1 && !/^\d+$/.test(street.at(-1)!)));
}

/** Levenshtein distance to the word or to its beginning: the user may still be typing. */
function typosIn(typed: string, word: string): number {
  let row = Array.from({ length: word.length + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const next = [i];
    for (let j = 1; j <= word.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (typed[i - 1] === word[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return Math.min(...row);
}

function wordCost(typed: string, word: string, allowTypos: boolean): number {
  if (typed === word) return 0;
  if (word.startsWith(typed)) return COST.incompleteWord;
  const maxTypos = typed.length >= 7 ? 2 : typed.length >= 4 ? 1 : 0;
  if (!allowTypos || !maxTypos) return Infinity;
  const typos = typosIn(typed, word);
  return typos <= maxTypos ? COST.incompleteWord + typos : Infinity;
}

/** Infinity when a typed word is not in the street name. Word order does not matter. */
function streetCost(typed: readonly string[], type: string | null, street: IndexedStreet, allowTypos: boolean): number {
  const free = [...street.words];
  let cost = type && type !== street.type ? COST.otherStreetType : 0;
  // Long words first: a short one could take a word that only the long one fits.
  for (const word of typed.toSorted((a, b) => b.length - a.length)) {
    const costs = free.map((candidate) => wordCost(word, candidate, allowTypos));
    const best = Math.min(...costs);
    if (best === Infinity) return Infinity;
    cost += best;
    free.splice(costs.indexOf(best), 1);
  }
  return cost + free.length * COST.missingWord;
}

const slashed = (key: string) => key.replace(/[К-](?=\d)/g, '/');

function houseCost(typed: string, { key }: IndexedHouse): number {
  if (key === typed) return 0;
  // OSM and people mix "16/2" and "16 к2". When both houses exist, the exact one is first.
  if (slashed(key) === slashed(typed)) return COST.slashInsteadOfCorpus;
  if (!key.startsWith(typed)) return Infinity;
  return /^\d/.test(key.slice(typed.length)) ? COST.longerNumber : COST.sameNumberWithSuffix;
}

/**
 * Searches the city without the network. Without a house number it offers the first houses of the matching streets.
 * An empty result means that the local index cannot help and Photon should be asked:
 * the street has no addresses in OSM, the house is missing, or this is not a street.
 */
export function searchLocalAddresses(index: AddressSearchIndex, query: string, limit = 8): AddressSuggestion[] {
  const { words, type } = parseText(query.slice(0, MAX_QUERY_CHARS));
  if (words.join(' ').length < MIN_QUERY_CHARS) return [];
  const readings = readingsOf(words);

  const find = (allowTypos: boolean) => {
    const found = new Map<IndexedHouse, { street: IndexedStreet; house: IndexedHouse; cost: number; position: number }>();
    let streetFound = false;
    for (const { street: typed, house: typedHouse } of readings) {
      for (const street of index.streets) {
        const base = streetCost(typed, type, street, allowTypos);
        if (base === Infinity) continue;
        streetFound = true;
        street.houses
          .map((house) => ({ street, house, cost: base + (typedHouse === null ? 0 : houseCost(typedHouse, house)) }))
          .filter(({ cost }) => cost !== Infinity)
          .forEach((match, position) => {
            if (match.cost < (found.get(match.house)?.cost ?? Infinity)) found.set(match.house, { ...match, position });
          });
      }
    }
    return { streetFound, matches: [...found.values()] };
  };

  // Typos are considered only when no street fits as typed: otherwise "Ленина 300" would offer other streets.
  const exact = find(false);
  const { matches } = exact.streetFound ? exact : find(true);
  return matches
    // `position` takes equally good streets in turn, so that one long street does not fill the whole list.
    .sort((a, b) => a.cost - b.cost || a.position - b.position)
    .slice(0, Math.max(0, limit))
    .map(({ street, house }) => toSuggestion(street, house));
}

export interface BelarusianQuery {
  query: string;
  /** Russian names of the streets that the user can mean. */
  streets: readonly string[];
  /** false: the street was found only by allowing typos, so the guess can be wrong. */
  exact: boolean;
}

/**
 * The same query with the Belarusian street name: Photon does not find most streets by their Russian names.
 * null when no street of the city fits.
 */
export function toBelarusianQuery(index: AddressSearchIndex, query: string): BelarusianQuery | null {
  const { words, type } = parseText(query.slice(0, MAX_QUERY_CHARS));
  const readings = readingsOf(words);
  for (const allowTypos of [false, true]) {
    let best = Infinity;
    let found: { name: string; house: string | null }[] = [];
    for (const { street: typed, house } of readings) {
      for (const street of index.streets) {
        const cost = streetCost(typed, type, street, allowTypos);
        if (cost === Infinity || cost > best) continue;
        if (cost < best) found = [];
        best = cost;
        found.push({ name: street.name, house });
      }
    }
    const [first] = found;
    if (!first) continue;
    const [belarusian] = [...index.beToRu].find(([, russian]) => russian === first.name)!;
    // "Колхозный переулок" fits the 1st, the 2nd and the 3rd one. Without the number Photon finds them all.
    const isNumberTyped = words.some((word) => /^\d+-/.test(word));
    const name = found.length > 1 && !isNumberTyped ? belarusian.replace(/^\d+-\p{L}+ /u, '') : belarusian;
    return { query: first.house ? `${name} ${first.house}` : name, streets: found.map((street) => street.name), exact: !allowTypos };
  }
  return null;
}

/** The nearest house, or null when there is none within `maxDistanceM` and POST /api/reverse should be asked. */
export function reverseLocalAddress(index: AddressSearchIndex, point: LngLat, maxDistanceM = 80): AddressSuggestion | null {
  let nearest: { street: IndexedStreet; house: IndexedHouse } | null = null;
  let nearestM = maxDistanceM;
  for (const street of index.streets) {
    for (const house of street.houses) {
      const distanceM = haversineM(point, house.location);
      if (distanceM > nearestM || (nearest && distanceM === nearestM)) continue;
      nearest = { street, house };
      nearestM = distanceM;
    }
  }
  return nearest && toSuggestion(nearest.street, nearest.house);
}

/**
 * Replaces Belarusian names with Russian ones in an answer about Baranavichy. Answers about other places stay as they are:
 * the dictionary describes only this city, and another city can have a different street under the same name.
 */
export function translatePhotonSuggestion(suggestion: AddressSuggestion, beToRu: ReadonlyMap<string, string>): AddressSuggestion {
  const { city, street, houseNumber, label, location } = suggestion;
  const isLocal = city === null ? isInside(location, BARANOVICHI_BBOX) : city === CITY_BE || city === CITY;
  if (!isLocal) return suggestion;

  const translate = (name: string) => (name === CITY_BE ? CITY : (beToRu.get(name) ?? name));
  return {
    ...suggestion,
    street: street && translate(street),
    city: city && translate(city),
    // Labels look like "name, street house, city".
    label: label
      .split(', ')
      .map((part) => (street && houseNumber && part === `${street} ${houseNumber}` ? `${translate(street)} ${houseNumber}` : translate(part)))
      .join(', '),
  };
}
