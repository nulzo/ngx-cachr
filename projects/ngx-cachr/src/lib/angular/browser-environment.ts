import { isPlatformBrowser } from '@angular/common';
import {
  DestroyRef,
  DOCUMENT,
  ErrorHandler,
  inject,
  InjectionToken,
  NgZone,
  PendingTasks,
  PLATFORM_ID,
} from '@angular/core';
import type { CacheEnvironment } from '../core/environment';

export const CACHE_ENVIRONMENT = new InjectionToken<CacheEnvironment>('CACHE_ENVIRONMENT', {
  providedIn: 'root',
  factory: () => new BrowserEnvironment(),
});

class BrowserEnvironment implements CacheEnvironment {
  readonly #zone = inject(NgZone);
  readonly #pendingTasks = inject(PendingTasks);
  readonly #errorHandler = inject(ErrorHandler);
  readonly #reconnectListeners = new Set<() => void>();
  /** Only events are trusted: `navigator.onLine` reports working connections as offline. */
  #online = true;

  constructor() {
    const window = inject(DOCUMENT).defaultView;
    if (!window || !isPlatformBrowser(inject(PLATFORM_ID))) return;

    const listening = new AbortController();
    const { signal } = listening;
    this.#zone.runOutsideAngular(() => {
      window.addEventListener('online', this.#reconnect, { signal });
      window.addEventListener('offline', this.#disconnect, { signal });
    });
    inject(DestroyRef).onDestroy(() => {
      listening.abort();
    });
  }

  now(): number {
    return Date.now();
  }

  schedule(callback: () => void, delay: number): () => void {
    // Inside the zone, a pending timer would keep the application unstable for minutes.
    const id = this.#zone.runOutsideAngular(() => setTimeout(callback, delay));
    return () => {
      clearTimeout(id);
    };
  }

  isOnline(): boolean {
    return this.#online;
  }

  onReconnect(listener: () => void): () => void {
    this.#reconnectListeners.add(listener);
    return () => this.#reconnectListeners.delete(listener);
  }

  trackPending(): () => void {
    return this.#pendingTasks.add();
  }

  reportError(error: unknown): void {
    this.#errorHandler.handleError(error);
  }

  readonly #reconnect = (): void => {
    this.#online = true;
    for (const listener of this.#reconnectListeners) listener();
  };

  readonly #disconnect = (): void => {
    this.#online = false;
  };
}
