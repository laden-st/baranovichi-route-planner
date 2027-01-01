import type { StopItem } from '../src/core/stops.js';
import type { AddressSuggestion } from '../src/types/address.js';
import type { LngLat } from '../src/types/geo.js';

export const addressAt = (location: LngLat): AddressSuggestion => ({
  id: `local:${location}`,
  source: 'local',
  kind: 'house',
  label: `${location}`,
  street: null,
  houseNumber: null,
  city: null,
  location,
});

/** Frozen stops with ids a, b, c... A function that tries to change them throws an error. */
export const stopsAt = (locations: readonly LngLat[]): readonly StopItem[] =>
  Object.freeze(
    locations.map((location, i) =>
      Object.freeze({ id: String.fromCharCode(97 + i), address: Object.freeze(addressAt(location)), completed: false }),
    ),
  );
