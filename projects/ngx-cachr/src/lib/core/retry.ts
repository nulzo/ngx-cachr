import type { CacheEnvironment } from './environment';
import { CancelledError } from './errors';
import { scheduleSafely } from './timer';
import type { QueryPolicy } from './types';

export type RetryPolicy = Pick<QueryPolicy, 'retry' | 'retryDelay' | 'networkMode'>;

export interface RetryHooks {
  onFailure(failureCount: number, error: unknown): void;
  onPause(): void;
  onResume(): void;
  /** Stops further retries, but not an attempt that is already running. */
  isAbandoned(): boolean;
}

export interface RetryContext {
  readonly policy: RetryPolicy;
  readonly signal: AbortSignal;
  readonly environment: CacheEnvironment;
  readonly hooks: RetryHooks;
}

/**
 * Runs `attempt` until it succeeds or the policy gives up. The first attempt is made synchronously,
 * unless it has to wait for the network.
 */
export async function runWithRetry<T>(
  attempt: () => T | Promise<T>,
  { policy, signal, environment, hooks }: RetryContext,
): Promise<T> {
  for (let failureCount = 0; ; failureCount++) {
    if (needsNetwork(policy, failureCount) && !environment.isOnline()) {
      hooks.onPause();
      await interruptible(signal, (done) => environment.onReconnect(done));
      hooks.onResume();
    }

    try {
      return await attempt();
    } catch (error) {
      signal.throwIfAborted();
      const givesUp =
        error instanceof CancelledError ||
        hooks.isAbandoned() ||
        !shouldRetry(policy, failureCount, error);
      if (givesUp) throw error;

      hooks.onFailure(failureCount + 1, error);
      const delay = delayBeforeRetry(policy, failureCount, error);
      await interruptible(signal, (done) => scheduleSafely(environment, done, delay));
      if (hooks.isAbandoned()) throw error;
    }
  }
}

/** Waits for a callback. Aborting unregisters the callback and rejects. */
function interruptible(
  signal: AbortSignal,
  register: (done: () => void) => () => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const unregister = register(() => {
      signal.removeEventListener('abort', onAbort);
      unregister();
      resolve();
    });
    const onAbort = (): void => {
      unregister();
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- always an error here
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function needsNetwork({ networkMode }: RetryPolicy, failureCount: number): boolean {
  return networkMode === 'online' || (networkMode === 'offlineFirst' && failureCount > 0);
}

function shouldRetry({ retry }: RetryPolicy, failureCount: number, error: unknown): boolean {
  if (typeof retry === 'function') return retry(failureCount, error);
  return typeof retry === 'number' ? failureCount < retry : retry;
}

function delayBeforeRetry(
  { retryDelay }: RetryPolicy,
  failureCount: number,
  error: unknown,
): number {
  return typeof retryDelay === 'function' ? retryDelay(failureCount, error) : retryDelay;
}
