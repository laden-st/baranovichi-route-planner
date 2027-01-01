import type { LayerSpecification, StyleSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import { isAbortError } from '../services/api.js';

export const OPENFREEMAP_DARK_URL = 'https://tiles.openfreemap.org/styles/dark';
export const OPENFREEMAP_FIORD_URL = 'https://tiles.openfreemap.org/styles/fiord';

export type MapTheme = 'dark' | 'fiord';

export const HOUSE_NUMBERS_LAYER = 'housenumber';
const STREET_NAMES_LAYER = 'highway_name_other';
const HALO = 'rgba(0, 0, 0, 0.85)';
const RUSSIAN_NAME: NonNullable<SymbolLayerSpecification['layout']>['text-field'] = ['coalesce', ['get', 'name:ru'], ['get', 'name']];

interface LayerPatch {
  layout?: object;
  paint?: object;
}

const STREET_NAMES: LayerPatch = {
  layout: { 'text-size': 13 },
  paint: { 'text-color': '#c9ced6', 'text-halo-color': HALO, 'text-halo-width': 1.5 },
};
const line = (color: string): LayerPatch => ({ paint: { 'line-color': color } });
const text = (color: string): LayerPatch => ({ paint: { 'text-color': color } });

/** By layer id. An id that the style does not have is skipped. */
const PATCHES: Record<MapTheme, Record<string, LayerPatch>> = {
  // `dark` is almost black on black. The more important the road, the lighter it is.
  dark: {
    building: { paint: { 'fill-color': '#1d2026', 'fill-outline-color': '#2b2f37' } },
    highway_path: line('#2f333b'),
    highway_minor: line('#3a3f47'),
    highway_major_casing: line('#23262c'),
    highway_major_inner: line('#4a505a'),
    highway_major_subtle: line('#4a505a'),
    highway_motorway_casing: line('#23262c'),
    highway_motorway_inner: line('#59606c'),
    highway_motorway_subtle: line('#59606c'),
    [STREET_NAMES_LAYER]: STREET_NAMES,
    place_other: text('#9aa1ac'),
    place_suburb: text('#9aa1ac'),
    place_village: text('#9aa1ac'),
    place_town: text('#9aa1ac'),
    place_city: text('#9aa1ac'),
    place_city_large: text('#9aa1ac'),
  },
  // `fiord` is blue-grey with roads that are easy to see: the dark colours would spoil it.
  fiord: { [STREET_NAMES_LAYER]: STREET_NAMES },
};

/** Russian names, readable colours and house numbers. Returns a copy; layers that are absent are skipped. */
export function patchMapStyle(style: StyleSpecification, theme: MapTheme = 'dark'): StyleSpecification {
  const patched = structuredClone(style);
  patched.layers = patched.layers.map((layer) => {
    const { layout, paint } = PATCHES[theme][layer.id] ?? {};
    return {
      ...layer,
      layout: {
        ...layer.layout,
        ...layout,
        ...(layer.type === 'symbol' && usesName(layer.layout?.['text-field']) && { 'text-field': RUSSIAN_NAME }),
      },
      paint: { ...layer.paint, ...paint },
    } as LayerSpecification;
  });
  return addHouseNumbers(patched);
}

/** True for ["get", "name"], ["has", "name:nonlatin"] or "{name:latin}" at any depth, false for ["get", "ref"]. */
function usesName(value: unknown): boolean {
  if (typeof value === 'string') return /\{name(?:[:_][^}]*)?\}/.test(value);
  if (!Array.isArray(value)) return false;
  const [operator, field] = value;
  if ((operator === 'get' || operator === 'has') && typeof field === 'string') return /^name(?:[:_]|$)/.test(field);
  return value.some(usesName);
}

/** The tiles have a `housenumber` layer with a field of the same name, but neither style draws it. */
function addHouseNumbers(style: StyleSpecification): StyleSpecification {
  if (style.layers.some((layer) => layer.id === HOUSE_NUMBERS_LAYER || sourceLayerOf(layer) === 'housenumber')) return style;
  const streetNames = style.layers.find((layer) => sourceLayerOf(layer) === 'transportation_name');
  if (streetNames?.type !== 'symbol') return style;
  return insertBelowLabels(style, [
    {
      id: HOUSE_NUMBERS_LAYER,
      type: 'symbol',
      source: streetNames.source,
      'source-layer': 'housenumber',
      minzoom: 16,
      layout: {
        'text-field': ['get', 'housenumber'],
        // A font that the style already uses is sure to exist on the server.
        'text-font': streetNames.layout?.['text-font'] ?? ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 16, 10, 19, 14],
        'text-padding': 1,
      },
      paint: { 'text-color': '#a3abb8', 'text-halo-color': HALO, 'text-halo-width': 1 },
    },
  ]);
}

/** Puts layers above roads and buildings, but below house numbers and street names. */
export function insertBelowLabels(style: StyleSpecification, layers: readonly LayerSpecification[]): StyleSpecification {
  const labels = style.layers.findIndex((layer) => ['housenumber', 'transportation_name'].includes(sourceLayerOf(layer) ?? ''));
  return { ...style, layers: style.layers.toSpliced(labels === -1 ? style.layers.length : labels, 0, ...layers) };
}

const sourceLayerOf = (layer: LayerSpecification): string | undefined => ('source-layer' in layer ? layer['source-layer'] : undefined);

export interface LoadStyleOptions {
  customFetch?: typeof fetch;
  /** In the order of preference. */
  sources?: readonly { theme: MapTheme; url: string }[];
}

/** Rejects when no style is available, and with the abort reason when cancelled. */
export async function loadPatchedDarkStyle(
  signal?: AbortSignal,
  {
    customFetch = fetch,
    sources = [
      { theme: 'dark', url: OPENFREEMAP_DARK_URL },
      { theme: 'fiord', url: OPENFREEMAP_FIORD_URL },
    ],
  }: LoadStyleOptions = {},
): Promise<StyleSpecification> {
  const errors: unknown[] = [];
  for (const { theme, url } of sources) {
    try {
      const response = await customFetch(url, { signal });
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return patchMapStyle(await response.json(), theme);
    } catch (error) {
      signal?.throwIfAborted();
      if (isAbortError(error)) throw error;
      errors.push(error);
    }
  }
  throw new AggregateError(errors, 'Не удалось загрузить карту. Проверьте подключение к интернету.');
}
