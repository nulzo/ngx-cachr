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
  /** `null` on the server. */
  readonly #window = isPlatformBrowser(inject(PLATFORM_ID)) ? inject(DOCUMENT).defaultView : null;
  /** Only events are trusted: `navigator.onLine` reports working connections as offline. */
  #online = true;

  constructor() {
    const stopListening = [
      this.#listen('online', () => (this.#online = true)),
      this.#listen('offline', () => (this.#online = false)),
    ];
    inject(DestroyRef).onDestroy(() => {
      for (const stop of stopListening) stop();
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
    return this.#listen('online', listener);
  }

  isVisible(): boolean {
    return this.#window !== null && this.#window.document.visibilityState !== 'hidden';
  }

  onVisible(listener: () => void): () => void {
    return this.#listen('visibilitychange', () => {
      if (this.isVisible()) listener();
    });
  }

  trackPending(): () => void {
    return this.#pendingTasks.add();
  }

  reportError(error: unknown): void {
    this.#errorHandler.handleError(error);
  }

  #listen(type: string, listener: () => void): () => void {
    this.#zone.runOutsideAngular(() => this.#window?.addEventListener(type, listener));
    return () => this.#window?.removeEventListener(type, listener);
  }
}
