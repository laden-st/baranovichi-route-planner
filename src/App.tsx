import { createMemo, createSignal, onSettled } from 'solid-js';
import { AddressSearch } from './components/AddressSearch.js';
import { MapControls } from './components/MapControls.js';
import { MapView, STOPS_LIMIT_TEXT } from './components/MapView.js';
import { RouteBar } from './components/RouteBar.js';
import { RouteNotices } from './components/RouteNotices.js';
import { RouteOptions, type StartPolicy, type StartSource } from './components/RouteOptions.js';
import { SidePanel } from './components/SidePanel.js';
import { StopList } from './components/StopList.js';
import { Toast, type ToastMessage } from './components/Toast.js';
import { formatDistance } from './core/format.js';
import { describeRows } from './core/route-view.js';
import { SPEED_MAX_ACCURACY_M } from './core/speed.js';
import {
  addStop,
  MAX_STOPS,
  moveStop,
  removeStop,
  reorderStop,
  restoreStop,
  toggleStopCompleted,
  updateStopAddress,
  type StopItem,
} from './core/stops.js';
import { loadLocalAddressIndex } from './services/address.js';
import { watchLocation, type GeoPosition, type GeoProblem } from './services/geolocation.js';
import { createPlanner, type PlannerState } from './services/planner.js';
import { createKeepAwake } from './services/wake-lock.js';
import type { AddressSuggestion } from './types/address.js';
import { MIN_POINTS } from './types/api.js';
import type { LngLat } from './types/geo.js';

