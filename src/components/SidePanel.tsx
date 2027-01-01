import { createEffect, type Element } from 'solid-js';
import { MAX_STOPS } from '../core/stops.js';
import { Icon } from './Icon.js';

interface SidePanelProps {
  isOpen: boolean;
  count: number;
  /** Stays in place above the scrolled part. */
  search: Element;
  /** Stays in place below the scrolled part. */
  route: Element;
  /** The scrolled part. */
  children: Element;
  onToggle: (isOpen: boolean) => void;
}

/** The menu button and the panel that it opens above the map. */
export function SidePanel(props: SidePanelProps) {
  let menuButton!: HTMLButtonElement;
  let panel!: HTMLElement;

  // `defer`: nothing has to be focused when the page opens.
  createEffect(
    () => props.isOpen,
    (isOpen) => (isOpen ? panel : menuButton).focus({ preventScroll: true }),
    { defer: true },
  );

  return (
    <>
      <button
        ref={menuButton}
        type="button"
        class="menu-button"
        aria-label={`Открыть список точек, сейчас ${props.count}`}
        aria-controls="panel"
        aria-expanded={props.isOpen ? 'true' : 'false'}
        inert={props.isOpen}
        onClick={() => props.onToggle(true)}
      >
        <Icon name="menu" />
        <span class={['menu-badge', { 'is-empty': !props.count }]}>{props.count}</span>
      </button>

      <div class={['backdrop', { 'is-open': props.isOpen }]} onClick={() => props.onToggle(false)} />

      <aside ref={panel} id="panel" class={['panel', { 'is-open': props.isOpen }]} aria-label="Точки маршрута" tabindex="-1" inert={!props.isOpen}>
        <header class="panel-header">
          <h1>Точки маршрута</h1>
          <span class="panel-count">
            {props.count} из {MAX_STOPS}
          </span>
          <button type="button" class="icon-button" aria-label="Закрыть список точек" onClick={() => props.onToggle(false)}>
            <Icon name="close" />
          </button>
        </header>
        {props.search}
        <div class="panel-body">
          {props.children}
          <footer class="panel-credits">
            <a href="/data/baranovichi-addresses.json" target="_blank">
              База адресов
            </a>
            {': '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
              © OpenStreetMap contributors
            </a>
            {', '}
            <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">
              ODbL
            </a>
          </footer>
        </div>
        {props.route}
      </aside>
    </>
  );
}
