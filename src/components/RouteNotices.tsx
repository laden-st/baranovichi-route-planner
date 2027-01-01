import { createEffect, createMemo, For, Show } from 'solid-js';
import { describeSnaps } from '../core/route-view.js';
import type { PlannerState } from '../services/planner.js';
import { Icon } from './Icon.js';

interface RouteNoticesProps {
  plan: PlannerState;
  onRetry: () => void;
  onOptimize: () => void;
  onHideModeHint: () => void;
  onRestoreOrder: () => void;
}

/** Everything that has to be said about the route: errors, warnings and the result of the optimization. */
export function RouteNotices(props: RouteNoticesProps) {
  let root!: HTMLDivElement;
  const snaps = createMemo(() => {
    const { route, stops, start } = props.plan;
    return route ? describeSnaps(route, stops, start) : [];
  });
  // The buttons are at the bottom of the panel, and the list can be scrolled far from the answer to them.
  const answer = createMemo(() => props.plan.error ?? props.plan.summary);
  createEffect(
    () => answer(),
    (hasAnswer) => {
      const body = root.closest('.panel-body');
      // Not under the hands of someone who is editing or dragging.
      if (hasAnswer && !body?.querySelector('.stop-editor, [data-sorting]')) body?.scrollTo({ top: 0 });
    },
  );
  /** The optimizer has already said so about the order. */
  const isReserveRoute = () => props.plan.route?.response.provider === 'ors' && !props.plan.summary;

  return (
    <div ref={root} class="notices">
      <Show when={props.plan.error}>
        {(error) => (
          <div class="notice is-error" role="alert">
            <p>{error().text}</p>
            <Show when={error().canRetry}>
              <button type="button" class="button" onClick={() => props.onRetry()}>
                Повторить
              </button>
            </Show>
          </div>
        )}
      </Show>

      <Show when={props.plan.isModeHintShown}>
        <div class="notice has-close" role="status">
          <p>Режим изменён — пересчитать оптимальный порядок?</p>
          <button type="button" class="button" onClick={() => props.onOptimize()}>
            Оптимизировать
          </button>
          <button type="button" class="icon-button" aria-label="Оставить порядок" onClick={() => props.onHideModeHint()}>
            <Icon name="close" />
          </button>
        </div>
      </Show>

      <Show when={props.plan.summary || props.plan.previousStops}>
        <div class="notice is-result" role="status">
          <For each={props.plan.summary}>{(line) => <p>{line}</p>}</For>
          <Show when={props.plan.previousStops}>
            <button type="button" class="button" onClick={() => props.onRestoreOrder()}>
              Вернуть прежний порядок
            </button>
          </Show>
        </div>
      </Show>

      <Show when={snaps().length || isReserveRoute()}>
        <div class="notice is-warning" role="status">
          <For each={snaps()}>{(line) => <p>{line}</p>}</For>
          <Show when={isReserveRoute()}>
            <p>Маршрут построен резервным сервисом ORS</p>
          </Show>
        </div>
      </Show>
    </div>
  );
}
