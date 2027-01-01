import { Show } from 'solid-js';
import { formatDistance, formatDuration } from '../core/format.js';
import { activeRoutingStops, isRouteCurrent } from '../core/route-view.js';
import type { PlannerState } from '../services/planner.js';
import type { TravelMode } from '../types/geo.js';
import { Segmented } from './Segmented.js';

const MODES: readonly { value: TravelMode; label: string }[] = [
  { value: 'foot-walking', label: 'Пешком' },
  { value: 'cycling-regular', label: 'Велосипед' },
  { value: 'driving-car', label: 'Машина' },
];

interface RouteBarProps {
  plan: PlannerState;
  /** What has to be done before a route can be built. null: there are enough points. */
  missing: string | null;
  onMode: (mode: TravelMode) => void;
  onBuild: () => void;
  onOptimize: () => void;
  onShowRoute: () => void;
}

/** Always visible at the bottom of the panel. Its height is fixed: see `--route-bar` in app.css. */
export function RouteBar(props: RouteBarProps) {
  /** The totals, only when they are about the list as it is now. */
  const totals = () => {
    const { route, stops, start, mode } = props.plan;
    return route && isRouteCurrent(route, activeRoutingStops(stops, start), mode) ? route.response : null;
  };
  const status = () => {
    const { activity, route, isWanted } = props.plan;
    if (activity === 'optimizing') return 'Ищем лучший порядок…';
    if (activity !== 'idle') return route ? 'Обновляем маршрут…' : 'Строим маршрут…';
    if (props.missing) return props.missing;
    return isWanted ? (route ? 'Маршрут не обновлён' : 'Маршрут не построен') : null;
  };
  const isBusy = () => props.plan.activity !== 'idle';

  return (
    <section class="route-bar" aria-label="Маршрут">
      <Segmented label="Способ передвижения" options={MODES} value={props.plan.mode} onChange={props.onMode} />
      <div class="route-row">
        <Show
          when={!isBusy() && totals()}
          fallback={
            <>
              <Show when={!props.plan.isWanted || (!isBusy() && !props.plan.error)}>
                <button type="button" class="button is-primary" disabled={props.missing !== null || isBusy()} onClick={() => props.onBuild()}>
                  Построить маршрут
                </button>
              </Show>
              <Show when={status()}>
                <p class={['route-status', { 'is-busy': isBusy() }]} role="status">
                  {status()}
                </p>
              </Show>
            </>
          }
        >
          {(route) => (
            <button type="button" class="route-totals" onClick={() => props.onShowRoute()}>
              <strong>
                {formatDistance(route().totalDistanceM)} · {formatDuration(route().totalDurationS)}
              </strong>
              <span>Показать весь маршрут</span>
            </button>
          )}
        </Show>
        <Show when={!props.missing}>
          <button type="button" class="button" disabled={props.plan.activity === 'optimizing'} onClick={() => props.onOptimize()}>
            Оптимизировать
          </button>
        </Show>
      </div>
    </section>
  );
}
