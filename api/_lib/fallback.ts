import type { FallbackReason } from '../../src/types/api.js';
import { ProviderError } from './errors.js';

/**
 * Asks the second provider when the first one gives no usable answer.
 * An ApiError is already an answer for the client (for example, a point without roads), so it passes through.
 */
export async function withFallback<T extends object>(
  primary: () => Promise<T>,
  secondary: () => Promise<T>,
): Promise<T & { fallbackReason?: FallbackReason }> {
  try {
    return await primary();
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return { ...(await secondary()), fallbackReason: error.reason };
  }
}
