import type { StyleSpecification } from 'maplibre-gl';
import { insertBelowLabels } from './style.js';

/** Sources that the controller fills with data. */
export const OVERLAY = { accuracy: 'app-accuracy', route: 'app-route', connectors: 'app-connectors' } as const;
export type OverlayName = keyof typeof OVERLAY;

export const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** Adds empty layers for the GPS accuracy circle, the route and the lines from the points to the road. */
export function addOverlays(style: StyleSpecification): StyleSpecification {
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
  const withLayers = insertBelowLabels(style, [
    {
      id: OVERLAY.accuracy,
      type: 'fill',
      source: OVERLAY.accuracy,
      paint: { 'fill-color': '#4da3ff', 'fill-opacity': 0.15, 'fill-outline-color': '#4da3ff' },
    },
    {
      id: `${OVERLAY.route}-casing`,
      type: 'line',
      source: OVERLAY.route,
      layout: round,
      paint: { 'line-color': '#08213d', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 18, 13] },
    },
    {
      id: OVERLAY.route,
      type: 'line',
      source: OVERLAY.route,
      layout: round,
      paint: { 'line-color': '#4da3ff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 18, 8] },
    },
    {
      id: OVERLAY.connectors,
      type: 'line',
      source: OVERLAY.connectors,
      paint: { 'line-color': '#c9ced6', 'line-width': 2, 'line-dasharray': [2, 2] },
    },
  ]);
  const sources = Object.values(OVERLAY).map((id) => [id, { type: 'geojson', data: EMPTY }] as const);
  return { ...withLayers, sources: { ...style.sources, ...Object.fromEntries(sources) } };
}
