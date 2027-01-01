import { createEffect, createSignal, createUniqueId, For, onSettled, Show } from 'solid-js';
import { MIN_QUERY, searchAddresses } from '../services/address.js';
import { ApiClientError } from '../services/api.js';
import { createDebouncedTask } from '../services/debounce.js';
import type { AddressSuggestion } from '../types/address.js';
import type { GeocodeScope } from '../types/api.js';
import { Segmented } from './Segmented.js';

const DELAY_MS = 400;
const SCOPES: readonly { value: GeocodeScope; label: string }[] = [
  { value: 'city', label: 'Барановичи' },
  { value: 'country', label: 'Беларусь' },
];

interface AddressSearchProps {
  /** Name of the field for screen readers. */
  label: string;
  /** Text to begin with. The field takes the focus when it is given. */
  initialText?: string;
  /** Why nothing can be added now. The field is disabled while it is set. */
  disabledReason?: string | null;
  /** Called only with an address chosen from the list, never with typed text. */
  onSelect: (address: AddressSuggestion) => void;
}

interface Results {
  items: readonly AddressSuggestion[];
  /** Shown instead of the addresses: searching, nothing found, or an error. */
  note: string | null;
}
const NOTHING: Results = { items: [], note: null };

export function AddressSearch(props: AddressSearchProps) {
  const id = createUniqueId();
  const optionId = (index: number) => `${id}-option-${index}`;
  let root!: HTMLDivElement;
  let input!: HTMLInputElement;

  const [text, setText] = createSignal(() => props.initialText ?? '');
  const [scope, setScope] = createSignal<GeocodeScope>('city');
  const [results, setResults] = createSignal<Results>(NOTHING);
  const [isSearching, setSearching] = createSignal(false);
  const [isExpanded, setExpanded] = createSignal(false);
  /** Highlighted with the arrow keys; -1 is none. */
  const [active, setActive] = createSignal(-1);
  const [isHintShown, setHintShown] = createSignal(false);

  const isOpen = () => isExpanded() && !props.disabledReason && (results().items.length > 0 || results().note !== null);

  const task = createDebouncedTask(DELAY_MS);

  function search(query: string, where: GeocodeScope, start: 'schedule' | 'runNow' = 'schedule'): void {
    setActive(-1);
    setExpanded(true);
    if (query.trim().length < MIN_QUERY) {
      task.cancel();
      setSearching(false);
      setResults(NOTHING);
      return;
    }
    setSearching(true);
    // The previous addresses stay, only paler: otherwise the list would blink with every letter.
    setResults(({ items }) => ({ items, note: items.length ? null : 'Поиск…' }));
    task[start](async (signal) => {
      let found: Results;
      try {
        const items = await searchAddresses(query, { scope: where, signal });
        found = { items, note: items.length ? null : 'Ничего не найдено. Измените запрос или нажмите нужное место на карте.' };
      } catch (error) {
        signal.throwIfAborted();
        found = { items: [], note: error instanceof ApiClientError ? error.message : 'Поиск не удался. Попробуйте ещё раз.' };
      }
      signal.throwIfAborted();
      setSearching(false);
      setActive(-1);
      setResults(found);
    });
  }

  function choose(address: AddressSuggestion): void {
    task.cancel();
    setSearching(false);
    setText('');
    setResults(NOTHING);
    setActive(-1);
    setHintShown(false);
    props.onSelect(address);
  }

  function highlight(step: 1 | -1): void {
    // One more place than there are addresses: from the last one the highlight returns to the field.
    const places = results().items.length + 1;
    const next = ((active() + 1 + step + places) % places) - 1;
    setExpanded(true);
    setActive(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
  }

  function pressEnter(): void {
    const chosen = isOpen() ? results().items[active()] : undefined;
    if (chosen) return choose(chosen);
    if (!text().trim()) return;
    setHintShown(true);
    setExpanded(true);
    // There is nothing to choose from: the text of an edited address, or the last search has failed.
    if (!isSearching() && !results().items.length) search(text(), scope(), 'runNow');
  }

  function onKeyDown(event: KeyboardEvent): void {
    // Enter and arrows belong to the keyboard while it is composing a word.
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      pressEnter();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlight(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Escape' && isOpen()) {
      // Marks the key as used, so that it closes only the list and not the whole panel.
      event.preventDefault();
      setExpanded(false);
    }
  }

  // While an address is edited, the field is somewhere in the list, and on a phone the keyboard would cover the answers.
  createEffect(
    () => isOpen() && results(),
    (shown) => {
      if (shown) root.scrollIntoView({ block: 'start' });
    },
  );

  onSettled(() => {
    if (props.initialText !== undefined) {
      input.focus();
      input.select();
    }
    const closeOutside = ({ target }: PointerEvent) => {
      if (!root.contains(target as Node)) setExpanded(false);
    };
    window.addEventListener('pointerdown', closeOutside);
    return () => {
      window.removeEventListener('pointerdown', closeOutside);
      task.cancel();
    };
  });

  return (
    <div
      ref={root}
      class="search"
      onFocusOut={({ relatedTarget }) => {
        // Only for Tab. Without `relatedTarget` the phone has just hidden its keyboard, and the list must stay.
        if (relatedTarget && !root.contains(relatedTarget as Node)) setExpanded(false);
      }}
    >
      <input
        ref={input}
        type="text"
        class="search-input"
        role="combobox"
        aria-label={props.label}
        aria-autocomplete="list"
        aria-expanded={isOpen() ? 'true' : 'false'}
        aria-controls={`${id}-list`}
        aria-activedescendant={active() >= 0 ? optionId(active()) : undefined}
        aria-describedby={`${id}-hint`}
        placeholder={props.disabledReason ?? 'Улица и дом'}
        disabled={Boolean(props.disabledReason)}
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="search"
        value={text()}
        onInput={(event) => {
          const typed = event.currentTarget.value;
          setText(typed);
          setHintShown(false);
          search(typed, scope());
        }}
        onFocus={() => setExpanded(true)}
        onKeyDown={onKeyDown}
      />
      <p id={`${id}-hint`} class="search-hint" role="alert">
        {isHintShown() ? 'Выберите адрес из выпадающего списка' : ''}
      </p>
      <Segmented
        label="Где искать"
        options={SCOPES}
        value={scope()}
        disabled={Boolean(props.disabledReason)}
        onChange={(value) => {
          setScope(value);
          search(text(), value, 'runNow');
        }}
      />

      <div class="search-results" hidden={!isOpen()}>
        <Show when={results().note}>
          <p class="search-note" role="status">
            {results().note}
          </p>
        </Show>
        {/* Pressing the mouse button must not take the focus away from the field. */}
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Найденные адреса"
          aria-busy={isSearching() ? 'true' : 'false'}
          onMouseDown={(event) => event.preventDefault()}
        >
          <For each={results().items}>
            {(address, index) => (
              <li id={optionId(index())} role="option" aria-selected={index() === active() ? 'true' : 'false'} onClick={() => choose(address)}>
                {address.label}
              </li>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}
