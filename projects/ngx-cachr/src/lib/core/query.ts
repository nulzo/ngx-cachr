import { signal, untracked, type Signal } from '@angular/core';
import { createDeferred, type Deferred } from './deferred';
import type { CacheEnvironment } from './environment';
import { CancelledError } from './errors';
import type { ResolvedOptions } from './options';
import { runWithRetry } from './retry';
import { shareStructure } from './structural-sharing';
import { scheduleSafely } from './timer';
import type {
  CacheKey,
  EntryIdentity,
  Loader,
  LoaderContext,
  QueryState,
  QueryTransition,
} from './types';

export interface QueryHost {
  readonly environment: CacheEnvironment;
  transitioned(query: Query, transition: QueryTransition): void;
  /** Subscribers came, left, or were enabled or disabled. */
  observersChanged(query: Query): void;
  /** `query` is neither observed nor fetching. */
  becameIdle(query: Query): void;
  becameBusy(query: Query): void;
  /** `query` has been idle for its `gcTime`. */
  expired(query: Query): void;
}

/** Something that displays a query, and can refetch it. */
export interface QuerySubscriber<T = unknown> {
  readonly options: ResolvedOptions<T>;
  /** `false` if the subscriber is disabled or about to leave. Its loader must not be used then. */
  canFetch(): boolean;
}

export interface FetchOptions<T> {
  /** Use these options instead of those of a subscriber. The fetch then outlives all subscribers. */
  options?: ResolvedOptions<T>;
  /** Use this loader, for this fetch only. */
  loader?: Loader<T>;
  /** Replace a running fetch instead of joining it. */
  supersede?: boolean;
}

interface ActiveFetch<T> {
  /** Settled by whichever attempt wins. Shared with the fetches this one superseded. */
  readonly result: Deferred<T>;
  readonly controller: AbortController;
  /** Restored if the fetch is cancelled. */
  readonly before: Pick<QueryState<T>, 'status' | 'error'>;
  /** Options given by an imperative caller, who waits for the result. */
  options: ResolvedOptions<T> | undefined;
  readonly loader: Loader<T> | undefined;
  usesAbortSignal: boolean;
}

/** The single source of truth for one key: its state, its running fetch and its lifetime. */
export class Query<T = unknown> implements EntryIdentity {
  readonly key: CacheKey;
  readonly hash: string;
  readonly state: Signal<QueryState<T>>;

  readonly #host: QueryHost;
  readonly #state;
  readonly #subscribers = new Set<QuerySubscriber<T>>();
  #options: ResolvedOptions<T>;
  #gcTime = 0;
  #isDisposed = false;
  #fetch: ActiveFetch<T> | undefined;
  #cancelExpiry: (() => void) | undefined;
  #releasePending: (() => void) | undefined;

