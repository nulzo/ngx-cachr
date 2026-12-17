import type { CacheEnvironment } from './environment';
import type { EntryMatcher } from './filter';
import type { ResolvedOptions } from './options';
import { Query, type QueryHost } from './query';
import type { QueryPersistence } from './query-persistence';
import type { CacheEvent, QueryTransition } from './types';

export interface QueryCacheConfig {
  readonly environment: CacheEnvironment;
  readonly persistence: QueryPersistence;
  readonly maxEntries: number;
}

/** Owns all queries: creates them, announces their changes and evicts those no longer needed. */
export class QueryCache implements QueryHost {
  readonly environment: CacheEnvironment;

  readonly #persistence: QueryPersistence;
  readonly #maxEntries: number;
  readonly #queries = new Map<string, Query>();
  /** Queries that may be evicted, least recently used first. */
  readonly #idle = new Set<Query>();
  readonly #listeners = new Set<(event: CacheEvent) => void>();

  constructor({ environment, persistence, maxEntries }: QueryCacheConfig) {
    this.environment = environment;
    this.#persistence = persistence;
    this.#maxEntries = maxEntries;
  }

  get<T>(hash: string): Query<T> | undefined {
    const query = this.#queries.get(hash);
    if (query && this.#idle.delete(query)) this.#idle.add(query);
    return query as Query<T> | undefined;
  }

  /** Finds the query for `options`, or creates it from its persisted copy or empty. */
  ensure<T>(options: ResolvedOptions<T>): Query<T> {
    const existing = this.get<T>(options.hash);
    if (existing) return existing;
    const query = new Query<T>(this, options, this.#persistence.restore(options));
    this.#queries.set(query.hash, query as Query);
    this.#emit(query as Query, 'added');
    return query;
  }

  /** The queries that match. This is a copy, so it is safe to change the cache while iterating. */
  find(matches: EntryMatcher): Query[] {
    return this.all().filter(matches);
  }

  all(): Query[] {
    return [...this.#queries.values()];
  }

  remove(query: Query): void {
    if (this.#queries.get(query.hash) !== query) return;
    this.#queries.delete(query.hash);
    this.#idle.delete(query);
    query.dispose();
    this.#emit(query, 'removed');
  }

  listen(listener: (event: CacheEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  destroy(): void {
    this.#listeners.clear();
    for (const query of this.all()) this.remove(query);
  }

  transitioned(query: Query, transition: QueryTransition): void {
    if (transition === 'success' || transition === 'set') this.#persistence.save(query);
    this.#emit(query, transition);
  }

  becameBusy(query: Query): void {
    this.#idle.delete(query);
  }

  becameIdle(query: Query): void {
    this.#idle.delete(query);
    this.#idle.add(query);
    for (const oldest of this.#idle) {
      if (this.#idle.size <= this.#maxEntries) break;
      this.remove(oldest);
    }
  }

  expired(query: Query): void {
    this.remove(query);
  }

  #emit(query: Query, type: CacheEvent['type']): void {
    if (this.#listeners.size === 0) return;
    const { key, hash, tags } = query;
    const event: CacheEvent = { type, key, hash, tags, state: query.peek() };
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken listener must not interrupt the query.
        this.environment.reportError(error);
      }
    }
  }
}
