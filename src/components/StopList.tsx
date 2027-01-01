import { createEffect, createSignal, For, onSettled, Show } from 'solid-js';
import type { StopItem } from '../core/stops.js';
import { shortAddress } from '../services/address.js';
import type { AddressSuggestion } from '../types/address.js';
import { AddressSearch } from './AddressSearch.js';
import { startDragSort } from './drag-sort.js';
import { Icon } from './Icon.js';

interface StopListProps {
  stops: readonly StopItem[];
  selectedId: string | null;
  /** Text above a stop, by its id: the way to it from the previous one. */
  notes: ReadonlyMap<string, string>;
  /** The list is on the screen. */
  isVisible: boolean;
  onSelect: (stop: StopItem) => void;
  onToggle: (id: string) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onReorder: (from: number, to: number) => void;
  onEdit: (id: string, address: AddressSuggestion) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

/** Coordinates as a query would find nothing. */
const textToEdit = (address: AddressSuggestion) =>
  address.street ? shortAddress(address) : address.source === 'coordinates' ? '' : address.label;

export function StopList(props: StopListProps) {
  let list: HTMLOListElement | undefined;
  let clearButton: HTMLButtonElement | undefined;
  let keepButton: HTMLButtonElement | undefined;
  const [editingId, setEditingId] = createSignal<string | null>(null);
  // Goes back to false when the list changes or the panel closes: a question left open must not wait for the next visit.
  const [isConfirming, setConfirming] = createSignal(() => {
    void props.stops;
    void props.isVisible;
    return false;
  });

  const scrollerOf = (element: Element) => element.closest<HTMLElement>('.panel-body')!;
  const rowOf = (id: string) => list?.querySelector<HTMLElement>(`[data-id="${id}"]`);

  // Not `scrollIntoView`: while the panel is sliding in, it would also scroll the page sideways.
  createEffect(
    () => (props.isVisible ? props.selectedId : null),
    (id) => {
      const row = id && rowOf(id);
      if (!row) return;
      const scroller = scrollerOf(row);
      const view = scroller.getBoundingClientRect();
      const { top, bottom } = row.getBoundingClientRect();
      const distance = top < view.top ? top - view.top : Math.max(0, bottom - view.bottom);
      if (distance) scroller.scrollBy({ top: distance + Math.sign(distance) * 8 });
    },
  );

  let cancelDrag = () => {};
  onSettled(() => () => cancelDrag());
  // The list has changed by itself, for example the best order has arrived: the places under the finger are no longer the same.
  createEffect(
    () => props.stops,
    () => cancelDrag(),
    { defer: true },
  );

  function startDrag(event: PointerEvent, handle: HTMLElement): void {
    if (list) cancelDrag = startDragSort(event, handle, { list, scroller: scrollerOf(list), onDrop: props.onReorder });
  }

  /** The browser takes the focus away from a row that changes its place. */
  function move(button: HTMLButtonElement, id: string, index: number, delta: -1 | 1): void {
    props.onMove(index, delta);
    onSettled(() => (button.disabled ? rowOf(id)?.querySelector<HTMLElement>('.stop-address') : button)?.focus());
  }

  function stopEditing(id: string): void {
    setEditingId(null);
    onSettled(() => rowOf(id)?.querySelector<HTMLElement>('.stop-address')?.focus());
  }

  return (
    <>
      <Show
        when={props.stops.length}
        fallback={<p class="stops-empty">Пока нет ни одной точки. Найдите адрес или закройте список и нажмите нужное место на карте.</p>}
      >
        <ol ref={list} class="stops">
          <For each={props.stops} keyed={(stop) => stop.id}>
            {(stop, index) => (
              <li class={['stop', { 'is-selected': stop().id === props.selectedId, 'is-completed': stop().completed }]} data-id={stop().id}>
                <Show when={props.notes.get(stop().id)}>{(note) => <p class="stop-note">{note()}</p>}</Show>
                <div class="stop-card">
                  <Show
                    when={stop().id !== editingId()}
                    fallback={
                      <div
                        class="stop-editor"
                        onKeyDown={(event) => {
                          if (event.key !== 'Escape' || event.defaultPrevented) return;
                          event.preventDefault();
                          stopEditing(stop().id);
                        }}
                      >
                        <AddressSearch
                          label={`Новый адрес точки ${index() + 1}`}
                          initialText={textToEdit(stop().address)}
                          onSelect={(address) => {
                            const { id } = stop();
                            props.onEdit(id, address);
                            stopEditing(id);
                          }}
                        />
                        <button type="button" class="button" onClick={() => stopEditing(stop().id)}>
                          Отмена
                        </button>
                      </div>
                    }
                  >
                    {/* For the keyboard and screen readers there are the arrows. */}
                    <div class="stop-handle" aria-hidden="true" title="Перетащить" onPointerDown={(event) => startDrag(event, event.currentTarget)}>
                      <Icon name="grip" />
                    </div>
                    <button
                      type="button"
                      class="stop-address"
                      aria-current={stop().id === props.selectedId ? 'true' : undefined}
                      onClick={() => props.onSelect(stop())}
                    >
                      <span class="stop-number">
                        <Show when={stop().completed} fallback={index() + 1}>
                          <Icon name="check" />
                        </Show>
                      </span>
                      <span>{stop().address.label}</span>
                    </button>
                    <div class="stop-tools">
                      <label class="stop-done">
                        <input
                          type="checkbox"
                          aria-label={`Точка ${index() + 1} пройдена`}
                          checked={stop().completed}
                          onChange={() => props.onToggle(stop().id)}
                        />
                        <span aria-hidden="true">Пройдена</span>
                      </label>
                      <button
                        type="button"
                        class="icon-button"
                        aria-label={`Поднять точку ${index() + 1}`}
                        disabled={index() === 0}
                        onClick={(event) => move(event.currentTarget, stop().id, index(), -1)}
                      >
                        <Icon name="up" />
                      </button>
                      <button
                        type="button"
                        class="icon-button"
                        aria-label={`Опустить точку ${index() + 1}`}
                        disabled={index() === props.stops.length - 1}
                        onClick={(event) => move(event.currentTarget, stop().id, index(), 1)}
                      >
                        <Icon name="down" />
                      </button>
                      <button type="button" class="icon-button" aria-label={`Изменить адрес точки ${index() + 1}`} onClick={() => setEditingId(stop().id)}>
                        <Icon name="edit" />
                      </button>
                      <button type="button" class="icon-button" aria-label={`Удалить точку ${index() + 1}`} onClick={() => props.onRemove(stop().id)}>
                        <Icon name="close" />
                      </button>
                    </div>
                  </Show>
                </div>
              </li>
            )}
          </For>
        </ol>

        <div class="stops-clear">
          <Show
            when={isConfirming()}
            fallback={
              <button
                ref={clearButton}
                type="button"
                class="button"
                onClick={() => {
                  setConfirming(true);
                  onSettled(() => keepButton?.focus());
                }}
              >
                Очистить весь список
              </button>
            }
          >
            <p>Удалить все точки? Вернуть их будет нельзя.</p>
            <button type="button" class="button is-danger" onClick={() => props.onClear()}>
              Да, очистить
            </button>
            <button
              ref={keepButton}
              type="button"
              class="button"
              onClick={() => {
                setConfirming(false);
                onSettled(() => clearButton?.focus());
              }}
            >
              Отмена
            </button>
          </Show>
        </div>
      </Show>
    </>
  );
}
