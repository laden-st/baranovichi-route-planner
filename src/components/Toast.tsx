import { createEffect, Show } from 'solid-js';
import { Icon } from './Icon.js';

const SHOWN_MS = 6000;

export interface ToastMessage {
  text: string;
  /** `run` must also replace or close the message. */
  action?: { label: string; run: () => void };
}

interface ToastProps {
  message: ToastMessage | null;
  onClose: () => void;
}

/** One message at a time: a new one takes the place of the old one and is shown for its own 6 seconds. */
export function Toast(props: ToastProps) {
  createEffect(
    () => props.message,
    (message) => {
      if (!message) return;
      const timer = setTimeout(() => props.onClose(), SHOWN_MS);
      return () => clearTimeout(timer);
    },
  );

  // The outer element is always in the page: screen readers announce only changes inside of a known `status`.
  return (
    <div class="toast-area" role="status">
      <Show when={props.message}>
        {(message) => (
          <div class="toast">
            <p>{message().text}</p>
            <Show when={message().action}>
              {(action) => (
                <button type="button" class="toast-action" onClick={() => action().run()}>
                  {action().label}
                </button>
              )}
            </Show>
            <button type="button" class="icon-button" aria-label="Закрыть сообщение" onClick={() => props.onClose()}>
              <Icon name="close" />
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}
