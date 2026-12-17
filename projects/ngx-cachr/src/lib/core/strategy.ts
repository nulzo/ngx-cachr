/**
 * How to use data that is already cached:
 * - `swr`: show it immediately, and refetch in the background if it is stale.
 * - `cache-first`: use it only while fresh. Stale data is never shown.
 * - `network-first`: always ask the network, and use cached data only if that fails.
 */
export type CacheStrategy = 'swr' | 'cache-first' | 'network-first';

export interface StrategyRules {
  /** Fetch even if the cached data is fresh. */
  readonly alwaysFetch: boolean;
  /** Use cached data while a fetch is running. */
  readonly useCachedWhileFetching: boolean;
  /** Use cached data after the fetch failed. */
  readonly useCachedOnError: boolean;
}

export const STRATEGY_RULES: Readonly<Record<CacheStrategy, StrategyRules>> = {
  swr: { alwaysFetch: false, useCachedWhileFetching: true, useCachedOnError: true },
  'cache-first': { alwaysFetch: false, useCachedWhileFetching: false, useCachedOnError: false },
  'network-first': { alwaysFetch: true, useCachedWhileFetching: false, useCachedOnError: true },
};
