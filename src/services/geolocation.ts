import { filterSpeedKmh } from '../core/speed.js';
import type { LngLat } from '../types/geo.js';

// Positions are not logged, stored or sent anywhere from here.

const OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 5000, timeout: 15_000 };

export interface GeoPosition {
  location: LngLat;
  accuracyM: number | null;
  /** null when the phone does not know the speed or the accuracy is too low. */
  speedKmh: number | null;
}

export interface GeoProblem {
  reason: 'denied' | 'unavailable' | 'timeout' | 'unsupported';
  /** Russian text for the user. */
  message: string;
}

const PROBLEMS: Record<GeoProblem['reason'], string> = {
  denied: 'Доступ к местоположению запрещён. Разрешите его в настройках браузера.',
  unavailable: 'Телефон не смог определить местоположение.',
  timeout: 'Сигнал GPS пока не получен.',
  unsupported: 'Браузер не даёт определить местоположение на этой странице.',
};
/** By `GeolocationPositionError.code`. */
const REASONS: Record<number, GeoProblem['reason']> = { 1: 'denied', 2: 'unavailable', 3: 'timeout' };

const problem = (reason: GeoProblem['reason']): GeoProblem => ({ reason, message: PROBLEMS[reason] });

interface WatchOptions {
  onPosition: (position: GeoPosition) => void;
  /** Except for `denied` and `unsupported`, positions can still come later. */
  onProblem: (problem: GeoProblem) => void;
  /** undefined: the browser has no such API. */
  geolocation?: Geolocation | undefined;
}

/** Asks for permission if needed. After `stop` nothing is called any more. */
export function watchLocation({ onPosition, onProblem, geolocation = globalThis.navigator?.geolocation }: WatchOptions): { stop: () => void } {
  // Without HTTPS the API exists, but refuses with "denied", and no setting of the browser would help.
  if (!geolocation || globalThis.isSecureContext === false) {
    onProblem(problem('unsupported'));
    return { stop: () => {} };
  }
  let isStopped = false;
  const watchId = geolocation.watchPosition(
    ({ coords }) => {
      if (isStopped) return;
      const { longitude, latitude, accuracy } = coords;
      onPosition({
        location: [longitude, latitude],
        accuracyM: Number.isFinite(accuracy) ? accuracy : null,
        speedKmh: filterSpeedKmh(coords),
      });
    },
    ({ code }) => {
      if (!isStopped) onProblem(problem(REASONS[code] ?? 'unavailable'));
    },
    OPTIONS,
  );
  return {
    stop() {
      if (isStopped) return;
      isStopped = true;
      geolocation.clearWatch(watchId);
    },
  };
}