export function App() {
  const planner = createPlanner({ onChange: (state) => void setPlan(state) });
  const [plan, setPlan] = createSignal<PlannerState>(planner.state);
  const stops = createMemo(() => plan().stops);
  const route = createMemo(() => plan().route);
  const start = createMemo(() => plan().start);

  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [target, setTarget] = createSignal<{ location: LngLat } | null>(null);
  const [fitRequest, setFitRequest] = createSignal<{ points: readonly LngLat[] } | null>(null);
  const [isPanelOpen, setPanelOpen] = createSignal(false);
  const [toast, setToast] = createSignal<ToastMessage | null>(null);
  const notify = (text: string) => void setToast({ text });

  // ---------- list ----------

  const isFull = () => stops().length >= MAX_STOPS;

  /** Highlights the stop on the map and in the list, and moves both to it. */
  function show(id: string, { location }: AddressSuggestion): void {
    setSelectedId(id);
    setTarget({ location });
  }

  let lastId = 0;

  /** Returns the id of the new stop, or null when the list is full. */
  function add(address: AddressSuggestion): string | null {
    if (isFull()) {
      notify(STOPS_LIMIT_TEXT);
      return null;
    }
    const id = `stop-${++lastId}`;
    planner.changeStops((all) => addStop(all, id, address));
    return id;
  }

  function addFound(address: AddressSuggestion): void {
    const id = add(address);
    if (id) show(id, address);
  }

  function edit(id: string, address: AddressSuggestion): void {
    planner.changeStops((all) => updateStopAddress(all, id, address));
    show(id, address);
  }

  function remove(id: string): void {
    const { removed, index } = removeStop(stops(), id);
    if (!removed) return;
    planner.changeStops((all) => removeStop(all, id).stops);
    if (selectedId() === id) setSelectedId(null);
    setToast({ text: `Удалено: «${removed.address.label}»`, action: { label: 'Отменить', run: () => restore(removed, index) } });
  }

  function restore(removed: StopItem, index: number): void {
    setToast(isFull() ? { text: STOPS_LIMIT_TEXT } : null);
    planner.changeStops((all) => restoreStop(all, removed, index));
  }

  function clearAll(): void {
    planner.clear();
    setSelectedId(null);
    setToast(null);
  }

  // ---------- GPS ----------

  const [position, setPosition] = createSignal<GeoPosition | null>(null);
  const [gpsProblem, setGpsProblem] = createSignal<GeoProblem | null>(null);
  const [isGpsProblemHidden, setGpsProblemHidden] = createSignal(false);
  const [isFollowing, setFollowing] = createSignal(false);
  const [isSpeedShown, setSpeedShown] = createSignal(true);
  let watcher = { stop: () => {} };

  function watchGps(): void {
    watcher.stop();
    setGpsProblem(null);
    setGpsProblemHidden(false);
    watcher = watchLocation({
      onPosition(next) {
        setPosition(next);
        setGpsProblem(null);
        setGpsProblemHidden(false);
      },
      onProblem(problem) {
        const isFinal = problem.reason === 'denied' || problem.reason === 'unsupported';
        // A phone that does not move reports timeouts too.
        if (problem.reason !== 'timeout' || !position()) setGpsProblem(problem);
        // The last place is still useful, the last speed is not.
        setPosition((last) => (last && !isFinal ? { ...last, speedKmh: null } : null));
        if (isFinal) setFollowing(false);
      },
    });
  }

  function locate(): void {
    const next = !isFollowing();
    setFollowing(next);
    // Last: a refusal can come at once, and then it must turn the button off again.
    if (next && gpsProblem()) watchGps();
  }

  function explainSpeed(): void {
    const accuracyM = position()?.accuracyM;
    const now = accuracyM ? ` Сейчас ±${formatDistance(accuracyM)}.` : '';
    notify(`Скорость по GPS. Видна, когда точность не хуже ${SPEED_MAX_ACCURACY_M} м.${now}`);
  }

  // ---------- route ----------

  const [chosenSource, setChosenSource] = createSignal<StartSource>('gps');
  const [startPolicy, setStartPolicy] = createSignal<StartPolicy>('free');
  const canUseGps = () => position() !== null || start() !== null;
  /** What is chosen, or the list while there is no GPS. */
  const source = (): StartSource => (canUseGps() ? chosenSource() : 'list');
  const startNow = () => (source() === 'gps' ? (position()?.location ?? start()) : null);

  /** What the user has to do before a route can be built. */
  const missing = () => {
    const uncompleted = stops().filter(({ completed }) => !completed).length;
    if (source() === 'gps') return uncompleted ? null : 'Добавьте точку';
    return uncompleted >= MIN_POINTS ? null : `Нужны хотя бы ${MIN_POINTS} точки`;
  };

  function build(): void {
    // From now on GPS that appears later does not change the choice by itself.
    setChosenSource(source());
    planner.build(startNow());
  }

  function optimize(): void {
    setChosenSource(source());
    planner.optimize(startNow(), startPolicy());
  }

  function chooseSource(next: StartSource): void {
    setChosenSource(next);
    planner.setStart(next === 'gps' ? (position()?.location ?? start()) : null);
  }

  function showRoute(): void {
    setPanelOpen(false);
    const built = route();
    const places = built ? built.points : stops().map(({ address }) => address);
    setFitRequest({ points: [...(built?.response.geometry ?? []), ...places.map(({ location }) => location)] });
  }

  const notes = createMemo(() => describeRows(stops(), start(), route(), plan().mode));

  // ---------- page ----------

  const keepAwake = createKeepAwake();
  const [isScreenKeptOn, setScreenKeptOn] = createSignal(false);

  function keepScreenOn(isOn: boolean): void {
    setScreenKeptOn(isOn);
    if (isOn) keepAwake.enable();
    else keepAwake.disable();
  }

  onSettled(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      // Whoever has already used the key (suggestions, editing, dragging) has called `preventDefault`.
      if (event.key === 'Escape' && !event.defaultPrevented) setPanelOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    // After the first frame, so that the first search is fast. A failure means nothing yet: the search will try again.
    const warmUp = setTimeout(() => void loadLocalAddressIndex().catch(() => {}));
    watchGps();
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      clearTimeout(warmUp);
      watcher.stop();
      keepAwake.destroy();
      planner.destroy();
    };
  });

  return (
    <div class={['app', { 'has-open-panel': isPanelOpen(), 'has-toast': toast() !== null }]}>
      <main class="stage" inert={isPanelOpen()}>
        <MapView
          stops={stops()}
          selectedId={selectedId()}
          target={target()}
          route={route()?.response ?? null}
          start={start()}
          userPosition={position()}
          isFollowing={isFollowing()}
          onFollowingStopped={() => setFollowing(false)}
          fitRequest={fitRequest()}
          onAdd={(address) => add(address) !== null}
          onMarkerClick={(id) => {
            setSelectedId(id);
            setPanelOpen(true);
          }}
          onNotify={notify}
        />
        <MapControls
          position={position()}
          gpsProblem={isGpsProblemHidden() ? null : gpsProblem()}
          isFollowing={isFollowing()}
          canShowRoute={route() !== null || stops().length >= 2}
          isSpeedShown={isSpeedShown()}
          onLocate={locate}
          onShowRoute={showRoute}
          onExplainSpeed={explainSpeed}
          onRetryGps={watchGps}
          onHideGpsProblem={() => setGpsProblemHidden(true)}
        />
      </main>
      <SidePanel
        isOpen={isPanelOpen()}
        count={stops().length}
        onToggle={setPanelOpen}
        search={
          <AddressSearch
            label="Добавить адрес"
            disabledReason={isFull() ? `Максимум ${MAX_STOPS} точек` : null}
            onSelect={addFound}
          />
        }
        route={
          <RouteBar
            plan={plan()}
            missing={missing()}
            onMode={planner.setMode}
            onBuild={build}
            onOptimize={optimize}
            onShowRoute={showRoute}
          />
        }
      >
        <RouteNotices
          plan={plan()}
          onRetry={planner.retry}
          onOptimize={optimize}
          onHideModeHint={planner.hideModeHint}
          onRestoreOrder={planner.restoreOrder}
        />
        <StopList
          stops={stops()}
          selectedId={selectedId()}
          notes={notes()}
          isVisible={isPanelOpen()}
          onSelect={({ id, address }) => show(id, address)}
          onToggle={(id) => planner.changeStops((all) => toggleStopCompleted(all, id))}
          onMove={(index, delta) => planner.changeStops((all) => moveStop(all, index, delta))}
          onReorder={(from, to) => planner.changeStops((all) => reorderStop(all, from, to))}
          onEdit={edit}
          onRemove={remove}
          onClear={clearAll}
        />
        <RouteOptions
          source={source()}
          policy={startPolicy()}
          canUseGps={canUseGps()}
          position={position()}
          gpsProblem={gpsProblem()}
          hasGpsStart={start() !== null}
          isSpeedShown={isSpeedShown()}
          isScreenKeptOn={keepAwake.isSupported ? isScreenKeptOn() : null}
          onSource={chooseSource}
          onPolicy={setStartPolicy}
          onUpdateStart={() => planner.setStart(startNow())}
          onSpeedShown={setSpeedShown}
          onScreenKeptOn={keepScreenOn}
        />
      </SidePanel>
      <Toast message={toast()} onClose={() => setToast(null)} />
    </div>
  );
}
