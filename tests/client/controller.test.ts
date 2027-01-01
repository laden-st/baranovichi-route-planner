import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMapController, type MapStop } from '../../src/map/controller.js';
import { EMPTY, OVERLAY } from '../../src/map/overlays.js';
import type { LngLat } from '../../src/types/geo.js';

// Node has no WebGL and no DOM, so MapLibre and elements are replaced with simple doubles.
// The real map is checked by hand in a browser, see the reports of phases 3 and 4.

const fake = vi.hoisted(() => {
  class FakeElement {
    className = '';
    textContent = '';
    title = '';
    attributes: Record<string, string> = {};
    classes = new Set<string>();
    isMarker = false;
    click = () => {};
    classList = { toggle: (name: string, on: boolean) => void (on ? this.classes.add(name) : this.classes.delete(name)) };
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    }
    addEventListener(type: string, listener: () => void) {
      if (type === 'click') this.click = listener;
    }
    closest(selector: string) {
      return selector === '.maplibregl-marker' && this.isMarker ? this : null;
    }
  }
  class FakeMap {
    static last: FakeMap;
    listeners = new Map<string, (event: unknown) => void>();
    sources = new Map<string, { setData(data: unknown): void; data: unknown }>();
    zoom: number;
    removed = false;
    touchZoomRotate = { disableRotation: vi.fn() };
    keyboard = { disableRotation: vi.fn() };
    addControl = vi.fn();
    easeTo = vi.fn();
    fitBounds = vi.fn();
    resize = vi.fn();
    constructor(readonly options: { zoom: number; style: { sources: object }; attributionControl?: unknown }) {
      this.zoom = options.zoom;
      FakeMap.last = this;
    }
    on(type: string, listener: (event: unknown) => void) {
      this.listeners.set(type, listener);
    }
    emit(type: string, event: unknown = {}) {
      this.listeners.get(type)!(event);
    }
    load() {
      for (const id of Object.keys(this.options.style.sources)) {
        const source = { data: null as unknown, setData: (data: unknown) => void (source.data = data) };
        this.sources.set(id, source);
      }
      this.emit('style.load');
    }
    getSource(id: string) {
      return this.sources.get(id);
    }
    getZoom() {
      return this.zoom;
    }
    remove() {
      if (this.removed) throw new Error('The map is already removed');
      this.removed = true;
    }
  }
  class FakeMarker {
    static shown: FakeMarker[] = [];
    static created = 0;
    lngLat: unknown;
    constructor(readonly options: { element: FakeElement }) {
      FakeMarker.created++;
    }
    setLngLat(lngLat: unknown) {
      this.lngLat = lngLat;
      return this;
    }
    addTo() {
      FakeMarker.shown.push(this);
      return this;
    }
    remove() {
      FakeMarker.shown = FakeMarker.shown.filter((marker) => marker !== this);
    }
    getElement() {
      return this.options.element;
    }
  }
  return { FakeElement, FakeMap, FakeMarker, workerUrls: [] as string[] };
});

vi.mock('maplibre-gl', () => ({
  MapLibreMap: fake.FakeMap,
  Marker: fake.FakeMarker,
  NavigationControl: class {},
  setWorkerUrl: (url: string) => fake.workerUrls.push(url),
}));
vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url', () => ({ default: '/worker.js' }));
vi.stubGlobal('Element', fake.FakeElement);
vi.stubGlobal('document', { createElement: () => new fake.FakeElement() });

const A: LngLat = [26.01, 53.13];
const B: LngLat = [26.02, 53.14];
const stop = (id: string, location: LngLat = A, completed = false): MapStop => ({ id, location, label: `адрес ${id}`, completed });

function setup({ loaded = true } = {}) {
  const onClick = vi.fn();
  const onMarkerClick = vi.fn();
  const onFollowingStopped = vi.fn();
  const onError = vi.fn();
  const controller = createMapController({
    container: {} as HTMLElement, style: { version: 8, sources: {}, layers: [] }, onClick, onMarkerClick, onFollowingStopped, onError,
  });
  const map = fake.FakeMap.last;
  if (loaded) map.load();
  const dataOf = (name: keyof typeof OVERLAY) => map.sources.get(OVERLAY[name])!.data;
  return { controller, map, onClick, onMarkerClick, onFollowingStopped, onError, dataOf };
}
const markers = (className: string) => fake.FakeMarker.shown.filter(({ options }) => options.element.className === className);
const classesOf = (className: string) => markers(className).map(({ options }) => [...options.element.classes]);

beforeEach(() => {
  fake.FakeMarker.shown = [];
  fake.FakeMarker.created = 0;
});

it('gives MapLibre the address of the worker', () => expect(fake.workerUrls).toEqual(['/worker.js']));

it('names the routing services next to the sources of the map', () => {
  expect(setup().map.options.attributionControl).toEqual({ compact: true, customAttribution: '© openrouteservice by HeiGIT | Valhalla' });
});

