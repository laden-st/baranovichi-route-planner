import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAddressService } from '../../src/services/address.js';
import { ApiClientError, isAbortError, type fetchGeocode, type fetchReverse } from '../../src/services/api.js';
import type { AddressSuggestion, LocalAddressIndex } from '../../src/types/address.js';
import type { LngLat } from '../../src/types/geo.js';

const LENINA_12: LngLat = [26.0139, 53.1327];
const RAW: LocalAddressIndex = {
  version: 1,
  source: '', attribution: '', license: 'ODbL', licenseUrl: '', generatedAt: '', osmTimestamp: '',
  bbox: [25.9, 53.07, 26.11, 53.18],
  streets: [
    ['улица Ленина', 'вуліца Леніна'],
    ['улица Новая', 'вуліца Новая'], // has no addresses in OSM
    ['улица Космонавтов', 'вуліца Касманаўтаў'],
    ['1-й Колхозный переулок', '1-ы Калгасны завулак'], // no addresses either
    ['2-й Колхозный переулок', '2-і Калгасны завулак'],
    ['переулок Ленина', 'завулак Леніна'], // and here
  ],
  addresses: [
    [0, '12', ...LENINA_12],
    ...Array.from({ length: 10 }, (_, i) => [2, `${i + 1}`, 26.03 + i / 1000, 53.14] as const),
  ],
};

const photon = (over: Partial<AddressSuggestion>): AddressSuggestion => ({
  id: `photon:${JSON.stringify(over)}`, source: 'photon', kind: 'house', label: '', street: null, houseNumber: null, city: null, location: [27.56, 53.9], ...over,
});
const inMinsk = (houseNumber: string) =>
  photon({ label: `вуліца Леніна ${houseNumber}, Мінск`, street: 'вуліца Леніна', houseNumber, city: 'Мінск' });

function setup({ remote = [] as AddressSuggestion[], nearest = null as AddressSuggestion | null, loader = async () => RAW } = {}) {
  const load = vi.fn(loader);
  const geocode = vi.fn<typeof fetchGeocode>(async () => ({ suggestions: remote }));
  const reverse = vi.fn<typeof fetchReverse>(async () => ({ suggestion: nearest }));
  return { load, geocode, reverse, service: createAddressService({ loader: load, geocode, reverse }) };
}
const offline = async (): Promise<never> => {
  throw new TypeError('Failed to fetch');
};
const down = new ApiClientError('UPSTREAM_ERROR', 502, 'Сервис временно недоступен.');
const labels = (found: AddressSuggestion[]) => found.map(({ label }) => label);

describe('loadLocalAddressIndex', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('downloads the index once, even for simultaneous calls', async () => {
    const { service, load } = setup();
    const [a, b] = await Promise.all([service.loadLocalAddressIndex(), service.loadLocalAddressIndex()]);
    await service.searchAddresses('Ленина', { scope: 'city' });
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tries again after a failure', async () => {
    const { service, load } = setup();
    load.mockImplementationOnce(offline);
    await expect(service.loadLocalAddressIndex()).rejects.toThrow('Failed to fetch');
    await expect(service.loadLocalAddressIndex()).resolves.toHaveProperty('beToRu');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('takes the file from /data by default and does not accept an error page', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 404 })).mockResolvedValueOnce(Response.json(RAW));
    vi.stubGlobal('fetch', fetchMock);
    const service = createAddressService();
    await expect(service.loadLocalAddressIndex()).rejects.toThrow('404');
    await expect(service.loadLocalAddressIndex()).resolves.toHaveProperty('streets');
    expect(fetchMock.mock.calls[0]![0]).toBe('/data/baranovichi-addresses.json');
  });
});

