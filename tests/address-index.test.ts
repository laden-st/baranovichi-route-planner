import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LocalAddressIndex } from '../src/types/address.js';
import { BARANOVICHI_BBOX, isInside } from '../src/types/geo.js';

const index: LocalAddressIndex = JSON.parse(readFileSync('public/data/baranovichi-addresses.json', 'utf8'));
const find = (street: string, number: string) =>
  index.addresses.filter(([i, houseNumber]) => index.streets[i]?.[0] === street && houseNumber === number);

describe('local address index', () => {
  it('states its source and licence', () => {
    expect(index).toMatchObject({ version: 1, license: 'ODbL', attribution: '© OpenStreetMap contributors' });
    expect(Date.parse(index.generatedAt)).not.toBeNaN();
  });

  it('has only valid rows', () => {
    const bad = index.addresses.filter(
      ([street, number, lng, lat]) => !index.streets[street] || !number || !isInside([lng, lat], BARANOVICHI_BBOX),
    );
    expect(bad).toEqual([]);
    expect(index.addresses.length).toBeGreaterThan(8_000);
  });

  it('has Russian street names without Belarusian letters', () => {
    expect(index.streets.filter(([ru]) => !ru || /[іў]/i.test(ru))).toEqual([]);
  });

  // Districts, a letter, a slash, and a street that needs a manual name.
  it.each([
    ['улица Ленина', '12', 26.0258, 53.1324],
    ['улица Космонавтов', '5', 26.0487, 53.1468],
    ['Советская улица', '101А', 26.024, 53.1243],
    ['улица Жукова', '16/2', 26.0018, 53.1523],
    ['улица Фроленкова', '13', 26.0425, 53.1297],
  ])('finds %s, %s', (street, number, lng, lat) => {
    const [address] = find(street, number);
    expect(address?.[2]).toBeCloseTo(lng, 3);
    expect(address?.[3]).toBeCloseTo(lat, 3);
  });
});
