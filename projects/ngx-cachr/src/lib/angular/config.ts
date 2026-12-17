import { InjectionToken } from '@angular/core';
import type { QueryPolicy } from '../core/types';

/** Options for `provideNgxCachr`. All of them are optional. */
export interface CachrConfig {
  /** Separates persisted data from other applications on the same origin. Default: `ngx-cachr:`. */
  readonly prefix?: string;

  /** Change this when the shape of your data changes, to discard what is persisted. Default: 1. */
  readonly version?: number | string;

  /** How many unused entries to keep in memory, least recently used first out. Default: 1000. */
  readonly maxEntries?: number;

  /** Log every cache change with `console.debug`. Default: `false`. */
  readonly debug?: boolean;

  /** Policy for queries that do not set their own. */
  readonly defaults?: Partial<QueryPolicy>;

  /** Limits for entries with `storage: 'local'` or `'session'`. */
  readonly persistence?: {
    /** How many entries to persist per storage. Default: 100. */
    readonly maxEntries?: number;
    /** How long to keep an entry, in milliseconds. Default: 24 hours. */
    readonly maxAge?: number;
  };
}

export const CACHR_CONFIG = new InjectionToken<CachrConfig>('CACHR_CONFIG', {
  providedIn: 'root',
  factory: () => ({}),
});
