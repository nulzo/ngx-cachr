import { computed, inject, type Signal } from '@angular/core';
import { Mutation, type MutationOptions, type MutationState } from '../core/mutation';
import { CacheClient } from './cache-client';

/** A mutation, as signals. They describe the latest call. */
export interface MutationResult<T, V = void> {
  /** What the mutator returned. */
  readonly data: Signal<T | undefined>;
  /** Why the mutation failed, or `null`. */
  readonly error: Signal<unknown>;
  /** `idle` until the first call. */
  readonly status: Signal<MutationState['status']>;
  /** Whether the mutation or one of its callbacks is running. */
  readonly isPending: Signal<boolean>;
  /** What `mutate` was called with. */
  readonly variables: Signal<V | undefined>;
  /** Everything there is to know, such as `failureCount` and `isPaused`. */
  readonly state: Signal<MutationState<T, V>>;

  /**
   * Runs the mutation. Await the promise to continue with the result, or ignore it and use the
   * signals: an ignored failure does not cause an unhandled rejection.
   */
  mutate(variables: V): Promise<T>;

  /** Goes back to `idle`. A running mutation still completes, but is no longer shown. */
  reset(): void;
}

/**
 * Changes data on the server. Must be called in an injection context.
 *
 * @example
 * client = inject(CacheClient);
 * rename = injectMutation({
 *   mutator: (name: string) => this.api.rename(name),
 *   onSuccess: () => this.client.invalidate('user'),
 * });
 *
 * @example
 * // Show the change immediately, and undo it if it fails.
 * rename = injectMutation({
 *   mutator: (name: string) => this.api.rename(name),
 *   onMutate: (name) => {
 *     const previous = this.client.getData<User>('user');
 *     if (previous) this.client.setData<User>('user', { ...previous, name });
 *     return previous;
 *   },
 *   onError: (_error, _name, previous) => {
 *     if (previous) this.client.setData<User>('user', previous);
 *   },
 *   onSettled: () => this.client.invalidate('user'),
 * });
 */
export function injectMutation<T, V = void, C = unknown>(
  options: MutationOptions<T, V, C>,
): MutationResult<T, V> {
  const mutation = new Mutation(inject(CacheClient), options);
  const { state } = mutation;
  return {
    state,
    data: computed(() => state().data),
    error: computed(() => state().error),
    status: computed(() => state().status),
    isPending: computed(() => state().status === 'pending'),
    variables: computed(() => state().variables),
    mutate: (variables) => mutation.mutate(variables),
    reset: () => {
      mutation.reset();
    },
  };
}
