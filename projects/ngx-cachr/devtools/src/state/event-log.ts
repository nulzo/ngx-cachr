import type { CacheEvent, MutationEvent, MutationTransition } from 'ngx-cachr';
import { keyParts } from './format';
import { mutationName } from './mutation-history';
import { History } from './history';

export interface LogEntry {
  readonly id: number;
  readonly time: number;
  readonly type: Exclude<CacheEvent['type'], 'observers'> | MutationTransition;
  /** The hash of the query, or the id of the mutation. */
  readonly target: string | number;
  readonly label: string;
  /** How long the request took, for events that end one. */
  readonly duration: number | undefined;
}

/** Remembers what happened, without holding on to the data. */
export class EventLog {
  readonly #history: History<LogEntry>;
  readonly #fetchStarts = new Map<string, number>();
  #lastId = 0;

  constructor(limit = 500) {
    this.#history = new History(limit);
  }

  get entries(): readonly LogEntry[] {
    return this.#history.items;
  }

  addQueryEvent({ type, key, hash }: CacheEvent, time: number): void {
    if (type === 'observers') return;
    this.#add({
      type,
      time,
      target: hash,
      label: keyParts(key).join(' / '),
      duration: this.#timeFetch(type, hash, time),
    });
  }

  addMutationEvent(event: MutationEvent, time: number): void {
    const { type, id, startedAt, state } = event;
    const duration = state.status === 'pending' ? undefined : time - startedAt;
    this.#add({ type, time, target: id, label: mutationName(event), duration });
  }

  clear(): void {
    this.#history.clear();
  }

  #add(entry: Omit<LogEntry, 'id'>): void {
    this.#history.add({ id: ++this.#lastId, ...entry });
  }

  #timeFetch(type: CacheEvent['type'], hash: string, time: number): number | undefined {
    switch (type) {
      case 'fetch':
        this.#fetchStarts.set(hash, time);
        return undefined;
      case 'success':
      case 'error':
      case 'cancel':
      case 'set':
      case 'reset':
      case 'removed': {
        const start = this.#fetchStarts.get(hash);
        this.#fetchStarts.delete(hash);
        return start === undefined ? undefined : time - start;
      }
      default:
        return undefined;
    }
  }
}