describe('route', () => {
  const route = { geometry: [A, B], waypoints: [{ requested: A, snapped: B, snappedDistanceM: 100 }] };

  it('draws the route and the lines to the road, and removes them', () => {
    const { controller, dataOf } = setup();
    controller.setRoute(route);
    expect(dataOf('route')).toMatchObject({ features: [{ geometry: { coordinates: [A, B] } }] });
    expect(dataOf('connectors')).toMatchObject({ features: [{ geometry: { coordinates: [A, B] } }] });
    controller.setRoute(null);
    expect(dataOf('route')).toEqual(EMPTY);
    expect(dataOf('connectors')).toEqual(EMPTY);
  });

  it('remembers what was set before the style loaded, and draws it again after the context was lost', () => {
    const { controller, map, dataOf } = setup({ loaded: false });
    controller.setRoute(route);
    controller.setUserPosition({ location: A, accuracyM: 20 });
    map.load();
    map.load();
    expect(dataOf('route')).toMatchObject({ features: [{}] });
    expect(dataOf('accuracy')).toMatchObject({ geometry: { type: 'Polygon' } });
  });
});

describe('stops', () => {
  const shown = () => markers('map-stop').map(({ lngLat, options: { element } }) => [element.textContent, lngLat, element.attributes['aria-label']]);

  it('numbers the markers in the order of the list', () => {
    setup().controller.setStops([stop('x', B), stop('y', A, true)]);
    expect(shown()).toEqual([['1', B, 'Точка 1: адрес x'], ['2', A, 'Точка 2: адрес y (пройдена)']]);
    expect(classesOf('map-stop')).toEqual([[], ['is-completed']]);
  });

  it('marks the selected stop, and only it', () => {
    const { controller } = setup();
    const stops = [stop('x'), stop('y', B, true)];
    controller.setStops(stops, 'y');
    expect(classesOf('map-stop')).toEqual([[], ['is-completed', 'is-selected']]);
    controller.setStops(stops, 'x');
    expect(classesOf('map-stop')).toEqual([['is-selected'], ['is-completed']]);
    controller.setStops(stops);
    expect(classesOf('map-stop')).toEqual([[], ['is-completed']]);
  });

  it('reports the id of the clicked stop, also after the list has changed', () => {
    const { controller, onMarkerClick, onClick } = setup();
    controller.setStops([stop('x'), stop('y', B)]);
    controller.setStops([stop('y', B), stop('x')]);
    markers('map-stop').find(({ options }) => options.element.textContent === '1')!.options.element.click();
    expect(onMarkerClick).toHaveBeenCalledExactlyOnceWith('y');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('reuses the markers when stops are reordered, moved or removed', () => {
    const { controller } = setup();
    controller.setStops([stop('x', A, true), stop('y'), stop('z')]);
    controller.setStops([stop('z'), stop('x', B)]);
    expect(fake.FakeMarker.created).toBe(3);
    expect(shown()).toEqual([['2', B, 'Точка 2: адрес x'], ['1', A, 'Точка 1: адрес z']]);
    expect(markers('map-stop')[0]!.options.element.classes.size).toBe(0);
    controller.setStops([]);
    expect(shown()).toEqual([]);
  });

  it('shows one start at most', () => {
    const { controller } = setup();
    controller.setStart(A);
    controller.setStart(B);
    expect(markers('map-start').map(({ lngLat }) => lngLat)).toEqual([B]);
    controller.setStart(null);
    expect(markers('map-start')).toEqual([]);
  });
});

describe('user position and following', () => {
  it('moves one dot and removes it together with the circle', () => {
    const { controller, map, dataOf } = setup();
    controller.setUserPosition({ location: A, accuracyM: 20 });
    controller.setUserPosition({ location: B, accuracyM: null });
    expect(markers('map-user').map(({ lngLat }) => lngLat)).toEqual([B]);
    expect(dataOf('accuracy')).toEqual(EMPTY);
    controller.setUserPosition(null);
    expect(markers('map-user')).toEqual([]);
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it('follows the position and zooms in, but never out', () => {
    const { controller, map } = setup();
    controller.setFollowing(true);
    expect(map.easeTo).not.toHaveBeenCalled();
    controller.setUserPosition({ location: A, accuracyM: 20 });
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: A, zoom: 16 }));
    map.zoom = 18;
    controller.setUserPosition({ location: B, accuracyM: 20 });
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: B, zoom: 18 }));
    controller.setFollowing(false);
    controller.setUserPosition({ location: A, accuracyM: 20 });
    expect(map.easeTo).toHaveBeenCalledTimes(2);
  });

  it('stops after a gesture, but not after its own movement', () => {
    const { controller, map, onFollowingStopped } = setup();
    controller.setFollowing(true);
    map.emit('movestart');
    expect(onFollowingStopped).not.toHaveBeenCalled();
    map.emit('movestart', { originalEvent: {} });
    map.emit('movestart', { originalEvent: {} });
    expect(onFollowingStopped).toHaveBeenCalledTimes(1);
    controller.setUserPosition({ location: A, accuracyM: 20 });
    expect(map.easeTo).not.toHaveBeenCalled();
    controller.setFollowing(true);
    map.emit('wheel');
    expect(onFollowingStopped).toHaveBeenCalledTimes(2);
  });

  it('does not report the stop that the application asked for', () => {
    const { controller, onFollowingStopped } = setup();
    controller.setFollowing(true);
    controller.setFollowing(false);
    expect(onFollowingStopped).not.toHaveBeenCalled();
  });
});

