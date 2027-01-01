import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildLocalAddressIndex,
  normalizeHouseNumber,
  normalizeQuery,
  reverseLocalAddress,
  searchLocalAddresses,
  toBelarusianQuery,
  translatePhotonSuggestion,
} from '../src/core/address.js';
import type { AddressSuggestion, LocalAddressIndex } from '../src/types/address.js';
import type { LngLat } from '../src/types/geo.js';

const raw: LocalAddressIndex = JSON.parse(readFileSync('public/data/baranovichi-addresses.json', 'utf8'));
const index = buildLocalAddressIndex(raw);
const search = (query: string, limit?: number) => searchLocalAddresses(index, query, limit);
/** "улица Ленина, 12": the label without the city. */
const found = (query: string, limit?: number) => search(query, limit).map(({ label }) => label.replace(/, Барановичи$/, ''));

describe('normalizeHouseNumber', () => {
  it.each([
    ['11a', '11А'],
    ['11A', '11А'],
    [' 101а ', '101А'],
    ['94 К1', '94 к1'],
    ['94к1', '94 к1'],
    ['94 k 1', '94 к1'],
    ['11к', '11К'],
    ['16/2', '16/2'],
  ])('%j -> %j', (number, normalized) => {
    expect(normalizeHouseNumber(number)).toBe(normalized);
  });

  it('is the function that the index was built with', () => {
    expect(raw.addresses.filter(([, number]) => normalizeHouseNumber(number) !== number)).toEqual([]);
    const script = readFileSync('scripts/build-baranovichi-index.mjs', 'utf8');
    expect(script).toContain("import { normalizeHouseNumber } from '../src/core/house-number.ts'");
  });
});

describe('normalizeQuery', () => {
  it.each([
    ['г. Барановичи, ул. Ленина, д. 12', 'ленина 12'],
    ['Баранавічы, проспект Машерова', 'машерова'],
    ['пр-т Машерова', 'машерова'],
    ['ПЛ. ЛЕНИНА', 'ленина'],
    ['пер. Фурманова', 'фурманова'],
    ['Берёзовая', 'березовая'],
    ['улица Салтыкова-Щедрина', 'салтыкова щедрина'],
    ['1ый  пер Тельмана', '1-й тельмана'],
    ['Жукова 16 корп. 2', 'жукова 16к2'],
    ['Жукова 16 / 2', 'жукова 16/2'],
    ['Советская 101-а', 'советская 101а'],
    ['Ленина 12 г', 'ленина 12 г'], // may be house 12Г
    ['Ленина 12 г. Барановичи', 'ленина 12'],
    ['улица', ''],
    [' .,- ', ''],
  ])('%j -> %j', (text, normalized) => {
    expect(normalizeQuery(text)).toBe(normalized);
  });
});

