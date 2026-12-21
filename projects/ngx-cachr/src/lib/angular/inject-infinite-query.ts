import { computed, type Signal } from '@angular/core';
import { InfiniteObserver, type InfiniteData, type InfiniteQueryOptions } from '../core/infinite';
import type { CacheKey } from '../core/types';
import { injectObserver, type MaybeReactive } from './inject-observer';
import { toQueryResult, type QueryResult } from './inject-query';

/** An infinite query, as signals. */
export interface InfiniteQueryResult<T, P = unknown> extends QueryResult<InfiniteData<T, P>> {
  /** Whether there is a page after the last one. */
  readonly hasNextPage: Signal<boolean>;
  /** Whether there is a page before the first one. */
  readonly hasPreviousPage: Signal<boolean>;
  /** Whether `fetchNextPage` is at work. */
  readonly isFetchingNextPage: Signal<boolean>;
  /** Whether `fetchPreviousPage` is at work. */
  readonly isFetchingPreviousPage: Signal<boolean>;

  /** Adds the next page, if there is one. Only one page is added at a time. Never rejects. */
  fetchNextPage(): Promise<void>;
  /** Adds the previous page, if there is one. Only one page is added at a time. Never rejects. */
  fetchPreviousPage(): Promise<void>;
}

/**
 * Loads a list page by page. The pages are cached together, and refetched together.
 *
 * Do not use the same key for an infinite and an ordinary query: their data differs.
 *
 * @example
 * posts = injectInfiniteQuery({
 *   key: 'posts',
 *   loader: ({ pageParam }) => this.api.getPosts({ cursor: pageParam }),
 *   initialPageParam: 0,
 *   getNextPageParam: (lastPage) => lastPage.nextCursor,
 * });
 * items = computed(() => this.posts.data()?.pages.flatMap((page) => page.items) ?? []);
 */
export function injectInfiniteQuery<T, P, const K extends CacheKey = CacheKey>(
  options: MaybeReactive<InfiniteQueryOptions<T, P, K>>,
): InfiniteQueryResult<T, P> {
  const observer = injectObserver(
    options,
    (client, source) =>
      new InfiniteObserver(client, source as unknown as () => InfiniteQueryOptions<T, P>),
  );
  return {
    ...toQueryResult(observer),
    hasNextPage: observer.hasNextPage,
    hasPreviousPage: observer.hasPreviousPage,
    isFetchingNextPage: computed(() => observer.loadingPage() === 'next'),
    isFetchingPreviousPage: computed(() => observer.loadingPage() === 'previous'),
    fetchNextPage: () => observer.fetchNextPage(),
    fetchPreviousPage: () => observer.fetchPreviousPage(),
  };
}
