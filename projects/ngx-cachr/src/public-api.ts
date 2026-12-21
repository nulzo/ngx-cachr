/**
 * Queries, mutations and the cache.
 *
 * @module ngx-cachr
 */

export { CacheClient } from './lib/angular/cache-client';
export {
  cachedResource,
  type CachedResource,
  type CachedResourceOptions,
  type CachedResourceStatus,
} from './lib/angular/cached-resource';
export type { CachrConfig } from './lib/angular/config';
export { injectInfiniteQuery, type InfiniteQueryResult } from './lib/angular/inject-infinite-query';
export { injectMutation, type MutationResult } from './lib/angular/inject-mutation';
export type { MaybeReactive } from './lib/angular/inject-observer';
export { injectQuery, type QueryResult } from './lib/angular/inject-query';
export { provideNgxCachr } from './lib/angular/provide-ngx-cachr';
export { queryOptions } from './lib/angular/query-options';
export { CancelledError } from './lib/core/errors';
export type {
  InfiniteData,
  InfiniteQueryOptions,
  PageLoaderContext,
  PageParamGetter,
} from './lib/core/infinite';
export type { MutationOptions, MutationState } from './lib/core/mutation';
export type {
  MutationCache,
  MutationEvent,
  MutationSnapshot,
  MutationTransition,
} from './lib/core/mutation-cache';
export type { SetDataOptions, Updater } from './lib/core/query-client';
export type { CacheStrategy } from './lib/core/strategy';
export type {
  CacheEvent,
  CacheKey,
  EntryIdentity,
  Loader,
  LoaderContext,
  NetworkMode,
  ObserverOptions,
  ObserverState,
  QueryFilter,
  QueryOptions,
  QueryPolicy,
  QuerySnapshot,
  QueryState,
  QueryTarget,
  QueryTransition,
  RefetchCondition,
  StorageKind,
} from './lib/core/types';
