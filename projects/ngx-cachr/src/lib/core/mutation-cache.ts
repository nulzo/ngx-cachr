import { Emitter } from './emitter';
import type { MutationState } from './mutation';

/** A step in the life of a mutation. */
export type MutationTransition = 'start' | 'failure' | 'pause' | 'resume' | 'success' | 'error';

/** A point-in-time description of one call of a mutation, for debugging. */
export interface MutationSnapshot {
  /** Numbers the calls, starting at 1. */
  readonly id: number;
  /** The `name` option of the mutation. */
  readonly name: string | undefined;
  /** The `scope` option of the mutation. */
  readonly scope: string | undefined;
  /** When `mutate` was called. */
  readonly startedAt: number;
  /** The state of this call. */
  readonly state: MutationState;
}

/** Something that happened to a mutation. `state` is the state afterwards. */
export interface MutationEvent extends MutationSnapshot {
  /** What happened. */
  readonly type: MutationTransition;
}

/** Knows the mutations that are running, and announces what happens to them. */
export class MutationCache {
  readonly #emitter: Emitter<MutationEvent>;
  readonly #running = new Map<number, MutationSnapshot>();
  #lastId = 0;

  constructor(reportError: (error: unknown) => void) {
    this.#emitter = new Emitter(reportError);
  }

  /** Calls `listener` for every step of every mutation. Returns a function that stops it. */
  subscribe(listener: (event: MutationEvent) => void): () => void {
    return this.#emitter.subscribe(listener);
  }

  /** Describes the mutations that are running. Finished ones are not kept. */
  snapshot(): MutationSnapshot[] {
    return [...this.#running.values()];
  }

  /** @internal */
  nextId(): number {
    return ++this.#lastId;
  }

  /** @internal */
  transitioned(type: MutationTransition, mutation: MutationSnapshot): void {
    if (mutation.state.status === 'pending') this.#running.set(mutation.id, mutation);
    else this.#running.delete(mutation.id);
    this.#emitter.emit(() => ({ type, ...mutation }));
  }

  /** @internal */
  destroy(): void {
    this.#emitter.clear();
  }
}
