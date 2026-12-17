import { computed, DestroyRef, effect, inject, untracked, type Signal } from '@angular/core';
import type { Updater } from '../core/query-client';
import { QueryObserver } from '../core/query-observer';
import type { CacheKey, QueryOptions } from '../core/types';
import { CacheClient } from './cache-client';

/** Options for `cachedResource`. */
export interface CachedResourceOptions<T, K extends CacheKey = CacheKey> extends Omit<
  QueryOptions<T, K>,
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
 * Loads data into the cache and exposes it as signals. Resources with the same key share their data
 * and their requests.
 *
 * Pass a function to make the resource reactive: it switches to another entry when the signals read
 * inside change the key. Must be called in an injection context.
 *
 * @example
 * settings = cachedResource({
 *   key: 'settings',
 *   loader: ({ abortSignal }) => fetch('/api/settings', { signal: abortSignal }).then((r) => r.json()),
 * });
 *
 * @example
 * userId = input.required<number>();
 * user = cachedResource(() => ({
 *   key: ['user', this.userId()],
 *   loader: ({ key: [, id] }) => this.api.getUser(id),
 * }));
 */
export function cachedResource<T, const K extends CacheKey = CacheKey>(
  options: CachedResourceOptions<T, K> | (() => CachedResourceOptions<T, K>),
): CachedResource<T> {
  const client = inject(CacheClient);
  const source = computed(() =>
    toQueryOptions(typeof options === 'function' ? options() : options),
  );
  const observer = new QueryObserver<T>(client, source);
  const sync = (): void => {
    untracked(() => {
      observer.sync();
    });
  };

  if (typeof options === 'function') {
    effect(() => {
      source();
      sync();
    });
  } else {
    sync();
  }
  inject(DestroyRef).onDestroy(() => {
    observer.destroy();
  });

  const { result } = observer;
  return {
    data: computed(() => result().data),
    error: computed(() => result().error),
    status: computed(() => {
      const { status, fetchStatus, dataUpdatedAt } = result();
      if (fetchStatus !== 'idle') return dataUpdatedAt === undefined ? 'loading' : 'revalidating';
      return status === 'pending' ? 'idle' : status;
    }),
    mutate: (updater) => {
      // The effect may not have run yet, so make sure this applies to the current key.
      sync();
      client.setData(observer.options.key, updater, observer.options);
    },
    invalidate: () => {
      sync();
      return client.invalidate({ key: observer.options.key, exact: true });
    },
  };
}

function toQueryOptions<T, K extends CacheKey>({
  ttl,
  ...options
}: CachedResourceOptions<T, K>): QueryOptions<T> {
  // The query calls the loader with the key given here, so its more specific type is right.
  return { ...options, staleTime: ttl } as unknown as QueryOptions<T>;
}
