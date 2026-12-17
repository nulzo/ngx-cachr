/*
 * Public API Surface of ngx-cachr
 */

export { CacheClient } from './lib/angular/cache-client';
export {
  cachedResource,
  type CachedResource,
  type CachedResourceOptions,
  type CachedResourceStatus,
} from './lib/angular/cached-resource';
export type { CachrConfig } from './lib/angular/config';
export { provideNgxCachr } from './lib/angular/provide-ngx-cachr';
export { CancelledError } from './lib/core/errors';
export type { SetDataOptions, Updater } from './lib/core/query-client';
export type { CacheStrategy } from './lib/core/strategy';
export type {
  CacheEvent,
  CacheKey,
  EntryIdentity,
  Loader,
  LoaderContext,
  NetworkMode,
  QueryFilter,
  QueryOptions,
  QueryPolicy,
  QuerySnapshot,
  QueryState,
  QueryTarget,
  QueryTransition,
  StorageKind,
} from './lib/core/types';
