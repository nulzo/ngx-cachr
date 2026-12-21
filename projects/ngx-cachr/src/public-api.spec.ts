import type { EnvironmentProviders, Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as api from './public-api';
import type {
  CachedResource,
  CachedResourceOptions,
  CachedResourceStatus,
  CacheEvent,
  CacheKey,
  CacheStrategy,
  CachrConfig,
  EntryIdentity,
  InfiniteData,
  InfiniteQueryOptions,
  InfiniteQueryResult,
  Loader,
  LoaderContext,
  MaybeReactive,
  MutationCache,
  MutationEvent,
  MutationOptions,
  MutationResult,
  MutationSnapshot,
  MutationState,
  MutationTransition,
  NetworkMode,
  ObserverOptions,
  ObserverState,
  PageLoaderContext,
  PageParamGetter,
  QueryFilter,
  QueryOptions,
  QueryPolicy,
  QueryResult,
  QuerySnapshot,
  QueryState,
  QueryTarget,
  QueryTransition,
  RefetchCondition,
  SetDataOptions,
  StorageKind,
  Updater,
} from './public-api';

describe('public API', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('exports exactly these values', () => {
    expect(Object.keys(api).sort()).toEqual([
      'CacheClient',
      'CancelledError',
      'cachedResource',
      'injectInfiniteQuery',
      'injectMutation',
      'injectQuery',
      'provideNgxCachr',
      'queryOptions',
    ]);
  });

  it('exports functions and classes, nothing else', () => {
    expect(Object.values(api).map((value) => typeof value)).toEqual(
      Object.keys(api).map(() => 'function'),
    );
  });

  describe('CancelledError', () => {
    it('is an error that can be told apart by name and by class', () => {
      const error = new api.CancelledError();
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(api.CancelledError);
      expect(error.name).toBe('CancelledError');
      expect(error.message).toBe('The fetch was cancelled.');
      expect(String(error)).toBe('CancelledError: The fetch was cancelled.');
      expect(error.stack).toContain('CancelledError');
    });

    it('is what a cancelled first load rejects with', async () => {
      const client = TestBed.inject(api.CacheClient);
      const pending = client.fetch({ key: 'k', loader: () => new Promise<number>(() => {}) });
      const expectation = expect(pending).rejects.toBeInstanceOf(api.CancelledError);
      client.cancel('k');
      await expectation;
    });
  });

  /** The compiler checks these, so a missing or changed type fails the build. */
  describe('types', () => {
    it('spell out the choices that options offer', () => {
      expectTypeOf<CacheStrategy>().toEqualTypeOf<'swr' | 'cache-first' | 'network-first'>();
      expectTypeOf<StorageKind>().toEqualTypeOf<'memory' | 'local' | 'session'>();
      expectTypeOf<NetworkMode>().toEqualTypeOf<'online' | 'offlineFirst' | 'always'>();
      expectTypeOf<RefetchCondition>().toEqualTypeOf<boolean | 'always'>();
      expectTypeOf<CacheKey>().toEqualTypeOf<string | number | readonly unknown[]>();
      expectTypeOf<CachedResourceStatus>().toEqualTypeOf<
        'idle' | 'loading' | 'revalidating' | 'success' | 'error'
      >();
      expectTypeOf<QueryTarget>().toEqualTypeOf<CacheKey | QueryFilter>();
      expectTypeOf<Updater<number>>().toEqualTypeOf<
        number | ((previous: number | undefined) => number)
      >();
      expectTypeOf<MaybeReactive<number>>().toEqualTypeOf<number | (() => number)>();
    });

    it('describe the policy that can be set globally and per query', () => {
      expectTypeOf<keyof QueryPolicy>().toEqualTypeOf<
        | 'staleTime'
        | 'gcTime'
        | 'strategy'
        | 'retry'
        | 'retryDelay'
        | 'networkMode'
        | 'refetchOnFocus'
        | 'refetchOnReconnect'
        | 'storage'
        | 'structuralSharing'
      >();
      expectTypeOf<CachrConfig['defaults']>().toEqualTypeOf<Partial<QueryPolicy> | undefined>();
      expectTypeOf<keyof CachrConfig>().toEqualTypeOf<
        'prefix' | 'version' | 'maxEntries' | 'debug' | 'defaults' | 'persistence'
      >();
      expectTypeOf<QueryOptions<number>>().toExtend<Partial<QueryPolicy>>();
      expectTypeOf<ObserverOptions<number>>().toExtend<QueryOptions<number>>();
      expectTypeOf<SetDataOptions>().toExtend<Partial<QueryPolicy>>();
      expectTypeOf<CachedResourceOptions<number>>().toHaveProperty('ttl');
    });

    it('describe states, events and snapshots', () => {
      expectTypeOf<QueryState['status']>().toEqualTypeOf<'pending' | 'success' | 'error'>();
      expectTypeOf<QueryState['fetchStatus']>().toEqualTypeOf<'idle' | 'fetching' | 'paused'>();
      expectTypeOf<ObserverState<number>>().toExtend<QueryState<number>>();
      expectTypeOf<ObserverState['isPlaceholder']>().toEqualTypeOf<boolean>();
      expectTypeOf<QueryTransition>().toEqualTypeOf<
        | 'fetch'
        | 'failure'
        | 'pause'
        | 'resume'
        | 'success'
        | 'error'
        | 'cancel'
        | 'set'
        | 'invalidate'
        | 'reset'
      >();
      expectTypeOf<CacheEvent['type']>().toEqualTypeOf<
        'added' | 'removed' | 'observers' | QueryTransition
      >();
      expectTypeOf<CacheEvent>().toExtend<EntryIdentity>();
      expectTypeOf<QuerySnapshot>().toExtend<EntryIdentity>();
      expectTypeOf<QuerySnapshot['policy']>().toEqualTypeOf<Readonly<QueryPolicy>>();
      expectTypeOf<MutationState['status']>().toEqualTypeOf<
        'idle' | 'pending' | 'success' | 'error'
      >();
      expectTypeOf<MutationTransition>().toEqualTypeOf<
        'start' | 'failure' | 'pause' | 'resume' | 'success' | 'error'
      >();
      expectTypeOf<MutationEvent>().toExtend<MutationSnapshot>();
      expectTypeOf<MutationSnapshot['state']>().toEqualTypeOf<MutationState>();
    });

    it('describe what the functions take and return', () => {
      expectTypeOf(api.provideNgxCachr).parameter(0).toEqualTypeOf<CachrConfig | undefined>();
      expectTypeOf(api.provideNgxCachr).returns.toEqualTypeOf<EnvironmentProviders>();
      expectTypeOf(api.injectQuery<number>).returns.toEqualTypeOf<QueryResult<number>>();
      expectTypeOf(api.injectQuery<number>)
        .parameter(0)
        .toEqualTypeOf<MaybeReactive<ObserverOptions<number>>>();
      expectTypeOf(api.injectMutation<number, string>).returns.toEqualTypeOf<
        MutationResult<number, string>
      >();
      expectTypeOf(api.injectMutation<number, string>)
        .parameter(0)
        .toEqualTypeOf<MutationOptions<number, string>>();
      expectTypeOf(api.injectInfiniteQuery<string, number>).returns.toEqualTypeOf<
        InfiniteQueryResult<string, number>
      >();
      expectTypeOf(api.injectInfiniteQuery<string, number>)
        .parameter(0)
        .toEqualTypeOf<MaybeReactive<InfiniteQueryOptions<string, number>>>();
      expectTypeOf(api.queryOptions<number>).returns.toEqualTypeOf<ObserverOptions<number>>();
      expectTypeOf<CachedResource<number>['data']>().toEqualTypeOf<Signal<number | undefined>>();
      expectTypeOf<QueryResult<number>['data']>().toEqualTypeOf<Signal<number | undefined>>();
    });

    it('describe loaders and pages', () => {
      expectTypeOf<Loader<number>>().toEqualTypeOf<
        (context: LoaderContext) => number | Promise<number>
      >();
      expectTypeOf<PageLoaderContext<number>>().toExtend<LoaderContext>();
      expectTypeOf<PageLoaderContext<number>['pageParam']>().toEqualTypeOf<number>();
      expectTypeOf<InfiniteData<string, number>>().toEqualTypeOf<{
        readonly pages: readonly string[];
        readonly pageParams: readonly number[];
      }>();
      expectTypeOf<PageParamGetter<string, number>>().returns.toEqualTypeOf<
        number | null | undefined
      >();
    });

    it('describe the client', () => {
      expectTypeOf<api.CacheClient['mutations']>().toEqualTypeOf<MutationCache>();
      expectTypeOf<api.CacheClient['snapshot']>().returns.toEqualTypeOf<QuerySnapshot[]>();
      expectTypeOf<api.CacheClient['invalidate']>()
        .parameter(0)
        .toEqualTypeOf<QueryTarget | undefined>();
      expectTypeOf<api.CacheClient['invalidate']>().returns.toEqualTypeOf<Promise<void>>();
      expectTypeOf<api.CacheClient['subscribe']>()
        .parameter(0)
        .toEqualTypeOf<(event: CacheEvent) => void>();
      expectTypeOf<api.CacheClient['setData']>().toBeCallableWith('k', 1, { staleTime: 1 });
      type Documented =
        | 'mutations'
        | 'fetch'
        | 'prefetch'
        | 'prefetchInfinite'
        | 'getData'
        | 'getState'
        | 'setData'
        | 'invalidate'
        | 'cancel'
        | 'remove'
        | 'clear'
        | 'subscribe'
        | 'snapshot';
      expectTypeOf<Documented>().toExtend<keyof api.CacheClient>();
    });
  });

  it('works together through the entry point alone', async () => {
    TestBed.configureTestingModule({
      providers: [api.provideNgxCachr({ defaults: { retry: false } })],
    });
    const userQuery = api.queryOptions({ key: ['user', 1], loader: () => 'Ada' });
    const { query, save } = TestBed.runInInjectionContext(() => {
      const client = TestBed.inject(api.CacheClient);
      return {
        query: api.injectQuery(userQuery),
        save: api.injectMutation({
          mutator: (name: string) => name,
          onSuccess: (name) => {
            client.setData(userQuery.key, name);
          },
        }),
      };
    });
    await expect(TestBed.inject(api.CacheClient).fetch(userQuery)).resolves.toBe('Ada');
    expect(query.data()).toBe('Ada');
    await save.mutate('Grace');
    expect(query.data()).toBe('Grace');
  });
});
