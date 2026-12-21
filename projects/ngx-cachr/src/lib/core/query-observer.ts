import { computed, signal, untracked, type Signal } from '@angular/core';
import type { ResolvedOptions } from './options';
import type { Query, QuerySubscriber } from './query';
import type { QueryClient } from './query-client';
import { resolveValue } from './resolve-value';
import { STRATEGY_RULES } from './strategy';
import { scheduleSafely } from './timer';
import type { ObserverOptions, ObserverState, QueryState } from './types';

const EMPTY: ObserverState<never> = {
  status: 'pending',
  fetchStatus: 'idle',
  data: undefined,
  dataUpdatedAt: undefined,
  dataUpdateCount: 0,
  error: null,
  failureCount: 0,
  failureReason: null,
  isInvalidated: false,
  isPlaceholder: false,
};

interface ResolvedObserverOptions<T> extends ResolvedOptions<T> {
  readonly enabled: boolean;
  readonly placeholder: ObserverOptions<T>['placeholder'];
  readonly refetchInBackground: boolean;
}

interface Subscription<T> {
  readonly query: Query<T>;
  /** The query's `dataUpdateCount` at the start. The other fields apply until it changes. */
  readonly initialCount: number;
  readonly hidesCached: boolean;
  readonly placeholder: T | undefined;
}

/**
 * Follows a query on behalf of one consumer. The query may change over time: `source` describes the
 * wanted one, and `sync` switches to it.
 */
export class QueryObserver<T> implements QuerySubscriber<T> {
  /** The state of the query, the way this consumer should see it. */
  readonly result: Signal<ObserverState<T>>;

  /** How often to `poll`, in milliseconds. */
  readonly refetchInterval: Signal<number | false>;

  readonly #client: QueryClient;
  readonly #source: () => ObserverOptions<T>;
  readonly #subscription = signal<Subscription<T> | undefined>(undefined);
  #options: ResolvedObserverOptions<T> | undefined;
  #destroyed = false;

  constructor(client: QueryClient, source: () => ObserverOptions<T>) {
    this.#client = client;
    this.#source = source;
    this.result = computed(() => {
      const subscription = this.#subscription();
      return subscription ? present(subscription) : EMPTY;
    });
    this.refetchInterval = computed(() => {
      const { enabled = true, refetchInterval = false } = source();
      return enabled && resolveValue(refetchInterval, this.result());
    });
  }

  get options(): ResolvedObserverOptions<T> {
    return (this.#options ??= this.#wanted());
  }

  /** The query being followed, if any. */
  get query(): Query<T> | undefined {
    return this.#destroyed ? undefined : untracked(this.#subscription)?.query;
  }

  canFetch(): boolean {
    const { enabled, hash } = this.#wanted();
    return enabled && hash === this.options.hash;
  }

  /** Switches to the query that `source` describes, and fetches it if its strategy says so. */
  sync(): void {
    if (this.#destroyed) return;
    const options = this.#wanted();
    const previous = this.query;
    const wasEnabled = this.#options?.enabled;
    this.#options = options;

    if (previous?.hash === options.hash) {
      previous.setOptions(options);
      if (options.enabled !== wasEnabled) previous.announceObservers();
      if (options.enabled && !wasEnabled) this.#start(previous, options);
    } else {
      previous?.unsubscribe(this);
      this.#start(this.#client.attach(this), options);
    }
  }

  /** Fetches again, also if disabled. Resolves when that is done, whether it succeeds or not. */
  async refetch(): Promise<void> {
    this.sync();
    await this.query?.refetch({ options: this.options });
  }

  /** Refetches periodically while the page is visible. Returns a function that stops it. */
  poll(interval: number): () => void {
    const { environment } = this.#client;
    const tick = (): void => {
      if (this.options.refetchInBackground || environment.isVisible()) void this.query?.fetch();
      cancel = scheduleSafely(environment, tick, interval);
    };
    let cancel = scheduleSafely(environment, tick, interval);
    return () => {
      cancel();
    };
  }

  destroy(): void {
    this.query?.unsubscribe(this);
    this.#destroyed = true;
  }

  #start(
    query: Query<T>,
    { strategy, staleTime, enabled, placeholder }: typeof this.options,
  ): void {
    const rules = STRATEGY_RULES[strategy];
    const needsFetch = rules.alwaysFetch || query.isStale(staleTime);
    const hidesCached = needsFetch && !rules.useCachedWhileFetching && query.hasData;
    this.#subscription.set({
      query,
      initialCount: query.peek().dataUpdateCount,
      hidesCached,
      placeholder: resolveValue<T | undefined, T | undefined>(
        placeholder,
        untracked(this.result).data,
      ),
    });
    if (!needsFetch || !enabled) return;

    const result = query.fetch();
    if (hidesCached) {
      const reveal = (): void => {
        this.#subscription.update((current) =>
          current?.query === query ? { ...current, hidesCached: false } : current,
        );
      };
      result.then(reveal, rules.useCachedOnError ? reveal : () => undefined);
    }
  }

  #wanted(): ResolvedObserverOptions<T> {
    const options = untracked(this.#source);
    return {
      ...this.#client.resolve(options),
      enabled: options.enabled ?? true,
      placeholder: options.placeholder,
      refetchInBackground: options.refetchInBackground ?? false,
    };
  }
}

function present<T>(subscription: Subscription<T>): ObserverState<T> {
  const state = subscription.query.state();
  if (state.dataUpdateCount !== subscription.initialCount)
    return { ...state, isPlaceholder: false };

  const visible = subscription.hidesCached ? withoutData(state) : state;
  const { placeholder } = subscription;
  return visible.status === 'pending' && placeholder !== undefined
    ? { ...visible, status: 'success', data: placeholder, isPlaceholder: true }
    : { ...visible, isPlaceholder: false };
}

function withoutData<T>(state: QueryState<T>): QueryState<T> {
  return {
    ...state,
    status: state.status === 'error' ? 'error' : 'pending',
    data: undefined,
    dataUpdatedAt: undefined,
  };
}
