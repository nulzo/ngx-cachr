import type { CacheEnvironment } from '../lib/core/environment';
import { QueryClient, type QueryClientConfig } from '../lib/core/query-client';

/** A controllable environment. Combine with `vi.useFakeTimers()` to control time. */
export class TestEnvironment implements CacheEnvironment {
  /** Number of fetches currently keeping the application unstable. */
  pending = 0;
  readonly errors: unknown[] = [];

  #online = true;
  readonly #reconnectListeners = new Set<() => void>();

  now(): number {
    return Date.now();
  }

  schedule(callback: () => void, delay: number): () => void {
    const id = setTimeout(callback, delay);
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
    this.pending++;
    return () => {
      this.pending--;
    };
  }

  reportError(error: unknown): void {
    this.errors.push(error);
  }

  goOffline(): void {
    this.#online = false;
  }

  goOnline(): void {
    this.#online = true;
    for (const listener of [...this.#reconnectListeners]) listener();
  }
}

/** Creates a client that does not retry, so that failures surface immediately. */
export function createTestClient(config: Partial<QueryClientConfig> = {}): {
  client: QueryClient;
  environment: TestEnvironment;
} {
  const environment = new TestEnvironment();
  const client = new QueryClient({
    environment,
    ...config,
    defaults: { retry: false, ...config.defaults },
  });
  return { client, environment };
}

/** Lets already-settled promises run their continuations. */
export const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

/** Resolves with `value` after `ms` of fake time. */
export const after = <T>(ms: number, value: T): Promise<T> =>
  new Promise((resolve) => setTimeout(resolve, ms, value));
