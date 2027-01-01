import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchLocation, type GeoPosition, type GeoProblem } from '../../src/services/geolocation.js';

function setup() {
  const watchPosition = vi.fn<Geolocation['watchPosition']>(() => 7);
  const clearWatch = vi.fn();
  const onPosition = vi.fn<(position: GeoPosition) => void>();
  const onProblem = vi.fn<(problem: GeoProblem) => void>();
  const watcher = watchLocation({ onPosition, onProblem, geolocation: { watchPosition, clearWatch, getCurrentPosition: vi.fn() } });
  const [success, error, options] = watchPosition.mock.calls[0]!;
  const coords = { latitude: 53.13, longitude: 26.01, accuracy: 10, speed: 4, heading: null, altitude: null, altitudeAccuracy: null };
  const locate = (over: Partial<typeof coords> = {}) => success({ coords: { ...coords, ...over }, timestamp: 0 } as GeolocationPosition);
  const fail = (code: number) => error!({ code, message: 'User denied Geolocation' } as GeolocationPositionError);
  return { watcher, clearWatch, onPosition, onProblem, options, locate, fail };
}

afterEach(() => vi.unstubAllGlobals());

describe('watchLocation', () => {
  it('asks for exact and fresh positions', () => {
    expect(setup().options).toEqual({ enableHighAccuracy: true, maximumAge: 5000, timeout: 15_000 });
  });

  it('gives the longitude first, as GeoJSON does', () => {
    const { locate, onPosition } = setup();
    locate();
    expect(onPosition).toHaveBeenCalledExactlyOnceWith({ location: [26.01, 53.13], accuracyM: 10, speedKmh: 14 });
  });

  it('hides the speed when the accuracy is low or the phone does not know it', () => {
    const { locate, onPosition } = setup();
    locate({ accuracy: 60 });
    locate({ speed: null as unknown as number });
    expect(onPosition.mock.calls.map(([{ accuracyM, speedKmh }]) => [accuracyM, speedKmh])).toEqual([[60, null], [10, null]]);
  });

  it.each([
    [1, 'denied', 'запрещён'],
    [2, 'unavailable', 'не смог'],
    [3, 'timeout', 'не получен'],
    [99, 'unavailable', 'не смог'],
  ])('error %d is "%s", with a Russian text', (code, reason, text) => {
    const { fail, onProblem } = setup();
    fail(code);
    expect(onProblem).toHaveBeenCalledExactlyOnceWith({ reason, message: expect.stringContaining(text) });
  });

  it('stops once and is silent afterwards, even if the browser calls again', () => {
    const { watcher, clearWatch, locate, fail, onPosition, onProblem } = setup();
    watcher.stop();
    watcher.stop();
    expect(clearWatch).toHaveBeenCalledExactlyOnceWith(7);
    locate();
    fail(1);
    expect(onPosition).not.toHaveBeenCalled();
    expect(onProblem).not.toHaveBeenCalled();
  });

  it('reports a browser without the API and a page without HTTPS, and can still be stopped', () => {
    const onProblem = vi.fn();
    const onPosition = vi.fn();
    watchLocation({ onPosition, onProblem, geolocation: undefined }).stop();
    vi.stubGlobal('isSecureContext', false);
    const geolocation = { watchPosition: vi.fn(), clearWatch: vi.fn(), getCurrentPosition: vi.fn() };
    watchLocation({ onPosition, onProblem, geolocation }).stop();
    expect(onProblem.mock.calls.map(([{ reason }]) => reason)).toEqual(['unsupported', 'unsupported']);
    expect(geolocation.watchPosition).not.toHaveBeenCalled();
  });
});