describe('searchAddresses', () => {
  it('needs two characters', async () => {
    const { service, load, geocode } = setup();
    await expect(service.searchAddresses(' л ', { scope: 'country' })).resolves.toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(geocode).not.toHaveBeenCalled();
  });

  it('city: answers from the index without the network', async () => {
    const { service, geocode } = setup();
    expect(labels(await service.searchAddresses('ленина 12', { scope: 'city' }))).toEqual(['улица Ленина, 12, Барановичи']);
    expect(geocode).not.toHaveBeenCalled();
  });

  const street = (name: string, location: LngLat = [26.02, 53.13]) =>
    photon({ kind: 'street', label: `${name}, Баранавічы`, street: name, city: 'Баранавічы', location });
  const asked = (geocode: ReturnType<typeof setup>['geocode']) => geocode.mock.calls.map(([query]) => query);

  it('city: asks Photon about a street without addresses in Belarusian and translates the answer', async () => {
    const answer = street('вуліца Новая');
    const { service, geocode } = setup({ remote: [answer] });
    const { signal } = new AbortController();
    const found = await service.searchAddresses('  улица   Новая ', { scope: 'city', signal });
    expect(found).toEqual([{ ...answer, label: 'улица Новая, Барановичи', street: 'улица Новая', city: 'Барановичи' }]);
    expect(geocode).toHaveBeenCalledExactlyOnceWith('вуліца Новая', 'city', signal);
  });

  it('city: shows a street once, although Photon returns several pieces of it, and drops other streets', async () => {
    const remote = [street('вуліца Новая'), street('вуліца Новая', [26.03, 53.13]), street('5-ы Вішнёвы завулак')];
    const { service, geocode } = setup({ remote });
    expect(labels(await service.searchAddresses('Новая 5', { scope: 'city' }))).toEqual(['улица Новая, Барановичи']);
    expect(asked(geocode)).toEqual(['вуліца Новая 5']);
  });

  it('city: asks about all streets that fit equally well', async () => {
    const { service, geocode } = setup({ remote: [street('2-і Калгасны завулак'), street('1-ы Калгасны завулак')] });
    expect(labels(await service.searchAddresses('Колхозный', { scope: 'city' }))).toEqual(['2-й Колхозный переулок, Барановичи', '1-й Колхозный переулок, Барановичи']);
    await service.searchAddresses('2-й Колхозный', { scope: 'city' });
    expect(asked(geocode)).toEqual(['Калгасны завулак', '2-і Калгасны завулак']);
  });

  it('city: does not pass off a street with addresses as its namesake without them', async () => {
    const { service, geocode } = setup({ remote: [street('завулак Леніна')] });
    const find = async (query: string) => labels(await service.searchAddresses(query, { scope: 'city' }));
    await expect(find('переулок Ленина')).resolves.toEqual(['переулок Ленина, Барановичи', 'улица Ленина, 12, Барановичи']);
    expect(asked(geocode)).toEqual(['завулак Леніна']);
    await expect(find('Ленина')).resolves.toEqual(['улица Ленина, 12, Барановичи']);
    expect(geocode).toHaveBeenCalledTimes(1);
    geocode.mockRejectedValueOnce(down);
    await expect(find('переулок Ленина')).resolves.toEqual(['улица Ленина, 12, Барановичи']);
  });

  it('asks in the other language when the first answer is empty', async () => {
    const { service, geocode } = setup();
    await service.searchAddresses('Новая', { scope: 'city' });
    await service.searchAddresses('Калхозный', { scope: 'city' }); // a typo: the street is only a guess
    await service.searchAddresses('Новая', { scope: 'country' });
    await service.searchAddresses('Ледовый дворец', { scope: 'city' });
    expect(asked(geocode)).toEqual(['вуліца Новая', 'Новая', 'Калхозный', 'Калгасны завулак', 'Новая', 'вуліца Новая', 'Ледовый дворец']);
  });

  it.each(['city', 'country'] as const)('%s: never sends two characters to the server, which would refuse them', async (scope) => {
    const { service, geocode } = setup();
    await expect(service.searchAddresses('яя', { scope })).resolves.toEqual([]);
    await service.searchAddresses('ле', { scope });
    expect(geocode).not.toHaveBeenCalled();
  });

  it('cuts a long query to what the server accepts', async () => {
    const { service, geocode } = setup();
    await service.searchAddresses('щ'.repeat(200), { scope: 'city' });
    expect(geocode.mock.calls[0]![0]).toHaveLength(120);
  });

  it('country: puts the local address first and drops its copy from Photon', async () => {
    const near: LngLat = [LENINA_12[0] + 0.0003, LENINA_12[1]]; // 20 m
    const far: LngLat = [LENINA_12[0] + 0.0006, LENINA_12[1]]; // 40 m
    const copy = photon({ label: 'вуліца Леніна 12, Баранавічы', street: 'вуліца Леніна', houseNumber: '12', city: 'Баранавічы', location: near });
    const { service } = setup({ remote: [copy, inMinsk('12'), { ...copy, id: 'far', location: far }] });
    const found = await service.searchAddresses('Ленина 12', { scope: 'country' });
    expect(labels(found)).toEqual(['улица Ленина, 12, Барановичи', 'вуліца Леніна 12, Мінск', 'улица Ленина 12, Барановичи']);
    expect(found[0]!.source).toBe('local');
  });

  it('country: local addresses do not push out the rest of the country', async () => {
    const remote = Array.from({ length: 8 }, (_, i) => inMinsk(`${i + 1}`)).map((s, i) => ({ ...s, location: [27 + i, 53.9] as const }));
    const sources = async (answers: AddressSuggestion[], limit?: number) =>
      (await setup({ remote: answers }).service.searchAddresses('Космонавтов', { scope: 'country', limit })).map(({ source }) => source[0]).join('');
    await expect(sources(remote)).resolves.toBe('llllpppp');
    await expect(sources(remote.slice(0, 2))).resolves.toBe('llllllpp');
    await expect(sources(remote, 3)).resolves.toBe('llp');
    await expect(sources([])).resolves.toBe('llllllll');
  });

  it('country: keeps local addresses when Photon is down', async () => {
    const { service, geocode } = setup();
    geocode.mockRejectedValue(down);
    await expect(service.searchAddresses('Ленина 12', { scope: 'country' })).resolves.toHaveLength(1);
    await expect(service.searchAddresses('Минск', { scope: 'country' })).rejects.toBe(down);
    await expect(service.searchAddresses('Новая', { scope: 'city' })).rejects.toBe(down);
  });

  it('works without the index: the street stays Belarusian, the city does not', async () => {
    const remote = [photon({ label: 'вуліца Леніна 12, Баранавічы', street: 'вуліца Леніна', houseNumber: '12', city: 'Баранавічы', location: LENINA_12 })];
    const { service } = setup({ remote, loader: offline });
    expect(labels(await service.searchAddresses('Ленина 12', { scope: 'city' }))).toEqual(['вуліца Леніна 12, Барановичи']);
  });

  it('passes cancellation on, even when there are local addresses to show', async () => {
    const controller = new AbortController();
    const { service, geocode } = setup();
    geocode.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const cancelled = await service.searchAddresses('Ленина 12', { scope: 'country', signal: controller.signal }).catch((error: unknown) => error);
    expect(isAbortError(cancelled)).toBe(true);
    await expect(service.searchAddresses('Ленина 12', { scope: 'city', signal: controller.signal })).rejects.toBe(controller.signal.reason);
  });

  it('does not ask Photon when cancelled while the index was loading', async () => {
    const controller = new AbortController();
    const loader = async () => {
      controller.abort();
      return RAW;
    };
    const { service, geocode } = setup({ loader });
    await expect(service.searchAddresses('Новая', { scope: 'city', signal: controller.signal })).rejects.toBe(controller.signal.reason);
    expect(geocode).not.toHaveBeenCalled();
  });
});

