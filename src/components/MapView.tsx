import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { MAX_STOPS, type StopItem } from '../core/stops.js';
import type { MapController, UserPosition } from '../map/controller.js';
import { loadPatchedDarkStyle } from '../map/style.js';
import { coordinatesSuggestion, reverseAddress } from '../services/address.js';
import { ApiClientError } from '../services/api.js';
import { createDebouncedTask } from '../services/debounce.js';
import type { AddressSuggestion } from '../types/address.js';
import type { DirectionsResponse } from '../types/api.js';
import { BELARUS_BBOX, isInside, type LngLat } from '../types/geo.js';

export const STOPS_LIMIT_TEXT = `Достигнут лимит ${MAX_STOPS} точек`;

/** So that nothing of the route is under the buttons, the speed and the attribution. */
const FIT_PADDING = { top: 80, right: 72, bottom: 110, left: 40 };

interface MapViewProps {
  stops: readonly StopItem[];
  selectedId: string | null;
  /** The place to show. A new object each time, so that the map returns to the same place after it was moved. */
  target: { location: LngLat } | null;
  route: DirectionsResponse | null;
  /** The start of the route that is not in the list. */
  start: LngLat | null;
  userPosition: UserPosition | null;
  isFollowing: boolean;
  /** The user has moved the map, or the whole route was shown. */
  onFollowingStopped: () => void;
  /** All the places to show at once. A new object each time, like `target`. */
  fitRequest: { points: readonly LngLat[] } | null;
  /** The address of the tapped place. Returns false when it was not added. */
  onAdd: (address: AddressSuggestion) => boolean;
  onMarkerClick: (id: string) => void;
  onNotify: (text: string) => void;
}

interface MapProblem {
  text: string;
  canRetry: boolean;
}

/** The map fills its parent. Without it, for example when there is no WebGL2, the list of addresses still works. */
export function MapView(props: MapViewProps) {
  let container!: HTMLDivElement;
  const [map, setMap] = createSignal<MapController | null>(null);
  const [problem, setProblem] = createSignal<MapProblem | null>(null);
  const [isLooking, setLooking] = createSignal(false);
  const lookup = createDebouncedTask(0);

  function addPoint(point: LngLat): void {
    if (props.stops.length >= MAX_STOPS) return props.onNotify(STOPS_LIMIT_TEXT);
    if (!isInside(point, BELARUS_BBOX)) return props.onNotify('Эта точка за пределами Беларуси, маршрута к ней не будет.');
    setLooking(true);
    // Another tap cancels the search for the previous one.
    lookup.runNow(async (signal) => {
      let address: AddressSuggestion;
      let warning: string | null = null;
      try {
        address = await reverseAddress(point, { signal });
      } catch (error) {
        signal.throwIfAborted();
        address = coordinatesSuggestion(point);
        const reason = error instanceof ApiClientError ? error.message : 'Не удалось узнать адрес.';
        warning = `${reason} Точка добавлена по координатам.`;
      }
      signal.throwIfAborted();
      setLooking(false);
      if (props.onAdd(address) && warning) props.onNotify(warning);
    });
  }

  let removeMap = () => {};
  const closing = new AbortController();

  async function load(): Promise<void> {
    setProblem(null);
    const { signal } = closing;
    try {
      // maplibre-gl is large: it comes in a chunk of its own, together with the style and not after it.
      const [{ createMapController }, style] = await Promise.all([import('../map/controller.js'), loadPatchedDarkStyle(signal)]);
      if (signal.aborted) return;
      let controller: MapController;
      try {
        controller = createMapController({
          container,
          style,
          onClick: addPoint,
          onMarkerClick: (id) => props.onMarkerClick(id),
          onFollowingStopped: () => props.onFollowingStopped(),
        });
      } catch {
        return void setProblem({ text: 'Карта не работает в этом браузере: нужна поддержка WebGL2. Список адресов доступен.', canRetry: false });
      }
      removeMap = () => controller.destroy();
      setMap(controller);
    } catch {
      if (signal.aborted) return;
      setProblem({ text: 'Не удалось загрузить карту. Проверьте подключение к интернету. Список адресов доступен.', canRetry: true });
    }
  }

  onSettled(() => {
    void load();
    return () => {
      closing.abort();
      lookup.cancel();
      removeMap();
    };
  });

  createEffect(
    () => ({ controller: map(), stops: props.stops, selectedId: props.selectedId }),
    ({ controller, stops, selectedId }) => {
      const markers = stops.map(({ id, completed, address: { label, location } }) => ({ id, completed, label, location }));
      controller?.setStops(markers, selectedId);
    },
  );

  createEffect(
    () => ({ controller: map(), route: props.route }),
    ({ controller, route }) => controller?.setRoute(route),
  );

  createEffect(
    () => ({ controller: map(), start: props.start }),
    ({ controller, start }) => controller?.setStart(start),
  );

  createEffect(
    () => ({ controller: map(), position: props.userPosition }),
    ({ controller, position }) => controller?.setUserPosition(position),
  );

  createEffect(
    () => ({ controller: map(), isFollowing: props.isFollowing }),
    ({ controller, isFollowing }) => controller?.setFollowing(isFollowing),
  );

  createEffect(
    () => ({ controller: map(), target: props.target }),
    ({ controller, target }) => {
      if (target) controller?.centerOn(target.location);
    },
  );

  createEffect(
    () => ({ controller: map(), request: props.fitRequest }),
    ({ controller, request }) => {
      if (request) controller?.fitTo(request.points, FIT_PADDING);
    },
  );

  return (
    <>
      <div ref={container} class="map" />
      <Show when={!map() && !problem()}>
        <p class="map-status" role="status">
          Загружаем карту…
        </p>
      </Show>
      <Show when={isLooking()}>
        <p class="map-status is-delayed" role="status">
          Определяем адрес…
        </p>
      </Show>
      <Show when={problem()}>
        {(details) => (
          <div class="map-problem" role="alert">
            <p>{details().text}</p>
            <Show when={details().canRetry}>
              <button type="button" class="button" onClick={() => void load()}>
                Повторить
              </button>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
