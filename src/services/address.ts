import {
  buildLocalAddressIndex,
  CITY,
  normalizeHouseNumber,
  reverseLocalAddress,
  searchLocalAddresses,
  toBelarusianQuery,
  translatePhotonSuggestion,
  type AddressSearchIndex,
  type BelarusianQuery,
} from '../core/address.js';
import { formatDistance } from '../core/format.js';
import { haversineM, isSamePlace } from '../core/geo.js';
import type { AddressSuggestion, LocalAddressIndex } from '../types/address.js';
import type { GeocodeScope } from '../types/api.js';
import { BARANOVICHI_BBOX, isInside, type LngLat } from '../types/geo.js';
import { fetchGeocode, fetchReverse } from './api.js';

const INDEX_URL = '/data/baranovichi-addresses.json';
/** Without a limit a hanging download would block the search, although Photon could answer. */
const INDEX_TIMEOUT_MS = 10_000;

/** Shorter text finds nothing. */
export const MIN_QUERY = 2;
/** Limits of GET /api/geocode, see api/_lib/validation.ts. */
const MIN_REMOTE_QUERY = 3;
const MAX_REMOTE_QUERY = 120;

const LOCAL_REVERSE_M = 80;
/** The local index and Photon place the same house a little differently. */
const SAME_HOUSE_M = 30;

export interface SearchOptions {
  scope: GeocodeScope;
  signal?: AbortSignal;
  limit?: number;
}

export interface AddressService {
  /** Downloads the index once. After a failure the next call tries again. */
  loadLocalAddressIndex(): Promise<AddressSearchIndex>;
  /** Rejects with ApiClientError when Photon is needed but unavailable, and with the abort reason when cancelled. */
  searchAddresses(query: string, options: SearchOptions): Promise<AddressSuggestion[]>;
  /**
   * The address of the point. When it is more than 15 m away, `location` stays where the user has tapped,
   * and the label says what is near. Without any address around, the label is the coordinates.
   * Rejects like `searchAddresses`.
   */
  reverseAddress(point: LngLat, options?: { signal?: AbortSignal }): Promise<AddressSuggestion>;
}

export interface AddressServiceDeps {
  loader?: () => Promise<LocalAddressIndex>;
  geocode?: typeof fetchGeocode;
  reverse?: typeof fetchReverse;
}