  constructor(
    host: QueryHost,
    options: ResolvedOptions<T>,
    restored?: { data: T; updatedAt: number },
  ) {
    this.key = options.key;
    this.hash = options.hash;
    this.#host = host;
    this.#options = options;
    this.#state = signal<QueryState<T>>({
      status: restored ? 'success' : 'pending',
      fetchStatus: 'idle',
      data: restored?.data,
      dataUpdatedAt: restored?.updatedAt,
      dataUpdateCount: restored ? 1 : 0,
      error: null,
      failureCount: 0,
      failureReason: null,
      isInvalidated: false,
    });
    this.state = this.#state.asReadonly();
    this.setOptions(options);
  }

  /** The options in effect: those of a subscriber if there is one, or else the last ones given. */
  get options(): ResolvedOptions<T> {
    for (const subscriber of this.#subscribers) return subscriber.options;
    return this.#options;
  }

  get tags(): readonly string[] {
    return this.options.tags;
  }

  get subscriberCount(): number {
    return this.#subscribers.size;
  }

  /** Whether a subscriber wants the data to be up to date. */
  get isActive(): boolean {
    return this.#activeOptions() !== undefined;
  }

  get isFetching(): boolean {
    return this.#fetch !== undefined;
  }

  get hasData(): boolean {
    return this.peek().dataUpdatedAt !== undefined;
  }

  /** Reads the state without subscribing the current reactive context to it. */
  peek(): QueryState<T> {
    return untracked(this.#state);
  }

  isStale(staleTime: number): boolean {
    const { dataUpdatedAt, isInvalidated } = this.peek();
    return (
      dataUpdatedAt === undefined ||
      isInvalidated ||
      this.#host.environment.now() - dataUpdatedAt >= staleTime
    );
  }

  setOptions(options: ResolvedOptions<T>): void {
    this.#options = options;
    this.#gcTime = Math.max(this.#gcTime, options.gcTime);
  }

  subscribe(subscriber: QuerySubscriber<T>): void {
    this.#subscribers.add(subscriber);
    this.setOptions(subscriber.options);
    this.#keepAlive();
    this.announceObservers();
  }

  unsubscribe(subscriber: QuerySubscriber<T>): void {
    if (!this.#subscribers.delete(subscriber)) return;
    this.announceObservers();
    if (this.#subscribers.size > 0) return;
    const isWaitedFor = this.#fetch?.options !== undefined;
    const isPaused = this.peek().fetchStatus === 'paused';
    if (this.#fetch && !isWaitedFor && (this.#fetch.usesAbortSignal || isPaused)) this.cancel();
    this.#expireLater();
  }

  announceObservers(): void {
    this.#host.observersChanged(this as Query);
  }

  /**
   * Starts the countdown to removal, unless the query is in use or counting down already. For a
   * query that was created or read without being observed, fetched or written.
   */
  expireIfUnused(): void {
    if (!this.#cancelExpiry) this.#expireLater();
  }

  /**
   * Loads the data, or joins the fetch that is already running. Callers share one promise, which also
   * survives the fetch being superseded.
   */
  fetch({ options, loader, supersede = false }: FetchOptions<T> = {}): Promise<T> {
    if (options) this.setOptions(options);

    const previous = this.#fetch;
    if (previous && !supersede) {
      previous.options ??= options;
      return previous.result.promise;
    }

    const { status, error } = this.peek();
    const current: ActiveFetch<T> = {
      result: previous?.result ?? createResult<T>(),
      controller: new AbortController(),
      before: previous?.before ?? { status, error },
      options: options ?? previous?.options,
      loader,
      usesAbortSignal: false,
    };
    this.#fetch = current;
    this.#keepAlive();
    previous?.controller.abort();

    this.#patch('fetch', {
      fetchStatus: 'fetching',
      failureCount: 0,
      failureReason: null,
      ...(this.hasData ? undefined : { status: 'pending', error: null }),
    });
    this.#run(current);
    return current.result.promise;
  }

  /** Fetches anew. Resolves when that is done, or has to wait for the network. Never rejects. */
  async refetch(request?: Omit<FetchOptions<T>, 'supersede'>): Promise<void> {
    const result = this.fetch({ ...request, supersede: true });
    if (this.peek().fetchStatus === 'paused') return;
    await result.catch(() => undefined);
  }

  /** Refetches if a subscriber wants that on this occasion. */
  refetchOn(occasion: 'refetchOnFocus' | 'refetchOnReconnect'): void {
    for (const subscriber of this.#subscribers) {
      const { [occasion]: condition, staleTime } = subscriber.options;
      const isWanted = condition === 'always' || (condition && this.isStale(staleTime));
      if (isWanted && subscriber.canFetch()) {
        void this.fetch();
        return;
      }
    }
  }

  /**
   * Writes data directly. The write wins over a running fetch, whose response may predate it. Because
   * that response was needed, the entry then stays stale.
   */
  setData(data: T, updatedAt = this.#host.environment.now()): void {
    const interrupted = this.#fetch;
    this.#fetch = undefined;
    this.#commit('set', data, updatedAt, interrupted !== undefined);
    interrupted?.result.resolve(this.peek().data as T);
    interrupted?.controller.abort();
  }

  /** Marks the data stale, however recent it is. */
  invalidate(): void {
    if (!this.peek().isInvalidated) this.#patch('invalidate', { isInvalidated: true });
  }

  /** Stops the running fetch and restores the state from before it. */
  cancel(): void {
    const cancelled = this.#fetch;
    if (!cancelled) return;
    this.#fetch = undefined;
    this.#patch('cancel', {
      ...cancelled.before,
      fetchStatus: 'idle',
      failureCount: 0,
      failureReason: null,
    });
    if (this.hasData) cancelled.result.resolve(this.peek().data as T);
    else cancelled.result.reject(new CancelledError());
    cancelled.controller.abort();
    this.#expireLater();
  }

  /** Forgets the data, as if the query had never been fetched. */
  reset(): void {
    this.#discardFetch();
    this.#patch('reset', {
      status: 'pending',
      fetchStatus: 'idle',
      data: undefined,
      dataUpdatedAt: undefined,
      dataUpdateCount: this.peek().dataUpdateCount + 1,
      error: null,
      failureCount: 0,
      failureReason: null,
      isInvalidated: false,
    });
  }

  dispose(): void {
    this.#isDisposed = true;
    this.#discardFetch();
    this.#releasePending?.();
    this.#releasePending = undefined;
    this.#cancelExpiry?.();
  }

  #run(current: ActiveFetch<T>): void {
    const isActive = (): boolean => this.#fetch === current;
    const ifActive = (action: () => void): void => {
      if (isActive()) action();
    };

    runWithRetry(() => this.#load(current), {
      policy: current.options ?? this.options,
      signal: current.controller.signal,
      environment: this.#host.environment,
      hooks: {
        isAbandoned: () => this.#subscribers.size === 0 && current.options === undefined,
        onPause: () => {
          ifActive(() => {
            this.#patch('pause', { fetchStatus: 'paused' });
          });
        },
        onResume: () => {
          ifActive(() => {
            this.#patch('resume', { fetchStatus: 'fetching' });
          });
        },
        onFailure: (failureCount, failureReason) => {
          ifActive(() => {
            this.#patch('failure', { failureCount, failureReason });
          });
        },
      },
    }).then(
      (data) => {
        ifActive(() => {
          this.#succeed(current, data);
        });
      },
      (error: unknown) => {
        ifActive(() => {
          this.#fail(current, error);
        });
      },
    );
  }

  #load(current: ActiveFetch<T>): T | Promise<T> {
    const loader = current.loader ?? (current.options ?? this.#activeOptions())?.loader;
    if (!loader) throw new CancelledError();

    const { controller } = current;
    const context: LoaderContext = {
      key: this.key,
      get abortSignal() {
        current.usesAbortSignal = true;
        return controller.signal;
      },
    };
    return untracked(() => loader(context));
  }

  #activeOptions(): ResolvedOptions<T> | undefined {
    for (const subscriber of this.#subscribers) {
      if (subscriber.canFetch()) return subscriber.options;
    }
    return undefined;
  }

  #succeed(current: ActiveFetch<T>, data: T): void {
    this.#fetch = undefined;
    this.#commit('success', data, this.#host.environment.now(), false);
    current.result.resolve(this.peek().data as T);
  }

  #fail(current: ActiveFetch<T>, error: unknown): void {
    if (error instanceof CancelledError) {
      this.cancel();
      return;
    }
    this.#fetch = undefined;
    current.result.reject(error);
    this.#patch('error', {
      status: 'error',
      fetchStatus: 'idle',
      error,
      failureCount: this.peek().failureCount + 1,
      failureReason: error,
    });
    this.#expireLater();
  }

  #commit(
    transition: 'success' | 'set',
    next: T,
    dataUpdatedAt: number,
    isInvalidated: boolean,
  ): void {
    const { data, dataUpdateCount } = this.peek();
    this.#patch(transition, {
      status: 'success',
      fetchStatus: 'idle',
      data: this.options.structuralSharing ? shareStructure(data, next) : next,
      dataUpdatedAt,
      dataUpdateCount: dataUpdateCount + 1,
      error: null,
      failureCount: 0,
      failureReason: null,
      isInvalidated,
    });
    this.#expireLater();
  }

  #patch(transition: QueryTransition, changes: Partial<QueryState<T>>): void {
    const next = { ...this.peek(), ...changes };
    this.#state.set(next);

    // Waiting for the network may take forever, so only an actual request counts as pending work.
    if (next.fetchStatus === 'fetching') {
      this.#releasePending ??= this.#host.environment.trackPending();
    } else {
      this.#releasePending?.();
      this.#releasePending = undefined;
    }
    this.#host.transitioned(this as Query, transition);
  }

  #discardFetch(): void {
    const discarded = this.#fetch;
    this.#fetch = undefined;
    discarded?.result.reject(new CancelledError());
    discarded?.controller.abort();
  }

  #keepAlive(): void {
    this.#cancelExpiry?.();
    this.#cancelExpiry = undefined;
    this.#host.becameBusy(this as Query);
  }

  #expireLater(): void {
    if (this.#isDisposed || this.#subscribers.size > 0 || this.#fetch) return;
    this.#cancelExpiry?.();
    this.#cancelExpiry = scheduleSafely(
      this.#host.environment,
      () => {
        this.#host.expired(this as Query);
      },
      this.#gcTime,
    );
    this.#host.becameIdle(this as Query);
  }
}

/** Failures are part of the state, so callers may ignore the promise. */
function createResult<T>(): Deferred<T> {
  const result = createDeferred<T>();
  result.promise.catch(() => undefined);
  return result;
}