describe('buildLocalAddressIndex', () => {
  const street = (name: string) => index.streets.find((s) => s.name === name)!;

  it('keeps every address and every Belarusian name', () => {
    expect(index.streets.flatMap((s) => s.houses)).toHaveLength(raw.addresses.length);
    expect(index.beToRu.size).toBe(raw.streets.length);
    expect(index.beToRu.get('вуліца Леніна')).toBe('улица Ленина');
  });

  it('joins streets that have two Belarusian spellings', () => {
    const names = index.streets.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    const russian = raw.streets.map(([ru]) => ru);
    const doubled = new Set(russian.filter((ru, i) => russian.indexOf(ru) !== i));
    expect([...doubled].sort()).toEqual([
      'Ламповый переулок',
      'Новомышская улица',
      'бульвар Штоккерау',
      'улица Александра Волошина',
      'улица Тельмана',
      'улица Фроленкова',
    ]);
    // Both spellings of these two have addresses: 186 + 1 and 29 + 4.
    expect(street('улица Тельмана').houses).toHaveLength(187);
    expect(street('улица Александра Волошина').houses).toHaveLength(33);
    expect(index.beToRu.get('вуліца Фраленкова')).toBe(index.beToRu.get('вуліца Фралянкова'));
  });

  it('keeps both buildings of all 18 distant pairs and tells them apart', () => {
    const twins = index.streets.flatMap((s) => s.houses.filter((house) => house.twin).map((house) => ({ ...house, address: `${s.name} ${house.number}` })));
    expect(twins).toHaveLength(36);
    const addresses = new Set(twins.map(({ address }) => address));
    expect(addresses.size).toBe(18);
    for (const address of addresses) {
      const suggestions = search(address).slice(0, 2);
      expect(suggestions.map((s) => s.location), address).toEqual(twins.filter((t) => t.address === address).map((t) => t.location));
      expect(new Set(suggestions.map((s) => s.label)).size, address).toBe(2);
      expect(new Set(suggestions.map((s) => s.id)).size, address).toBe(2);
    }
    expect(found('Бадака 58').sort()).toEqual(['улица Бадака, 58 (северный дом)', 'улица Бадака, 58 (южный дом)']);
    expect(found('Люксембург 1', 2).sort()).toEqual(['улица Розы Люксембург, 1 (восточный дом)', 'улица Розы Люксембург, 1 (западный дом)']);
  });

  it('uses coordinates when more than two buildings share an address', () => {
    const three: LocalAddressIndex = {
      ...raw,
      streets: [['улица Новая', 'вуліца Новая']],
      addresses: [[0, '1', 26, 53.1], [0, '1', 26.01, 53.1], [0, '1', 26.02, 53.1]],
    };
    const labels = searchLocalAddresses(buildLocalAddressIndex(three), 'новая 1').map((s) => s.label);
    expect(labels).toEqual(['26', '26.01', '26.02'].map((lng) => `улица Новая, 1 (53.1, ${lng}), Барановичи`));
  });
});

