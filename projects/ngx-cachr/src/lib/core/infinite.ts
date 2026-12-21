import { computed, signal, untracked, type Signal } from '@angular/core';
import type { QueryClient } from './query-client';
import { QueryObserver } from './query-observer';
import type { CacheKey, LoaderContext, ObserverOptions } from './types';

/** The pages loaded so far, with the parameter that each was loaded with. */
export interface InfiniteData<T, P = unknown> {
  /** The pages, in order. */
  readonly pages: readonly T[];
  /** The parameter of each page. */
  readonly pageParams: readonly P[];
}

/** Passed to the loader of an infinite query. */
export interface PageLoaderContext<P, K extends CacheKey = CacheKey> extends LoaderContext<K> {
  /** Says which page to load: `initialPageParam`, or what `getNextPageParam` returned. */
  readonly pageParam: P;
}

/** Finds the parameter of the page beyond `page`. Returns `undefined` or `null` if there is none. */
export type PageParamGetter<T, P> = (
  page: T,
  pages: readonly T[],
  pageParam: P,
  pageParams: readonly P[],
) => P | null | undefined;

/** Describes a query that loads its data page by page. */
export interface InfiniteQueryOptions<T, P, K extends CacheKey = CacheKey> extends Omit<
  ObserverOptions<InfiniteData<T, P>, K>,
  'loader'
> {
  /** Loads one page. */
  loader: (context: PageLoaderContext<P, K>) => T | Promise<T>;
  /** The parameter of the first page. */
  initialPageParam: P;
  /** Finds the page after the last one. */
  getNextPageParam: PageParamGetter<T, P>;
  /** Finds the page before the first one. Only needed for lists that grow in both directions. */
  getPreviousPageParam?: PageParamGetter<T, P>;
  /**
   * How many pages to keep. Beyond that, pages are dropped from the other end. Default: all, which
   * is also what a number below 1 means.
   */
  maxPages?: number;
}

type Direction = 'next' | 'previous';

/** Follows an infinite query: an ordinary query whose data is a list of pages. */
export class InfiniteObserver<T, P> extends QueryObserver<InfiniteData<T, P>> {
  readonly hasNextPage: Signal<boolean>;
  readonly hasPreviousPage: Signal<boolean>;
  readonly loadingPage: Signal<Direction | undefined>;

  readonly #source: () => InfiniteQueryOptions<T, P>;
  readonly #loadingPage = signal<Direction | undefined>(undefined);
  #pending: Promise<void> | undefined;

  constructor(client: QueryClient, source: () => InfiniteQueryOptions<T, P>) {
    super(client, () => toQueryOptions(client, source()));
    this.#source = source;
    this.loadingPage = this.#loadingPage.asReadonly();

    const hasPage = (direction: Direction): boolean => {
      const { data, isPlaceholder } = this.result();
      return !isPlaceholder && findPageParam(source(), data, direction) != null;
    };
    this.hasNextPage = computed(() => hasPage('next'));
    this.hasPreviousPage = computed(() => hasPage('previous'));
  }

  fetchNextPage(): Promise<void> {
    return this.#fetchPage('next');
  }

  fetchPreviousPage(): Promise<void> {
    return this.#fetchPage('previous');
  }

  #fetchPage(direction: Direction): Promise<void> {
    return (this.#pending ??= this.#addPage(direction).finally(() => {
      this.#pending = undefined;
      this.#loadingPage.set(undefined);
    }));
  }

  async #addPage(direction: Direction): Promise<void> {
    this.sync();
    const { query } = this;
    this.#loadingPage.set(direction);
    // Let a running refetch finish first, or else its pages would be lost.
    if (query?.isFetching) await query.fetch().catch(() => undefined);
    if (!query || query !== this.query) return;

    const options = untracked(this.#source);
    const { data } = query.peek();
    const pageParam = findPageParam(options, data, direction);
    if (!data || pageParam == null) return;
    await query.refetch({
      loader: (context) => loadPage(options, context, data, pageParam, direction),
    });
  }
}

/** Turns the description of an infinite query into that of a query that loads all of its pages. */
export function toQueryOptions<T, P>(
  client: QueryClient,
  options: InfiniteQueryOptions<T, P>,
): ObserverOptions<InfiniteData<T, P>> {
  return {
    ...options,
    loader: (context) => loadPages(options, context, client.getData(context.key)),
  };
}

/** Loads as many pages as there were before. One after another, because each leads to the next. */
async function loadPages<T, P>(
  options: InfiniteQueryOptions<T, P>,
  context: LoaderContext,
  previous: InfiniteData<T, P> = { pages: [], pageParams: [] },
): Promise<InfiniteData<T, P>> {
  let pageParam: P | null | undefined = previous.pageParams[0] ?? options.initialPageParam;
  let data = await loadPage(options, context, { pages: [], pageParams: [] }, pageParam);
  for (let count = 1; count < previous.pages.length; count++) {
    pageParam = findPageParam(options, data, 'next');
    if (pageParam == null) break;
    context.abortSignal.throwIfAborted();
    data = await loadPage(options, context, data, pageParam);
  }
  return data;
}

async function loadPage<T, P>(
  { loader, maxPages = Infinity }: InfiniteQueryOptions<T, P>,
  context: LoaderContext,
  { pages, pageParams }: InfiniteData<T, P>,
  pageParam: P,
  direction: Direction = 'next',
): Promise<InfiniteData<T, P>> {
  const page = await loader({
    key: context.key,
    pageParam,
    // Passed on lazily, because reading it opts in to cancellation.
    get abortSignal() {
      return context.abortSignal;
    },
  });
  // A list cannot keep less than the page that was just loaded.
  const limit = maxPages >= 1 ? maxPages : Infinity;
  const add = <V>(values: readonly V[], value: V): V[] =>
    direction === 'next' ? [...values, value].slice(-limit) : [value, ...values].slice(0, limit);
  return { pages: add(pages, page), pageParams: add(pageParams, pageParam) };
}

function findPageParam<T, P>(
  { getNextPageParam, getPreviousPageParam }: InfiniteQueryOptions<T, P>,
  data: InfiniteData<T, P> | undefined,
  direction: Direction,
): P | null | undefined {
  if (!data?.pages.length) return undefined;
  const { pages, pageParams } = data;
  const [find, index] =
    direction === 'next' ? [getNextPageParam, pages.length - 1] : [getPreviousPageParam, 0];
  return find?.(pages[index], pages, pageParams[index], pageParams);
}
