import type { QuerySnapshot } from 'ngx-cachr';

/** From what needs attention to what does not. */
export const QUERY_STATUSES = [
  'error',
  'fetching',
  'paused',
  'stale',
  'fresh',
  'empty',
  'unused',
] as const;

export type QueryStatus = (typeof QUERY_STATUSES)[number];

/** Sums up an entry in one word. */
export function queryStatus({ state, observers, isStale }: QuerySnapshot): QueryStatus {
  if (state.fetchStatus !== 'idle') return state.fetchStatus;
  if (state.status === 'error') return 'error';
  if (observers === 0) return 'unused';
  if (state.status === 'pending') return 'empty';
  return isStale ? 'stale' : 'fresh';
}

/** How many milliseconds until the data is stale. 0 if it already is. */
export function freshFor({ state, isStale, policy }: QuerySnapshot, now: number): number {
  if (isStale || state.dataUpdatedAt === undefined) return 0;
  return Math.max(0, state.dataUpdatedAt + policy.staleTime - now);
}
