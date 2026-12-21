import { DestroyRef, inject, Injectable, signal, untracked } from '@angular/core';
import {
  CacheClient,
  type CacheEvent,
  type Loader,
  type QueryFilter,
  type QuerySnapshot,
  type QueryState,
} from 'ngx-cachr';

export type Simulation = 'loading' | 'error';

interface ActiveSimulation {
  readonly kind: Simulation;
  /** What to go back to. */
  readonly before: QueryState;
}

const SIMULATED_LOADERS: Readonly<Record<Simulation, Loader<never>>> = {
  loading: () => new Promise(() => undefined),
  error: () => Promise.reject(new Error('Simulated by the developer tools')),
};

/** Events after which the entry no longer shows the simulated state. */
const ENDS: Readonly<Record<Simulation, readonly CacheEvent['type'][]>> = {
  // A new fetch replaces the running one, but inherits its loader and therefore never ends either.
  loading: ['success', 'set', 'cancel', 'reset', 'removed'],
  error: ['fetch', 'set', 'reset', 'removed'],
};

/** What a developer can do to the cache. */
@Injectable({ providedIn: 'root' })
export class CacheActions {
  readonly #client = inject(CacheClient);
  readonly #simulations = signal<ReadonlyMap<string, ActiveSimulation>>(new Map());

  constructor() {
    const stopListening = this.#client.subscribe(({ type, hash }) => {
      const simulation = untracked(this.#simulations).get(hash);
      if (simulation && ENDS[simulation.kind].includes(type)) this.#setSimulation(hash, undefined);
    });
    inject(DestroyRef).onDestroy(stopListening);
  }

  /** Marks the data stale, and refetches it if it is in use. Ends a simulation. */
  invalidate(query: QuerySnapshot): void {
    if (this.simulationOf(query)) this.cancel(query);
    void this.#client.invalidate(only(query));
  }

  invalidateAll(): void {
    void this.#client.invalidate();
  }

  cancel(query: QuerySnapshot): void {
    this.#client.cancel(only(query));
  }

  /** Starts over, as if the entry had never been loaded. */
  reset(query: QuerySnapshot): void {
    this.remove(query);
    this.invalidate(query);
  }

  remove(query: QuerySnapshot): void {
    this.#client.remove(only(query));
  }

  clear(): void {
    this.#client.clear();
  }

  setData(query: QuerySnapshot, data: unknown): void {
    this.#client.setData(query.key, () => data);
  }

  /** Reactive. */
  simulationOf({ hash }: QuerySnapshot): Simulation | undefined {
    return this.#simulations().get(hash)?.kind;
  }

  /** Shows how the application deals with a slow or broken server. */
  simulate(query: QuerySnapshot, kind: Simulation): void {
    const before = this.#simulations().get(query.hash)?.before ?? query.state;
    this.remove(query);
    void this.#client.prefetch({
      ...query.policy,
      key: query.key,
      tags: query.tags,
      loader: SIMULATED_LOADERS[kind],
      networkMode: 'always',
      retry: false,
    });
    this.#setSimulation(query.hash, { kind, before });
  }

  /** Ends a simulation and brings back the data from before. */
  restore(query: QuerySnapshot): void {
    const before = this.#simulations().get(query.hash)?.before;
    if (!before) return;
    this.cancel(query);
    if (before.dataUpdatedAt === undefined) {
      this.reset(query);
      return;
    }
    this.#client.setData(query.key, () => before.data, { updatedAt: before.dataUpdatedAt });
    // A write makes the data fresh, also if it had been marked stale.
    if (before.isInvalidated) void this.#client.invalidate(only(query));
  }

  #setSimulation(hash: string, simulation: ActiveSimulation | undefined): void {
    this.#simulations.update((simulations) => {
      const next = new Map(simulations);
      if (simulation) next.set(hash, simulation);
      else next.delete(hash);
      return next;
    });
  }
}

function only({ key }: QuerySnapshot): QueryFilter {
  return { key, exact: true };
}
