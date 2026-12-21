import { isPlatformBrowser } from '@angular/common';
import { computed, DestroyRef, effect, inject, PLATFORM_ID, untracked } from '@angular/core';
import type { QueryObserver } from '../core/query-observer';
import { CacheClient } from './cache-client';

/** Options, or a function that derives them from signals. */
export type MaybeReactive<T> = T | (() => T);

/** Keeps an observer in step with `options` until the injection context is destroyed. */
export function injectObserver<
  O extends object,
  Observer extends Pick<QueryObserver<unknown>, 'sync' | 'refetchInterval' | 'poll' | 'destroy'>,
>(options: MaybeReactive<O>, create: (client: CacheClient, source: () => O) => Observer): Observer {
  const source = computed(() => (typeof options === 'function' ? options() : options));
  const observer = create(inject(CacheClient), source);
  const sync = (): void => {
    untracked(() => {
      observer.sync();
    });
  };

  if (typeof options === 'function') {
    effect(() => {
      source();
      sync();
    });
  } else {
    sync();
  }
  // The server renders once, so it has no use for newer data.
  if (isPlatformBrowser(inject(PLATFORM_ID))) {
    effect((onCleanup) => {
      const interval = observer.refetchInterval();
      if (interval) onCleanup(observer.poll(interval));
    });
  }
  inject(DestroyRef).onDestroy(() => {
    observer.destroy();
  });
  return observer;
}
