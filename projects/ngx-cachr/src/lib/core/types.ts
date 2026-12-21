import type { CacheStrategy } from './strategy';

/**
 * Identifies a cache entry. Keys are compared by value, so inline arrays and objects are fine.
 *
 * Parts must be JSON-compatible (strings, numbers, booleans, `null`, arrays, plain objects) or dates.
 * Anything else is rejected, including `NaN`, `Infinity` and invalid dates, which JSON cannot write.
 * A scalar is shorthand for a one-element key: `'user'` and `['user']` are the same entry.
 *
 * @example
 * 'settings'
 * ['user', 1]
 * ['products', { category: 'books', page: 2 }]
 */
export type CacheKey = string | number | readonly unknown[];

/** Where an entry is kept. Everything is in memory; `local` and `session` also survive a reload. */
export type StorageKind = 'memory' | 'local' | 'session';

/**
 * What to do without a network connection:
 * - `online`: wait for the connection before every attempt.
 * - `offlineFirst`: make the first attempt anyway (a service worker may answer), then wait.
 * - `always`: ignore the connection, for loaders that do not use the network.
 */
export type NetworkMode = 'online' | 'offlineFirst' | 'always';

/** When to refetch: never, only if the data is stale (`true`), or always. */
export type RefetchCondition = boolean | 'always';

/** Passed to every loader. */
export interface LoaderContext<K extends CacheKey = CacheKey> {
  /** The key being loaded. Prefer it over reading signals, which may have changed by now. */
  readonly key: K;

  /**
   * Aborted when the result is no longer wanted. Reading it opts in to cancellation: the request is
   * then dropped once nothing uses it. Otherwise it finishes in the background and is cached.
   */
  readonly abortSignal: AbortSignal;
}

/** Loads the data for a key. May return a value or a promise. */
export type Loader<T, K extends CacheKey = CacheKey> = (
  context: LoaderContext<K>,
) => T | Promise<T>;

/** How an entry is fetched and kept. Can be set globally and per query. */
export interface QueryPolicy {
  /** How long data counts as fresh, in milliseconds. Fresh data is not refetched. Default: 5 minutes. */
  staleTime: number;

  /** How long unused data stays in memory, in milliseconds. Default: 5 minutes. */
  gcTime: number;

  /** How to use data that is already cached. Default: `swr`. */
  strategy: CacheStrategy;

  /**
   * How often to retry a failed load: a number, `true` for endlessly, `false` for never, or a function
   * that receives the number of earlier failures (starting at 0) and the error. Default: 3.
   */
  retry: boolean | number | ((failureCount: number, error: unknown) => boolean);

  /** Milliseconds to wait before a retry. Default: 1s, 2s, 4s, ... up to 30s. */
  retryDelay: number | ((failureCount: number, error: unknown) => number);

  /** What to do without a network connection. Default: `online`. */
  networkMode: NetworkMode;

  /** Refetch when the page becomes visible again. Default: `true`. */
  refetchOnFocus: RefetchCondition;

  /** Refetch when the network connection returns. Default: `true`. */
  refetchOnReconnect: RefetchCondition;

  /** Where to keep the data. Default: `memory`. Do not persist secrets. */
  storage: StorageKind;

  /** Keep the references of parts that did not change when new data arrives. Default: `true`. */
  structuralSharing: boolean;
}

/** Describes a query: what to load, and how to cache it. */
export interface QueryOptions<T, K extends CacheKey = CacheKey> extends Partial<QueryPolicy> {
  /** Identifies the entry. */
  key: K;
  /** Loads the data when the cache cannot provide it. */
  loader: Loader<T, K>;
  /** Labels for invalidating or removing related entries together. */
  tags?: readonly string[];
}

/** Describes a query and how one consumer follows it. Other consumers of the key are not affected. */
export interface ObserverOptions<T, K extends CacheKey = CacheKey> extends QueryOptions<T, K> {
  /** Set to `false` to fetch only when `refetch` is called. Cached data is still shown. Default: `true`. */
  enabled?: boolean;

  /**
   * Shown until there is data, without being cached. A function receives what was shown before: use
   * `(previous) => previous` to keep showing the last page while the next one loads.
   */
  placeholder?: NoInfer<T> | ((previous: NoInfer<T> | undefined) => NoInfer<T> | undefined);

  /**
   * Refetch every so many milliseconds. A function can decide by the current state, for example to
   * stop when a job is done. Default: `false`.
   */
  refetchInterval?: number | false | ((state: ObserverState<NoInfer<T>>) => number | false);

  /** Continue `refetchInterval` while the page is hidden. Default: `false`. */
  refetchInBackground?: boolean;
}

/** The state of a cache entry. `status` describes the data, `fetchStatus` describes the request. */
export interface QueryState<T = unknown> {
  /** `pending` until there is data or an error. */
  readonly status: 'pending' | 'success' | 'error';
  /** `paused` while waiting for the network. */
  readonly fetchStatus: 'idle' | 'fetching' | 'paused';
  /** The last known data. It is kept when a later fetch fails. */
  readonly data: T | undefined;
  /** When `data` was written, or `undefined` if there is none yet. */
  readonly dataUpdatedAt: number | undefined;
  /** How often `data` was written or reset. */
  readonly dataUpdateCount: number;
  /** The last error, or `null`. Cleared by the next success. */
  readonly error: unknown;
  /** Failed attempts of the current or last fetch. */
  readonly failureCount: number;
  /** Why the latest attempt failed, or `null`. */
  readonly failureReason: unknown;
  /** Whether the data was marked stale explicitly. */
  readonly isInvalidated: boolean;
}

/** The state of a cache entry, as shown to one consumer. */
export interface ObserverState<T = unknown> extends QueryState<T> {
  /** Whether `data` is the placeholder. */
  readonly isPlaceholder: boolean;
}

/** Selects cache entries. Conditions are combined; an empty filter selects everything. */
export interface QueryFilter {
  /** Selects entries whose key starts with this key. */
  key?: CacheKey;
  /** Selects only the entry with exactly this `key`. */
  exact?: boolean;
  /** Selects entries with at least one of these tags. */
  tags?: readonly string[];
}

/** A key prefix, or a filter for more control. */
export type QueryTarget = CacheKey | QueryFilter;

/** What identifies an entry, in memory or on disk. */
export interface EntryIdentity {
  /** The key as it was given. */
  readonly key: CacheKey;
  /** The key as a string. Equal keys have equal hashes. */
  readonly hash: string;
  /** The labels of the entry. */
  readonly tags: readonly string[];
}

/** A change to the state of an entry. */
export type QueryTransition =
  | 'fetch'
  | 'failure'
  | 'pause'
  | 'resume'
  | 'success'
  | 'error'
  | 'cancel'
  | 'set'
  | 'invalidate'
  | 'reset';

/** Something that happened to an entry. */
export interface CacheEvent extends EntryIdentity {
  /** What happened. `observers`: consumers came, left, or were enabled or disabled. */
  readonly type: 'added' | 'removed' | 'observers' | QueryTransition;
  /** The state afterwards. */
  readonly state: QueryState;
}

/** A point-in-time description of an entry, for debugging. */
export interface QuerySnapshot extends EntryIdentity {
  /** The current state. */
  readonly state: QueryState;
  /** How many consumers are using the entry. */
  readonly observers: number;
  /** Whether a consumer is enabled, so that invalidating the entry refetches it. */
  readonly isActive: boolean;
  /** Whether the data is stale or missing. */
  readonly isStale: boolean;
  /** The policy in effect. */
  readonly policy: Readonly<QueryPolicy>;
}
