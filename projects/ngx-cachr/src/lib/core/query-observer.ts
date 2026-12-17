import { computed, signal, untracked, type Signal } from '@angular/core';
import type { ResolvedOptions } from './options';
import type { Query, QuerySubscriber } from './query';
import type { QueryClient } from './query-client';
import { STRATEGY_RULES } from './strategy';
import type { QueryOptions, QueryState } from './types';

const EMPTY: QueryState<never> = {
  status: 'pending',
  fetchStatus: 'idle',
  data: undefined,
  dataUpdatedAt: undefined,
  dataUpdateCount: 0,
  error: null,
  failureCount: 0,
  failureReason: null,
  isInvalidated: false,
};

interface Subscription<T> {
  readonly query: Query<T>;
  /** The `dataUpdateCount` of cached data that the strategy does not allow to be shown. */
  readonly hidden: number | undefined;
}

/**
 * Follows a query on behalf of one consumer. The query may change over time: `source` describes the
 * wanted one, and `sync` switches to it.
 */
export class QueryObserver<T> implements QuerySubscriber<T> {
  /** The state of the query, as the strategy allows it to be shown. */
  readonly result: Signal<QueryState<T>>;

  readonly #client: QueryClient;
  readonly #source: () => QueryOptions<T>;
  readonly #subscription = signal<Subscription<T> | undefined>(undefined);
  #options: ResolvedOptions<T> | undefined;
  #destroyed = false;

  constructor(client: QueryClient, source: () => QueryOptions<T>) {
    this.#client = client;
    this.#source = source;
    this.result = computed(() => {
      const subscription = this.#subscription();
      if (!subscription) return EMPTY;
      const state = subscription.query.state();
      return state.dataUpdateCount === subscription.hidden ? withoutData(state) : state;
    });
  }

  get options(): ResolvedOptions<T> {
    return (this.#options ??= this.#wanted());
  }

  isCurrent(): boolean {
    return this.#wanted().hash === this.options.hash;
  }

  /** Switches to the query that `source` describes, and fetches it if its strategy says so. */
  sync(): void {
    if (this.#destroyed) return;
    const options = this.#wanted();
    const previous = untracked(this.#subscription)?.query;
    this.#options = options;
    if (previous?.hash === options.hash) {
      previous.setOptions(options);
      return;
    }

    previous?.unsubscribe(this);
    const query = this.#client.attach(this);
    const rules = STRATEGY_RULES[options.strategy];
    const shouldFetch = rules.alwaysFetch || query.isStale(options.staleTime);
    const hides = shouldFetch && !rules.useCachedWhileFetching && query.hasData;
    const hidden = hides ? query.peek().dataUpdateCount : undefined;
    this.#subscription.set({ query, hidden });
    if (!shouldFetch) return;

    const result = query.fetch();
    if (hides) {
      const reveal = (): void => {
        this.#subscription.update((current) =>
          current?.query === query ? { query, hidden: undefined } : current,
        );
      };
      result.then(reveal, rules.useCachedOnError ? reveal : () => undefined);
    }
  }

  destroy(): void {
    this.#destroyed = true;
    untracked(this.#subscription)?.query.unsubscribe(this);
  }

  #wanted(): ResolvedOptions<T> {
    return this.#client.resolve(untracked(this.#source));
  }
}

function withoutData<T>(state: QueryState<T>): QueryState<T> {
  return {
    ...state,
    status: state.status === 'error' ? 'error' : 'pending',
    data: undefined,
    dataUpdatedAt: undefined,
  };
}
