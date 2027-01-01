import type { BBox, LngLat } from './geo.js';

/** Street names: Russian for the interface, Belarusian as stored in OSM `addr:street`. */
export type LocalStreet = readonly [ru: string, be: string];
export type LocalAddress = readonly [streetIndex: number, houseNumber: string, lng: number, lat: number];

/** Shape of public/data/baranovichi-addresses.json, built by scripts/build-baranovichi-index.mjs. */
export interface LocalAddressIndex {
  version: 1;
  source: string;
  attribution: string;
  license: 'ODbL';
  licenseUrl: string;
  generatedAt: string;
  /** State of the OSM database the index was built from. */
  osmTimestamp: string;
  bbox: BBox;
  /** All named streets of the city, including those without addresses. */
  streets: readonly LocalStreet[];
  /** One address can appear twice when OSM has two distant buildings with the same number. */
  addresses: readonly LocalAddress[];
}

/**
 * One address: from the local index, from Photon, or a point on the map that has no address.
 * A point near a house has the kind `place`, its own `location`, and the street and number of that house.
 */
export interface AddressSuggestion {
  id: string;
  source: 'local' | 'photon' | 'coordinates';
  kind: 'house' | 'street' | 'place';
  /** Photon has no Russian: its labels use the local OSM name, usually Belarusian. */
  label: string;
  street: string | null;
  houseNumber: string | null;
  city: string | null;
  location: LngLat;
}
