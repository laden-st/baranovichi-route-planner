import { createUniqueId, For } from 'solid-js';

interface SegmentedProps<Value extends string> {
  /** Name of the group for screen readers. */
  label: string;
  options: readonly { value: Value; label: string; isDisabled?: boolean }[];
  value: Value;
  disabled?: boolean;
  onChange: (value: Value) => void;
}

/** A choice of one from two or three, all visible. Radio buttons inside, so the arrow keys work. */
export function Segmented<Value extends string>(props: SegmentedProps<Value>) {
  const name = createUniqueId();
  return (
    <fieldset class="segmented" disabled={props.disabled}>
      <legend class="visually-hidden">{props.label}</legend>
      <For each={props.options} keyed={({ value }) => value}>
        {(option) => (
          <label>
            <input
              type="radio"
              class="visually-hidden"
              name={name}
              checked={option().value === props.value}
              disabled={option().isDisabled}
              onChange={() => props.onChange(option().value)}
            />
            <span>{option().label}</span>
          </label>
        )}
      </For>
    </fieldset>
  );
}