describe('searchLocalAddresses', () => {
  it('returns a complete suggestion', () => {
    expect(search('Ленина 12')[0]).toEqual({
      id: 'local:улица Ленина|12',
      source: 'local',
      kind: 'house',
      label: 'улица Ленина, 12, Барановичи',
      street: 'улица Ленина',
      houseNumber: '12',
      city: 'Барановичи',
      location: [expect.closeTo(26.0258, 3), expect.closeTo(53.1324, 3)],
    });
  });

  it.each([
    ['Ленина 12', 'улица Ленина, 12'],
    ['ленина 12', 'улица Ленина, 12'],
    ['Барановичи, улица Ленина 12', 'улица Ленина, 12'],
    ['г. Барановичи, ул. Ленина, д. 12', 'улица Ленина, 12'],
    ['12 Ленина', 'улица Ленина, 12'],
    ['площадь Ленина 1', 'площадь Ленина, 1'],
    ['Советская 101а', 'Советская улица, 101А'],
    ['Советская 101 A', 'Советская улица, 101А'],
    ['сов 101а', 'Советская улица, 101А'],
    ['пр. Советский 5а', 'Советский проспект, 5А'],
    ['Фроленкова 13', 'улица Фроленкова, 13'],
    ['Тельмана 104а', 'улица Тельмана, 104А'],
    ['Берёзовый пер. 3', 'Берёзовый переулок, 3'],
    // The name contains a number.
    ['17 сентября 4', 'улица 17 Сентября, 4'],
    ['8 Марта', 'улица 8 Марта, 51'],
    ['50 лет БССР 21/1', 'улица 50 лет БССР, 21/1'],
    ['20 дивизии 5', 'улица 20-й Дивизии, 5'],
    ['1 переулок Шевченко 3', '1-й переулок Шевченко, 3'],
    // Typing mistakes.
    ['Камсомольская 10', 'Комсомольская улица, 10'],
    ['камсом 10', 'Комсомольская улица, 10'],
    ['Ленена 12', 'улица Ленина, 12'],
    ['Штокерау 5', 'бульвар Штоккерау, 5'],
  ])('%j -> %j', (query, expected) => {
    expect(found(query)[0]).toBe(expected);
  });

  it('treats a slash and a corpus as one thing when only one of the two houses exists', () => {
    for (const query of ['Жукова 16/2', 'Жукова 16к2', 'Жукова 16 к 2', 'Жукова 16 корпус 2']) {
      expect(found(query), query).toEqual(['улица Жукова, 16/2']);
    }
  });

  it('prefers the typed one when both exist', () => {
    expect(found('Жукова 10/1', 2)).toEqual(['улица Жукова, 10/1', 'улица Жукова, 10 к1']);
    expect(found('Жукова 10 к1', 2)).toEqual(['улица Жукова, 10 к1', 'улица Жукова, 10/1']);
  });

  it('puts the exact house above 12/1, 12А and 120', () => {
    const numbers = ['120', '12А', '112', '12/1', '12', '121'];
    const oneStreet = buildLocalAddressIndex({
      ...raw,
      streets: [['улица Ленина', 'вуліца Леніна']],
      addresses: numbers.map((number, i) => [0, number, 26 + i / 100, 53.13]),
    });
    expect(searchLocalAddresses(oneStreet, 'Ленина 12').map((s) => s.houseNumber)).toEqual(['12', '12/1', '12А', '120', '121']);
    // Real streets.
    expect(found('улица Новаторов 12', 4)).toEqual(['12', '12А', '120', '122'].map((number) => `улица Новаторов, ${number}`));
    expect(found('Комсомольская 10', 2)).toEqual(['Комсомольская улица, 10', 'Комсомольская улица, 100']);
  });

  it('finds every tenth address of the city by its full name', () => {
    const missed = index.streets
      .flatMap((street) => street.houses.map((house) => ({ street, house })))
      .filter((_, i) => i % 10 === 0)
      .filter(({ street, house }) => {
        const position = search(`${street.name} ${house.number}`).findIndex((s) => s.location === house.location);
        return position !== 0 && !(house.twin && position === 1);
      });
    expect(missed.map(({ street, house }) => `${street.name} ${house.number}`)).toEqual([]);
  });

  it('offers the first houses of all matching streets when there is no number', () => {
    expect(found('Ленина', 4)).toEqual(['улица Ленина, 1', 'площадь Ленина, 1', 'улица Ленина, 2', 'улица Ленина, 3']);
    expect(found('площадь Ленина')[0]).toBe('площадь Ленина, 1');
    expect(new Set(search('сов').map((s) => s.street))).toContain('Советский проспект');
  });

  it('does not take the last number for a part of the name', () => {
    expect(search('Шевченко 1').every((s) => s.street === 'улица Шевченко')).toBe(true);
  });

  it('offers nothing instead of a wrong address', () => {
    expect(search('Ленина 300')).toEqual([]); // no such house, and similar streets are not suggested
    expect(search('Минск, улица Ленина 12')).toEqual([]);
    expect(search('абракадабра')).toEqual([]);
  });

  it.each(['', ' ', 'л', 'ул. Л', 'улица', 'Барановичи', '12', '...'])('returns nothing for the short query %j', (query) => {
    expect(search(query)).toEqual([]);
  });

  it('respects the limit and survives a very long query', () => {
    expect(search('Советская')).toHaveLength(8);
    expect(search('Советская', 3)).toHaveLength(3);
    expect(search('Советская', 0)).toEqual([]);
    expect(search('1 '.repeat(10_000))).toEqual([]);
  });
});

