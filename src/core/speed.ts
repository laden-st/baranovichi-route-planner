/** With a worse GPS accuracy the speed is not shown at all. */
export const SPEED_MAX_ACCURACY_M = 25;
/** A standing phone reports small speeds: below this it is treated as not moving. */
export const SPEED_NOISE_MPS = 0.5;

/** Takes `GeolocationCoordinates`. Returns whole km/h, or null when the speed is unknown or unreliable. */
export function filterSpeedKmh({ speed, accuracy }: { speed: number | null; accuracy: number | null }): number | null {
  if (speed === null || !Number.isFinite(speed) || speed < 0) return null;
  if (accuracy === null || !Number.isFinite(accuracy) || accuracy > SPEED_MAX_ACCURACY_M) return null;
  return speed < SPEED_NOISE_MPS ? 0 : Math.round(speed * 3.6);
}
