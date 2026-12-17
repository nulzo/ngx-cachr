/** Everything the cache needs from the outside world. Keeps the core free of browser globals. */
export interface CacheEnvironment {
  now(): number;

  /** Like `setTimeout`, but returns a function that clears the timer. */
  schedule(callback: () => void, delay: number): () => void;

  isOnline(): boolean;

  /** Calls `listener` whenever the connection returns. Returns a function that stops it. */
  onReconnect(listener: () => void): () => void;

  isVisible(): boolean;

  /** Calls `listener` whenever the page becomes visible again. Returns a function that stops it. */
  onVisible(listener: () => void): () => void;

  /** Marks the application as busy, so that server rendering waits. Returns a function that ends it. */
  trackPending(): () => void;

  /** For errors that no caller can handle. */
  reportError(error: unknown): void;
}
