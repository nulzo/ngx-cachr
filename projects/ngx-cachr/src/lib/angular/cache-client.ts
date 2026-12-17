import { isPlatformBrowser } from '@angular/common';
import { DestroyRef, DOCUMENT, inject, Injectable, PLATFORM_ID } from '@angular/core';
import type { CacheEnvironment } from '../core/environment';
import { QueryClient } from '../core/query-client';
import type { StoreResolver } from '../core/query-persistence';
import type { CacheEvent, QueryPolicy } from '../core/types';
import { createWebStores } from '../storage/web-stores';
import { CACHE_ENVIRONMENT } from './browser-environment';
import { CACHR_CONFIG, type CachrConfig } from './config';

const DAY = 24 * 60 * 60 * 1000;

/** A server renders once: it should answer quickly, and its cache ends with the request. */
const SERVER_DEFAULTS: Partial<QueryPolicy> = { retry: false, gcTime: Infinity };

/**
 * Reads, writes and refetches cache entries from anywhere in the application.
 *
 * @example
 * const client = inject(CacheClient);
 *
 * await api.renameUser(1, 'Ada');
 * await client.invalidate(['user', 1]);
 */
@Injectable({ providedIn: 'root' })
export class CacheClient extends QueryClient {
  constructor() {
    const config = inject(CACHR_CONFIG);
    const environment = inject(CACHE_ENVIRONMENT);
    const window = isPlatformBrowser(inject(PLATFORM_ID)) ? inject(DOCUMENT).defaultView : null;

    super({
      environment,
      maxEntries: config.maxEntries,
      defaults: window ? config.defaults : { ...SERVER_DEFAULTS, ...config.defaults },
      stores: window ? openStores(window, config, environment) : undefined,
    });

    if (config.debug) this.subscribe(logEvent);
    inject(DestroyRef).onDestroy(() => {
      this.destroy();
    });
  }
}

function openStores(
  window: Window,
  { prefix = 'ngx-cachr:', version = 1, persistence = {} }: CachrConfig,
  environment: CacheEnvironment,
): StoreResolver {
  const { maxEntries = 100, maxAge = DAY } = persistence;
  return createWebStores(window, {
    prefix,
    version,
    maxEntries,
    maxAge,
    now: () => environment.now(),
  });
}

function logEvent({ type, hash, state }: CacheEvent): void {
  // eslint-disable-next-line no-console -- this is what the `debug` option is for
  console.debug(`[ngx-cachr] ${type} ${hash}`, state);
}
