/** Coordinate order is always longitude first, as in GeoJSON. */
export type LngLat = readonly [lng: number, lat: number];

export type BBox = readonly [minLng: number, minLat: number, maxLng: number, maxLat: number];

export const TRAVEL_MODES = ['foot-walking', 'cycling-regular', 'driving-car'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];

/** OSM place node of Baranavichy. */
export const BARANOVICHI_CENTER: LngLat = [26.0184, 53.1323];
/** City boundary, OSM relation 3629362, rounded outwards. */
export const BARANOVICHI_BBOX: BBox = [25.9025, 53.0797, 26.1058, 53.1738];
/** Country boundary, OSM relation 59065, rounded outwards. */
export const BELARUS_BBOX: BBox = [23.1786, 51.2626, 32.7628, 56.1723];

export const isInside = ([lng, lat]: LngLat, [minLng, minLat, maxLng, maxLat]: BBox): boolean =>
  lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