describe('fitTo', () => {
  it('shows all the points and stops following', () => {
    const { controller, map, onFollowingStopped } = setup();
    controller.setFollowing(true);
    controller.fitTo([B, A], 10);
    expect(map.fitBounds).toHaveBeenCalledWith([A, B], expect.objectContaining({ padding: 10 }));
    expect(onFollowingStopped).toHaveBeenCalledTimes(1);
  });

  it('does nothing without points', () => {
    const { controller, map, onFollowingStopped } = setup();
    controller.setFollowing(true);
    controller.fitTo([]);
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(onFollowingStopped).not.toHaveBeenCalled();
  });
});

describe('centerOn', () => {
  it('moves the map, keeps the zoom unless told otherwise, and stops following', () => {
    const { controller, map, onFollowingStopped } = setup();
    controller.setFollowing(true);
    controller.centerOn(B);
    expect(map.easeTo).toHaveBeenLastCalledWith({ center: B, zoom: 13 });
    controller.centerOn(A, 17);
    expect(map.easeTo).toHaveBeenLastCalledWith({ center: A, zoom: 17 });
    expect(onFollowingStopped).toHaveBeenCalledTimes(1);
  });
});

describe('clicks', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const click = ({ target = new fake.FakeElement(), detail = 1, at = A } = {}) => ({
    lngLat: { wrap: () => ({ lng: at[0], lat: at[1] }) },
    originalEvent: { target, detail },
  });

  it('reports a click on the map as [lng, lat] after 260 ms', () => {
    const { map, onClick } = setup();
    map.emit('click', click());
    vi.advanceTimersByTime(259);
    expect(onClick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onClick).toHaveBeenCalledExactlyOnceWith(A);
  });

  it('does not report a click on a marker', () => {
    const { map, onClick } = setup();
    const target = new fake.FakeElement();
    target.isMarker = true;
    map.emit('click', click({ target }));
    vi.runAllTimers();
    expect(onClick).not.toHaveBeenCalled();
  });

  it.each<[string, (map: InstanceType<typeof fake.FakeMap>) => void]>([
    ['the second click', (map) => map.emit('click', click({ detail: 2 }))],
    ['dblclick', (map) => map.emit('dblclick')],
    // A double tap on a phone: the browser sends no second click, MapLibre only starts to zoom.
    ['a movement made by the user', (map) => map.emit('movestart', { originalEvent: {} })],
    ['the wheel', (map) => map.emit('wheel')],
  ])('is cancelled by %s', (_, interrupt) => {
    const { map, onClick } = setup();
    map.emit('click', click());
    vi.advanceTimersByTime(200);
    interrupt(map);
    vi.runAllTimers();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('is not cancelled by a movement that the application has started, such as following', () => {
    const { map, onClick } = setup();
    map.emit('click', click());
    map.emit('movestart');
    vi.runAllTimers();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('reports only the last of two quick clicks in different places', () => {
    const { map, onClick } = setup();
    map.emit('click', click());
    map.emit('click', click({ at: B }));
    vi.runAllTimers();
    expect(onClick).toHaveBeenCalledExactlyOnceWith(B);
  });

  it('is forgotten when the map is destroyed', () => {
    const { controller, map, onClick } = setup();
    map.emit('click', click());
    controller.destroy();
    expect(vi.getTimerCount()).toBe(0);
    vi.runAllTimers();
    expect(onClick).not.toHaveBeenCalled();
  });
});

it('passes errors on', () => {
  const { map, onError } = setup();
  const error = new Error('tile');
  map.emit('error', { error });
  expect(onError).toHaveBeenCalledWith(error);
});

it('resizes the map', () => {
  const { controller, map } = setup();
  controller.resize();
  expect(map.resize).toHaveBeenCalledTimes(1);
});

it('does nothing after destroy, whatever is called', () => {
  const { controller, map, onError, onFollowingStopped } = setup();
  controller.setFollowing(true);
  controller.destroy();
  expect(map.removed).toBe(true);
  controller.setStops([stop('x')], 'x');
  controller.setStart(A);
  controller.setRoute({ geometry: [A, B], waypoints: [] });
  controller.setUserPosition({ location: A, accuracyM: 20 });
  controller.setFollowing(true);
  controller.fitTo([A, B]);
  controller.centerOn(A);
  controller.resize();
  controller.destroy();
  map.emit('error', { error: new Error('tile') });
  expect(fake.FakeMarker.created).toBe(0);
  expect([...map.sources.values()].map(({ data }) => data)).toEqual([EMPTY, EMPTY, EMPTY]);
  for (const call of [map.easeTo, map.fitBounds, map.resize, onError, onFollowingStopped]) expect(call).not.toHaveBeenCalled();
});
