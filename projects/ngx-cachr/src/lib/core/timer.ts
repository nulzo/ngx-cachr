import type { CacheEnvironment } from './environment';

/** The longest delay a timer supports: almost 25 days. A longer one would fire immediately. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/**
 * Like `environment.schedule`, for a delay that may be longer than a timer supports, such as
 * `Infinity`. Such a delay never ends.
 */
export function scheduleSafely(
  environment: CacheEnvironment,
  callback: () => void,
  delay: number,
): () => void {
  return delay > MAX_TIMER_DELAY ? () => undefined : environment.schedule(callback, delay);
}
