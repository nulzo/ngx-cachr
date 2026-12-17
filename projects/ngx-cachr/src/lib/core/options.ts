import { hashKey } from './key';
import type { CacheKey, EntryIdentity, Loader, QueryOptions, QueryPolicy } from './types';

const MINUTE = 60_000;

export const DEFAULT_POLICY: Readonly<QueryPolicy> = {
  staleTime: 5 * MINUTE,
  gcTime: 5 * MINUTE,
  strategy: 'swr',
  retry: 3,
  retryDelay: (failureCount) => Math.min(1000 * 2 ** failureCount, 30_000),
  networkMode: 'online',
  refetchOnFocus: true,
  refetchOnReconnect: true,
  storage: 'memory',
  structuralSharing: true,
};

/** Query options with every default filled in. Entries created by a manual write have no loader. */
export interface ResolvedOptions<T = unknown> extends QueryPolicy, EntryIdentity {
  readonly loader: Loader<T> | undefined;
}

/** Fills the gaps of `policy`. An explicit `undefined` counts as a gap. */
export function resolvePolicy(
  policy: Partial<QueryPolicy>,
  defaults: Readonly<QueryPolicy>,
): QueryPolicy {
  return {
    staleTime: policy.staleTime ?? defaults.staleTime,
    gcTime: policy.gcTime ?? defaults.gcTime,
    strategy: policy.strategy ?? defaults.strategy,
    retry: policy.retry ?? defaults.retry,
    retryDelay: policy.retryDelay ?? defaults.retryDelay,
    networkMode: policy.networkMode ?? defaults.networkMode,
    refetchOnFocus: policy.refetchOnFocus ?? defaults.refetchOnFocus,
    refetchOnReconnect: policy.refetchOnReconnect ?? defaults.refetchOnReconnect,
    storage: policy.storage ?? defaults.storage,
    structuralSharing: policy.structuralSharing ?? defaults.structuralSharing,
  };
}

export function resolveOptions<T>(
  options: Partial<QueryOptions<T>> & { key: CacheKey },
  defaults: Readonly<QueryPolicy>,
): ResolvedOptions<T> {
  return {
    ...resolvePolicy(options, defaults),
    key: options.key,
    hash: hashKey(options.key),
    tags: options.tags ?? [],
    loader: options.loader,
  };
}
