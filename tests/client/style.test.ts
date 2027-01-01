import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { addOverlays, OVERLAY } from '../../src/map/overlays.js';
import { loadPatchedDarkStyle, OPENFREEMAP_DARK_URL, OPENFREEMAP_FIORD_URL, patchMapStyle, type MapTheme } from '../../src/map/style.js';
import { isAbortError } from '../../src/services/api.js';
// Copies of the live styles, saved on 2027-01-01.
import darkJson from '../fixtures/openfreemap-dark.json';
import fiordJson from '../fixtures/openfreemap-fiord.json';

const STYLES = { dark: darkJson, fiord: fiordJson } as unknown as Record<MapTheme, StyleSpecification>;
const RUSSIAN_NAME = ['coalesce', ['get', 'name:ru'], ['get', 'name']];

/** Loosely typed: the tests read fields that only some kinds of layers have. */
type AnyLayer = { id: string; layout: Record<string, unknown>; paint: Record<string, unknown>; [field: string]: unknown };
const layersOf = (style: StyleSpecification) => style.layers as unknown as AnyLayer[];
const layer = (style: StyleSpecification, id: string) => layersOf(style).find((candidate) => candidate.id === id)!;
const styleWith = (...layers: object[]): StyleSpecification => ({ version: 8, sources: {}, layers: layers as LayerSpecification[] });

describe.each(['dark', 'fiord'] as const)('patchMapStyle: %s', (theme) => {
  const original = STYLES[theme];
  const patched = patchMapStyle(original, theme);

  it('passes the MapLibre validator, also with the layers of the application', () => {
    expect(validateStyleMin(original)).toEqual([]);
    expect(validateStyleMin(patched)).toEqual([]);
    expect(validateStyleMin(addOverlays(patched))).toEqual([]);
  });

  it('does not change its argument', () => {
    const before = structuredClone(original);
    patchMapStyle(original, theme);
    expect(original).toEqual(before);
  });

  it('shows Russian names in every layer that showed names', () => {
    const named = layersOf(original).filter(({ layout }) => JSON.stringify(layout?.['text-field'])?.includes('"name'));
    expect(named).toHaveLength({ dark: 12, fiord: 13 }[theme]);
    for (const { id } of named) expect(layer(patched, id).layout['text-field']).toEqual(RUSSIAN_NAME);
    expect(JSON.stringify(patched.layers)).not.toMatch(/nonlatin|name:latin|name_en/);
  });

  it('leaves road numbers alone', () => {
    const id = { dark: 'highway_name_motorway', fiord: 'highway_ref' }[theme];
    expect(layer(patched, id).layout['text-field']).toEqual(['to-string', ['get', 'ref']]);
  });

  it('adds house numbers from zoom 16, right below the street names', () => {
    const ids = patched.layers.map(({ id }) => id);
    expect(ids[ids.indexOf('housenumber') + 1]).toBe('highway_name_other');
    expect(layer(patched, 'housenumber')).toMatchObject({
      source: 'openmaptiles', 'source-layer': 'housenumber', minzoom: 16, layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Regular'] },
    });
    expect(patched.layers).toHaveLength(original.layers.length + 1);
  });

  it('does not add house numbers twice', () => {
    expect(patchMapStyle(patched, theme)).toEqual(patched);
  });
});

describe('patchMapStyle: colours', () => {
  it('makes the dark style readable and keeps its other settings', () => {
    const dark = patchMapStyle(STYLES.dark);
    expect(layer(dark, 'highway_name_other')).toMatchObject({ layout: { 'text-size': 13, 'symbol-placement': 'line' }, paint: { 'text-color': '#c9ced6' } });
    expect(layer(dark, 'highway_minor').paint).toEqual({ ...layer(STYLES.dark, 'highway_minor').paint, 'line-color': '#3a3f47' });
    expect(layer(dark, 'building').paint).toMatchObject({ 'fill-color': '#1d2026', 'fill-antialias': true });
  });

  it('keeps the roads and buildings of fiord', () => {
    const fiord = patchMapStyle(STYLES.fiord, 'fiord');
    expect(layer(fiord, 'highway_name_other').paint['text-color']).toBe('#c9ced6');
    for (const id of ['highway_minor', 'building']) expect(layer(fiord, id).paint).toEqual(layer(STYLES.fiord, id).paint);
  });
});

