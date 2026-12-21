import { signal, untracked, type Signal } from '@angular/core';
import type { MutationTransition } from './mutation-cache';
import { resolvePolicy } from './options';
import type { QueryClient } from './query-client';
import { runWithRetry } from './retry';
import type { QueryPolicy } from './types';

/**
 * Describes a mutation: what to change on the server, and what to do around it.
 *
 * Callbacks may return a promise. The mutation stays `pending` until it resolves.
 */
export interface MutationOptions<T, V = void, C = unknown> extends Partial<
  Pick<QueryPolicy, 'retryDelay' | 'networkMode'>
> {
  /** Makes the change. Receives what `mutate` was called with. */
  mutator: (variables: V) => T | Promise<T>;

  /** Identifies the mutation in the developer tools. */
  name?: string;

  /** Like `retry` of a query. Default: `false`, because repeating a change is not always safe. */
  retry?: QueryPolicy['retry'];

  /** Mutations with the same scope run one after another. Without it, they run in parallel. */
  scope?: string;

  /** Runs first, for optimistic updates. The other callbacks receive what it returns. */
  onMutate?: (variables: NoInfer<V>) => C | Promise<C>;

  /** Runs after a success, typically to invalidate queries. */
  onSuccess?: (data: NoInfer<T>, variables: NoInfer<V>, context: NoInfer<C>) => unknown;

  /** Runs after a failure, typically to roll back. `context` is missing if `onMutate` failed. */
  onError?: (error: unknown, variables: NoInfer<V>, context: NoInfer<C> | undefined) => unknown;

  /** Runs last, after a success as well as after a failure. */
  onSettled?: (
    data: NoInfer<T> | undefined,
    error: unknown,
    variables: NoInfer<V>,
    context: NoInfer<C> | undefined,
  ) => unknown;
}

/** The state of the latest call of a mutation. */
export interface MutationState<T = unknown, V = unknown> {
  /** `idle` until the first call. */
  readonly status: 'idle' | 'pending' | 'success' | 'error';
  /** What the mutator returned. */
  readonly data: T | undefined;
  /** Why the mutation failed, or `null`. */
  readonly error: unknown;
  /** What `mutate` was called with. */
  readonly variables: V | undefined;
  /** Whether it is waiting for the network. */
  readonly isPaused: boolean;
  /** Failed attempts that were retried. */
  readonly failureCount: number;
}

const IDLE: MutationState<never, never> = {
  status: 'idle',
  data: undefined,
  error: null,
  variables: undefined,
  isPaused: false,
  failureCount: 0,
};

/** Mutations always run to completion. */
const NEVER_ABORTED = new AbortController().signal;

type Update<T, V> = (type: MutationTransition, changes: Partial<MutationState<T, V>>) => void;

/** Says whether a mutation is at work, as opposed to waiting for the network or for its turn. */
type SetWorking = (isWorking: boolean) => void;

/** Runs changes, and tracks the latest one. */
export class Mutation<T, V = void, C = unknown> {
  readonly state: Signal<MutationState<T, V>>;

  readonly #client: QueryClient;
  readonly #options: MutationOptions<T, V, C>;
  readonly #state = signal<MutationState<T, V>>(IDLE);
  #latest: object | undefined;

  constructor(client: QueryClient, options: MutationOptions<T, V, C>) {
    this.#client = client;
    this.#options = options;
    this.state = this.#state.asReadonly();
  }

  mutate(variables: V): Promise<T> {
    const result = untracked(() => this.#run(variables));
    // The state has the error too, so callers may ignore the promise.
    result.catch(() => undefined);
    return result;
  }

  reset(): void {
    this.#latest = undefined;
    this.#state.set(IDLE);
  }

  async #run(variables: V): Promise<T> {
    const options = this.#options;
    const { environment, mutations } = this.#client;
    const { name, scope } = options;
    const call = { id: mutations.nextId(), name, scope, startedAt: environment.now() };
    this.#latest = call;

    let state: MutationState<T, V> = IDLE;
    const update: Update<T, V> = (type, changes) => {
      state = { ...state, ...changes };
      if (this.#latest === call) this.#state.set(state);
      mutations.transitioned(type, { ...call, state });
    };
    update('start', { status: 'pending', variables });

    // Waiting may take forever, so only work counts as pending. Server rendering waits for that.
    let release: (() => void) | undefined;
    const setWorking: SetWorking = (isWorking) => {
      if (isWorking) {
        release ??= environment.trackPending();
      } else {
        release?.();
        release = undefined;
      }
    };
    setWorking(true);
    let context: C | undefined;
    try {
      context = await options.onMutate?.(variables);
      const data = await this.#attempt(variables, update, setWorking);
      await options.onSuccess?.(data, variables, context as C);
      await this.#guard(() => options.onSettled?.(data, null, variables, context));
      update('success', { status: 'success', data });
      return data;
    } catch (error) {
      await this.#guard(() => options.onError?.(error, variables, context));
      await this.#guard(() => options.onSettled?.(undefined, error, variables, context));
      update('error', { status: 'error', error });
      throw error;
    } finally {
      setWorking(false);
    }
  }

  #attempt(variables: V, update: Update<T, V>, setWorking: SetWorking): Promise<T> {
    const { environment, defaults, mutationQueue } = this.#client;
    const options = this.#options;
    const attempt = (): Promise<T> => {
      setWorking(true);
      return runWithRetry(() => options.mutator(variables), {
        policy: resolvePolicy(options, { ...defaults, retry: false }),
        signal: NEVER_ABORTED,
        environment,
        hooks: {
          isAbandoned: () => false,
          onFailure: (failureCount) => {
            update('failure', { failureCount });
          },
          onPause: () => {
            setWorking(false);
            update('pause', { isPaused: true });
          },
          onResume: () => {
            setWorking(true);
            update('resume', { isPaused: false });
          },
        },
      });
    };
    if (options.scope === undefined) return attempt();
    // Those ahead in the queue may be waiting for the network.
    if (mutationQueue.isBusy(options.scope)) setWorking(false);
    return mutationQueue.run(options.scope, attempt);
  }

  /** Runs a callback whose own failure must not change the outcome. */
  async #guard(callback: () => unknown): Promise<void> {
    try {
      await callback();
    } catch (error) {
      this.#client.environment.reportError(error);
    }
  }
}
