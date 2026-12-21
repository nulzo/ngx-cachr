import { computed, type Signal } from '@angular/core';
import { QueryObserver } from '../core/query-observer';
import type { CacheKey, ObserverOptions, ObserverState, QueryState } from '../core/types';
import { injectObserver, type MaybeReactive } from './inject-observer';

/** A query, as signals. */
export interface QueryResult<T> {
  /** The data, or `undefined` while there is none. */
  readonly data: Signal<T | undefined>;
  /** Why the last fetch failed, or `null`. `data` keeps what was loaded before. */
  readonly error: Signal<unknown>;
  /** `pending` until there is data or an error. */
  readonly status: Signal<QueryState['status']>;
  /** Whether there is neither data nor an error yet. */
  readonly isPending: Signal<boolean>;
  /** Whether a request is running, for the first time or in the background. */
  readonly isFetching: Signal<boolean>;
  /** Whether `data` is the placeholder. */
  readonly isPlaceholder: Signal<boolean>;
  /** Everything there is to know, such as `failureCount` and `dataUpdatedAt`. */
  readonly state: Signal<ObserverState<T>>;

  /** Fetches again, also if the query is disabled. Resolves when done. Never rejects. */
  refetch(): Promise<void>;
}

/**
 * Loads data through the cache. Queries with the same key share their data and their requests.
 *
 * Pass a function to read signals: the query follows when they change. Must be called in an
 * injection context.
 *
 * @example
 * userId = input.required<number>();
 * user = injectQuery(() => ({
 *   key: ['user', this.userId()],
 *   loader: ({ key: [, id], abortSignal }) => this.api.getUser(id, abortSignal),
 * }));
 * initials = computed(() => toInitials(this.user.data()?.name));
 */
export function injectQuery<T, const K extends CacheKey = CacheKey>(
  options: MaybeReactive<ObserverOptions<T, K>>,
): QueryResult<T> {
  return toQueryResult(
    injectObserver(
      options,
      // The loader only ever receives the key it was given with, so its narrower type is safe.
      (client, source) => new QueryObserver(client, source as unknown as () => ObserverOptions<T>),
    ),
  );
}

export function toQueryResult<T>(observer: QueryObserver<T>): QueryResult<T> {
  const state = observer.result;
  return {
    state,
    data: computed(() => state().data),
    error: computed(() => state().error),
    status: computed(() => state().status),
    isPending: computed(() => state().status === 'pending'),
    isFetching: computed(() => state().fetchStatus === 'fetching'),
    isPlaceholder: computed(() => state().isPlaceholder),
    refetch: () => observer.refetch(),
  };
}