describe('patchMapStyle: unusual styles', () => {
  it('survives a style without the expected layers', () => {
    expect(patchMapStyle(styleWith())).toEqual(styleWith());
    const background = { id: 'background', type: 'background' };
    expect(patchMapStyle(styleWith(background)).layers).toMatchObject([background]);
  });

  it('recognises names in the old {token} form and deep in expressions, but not similar fields', () => {
    const field = (value: unknown) => layer(patchMapStyle(styleWith({ id: 'x', type: 'symbol', source: 's', layout: { 'text-field': value } })), 'x').layout['text-field'];
    for (const value of ['{name}', '{name:latin} {name:nonlatin}', ['to-string', ['get', 'name_en']], ['format', ['get', 'name'], {}]]) {
      expect(field(value)).toEqual(RUSSIAN_NAME);
    }
    for (const value of ['{ref}', 'name', ['get', 'named'], ['literal', 'name']]) expect(field(value)).toEqual(value);
  });
});

describe('addOverlays', () => {
  it('puts the route above roads and buildings, below house numbers and names', () => {
    const style = addOverlays(patchMapStyle(STYLES.dark));
    const ids = style.layers.map(({ id }) => id);
    const at = (id: string) => ids.indexOf(id);
    expect(ids.slice(at('app-accuracy'), at('housenumber') + 1)).toEqual(['app-accuracy', 'app-route-casing', 'app-route', 'app-connectors', 'housenumber']);
    for (const id of ['building', 'highway_minor', 'highway_major_inner', 'highway_motorway_inner']) expect(at(id)).toBeLessThan(at('app-accuracy'));
    expect(Object.keys(style.sources)).toEqual(expect.arrayContaining(['openmaptiles', ...Object.values(OVERLAY)]));
  });

  it('puts the layers on top when the style has no street names', () => {
    expect(addOverlays(styleWith({ id: 'background', type: 'background' })).layers.map(({ id }) => id)[0]).toBe('background');
  });
});

describe('loadPatchedDarkStyle', () => {
  const ok = (theme: MapTheme) => Response.json(STYLES[theme]);
  const urls = (customFetch: ReturnType<typeof vi.fn<typeof fetch>>) => customFetch.mock.calls.map(([url]) => url);

  it('loads and patches dark', async () => {
    const customFetch = vi.fn<typeof fetch>(async () => ok('dark'));
    await expect(loadPatchedDarkStyle(undefined, { customFetch })).resolves.toEqual(patchMapStyle(STYLES.dark));
    expect(urls(customFetch)).toEqual([OPENFREEMAP_DARK_URL]);
  });

  it.each([
    ['an HTTP error', async () => new Response('', { status: 404 })],
    ['a network error', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a page instead of JSON', async () => new Response('<html>')],
    ['JSON that is not a style', async () => Response.json({})],
  ])('takes fiord after %s', async (_, broken) => {
    const customFetch = vi.fn<typeof fetch>(async () => ok('fiord')).mockImplementationOnce(broken);
    await expect(loadPatchedDarkStyle(undefined, { customFetch })).resolves.toEqual(patchMapStyle(STYLES.fiord, 'fiord'));
    expect(urls(customFetch)).toEqual([OPENFREEMAP_DARK_URL, OPENFREEMAP_FIORD_URL]);
  });

  it('rejects when both are unavailable', async () => {
    const customFetch = vi.fn<typeof fetch>(async () => new Response('', { status: 503 }));
    await expect(loadPatchedDarkStyle(undefined, { customFetch })).rejects.toThrow('Не удалось загрузить карту');
  });

  it('does not try fiord after cancellation', async () => {
    const controller = new AbortController();
    const customFetch = vi.fn<typeof fetch>(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const error = await loadPatchedDarkStyle(controller.signal, { customFetch }).catch((reason: unknown) => reason);
    expect(isAbortError(error)).toBe(true);
    expect(customFetch).toHaveBeenCalledTimes(1);
  });
});
