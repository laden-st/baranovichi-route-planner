import { Show } from 'solid-js';
import { formatDistance } from '../core/format.js';
import type { GeoPosition, GeoProblem } from '../services/geolocation.js';
import { Segmented } from './Segmented.js';

export type StartSource = 'gps' | 'list';
export type StartPolicy = 'free' | 'fixed-first';

interface RouteOptionsProps {
  source: StartSource;
  policy: StartPolicy;
  /** There is a GPS position, now or saved as the start of the route. */
  canUseGps: boolean;
  position: GeoPosition | null;
  gpsProblem: GeoProblem | null;
  /** The route begins at a saved GPS position. */
  hasGpsStart: boolean;
  isSpeedShown: boolean;
  /** null: this browser cannot keep the screen on. */
  isScreenKeptOn: boolean | null;
  onSource: (source: StartSource) => void;
  onPolicy: (policy: StartPolicy) => void;
  onUpdateStart: () => void;
  onSpeedShown: (isShown: boolean) => void;
  onScreenKeptOn: (isOn: boolean) => void;
}

/** Where the route starts, and the settings. */
export function RouteOptions(props: RouteOptionsProps) {
  const gpsNote = () => {
    if (!props.canUseGps) return props.gpsProblem?.message ?? 'Ждём сигнал GPS. Пока маршрут начинается с точки из списка.';
    const accuracy = props.position?.accuracyM;
    return accuracy ? `Точность GPS ±${formatDistance(accuracy)}` : null;
  };

  return (
    <>
      <section class="options" aria-label="Начало маршрута">
        <h2>Начало маршрута</h2>
        <Segmented
          label="Откуда начать"
          options={[
            { value: 'gps', label: 'От моего местоположения', isDisabled: !props.canUseGps },
            { value: 'list', label: 'Из списка' },
          ]}
          value={props.source}
          onChange={props.onSource}
        />
        <Show when={props.source === 'list'}>
          <Segmented
            label="Первая точка при оптимизации"
            options={[
              { value: 'free', label: 'Свободный порядок' },
              { value: 'fixed-first', label: 'Зафиксировать №1' },
            ]}
            value={props.policy}
            onChange={props.onPolicy}
          />
        </Show>
        <Show when={gpsNote()}>
          <p class="options-note">{gpsNote()}</p>
        </Show>
        <Show when={props.hasGpsStart && props.position}>
          <button type="button" class="button" onClick={() => props.onUpdateStart()}>
            Обновить старт по GPS
          </button>
        </Show>
      </section>

      <details class="options">
        <summary>Настройки</summary>
        <label class="options-check">
          <input type="checkbox" checked={props.isSpeedShown} onChange={(event) => props.onSpeedShown(event.currentTarget.checked)} />
          Показывать скорость
        </label>
        <Show when={props.isScreenKeptOn !== null}>
          <label class="options-check">
            <input
              type="checkbox"
              checked={props.isScreenKeptOn === true}
              onChange={(event) => props.onScreenKeptOn(event.currentTarget.checked)}
            />
            Не гасить экран
          </label>
        </Show>
        <p class="options-note">
          Координаты точек и место старта по GPS отправляются во внешние сервисы маршрутов Valhalla и OpenRouteService. Приложение не сохраняет
          ваше местоположение и не записывает его в журналы.
        </p>
      </details>
    </>
  );
}
