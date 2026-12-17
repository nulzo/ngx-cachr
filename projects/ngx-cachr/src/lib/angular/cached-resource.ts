import { computed, inject, type Signal } from '@angular/core';
import type { Updater } from '../core/query-client';
import { QueryObserver } from '../core/query-observer';
import type { CacheKey, ObserverOptions } from '../core/types';
import { CacheClient } from './cache-client';
import { injectObserver, type MaybeReactive } from './inject-observer';
import { toQueryResult } from './inject-query';

/** Options for `cachedResource`. */
export interface CachedResourceOptions<T, K extends CacheKey = CacheKey> extends Omit<
  ObserverOptions<T, K>,
  'staleTime'
> {
  /** How long data counts as fresh, in milliseconds. Default: the configured `staleTime`. */
  ttl?: number;
}

/**
 * - `idle`: nothing was requested yet.
 * - `loading`: there is no data yet, and a request is running.
 * - `revalidating`: there is data, and a request for newer data is running.
 * - `success`: the last request succeeded.
 * - `error`: the last request failed. `data` still holds earlier data, if there was any.
 */
export type CachedResourceStatus = 'idle' | 'loading' | 'revalidating' | 'success' | 'error';

/** A cache entry, as signals. */
export interface CachedResource<T> {
  /** The cached data, or `undefined` while there is none. */
  readonly data: Signal<T | undefined>;
  /** What is going on, in one word. */
  readonly status: Signal<CachedResourceStatus>;
  /** Why the last request failed, or `null`. */
  readonly error: Signal<unknown>;

  /**
   * Replaces the cached data, here and everywhere else the key is used. A request that is running is
   * discarded, so it cannot undo the change.
   *
   * @example
   * user.mutate({ ...current, name: 'Ada' });
   * counter.mutate((previous = 0) => previous + 1);
   */
  mutate(updater: Updater<T>): void;

  /** Fetches the data again, here and everywhere else the key is used. Resolves when that is done. */
  invalidate(): Promise<void>;
}

/**
 * The original API of ngx-cachr, kept to ease migration.
 *
 * @deprecated Use `injectQuery`. `ttl` is called `staleTime` there, and `CacheClient` takes the place
 * of `mutate` and `invalidate`.
 *
 * @example
 * user = cachedResource(() => ({
 *   key: ['user', this.userId()],
 *   loader: ({ key: [, id] }) => this.api.getUser(id),
 *   ttl: 60_000,
 * }));
 */
export function cachedResource<T, const K extends CacheKey = CacheKey>(
  options: MaybeReactive<CachedResourceOptions<T, K>>,
): CachedResource<T> {
  const client = inject(CacheClient);
  const observer = injectObserver(
    typeof options === 'function' ? () => toObserverOptions(options()) : toObserverOptions(options),
    (_client, source) => new QueryObserver(client, source),
  );
  // The effect may not have run yet, so make sure that changes apply to the current key.
  const currentOptions = (): typeof observer.options => {
    observer.sync();
    return observer.options;
  };

  const { data, error, state } = toQueryResult(observer);
  return {
    data,
    error,
    status: computed(() => {
      const { status, fetchStatus, dataUpdatedAt } = state();
      if (fetchStatus !== 'idle') return dataUpdatedAt === undefined ? 'loading' : 'revalidating';
      return status === 'pending' ? 'idle' : status;
    }),
    mutate: (updater) => {
      const current = currentOptions();
      client.setData(current.key, updater, current);
    },
    invalidate: () => client.invalidate({ key: currentOptions().key, exact: true }),
  };
}

function toObserverOptions<T, K extends CacheKey>({
  ttl,
  ...options
}: CachedResourceOptions<T, K>): ObserverOptions<T> {
  // The query calls the loader with the key given here, so its more specific type is right.
  return { ...options, staleTime: ttl } as unknown as ObserverOptions<T>;
}