export function createAddressService({
  loader = downloadIndex,
  geocode = fetchGeocode,
  reverse = fetchReverse,
}: AddressServiceDeps = {}): AddressService {
  let loading: Promise<AddressSearchIndex> | null = null;

  function loadLocalAddressIndex(): Promise<AddressSearchIndex> {
    loading ??= loader()
      .then(buildLocalAddressIndex)
      .catch((error: unknown) => {
        loading = null;
        throw error;
      });
    return loading;
  }

  /** Without the index the search still works through Photon, only the names stay Belarusian. */
  const indexOrNull = () => loadLocalAddressIndex().catch(() => null);

  async function searchAddresses(query: string, { scope, signal, limit = 8 }: SearchOptions): Promise<AddressSuggestion[]> {
    signal?.throwIfAborted();
    const text = query.replace(/[\s\p{Cc}]+/gu, ' ').trim();
    if (text.length < MIN_QUERY) return [];

    const index = await indexOrNull();
    signal?.throwIfAborted();
    const local = index ? searchLocalAddresses(index, text, limit) : [];
    const belarusian = index && toBelarusianQuery(index, text);
    // The index knows "улица Нахимова", but has no addresses there and offers "переулок Нахимова" instead.
    const isOtherStreet = belarusian !== null && !local.some(({ street }) => street && belarusian.streets.includes(street));
    if (text.length < MIN_REMOTE_QUERY || (scope === 'city' && local.length && !isOtherStreet)) return local;

    let remote: AddressSuggestion[];
    try {
      remote = await askPhoton(text, belarusian, scope, index, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // City addresses are still useful when the country-wide search is down. With nothing to show, the user needs the reason.
      if (local.length) return local;
      throw error;
    }
    return scope === 'city' && isOtherStreet ? merge(remote, local, limit) : merge(local, remote, limit);
  }

  /** Asks a second time, in the other language, only when the first answer is empty. */
  async function askPhoton(
    text: string,
    belarusian: BelarusianQuery | null,
    scope: GeocodeScope,
    index: AddressSearchIndex | null,
    signal?: AbortSignal,
  ): Promise<AddressSuggestion[]> {
    const ask = async (query: string) => {
      const { suggestions } = await geocode(query.slice(0, MAX_REMOTE_QUERY).trim(), scope, signal);
      return suggestions.map((suggestion) => translate(suggestion, index));
    };
    if (!belarusian) return ask(text);

    const askBelarusian = async () => {
      const found = await ask(belarusian.query);
      // For "завулак Каперніка 5" Photon adds every street whose name has a 5.
      return scope === 'city' ? found.filter(({ street }) => street && belarusian.streets.includes(street)) : found;
    };
    // In the whole country the text is rather a town: "Минск" also fits Minskaya street.
    const streetFirst = scope === 'city' && belarusian.exact;
    const first = streetFirst ? await askBelarusian() : await ask(text);
    if (first.length) return first;
    return streetFirst ? ask(text) : askBelarusian();
  }

  async function reverseAddress(point: LngLat, { signal }: { signal?: AbortSignal } = {}): Promise<AddressSuggestion> {
    signal?.throwIfAborted();
    const index = await indexOrNull();
    signal?.throwIfAborted();
    const house = index && isInside(point, BARANOVICHI_BBOX) ? reverseLocalAddress(index, point, LOCAL_REVERSE_M) : null;
    if (house) return atPoint(point, house);
    const { suggestion } = await reverse(point, signal);
    return suggestion ? atPoint(point, translate(suggestion, index)) : coordinatesSuggestion(point);
  }

  return { loadLocalAddressIndex, searchAddresses, reverseAddress };
}

/** "улица Ленина, 12": the city is named only when it is another one. */
export const shortAddress = ({ street, houseNumber, city }: AddressSuggestion): string =>
  [street, houseNumber, city !== CITY && city].filter(Boolean).join(', ');

/** Someone who taps the middle of a park wants to go there, not to the nearest house. */
function atPoint(point: LngLat, nearest: AddressSuggestion): AddressSuggestion {
  if (isSamePlace(point, nearest.location)) return nearest;
  const address = nearest.houseNumber ? shortAddress(nearest) : nearest.label;
  return {
    ...nearest,
    id: `near:${point}`,
    kind: 'place',
    label: `Рядом с: ${address} (~${formatDistance(haversineM(point, nearest.location))})`,
    location: point,
  };
}

/** A place without an address. Also useful when `reverseAddress` fails: the point can still be added to the route. */
export function coordinatesSuggestion(location: LngLat): AddressSuggestion {
  const [lng, lat] = location.map((degrees) => degrees.toFixed(5));
  return {
    id: `coord:${lng},${lat}`,
    source: 'coordinates',
    kind: 'place',
    // People expect latitude first.
    label: `Точка на карте (${lat}, ${lng})`,
    street: null,
    houseNumber: null,
    city: null,
    location,
  };
}

async function downloadIndex(): Promise<LocalAddressIndex> {
  const response = await fetch(INDEX_URL, { signal: AbortSignal.timeout(INDEX_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Address index: HTTP ${response.status}`);
  return response.json();
}

const translate = (suggestion: AddressSuggestion, index: AddressSearchIndex | null) =>
  translatePhotonSuggestion(suggestion, index?.beToRu ?? new Map());

/** Without repetitions. The preferred answers come first, but leave half of the list for the others if those need it. */
function merge(preferred: readonly AddressSuggestion[], others: readonly AddressSuggestion[], limit: number): AddressSuggestion[] {
  const first = unique(preferred);
  const rest = unique([...first, ...others]).slice(first.length);
  const share = Math.max(Math.ceil(limit / 2), limit - rest.length);
  return [...first.slice(0, share), ...rest].slice(0, limit);
}

const unique = (all: readonly AddressSuggestion[]) =>
  all.reduce<AddressSuggestion[]>((kept, next) => (kept.some((known) => isSameAddress(known, next)) ? kept : [...kept, next]), []);

function isSameAddress(a: AddressSuggestion, b: AddressSuggestion): boolean {
  // OSM cuts a street into pieces, and Photon returns several of them.
  if (a.kind === 'street' && b.kind === 'street') return a.label === b.label;
  if (!a.street || !b.street) return a.id === b.id;
  return (
    streetKey(a.street) === streetKey(b.street) &&
    normalizeHouseNumber(a.houseNumber ?? '') === normalizeHouseNumber(b.houseNumber ?? '') &&
    isSamePlace(a.location, b.location, SAME_HOUSE_M)
  );
}

// Not `normalizeQuery`: it drops the type, and "улица Ленина, 1" is not "площадь Ленина, 1".
const streetKey = (street: string) => street.trim().toLowerCase().replaceAll('ё', 'е');

/** The service of the application: one index for the whole page. */
export const { loadLocalAddressIndex, searchAddresses, reverseAddress } = createAddressService();
