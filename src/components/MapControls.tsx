import { Show } from 'solid-js';
import { formatSpeed } from '../core/format.js';
import type { GeoPosition, GeoProblem } from '../services/geolocation.js';
import { Icon } from './Icon.js';

interface MapControlsProps {
  position: GeoPosition | null;
  /** Shown above the map until it is closed. */
  gpsProblem: GeoProblem | null;
  isFollowing: boolean;
  canShowRoute: boolean;
  isSpeedShown: boolean;
  onLocate: () => void;
  onShowRoute: () => void;
  onExplainSpeed: () => void;
  onRetryGps: () => void;
  onHideGpsProblem: () => void;
}

/** Buttons and labels above the map, besides the zoom buttons of MapLibre. */
export function MapControls(props: MapControlsProps) {
  return (
    <>
      <div class="map-buttons">
        <button
          type="button"
          class={['map-button', { 'is-active': props.isFollowing }]}
          aria-label="Где я: следовать за мной"
          aria-pressed={props.isFollowing ? 'true' : 'false'}
          onClick={() => props.onLocate()}
        >
          <Icon name="locate" />
        </button>
        <Show when={props.canShowRoute}>
          <button type="button" class="map-button" aria-label="Весь маршрут" title="Весь маршрут" onClick={() => props.onShowRoute()}>
            <Icon name="fit" />
          </button>
        </Show>
      </div>

      <Show when={props.gpsProblem}>
        {(details) => (
          <div class="gps-problem" role="status">
            <p>{details().message} Маршрут можно строить и без GPS.</p>
            <button type="button" class="button" onClick={() => props.onRetryGps()}>
              Повторить
            </button>
            <button type="button" class="icon-button" aria-label="Закрыть сообщение о GPS" onClick={() => props.onHideGpsProblem()}>
              <Icon name="close" />
            </button>
          </div>
        )}
      </Show>

      <Show when={props.isSpeedShown && props.position}>
        {(position) => (
          <button
            type="button"
            class="speed"
            aria-label={`Скорость: ${position().speedKmh === null ? 'неизвестна' : formatSpeed(position().speedKmh)}. Подробнее`}
            onClick={() => props.onExplainSpeed()}
          >
            {formatSpeed(position().speedKmh)}
          </button>
        )}
      </Show>
    </>
  );
}
