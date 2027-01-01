const NO_VALUE = '—';
const MINUS = '−';

/**
 * "650 м", "1,4 км", "146 км". Metres are not rounded to tens: a leg of 4 m must not turn into "0 м",
 * and the providers give whole metres anyway.
 */
export function formatDistance(metres: number): string {
  if (!Number.isFinite(metres)) return NO_VALUE;
  const whole = Math.round(metres);
  if (whole < 1000) return `${whole} м`;
  const tenths = Math.round(metres / 100);
  if (tenths >= 1000) return `${Math.round(metres / 1000)} км`;
  return `${Math.floor(tenths / 10)},${tenths % 10} км`;
}

/** "< 1 мин", "8 мин", "1 ч", "1 ч 12 мин". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return NO_VALUE;
  if (seconds > 0 && seconds < 30) return '< 1 мин';
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} мин`;
  return minutes % 60 ? `${hours} ч ${minutes % 60} мин` : `${hours} ч`;
}

export const formatSpeed = (kmh: number | null): string =>
  kmh === null || !Number.isFinite(kmh) ? NO_VALUE : `${Math.round(kmh)} км/ч`;

/** How the length of the route changes: saved metres are shown with a minus, extra ones with a plus. */
export function formatDeltaDistance(savedM: number): string {
  if (Math.abs(savedM) < 1) return '0 м';
  const distance = formatDistance(Math.abs(savedM));
  return distance === NO_VALUE ? NO_VALUE : `${savedM > 0 ? MINUS : '+'}${distance}`;
}
