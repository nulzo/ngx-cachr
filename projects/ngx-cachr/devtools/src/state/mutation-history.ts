import type { MutationSnapshot } from 'ngx-cachr';

export interface MutationRecord extends MutationSnapshot {
  readonly finishedAt: number | undefined;
}

/** Remembers the latest mutations, including finished ones, which the library does not keep. */
export class MutationHistory {
  readonly #limit: number;
  readonly #records = new Map<number, MutationRecord>();
  /** The newest mutation that was dropped for the limit. Ids only grow, so older ones went before. */
  #newestDropped = -Infinity;
  #latest: readonly MutationRecord[] | undefined;

  constructor(limit = 100) {
    this.#limit = limit;
  }

  /** The mutations, newest first. The same array as long as nothing changes. */
  get records(): readonly MutationRecord[] {
    return (this.#latest ??= [...this.#records.values()].reverse());
  }

  record({ id, name, scope, startedAt, state }: MutationSnapshot, time: number): void {
    // One that was dropped while it ran would otherwise return as the newest when it ends.
    if (id <= this.#newestDropped) return;
    const finishedAt = state.status === 'pending' ? undefined : time;
    this.#records.set(id, { id, name, scope, startedAt, state, finishedAt });
    this.#latest = undefined;
    for (const oldest of this.#records.keys()) {
      if (this.#records.size <= this.#limit) break;
      this.#records.delete(oldest);
      this.#newestDropped = Math.max(this.#newestDropped, oldest);
    }
  }

  /** Forgets finished mutations. */
  clear(): void {
    for (const { id, finishedAt } of this.#records.values()) {
      if (finishedAt !== undefined) this.#records.delete(id);
    }
    this.#latest = undefined;
  }
}

export function mutationName({ name, scope }: Pick<MutationSnapshot, 'name' | 'scope'>): string {
  return name ?? scope ?? 'mutation';
}