describe('reverseAddress', () => {
  const DOOR: LngLat = [26.0139, 53.13283]; // 14 m from Lenina 12
  const PAVEMENT: LngLat = [26.0139, 53.13285]; // 17 m
  const YARD: LngLat = [26.0139, 53.1332]; // 56 m
  const FIELD: LngLat = [26.0139, 53.1337]; // 111 m
  const lenina14 = (location: LngLat) =>
    photon({ label: 'вуліца Леніна 14, Баранавічы', street: 'вуліца Леніна', houseNumber: '14', city: 'Баранавічы', location });

  it('takes the house and its location within 15 m, without the network', async () => {
    const { service, reverse } = setup();
    const house = { label: 'улица Ленина, 12, Барановичи', source: 'local', kind: 'house', location: LENINA_12 };
    await expect(service.reverseAddress(LENINA_12)).resolves.toMatchObject(house);
    await expect(service.reverseAddress(DOOR)).resolves.toMatchObject(house);
    expect(reverse).not.toHaveBeenCalled();
  });

  it('leaves the point where it was tapped when the house is farther than 15 m', async () => {
    const { service, reverse } = setup();
    await expect(service.reverseAddress(PAVEMENT)).resolves.toMatchObject({ label: 'Рядом с: улица Ленина, 12 (~17 м)', location: PAVEMENT });
    await expect(service.reverseAddress(YARD)).resolves.toEqual({
      id: 'near:26.0139,53.1332', source: 'local', kind: 'place', label: 'Рядом с: улица Ленина, 12 (~56 м)',
      street: 'улица Ленина', houseNumber: '12', city: 'Барановичи', location: YARD,
    });
    expect(reverse).not.toHaveBeenCalled();
  });

  it('asks the API farther than 80 m from a house, translates the answer and applies the same rule', async () => {
    const { service, reverse } = setup({ nearest: lenina14(FIELD) });
    const { signal } = new AbortController();
    await expect(service.reverseAddress(FIELD, { signal })).resolves.toMatchObject({ label: 'улица Ленина 14, Барановичи', kind: 'house', location: FIELD });
    expect(reverse).toHaveBeenCalledExactlyOnceWith(FIELD, signal);
    reverse.mockResolvedValueOnce({ suggestion: lenina14([26.0139, 53.1346]) });
    await expect(service.reverseAddress(FIELD)).resolves.toMatchObject({ label: 'Рядом с: улица Ленина, 14 (~100 м)', kind: 'place', location: FIELD });
  });

  it('also leaves the point in place when Photon knows only a street or an object there', async () => {
    const park = photon({ kind: 'place', label: 'Стары парк, Баранавічы', city: 'Баранавічы', location: [26.0139, 53.1346] });
    const { service } = setup({ nearest: park });
    await expect(service.reverseAddress(FIELD)).resolves.toMatchObject({ label: 'Рядом с: Стары парк, Барановичи (~100 м)', location: FIELD });
  });

  it('asks the API about a point outside the city, and names the other city', async () => {
    const { service, reverse } = setup({ nearest: inMinsk('1') });
    await expect(service.reverseAddress([27.56, 53.9])).resolves.toEqual(inMinsk('1'));
    expect(reverse).toHaveBeenCalledTimes(1);
    await expect(service.reverseAddress([27.56, 53.901])).resolves.toMatchObject({ label: 'Рядом с: вуліца Леніна, 1, Мінск (~111 м)' });
  });

  it('offers the coordinates where there is no address: latitude first in the text, longitude first in the data', async () => {
    const point: LngLat = [26.2, 53.1327];
    await expect(setup().service.reverseAddress(point)).resolves.toEqual({
      id: 'coord:26.20000,53.13270', source: 'coordinates', kind: 'place', label: 'Точка на карте (53.13270, 26.20000)',
      street: null, houseNumber: null, city: null, location: point,
    });
  });

  it('works without the index', async () => {
    const { service } = setup({ nearest: lenina14(LENINA_12), loader: offline });
    await expect(service.reverseAddress(LENINA_12)).resolves.toMatchObject({ label: 'вуліца Леніна 14, Барановичи', location: LENINA_12 });
  });

  it('passes errors and cancellation on', async () => {
    const { service, reverse } = setup();
    reverse.mockRejectedValueOnce(down);
    await expect(service.reverseAddress(FIELD)).rejects.toBe(down);
    const signal = AbortSignal.abort();
    await expect(service.reverseAddress(YARD, { signal })).rejects.toBe(signal.reason);
  });
});