describe('reverseLocalAddress', () => {
  const lenina12 = search('Ленина 12')[0]!;
  const shifted = ([lng, lat]: LngLat, metres: number): LngLat => [lng, lat + metres / 111_195];

  it('finds the nearest house', () => {
    expect(reverseLocalAddress(index, lenina12.location)).toEqual(lenina12);
    expect(reverseLocalAddress(index, shifted(lenina12.location, 5))).toEqual(lenina12);
  });

  it('returns null when the nearest house is too far', () => {
    expect(reverseLocalAddress(index, [25.93, 52.69])).toBeNull();
    const single = buildLocalAddressIndex({ ...raw, addresses: raw.addresses.slice(0, 1) });
    const [[, , lng, lat]] = raw.addresses as [LocalAddressIndex['addresses'][number]];
    expect(reverseLocalAddress(single, shifted([lng, lat], 79))).not.toBeNull();
    expect(reverseLocalAddress(single, shifted([lng, lat], 81))).toBeNull();
    expect(reverseLocalAddress(single, shifted([lng, lat], 81), 100)).not.toBeNull();
  });
});

describe('translatePhotonSuggestion', () => {
  const photon: AddressSuggestion = {
    id: 'photon:W1',
    source: 'photon',
    kind: 'house',
    label: 'Кафэ, вуліца Леніна 12, Баранавічы',
    street: 'вуліца Леніна',
    houseNumber: '12',
    city: 'Баранавічы',
    location: [26.02582, 53.13238],
  };
  const translate = (changes: Partial<AddressSuggestion>) => translatePhotonSuggestion({ ...photon, ...changes }, index.beToRu);

  it('translates the street and the city, and leaves the rest', () => {
    expect(translate({})).toEqual({ ...photon, label: 'Кафэ, улица Ленина 12, Барановичи', street: 'улица Ленина', city: 'Барановичи' });
    expect(photon.street).toBe('вуліца Леніна');
  });

  it('translates a street without a house, found by its label', () => {
    expect(translate({ kind: 'street', label: 'Савецкая вуліца, Баранавічы', street: null, houseNumber: null })).toMatchObject({
      label: 'Советская улица, Барановичи',
      street: null,
    });
  });

  it('uses the location when Photon gives no city', () => {
    expect(translate({ city: null, label: 'вуліца Леніна 12' }).label).toBe('улица Ленина 12');
    const far = { city: null, label: 'вуліца Леніна 12', location: [27.56, 53.9] as const };
    expect(translate(far)).toEqual({ ...photon, ...far });
  });

  it('does not touch other cities, even when the street name is in the dictionary', () => {
    const minsk = { ...photon, label: 'вуліца Леніна 12, Мінск', city: 'Мінск', location: [27.56, 53.9] as const };
    expect(translatePhotonSuggestion(minsk, index.beToRu)).toBe(minsk);
  });

  it('keeps a street that the dictionary does not have', () => {
    const unknown = { street: 'Лаўрынавіцкая вуліца', houseNumber: '5', label: 'Лаўрынавіцкая вуліца 5, Баранавічы' };
    expect(translate(unknown)).toMatchObject({ street: 'Лаўрынавіцкая вуліца', label: 'Лаўрынавіцкая вуліца 5, Барановичи' });
  });
});

describe('toBelarusianQuery', () => {
  it.each([
    ['ул. Максимцова', 'вуліца Максімцова', true],
    ['Радужная 5а', 'Вясёлкавая вуліца 5А', true],
    ['3-й Фестивальный', '3-і Фестывальны завулак', true],
    ['Колхозный переулок', 'Калгасны завулак', true], // several numbered ones
    ['улица 40 лет Победы', 'вуліца 40 год Перамогі', true],
    ['Максимцева', 'вуліца Максімцова', false],
  ])('%j -> %j', (query, belarusian, exact) => {
    expect(toBelarusianQuery(index, query)).toMatchObject({ query: belarusian, exact });
  });

  it('knows every street of the city by its Russian name', () => {
    const wrong = index.streets.filter(({ name }) => !toBelarusianQuery(index, name)?.streets.includes(name));
    expect(wrong).toEqual([]);
  });

  it('is null when nothing fits', () => {
    expect(toBelarusianQuery(index, 'Ледовый дворец')).toBeNull();
    expect(toBelarusianQuery(index, 'улица')).toBeNull();
  });
});
