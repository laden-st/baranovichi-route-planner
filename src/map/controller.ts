import { MapLibreMap, Marker, NavigationControl, setWorkerUrl, type GeoJSONSource, type PaddingOptions, type StyleSpecification } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { RouteWaypoint } from '../types/api.js';
import { BARANOVICHI_CENTER, type LngLat } from '../types/geo.js';
import { buildAccuracyPolygon, buildRouteFeature, buildSnapConnectors, computeBounds } from './geo-helpers.js';
import './map.css';
import { addOverlays, EMPTY, OVERLAY, type OverlayName } from './overlays.js';

// This module brings the whole of maplibre-gl with it. Load it with `import('.../map/controller.js')` to keep it in its own chunk.

// Without this the production build fails with "Worker failed to load".
setWorkerUrl(workerUrl);

const START_ZOOM = 13;
const FOLLOW_ZOOM = 16;
const MAX_FIT_ZOOM = 16;
const FOLLOW_MS = 600;
/** A click waits this long in case it is the first half of a double click or the beginning of a gesture. */
const CLICK_DELAY_MS = 260;

/** Takes the place of the link to MapLibre. OpenFreeMap, OpenMapTiles and OSM come from the description of the tiles. */
const ROUTING_ATTRIBUTION = '© openrouteservice by HeiGIT | Valhalla';

const LOCALE = {
  'AttributionControl.ToggleAttribution': 'Показать источники данных',
  'Map.Title': 'Карта',
  'Marker.Title': 'Метка на карте',
  'NavigationControl.ZoomIn': 'Приблизить',
  'NavigationControl.ZoomOut': 'Отдалить',
};

export interface MapStop {
  id: string;
  location: LngLat;
  /** For screen readers and the tooltip. */
  label: string;
  completed: boolean;
}

export interface UserPosition {
  location: LngLat;
  /** Radius of the circle around the position; no circle when unknown. */
  accuracyM: number | null;
}

export interface MapControllerOptions {
  container: HTMLElement;
  /** From `loadPatchedDarkStyle`. */
  style: StyleSpecification;
  /** A single click or tap on the map itself, not on a marker. Comes with a small delay: a double click must not count. */
  onClick?: (point: LngLat) => void;
  onMarkerClick?: (stopId: string) => void;
  /** Following stopped without `setFollowing(false)`: the user moved the map, or `fitTo` was called. */
  onFollowingStopped?: () => void;
  /** Tiles, fonts or style problems. The map keeps working. */
  onError?: (error: { message: string }) => void;
}

/**
 * Everything can be called before the map has loaded: the data appears as soon as it does.
 * After `destroy()` every method does nothing.
 */
export interface MapController {
  /** Markers 1..N in the order of the array. The selected one is larger and above the others. */
  setStops(stops: readonly MapStop[], selectedId?: string | null): void;
  /** The start that is not in the list of stops, e.g. the GPS position for which the route was built. */
  setStart(location: LngLat | null): void;
  /** `waypoints` are for the dashed lines to the road. null removes the route. */
  setRoute(route: { geometry: readonly LngLat[]; waypoints: readonly RouteWaypoint[] } | null): void;
  /** The blue dot. While following, the map moves with it. */
  setUserPosition(position: UserPosition | null): void;
  setFollowing(following: boolean): void;
  /** Shows all the points at once. Stops following, otherwise the next GPS position would move the map back. */
  fitTo(points: readonly LngLat[], padding?: number | PaddingOptions): void;
  /** Keeps the zoom when it is not given. Stops following, like `fitTo`. */
  centerOn(location: LngLat, zoom?: number): void;
  /** Only for changes of size that MapLibre cannot notice: it watches the container itself. */
  resize(): void;
  destroy(): void;
}

