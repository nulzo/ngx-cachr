import type { CacheEnvironment } from './environment';
import { createMatcher } from './filter';
import { hashKey } from './key';
import { DEFAULT_POLICY, resolveOptions, resolvePolicy, type ResolvedOptions } from './options';
import type { Query, QuerySubscriber } from './query';
import { QueryCache } from './query-cache';
import { QueryPersistence, type StoreResolver } from './query-persistence';
import { STRATEGY_RULES } from './strategy';
import type {
  CacheEvent,
  CacheKey,
  QueryOptions,
  QueryPolicy,
  QuerySnapshot,
  QueryState,
  QueryTarget,
} from './types';

const DEFAULT_MAX_ENTRIES = 1000;

export interface QueryClientConfig {
  readonly environment: CacheEnvironment;
  /** Policy for queries that do not set their own. */
  readonly defaults?: Partial<QueryPolicy>;
  /** How many unused queries to keep in memory. Queries in use do not count. Default: 1000. */
  readonly maxEntries?: number;
  /** Where to persist queries. Without it, everything stays in memory. */
  readonly stores?: StoreResolver;
}

/** A new value, or a function that derives it from the current one. */
export type Updater<T> = T | ((previous: T | undefined) => T);

/** Policy and tags for an entry that is created by writing to it. */
export type SetDataOptions = Partial<QueryPolicy> & Pick<QueryOptions<unknown>, 'tags'>;

/** Reads, writes and refetches cache entries by key. */
export class QueryClient {
  readonly #cache: QueryCache;
  readonly #persistence: QueryPersistence;
  readonly #defaults: Readonly<QueryPolicy>;

  constructor({ environment, defaults = {}, maxEntries, stores }: QueryClientConfig) {
    this.#defaults = resolvePolicy(defaults, DEFAULT_POLICY);
    this.#persistence = new QueryPersistence(stores ?? (() => undefined));
    this.#cache = new QueryCache({
      environment,
      persistence: this.#persistence,
      maxEntries: maxEntries ?? DEFAULT_MAX_ENTRIES,
    });
  }

  /**
   * Gets data the way the strategy prescribes, loading it if needed.
   *
   * With `swr`, stale data is returned immediately and refreshed in the background.
   *
   * @throws the loader's error if there is no usable data.
   */
  async fetch<T, const K extends CacheKey = CacheKey>(options: QueryOptions<T, K>): Promise<T> {
    const resolved = this.resolve(options as unknown as QueryOptions<T>);
    const rules = STRATEGY_RULES[resolved.strategy];
    const query = this.#cache.ensure(resolved);
    const cached = (): T => query.peek().data as T;

    if (!rules.alwaysFetch && !query.isStale(resolved.staleTime)) return cached();
    const result = query.fetch({ options: resolved });
    if (rules.useCachedWhileFetching && query.hasData) return cached();
    try {
      return await result;
    } catch (error) {
      if (rules.useCachedOnError && query.hasData) return cached();
      throw error;
    }
  }

  /** The data in memory, or `undefined`. Not reactive, and never triggers a fetch. */
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- names the caller's type
  getData<T>(key: CacheKey): T | undefined {
    return this.getState<T>(key)?.data;
  }

  /** The state in memory, or `undefined`. Not reactive, and never triggers a fetch. */
  getState<T>(key: CacheKey): QueryState<T> | undefined {
    return this.#cache.get<T>(hashKey(key))?.peek();
  }

  /**
   * Writes data and shows it everywhere the key is used. A running fetch is discarded, so that it
   * cannot overwrite the new value.
   *
   * @param options Used if the entry does not exist yet.
   */
  setData<T>(key: CacheKey, updater: Updater<T>, options?: SetDataOptions): void {
    const query = this.#cache.ensure(resolveOptions<T>({ ...options, key }, this.#defaults));
    const isFunction = (value: Updater<T>): value is (previous: T | undefined) => T =>
      typeof value === 'function';
    query.setData(isFunction(updater) ? updater(query.peek().data) : updater);
  }

  /**
   * Marks entries stale. Those in use are refetched now, the others when they are next used. Fetches
   * that are already running are restarted, because their response may be outdated.
   *
   * @returns a promise that resolves when the refetches are done, whether they succeed or not.
   *
   * @example
   * client.invalidate(['user']);           // everything below 'user'
   * client.invalidate({ tags: ['team'] }); // everything tagged 'team'
   * client.invalidate();                   // everything
   */
  async invalidate(target?: QueryTarget): Promise<void> {
    const matches = createMatcher(target);
    this.#persistence.forget(matches);
    const queries = this.#cache.find(matches);
    for (const query of queries) query.invalidate();
    await Promise.all(
      queries
        .filter((query) => query.subscriberCount > 0 || query.isFetching)
        .map((query) => refetch(query)),
    );
  }

  /** Stops running fetches and restores the state from before them. */
  cancel(target?: QueryTarget): void {
    for (const query of this.#cache.find(createMatcher(target))) query.cancel();
  }

  /**
   * Deletes entries from memory and disk. Those in use become empty and are not refetched until they
   * are invalidated.
   */
  remove(target?: QueryTarget): void {
    const matches = createMatcher(target);
    this.#persistence.forget(matches);
    for (const query of this.#cache.find(matches)) this.#drop(query);
  }

  /** Deletes everything from memory and disk. Call this when the user logs out. */
  clear(): void {
    this.#persistence.clear();
    for (const query of this.#cache.all()) this.#drop(query);
  }

  /** Calls `listener` for every change in the cache. Returns a function that stops it. */
  subscribe(listener: (event: CacheEvent) => void): () => void {
    return this.#cache.listen(listener);
  }

  /** Describes every entry in memory, for debugging. */
  snapshot(): QuerySnapshot[] {
    return this.#cache.all().map((query) => ({
      key: query.key,
      hash: query.hash,
      tags: query.tags,
      state: query.peek(),
      observers: query.subscriberCount,
    }));
  }

  /** Cancels all fetches and timers. Persisted entries are kept. */
  destroy(): void {
    this.#cache.destroy();
  }

  /** @internal */
  resolve<T>(options: QueryOptions<T>): ResolvedOptions<T> {
    return resolveOptions(options, this.#defaults);
  }

  /** @internal */
  attach<T>(subscriber: QuerySubscriber<T>): Query<T> {
    const query = this.#cache.ensure(subscriber.options);
    query.subscribe(subscriber);
    return query;
  }

  #drop(query: Query): void {
    if (query.subscriberCount > 0) query.reset();
    else this.#cache.remove(query);
  }
}

async function refetch(query: Query): Promise<void> {
  const result = query.fetch({ supersede: true });
  if (query.peek().fetchStatus === 'paused') return;
  await result.catch(() => undefined);
}