/** Throws when the browser has no WebGL2. */
export function createMapController({
  container,
  style,
  onClick,
  onMarkerClick,
  onFollowingStopped,
  onError,
}: MapControllerOptions): MapController {
  let destroyed = false;
  const map = new MapLibreMap({
    container,
    style: addOverlays(style),
    center: toTuple(BARANOVICHI_CENTER),
    zoom: START_ZOOM,
    locale: LOCALE,
    attributionControl: { compact: true, customAttribution: ROUTING_ATTRIBUTION },
    // North is always up: a planner does not need rotation, and it is easy to trigger by accident on a phone.
    dragRotate: false,
    touchPitch: false,
    maxPitch: 0,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

  // ---------- lines and the accuracy circle ----------

  const data: Record<OverlayName, GeoJSON.GeoJSON> = { accuracy: EMPTY, route: EMPTY, connectors: EMPTY };

  // Until the style has loaded there is no source: the data waits for 'style.load'.
  const draw = (name: OverlayName) => void map.getSource<GeoJSONSource>(OVERLAY[name])?.setData(data[name]);

  function setData(name: OverlayName, value: GeoJSON.GeoJSON): void {
    data[name] = value;
    draw(name);
  }

  // Also fires when the browser has taken the WebGL context away and given it back.
  map.on('style.load', () => (Object.keys(data) as OverlayName[]).forEach(draw));

  // ---------- events ----------

  let following = false;
  let user: { position: UserPosition; marker: Marker } | null = null;

  function stopFollowing(): void {
    if (!following) return;
    following = false;
    onFollowingStopped?.();
  }

  let clickTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelClick = () => clearTimeout(clickTimer);

  function onGesture(): void {
    cancelClick();
    stopFollowing();
  }

  // Only movements made by the user have `originalEvent`. A single step of the mouse wheel is an exception:
  // MapLibre 6.23.1 loses its event, so the wheel has a listener of its own.
  map.on('movestart', ({ originalEvent }) => {
    if (originalEvent) onGesture();
  });
  map.on('wheel', onGesture);

  map.on('click', ({ lngLat, originalEvent }) => {
    cancelClick();
    const onMarker = originalEvent.target instanceof Element && originalEvent.target.closest('.maplibregl-marker');
    // The second click of a double click only zooms the map.
    if (onMarker || originalEvent.detail > 1) return;
    const { lng, lat } = lngLat.wrap();
    clickTimer = setTimeout(() => onClick?.([lng, lat]), CLICK_DELAY_MS);
  });
  map.on('dblclick', cancelClick);

  // Without a listener MapLibre prints errors to the console with tile addresses, which reveal the place on the map.
  map.on('error', ({ error }) => {
    if (!destroyed) onError?.(error);
  });

  // ---------- markers ----------

  const stopMarkers = new Map<string, Marker>();
  let startMarker: Marker | null = null;

  const showMarker = (element: HTMLElement, className: string, title: string, location: LngLat) => {
    element.className = className;
    describe(element, title);
    return new Marker({ element }).setLngLat(toTuple(location)).addTo(map);
  };

  const addMarker = (className: string, title: string, location: LngLat) => {
    const element = document.createElement('div');
    element.setAttribute('role', 'img');
    return showMarker(element, className, title, location);
  };

  const addStopMarker = (id: string, title: string, location: LngLat) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.addEventListener('click', () => onMarkerClick?.(id));
    return showMarker(element, 'map-stop', title, location);
  };

  function follow(): void {
    if (!following || !user) return;
    map.easeTo({ center: toTuple(user.position.location), zoom: Math.max(map.getZoom(), FOLLOW_ZOOM), duration: FOLLOW_MS });
  }

  return {
    setStops(stops, selectedId = null) {
      if (destroyed) return;
      const ids = new Set(stops.map(({ id }) => id));
      for (const [id, marker] of stopMarkers) {
        if (ids.has(id)) continue;
        marker.remove();
        stopMarkers.delete(id);
      }
      stops.forEach(({ id, location, label, completed }, i) => {
        const title = `Точка ${i + 1}: ${label}${completed ? ' (пройдена)' : ''}`;
        const marker = stopMarkers.get(id) ?? addStopMarker(id, title, location);
        stopMarkers.set(id, marker);
        marker.setLngLat(toTuple(location));
        const element = marker.getElement();
        element.textContent = `${i + 1}`;
        element.classList.toggle('is-completed', completed);
        element.classList.toggle('is-selected', id === selectedId);
        describe(element, title);
      });
    },

    setStart(location) {
      if (destroyed) return;
      startMarker?.remove();
      startMarker = location && addMarker('map-start', 'Старт (GPS)', location);
      if (startMarker) startMarker.getElement().textContent = 'С';
    },

    setRoute(route) {
      if (destroyed) return;
      setData('route', buildRouteFeature(route?.geometry ?? []));
      setData('connectors', buildSnapConnectors(route?.waypoints ?? []));
    },

    setUserPosition(position) {
      if (destroyed) return;
      setData('accuracy', (position && buildAccuracyPolygon(position.location, position.accuracyM ?? 0)) ?? EMPTY);
      if (position) {
        const marker = user?.marker ?? addMarker('map-user', 'Вы здесь', position.location);
        marker.setLngLat(toTuple(position.location));
        user = { position, marker };
        follow();
      } else {
        user?.marker.remove();
        user = null;
      }
    },

    setFollowing(value) {
      if (destroyed) return;
      following = value;
      follow();
    },

    fitTo(points, padding = 48) {
      const bounds = computeBounds(points);
      if (destroyed || !bounds) return;
      stopFollowing();
      map.fitBounds([toTuple(bounds[0]), toTuple(bounds[1])], { padding, maxZoom: MAX_FIT_ZOOM });
    },

    centerOn(location, zoom) {
      if (destroyed) return;
      stopFollowing();
      map.easeTo({ center: toTuple(location), zoom: zoom ?? map.getZoom() });
    },

    resize() {
      if (!destroyed) map.resize();
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelClick();
      map.remove();
    },
  };
}

/** MapLibre wants an array that it may change. */
const toTuple = ([lng, lat]: LngLat): [number, number] => [lng, lat];

function describe(element: HTMLElement, title: string): void {
  element.title = title;
  element.setAttribute('aria-label', title);
}
