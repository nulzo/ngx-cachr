import { signal } from '@angular/core';
import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import { CancelledError } from './errors';
import type { QueryClient } from './query-client';
import { QueryObserver } from './query-observer';
import type { CacheEvent, ObserverOptions, QueryOptions } from './types';

describe('QueryClient', () => {
  let client: QueryClient;
  let environment: TestEnvironment;

  /** Mounts an observer, like a component would. */
  const mount = <T>(options: QueryOptions<T>): QueryObserver<T> => {
    const observer = new QueryObserver<T>(client, () => options);
    observer.sync();
    return observer;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  describe('fetch', () => {
    it('loads once and then serves fresh data from the cache', async () => {
      const loader = vi.fn(async () => 'data');
      await expect(client.fetch({ key: 'k', loader })).resolves.toBe('data');
      await expect(client.fetch({ key: 'k', loader })).resolves.toBe('data');
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('shares one request between concurrent callers', async () => {
      const loader = vi.fn(() => after(10, {}));
      const results = Promise.all([
        client.fetch({ key: 'k', loader }),
        client.fetch({ key: 'k', loader }),
      ]);
      await vi.advanceTimersByTimeAsync(10);
      const [first, second] = await results;
      expect(first).toBe(second);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('gives the loader its key and an abort signal', async () => {
      const loader = vi.fn(({ key }: { key: unknown }) => key);
      await client.fetch({ key: ['user', 1], loader });
      expect(loader.mock.calls[0][0]).toMatchObject({ key: ['user', 1] });
    });

    it('caches undefined, null and falsy values as data', async () => {
      for (const value of [undefined, null, 0, '', false]) {
        const loader = vi.fn(async () => value);
        const key = ['falsy', String(value)];
        await client.fetch({ key, loader });
        await client.fetch({ key, loader });
        expect(loader).toHaveBeenCalledTimes(1);
      }
    });

    it('rejects with the loader error and keeps it in the state', async () => {
      const error = new Error('x');
      await expect(client.fetch({ key: 'k', loader: () => Promise.reject(error) })).rejects.toBe(
        error,
      );
      expect(client.getState('k')).toMatchObject({ status: 'error', error, fetchStatus: 'idle' });
    });

    it('retries three times with exponential backoff by default', async () => {
      ({ client } = createTestClient({ defaults: { retry: undefined } }));
      const loader = vi.fn(() => Promise.reject(new Error('x')));
      client.fetch({ key: 'k', loader }).catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(loader).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(loader).toHaveBeenCalledTimes(3);
      expect(client.getState('k')).toMatchObject({ failureCount: 3, status: 'pending' });
      await vi.advanceTimersByTimeAsync(4000);
      expect(loader).toHaveBeenCalledTimes(4);
      expect(client.getState('k')).toMatchObject({ failureCount: 4, status: 'error' });
    });

    it('keeps the reference when refetched data is deeply equal', async () => {
      const options = { key: 'k', loader: async () => ({ list: [1, 2] }), staleTime: 0 };
      const first = await client.fetch(options);
      await client.invalidate();
      await client.fetch({ ...options, strategy: 'cache-first' });
      expect(client.getData('k')).toBe(first);
    });

    it('can opt out of structural sharing', async () => {
      const options = {
        key: 'k',
        loader: async () => ({ a: 1 }),
        strategy: 'network-first',
        structuralSharing: false,
      } as const;
      const first = await client.fetch(options);
      expect(await client.fetch(options)).not.toBe(first);
    });

    describe('strategies', () => {
      const loader = (value: string) => vi.fn(async () => value);
      const failing = () => Promise.reject<string>(new Error('offline'));

      it('swr returns stale data at once and revalidates in the background', async () => {
        client.setData('k', 'stale');
        vi.advanceTimersByTime(10);
        const options = { key: 'k', loader: loader('fresh'), staleTime: 5 };
        await expect(client.fetch(options)).resolves.toBe('stale');
        await flush();
        expect(client.getData('k')).toBe('fresh');
      });

      it('swr never leaks an unhandled rejection from the background fetch', async () => {
        client.setData('k', 'stale');
        await expect(client.fetch({ key: 'k', loader: failing, staleTime: 0 })).resolves.toBe(
          'stale',
        );
        await flush();
        expect(client.getState('k')).toMatchObject({ status: 'error', data: 'stale' });
      });

      it('cache-first waits for the network when data is stale', async () => {
        client.setData('k', 'stale');
        const options = { key: 'k', staleTime: 0, strategy: 'cache-first' } as const;
        await expect(client.fetch({ ...options, loader: loader('fresh') })).resolves.toBe('fresh');
        await expect(client.fetch({ ...options, loader: failing })).rejects.toThrow('offline');
      });

      it('network-first always asks the network', async () => {
        client.setData('k', 'cached');
        const options = { key: 'k', loader: loader('fresh'), strategy: 'network-first' } as const;
        await expect(client.fetch(options)).resolves.toBe('fresh');
      });

      it('network-first falls back to cached data when the network fails', async () => {
        client.setData('k', 'cached');
        const options = { key: 'k', loader: failing, strategy: 'network-first' } as const;
        await expect(client.fetch(options)).resolves.toBe('cached');
        await expect(client.fetch({ ...options, key: 'other' })).rejects.toThrow('offline');
      });
    });
  });

  describe('setData', () => {
    it('creates an entry, and updates it from the previous value', () => {
      client.setData<number>('n', 1);
      client.setData<number>('n', (previous = 0) => previous + 1);
      expect(client.getData('n')).toBe(2);
    });

    it('clears an earlier error', async () => {
      await client
        .fetch({ key: 'k', loader: () => Promise.reject(new Error('x')) })
        .catch(() => {});
      client.setData('k', 'fixed');
      expect(client.getState('k')).toMatchObject({ status: 'success', error: null });
    });

    it('discards a response that was requested before the write', async () => {
      const loader = vi.fn(() => after(10, 'old'));
      const pending = client.fetch({ key: 'k', loader });
      client.setData('k', 'written');
      await expect(pending).resolves.toBe('written');
      await vi.advanceTimersByTimeAsync(50);
      expect(client.getData('k')).toBe('written');
    });

    it('still treats the entry as stale if the write discarded a request', async () => {
      const loader = vi.fn(() => after(10, 'server'));
      void client.fetch({ key: 'k', loader });
      client.setData('k', 'written');
      void client.fetch({ key: 'k', loader });
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getData('k')).toBe('server');
    });
  });

  describe('invalidate', () => {
    it('refetches mounted queries and resolves when they are done', async () => {
      let count = 0;
      const observer = mount({ key: 'k', loader: () => after(10, ++count) });
      await vi.advanceTimersByTimeAsync(10);
      const done = client.invalidate('k');
      expect(observer.result()).toMatchObject({ data: 1, fetchStatus: 'fetching' });
      await vi.advanceTimersByTimeAsync(10);
      await done;
      expect(observer.result()).toMatchObject({ data: 2, fetchStatus: 'idle' });
    });

    it('only marks unmounted queries stale', async () => {
      const loader = vi.fn(async () => 1);
      await client.fetch({ key: 'k', loader });
      await client.invalidate('k');
      expect(loader).toHaveBeenCalledTimes(1);
      await client.fetch({ key: 'k', loader });
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('replaces an in-flight request, even during the first load', async () => {
      let count = 0;
      const signals: AbortSignal[] = [];
      const options: QueryOptions<number> = {
        key: 'k',
        loader: ({ abortSignal }) => {
          signals.push(abortSignal);
          return after(10, ++count);
        },
      };
      const observer = mount(options);
      const firstCaller = client.fetch(options);
      await vi.advanceTimersByTimeAsync(5);
      void client.invalidate('k');
      await vi.advanceTimersByTimeAsync(10);
      expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      expect(observer.result().data).toBe(2);
      await expect(firstCaller).resolves.toBe(2);
    });

    it('matches by key prefix, exact key or tag', async () => {
      client.setData(['user', 1], 'a', { tags: ['people'] });
      client.setData(['user', 1, 'posts'], 'b', { tags: ['posts'] });
      client.setData(['team', 1], 'c', { tags: ['people'] });
      const invalidated = () =>
        client
          .snapshot()
          .filter(({ state }) => state.isInvalidated)
          .map(({ state }) => state.data);

      await client.invalidate({ key: ['user', 1], exact: true });
      expect(invalidated()).toEqual(['a']);
      await client.invalidate(['user']);
      expect(invalidated()).toEqual(['a', 'b']);
      await client.invalidate({ tags: ['people'] });
      expect(invalidated()).toEqual(['a', 'b', 'c']);
    });

    it('does not reject when a refetch fails', async () => {
      let fail = false;
      const observer = mount({
        key: 'k',
        loader: async () => (fail ? Promise.reject(new Error('x')) : 1),
      });
      await flush();
      fail = true;
      await expect(client.invalidate()).resolves.toBeUndefined();
      expect(observer.result()).toMatchObject({ status: 'error', data: 1 });
    });

    it('does not wait for the network while offline', async () => {
      mount({ key: 'k', loader: () => 1 });
      await flush();
      environment.goOffline();
      await expect(client.invalidate()).resolves.toBeUndefined();
      expect(client.getState('k')).toMatchObject({ fetchStatus: 'paused' });
    });
  });

  describe('cancel', () => {
    it('rejects a first load and returns the query to pending', async () => {
      const signal = vi.fn<(s: AbortSignal) => void>();
      const pending = client.fetch({
        key: 'k',
        loader: ({ abortSignal }) => {
          signal(abortSignal);
          return after(10, 1);
        },
      });
      const expectation = expect(pending).rejects.toBeInstanceOf(CancelledError);
      client.cancel('k');
      await expectation;
      expect(signal.mock.calls[0][0].aborted).toBe(true);
      expect(client.getState('k')).toMatchObject({
        status: 'pending',
        fetchStatus: 'idle',
        error: null,
      });
    });

    it('keeps existing data when a refetch is cancelled', async () => {
      client.setData('k', 'old');
      const options = {
        key: 'k',
        strategy: 'network-first',
        loader: () => after(10, 'new'),
      } as const;
      const pending = client.fetch(options);
      client.cancel();
      await expect(pending).resolves.toBe('old');
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getData('k')).toBe('old');
    });

    it('restores the error from before a fetch, also if that fetch was superseded', async () => {
      const error = new Error('x');
      const failing = { key: 'k', loader: () => Promise.reject(error) };
      await client.fetch(failing).catch(() => {});
      client.fetch({ key: 'k', loader: () => after(10, 1) }).catch(() => {});
      expect(client.getState('k')).toMatchObject({ status: 'pending', error: null });
      void client.invalidate('k');
      client.cancel('k');
      expect(client.getState('k')).toMatchObject({ status: 'error', error });
    });

    it('does not turn an invalidated query fresh again', async () => {
      const loader = vi.fn(() => after(10, 1));
      mount({ key: 'k', loader });
      await vi.advanceTimersByTimeAsync(10);
      void client.invalidate('k');
      client.cancel('k');
      expect(client.getState('k')?.isInvalidated).toBe(true);
    });
  });

  describe('remove and clear', () => {
    it('removes matching entries and leaves the rest', () => {
      client.setData(['a', 1], 1);
      client.setData(['b', 1], 2);
      client.remove(['a']);
      expect(client.getData(['a', 1])).toBeUndefined();
      expect(client.getData(['b', 1])).toBe(2);
    });

    it('clears data that is still on screen, without refetching it', async () => {
      const loader = vi.fn(async () => 'private');
      const observer = mount({ key: 'me', loader });
      await flush();
      client.clear();
      expect(observer.result()).toMatchObject({
        data: undefined,
        status: 'pending',
        fetchStatus: 'idle',
      });
      await flush();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('drops a response that arrives after clearing', async () => {
      const observer = mount({ key: 'me', loader: () => after(10, 'private') });
      client.clear();
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result().data).toBeUndefined();
    });
  });

  describe('garbage collection', () => {
    it('removes a query gcTime after its last observer leaves', async () => {
      const observer = mount({ key: 'k', loader: () => 1, gcTime: 100 });
      await vi.advanceTimersByTimeAsync(500);
      expect(client.getData('k')).toBe(1);
      observer.destroy();
      await vi.advanceTimersByTimeAsync(99);
      expect(client.getData('k')).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(client.getState('k')).toBeUndefined();
    });

    it('keeps a query that is used again in time', async () => {
      const options = { key: 'k', loader: () => 1, gcTime: 100 };
      const first = mount(options);
      await flush();
      first.destroy();
      await vi.advanceTimersByTimeAsync(50);
      mount(options);
      await vi.advanceTimersByTimeAsync(500);
      expect(client.getData('k')).toBe(1);
    });

    it('does not collect a query while it is fetching', async () => {
      const pending = client.fetch({ key: 'k', loader: () => after(50, 1), gcTime: 10 });
      await vi.advanceTimersByTimeAsync(50);
      await expect(pending).resolves.toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getState('k')).toBeUndefined();
    });

    it.each([Infinity, 2 ** 31])('keeps data when gcTime is %d', async (gcTime) => {
      await client.fetch({ key: 'k', loader: () => 1, gcTime });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.getData('k')).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('evicts the least recently used idle queries beyond maxEntries', async () => {
      ({ client } = createTestClient({ maxEntries: 2 }));
      client.setData('a', 'a');
      client.setData('b', 'b');
      await client.fetch({ key: 'a', loader: () => 'unused' });
      client.setData('c', 'c');
      expect(client.snapshot().map(({ key }) => key)).toEqual(['a', 'c']);
    });

    it('never evicts mounted queries', async () => {
      ({ client } = createTestClient({ maxEntries: 0 }));
      const observer = mount({ key: 'mounted', loader: () => 1 });
      await flush();
      for (let i = 0; i < 50; i++) client.setData(['idle', i], i);
      expect(client.snapshot()).toHaveLength(1);
      expect(observer.result().data).toBe(1);
    });
  });

  describe('application lifecycle', () => {
    it('reports pending work exactly while fetching', async () => {
      const pending = client.fetch({ key: 'k', loader: () => after(10, 1) });
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      await pending;
      expect(environment.pending).toBe(0);
    });

    it('does not block the application while paused offline', async () => {
      environment.goOffline();
      const pending = client.fetch({ key: 'k', loader: () => 1 });
      expect(environment.pending).toBe(0);
      environment.goOnline();
      await expect(pending).resolves.toBe(1);
      expect(environment.pending).toBe(0);
    });

    it('starts no timers for observers that outlive the client', () => {
      const observer = mount({ key: 'k', loader: () => 1 });
      client.destroy();
      observer.destroy();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('releases every timer and request on destroy', () => {
      client.setData('idle', 1);
      client.fetch({ key: 'busy', loader: () => new Promise(() => {}) }).catch(() => {});
      client.destroy();
      expect(vi.getTimerCount()).toBe(0);
      expect(environment.pending).toBe(0);
      expect(client.snapshot()).toEqual([]);
    });
  });

  it('isolates queries from listeners that throw', async () => {
    const error = new Error('broken listener');
    client.subscribe(() => {
      throw error;
    });
    await expect(client.fetch({ key: 'k', loader: () => 1 })).resolves.toBe(1);
    expect(environment.errors).toEqual([error, error, error]);
  });

  it('publishes what happens to each entry', async () => {
    const events: CacheEvent['type'][] = [];
    const unsubscribe = client.subscribe((event) => events.push(event.type));
    await client.fetch({ key: 'k', loader: () => 1 });
    await client.invalidate();
    client.setData('k', 2);
    client.remove('k');
    unsubscribe();
    client.setData('k', 3);
    expect(events).toEqual(['added', 'fetch', 'success', 'invalidate', 'set', 'removed']);
  });

  it('publishes when consumers come and go', () => {
    const events: CacheEvent['type'][] = [];
    client.setData('k', 1);
    client.subscribe(({ type }) => events.push(type));
    const observer = mount({ key: 'k', loader: () => 1 });
    observer.destroy();
    expect(events).toEqual(['observers', 'observers']);
  });

  it('publishes when a consumer is enabled or disabled', () => {
    const events: CacheEvent['type'][] = [];
    client.setData('k', 1);
    const enabled = signal(false);
    const observer = new QueryObserver(client, () => ({
      key: 'k',
      loader: () => 1,
      enabled: enabled(),
    }));
    observer.sync();
    client.subscribe(({ type }) => events.push(type));
    observer.sync();
    expect(events).toEqual([]);
    expect(client.snapshot()[0].isActive).toBe(false);
    enabled.set(true);
    observer.sync();
    expect(events).toEqual(['observers']);
    expect(client.snapshot()[0].isActive).toBe(true);
    observer.destroy();
  });

  it('describes entries in a snapshot', () => {
    client.setData('k', 1, { staleTime: 100, tags: ['t'] });
    expect(client.snapshot()).toEqual([
      expect.objectContaining({
        key: 'k',
        hash: '["k"]',
        tags: ['t'],
        observers: 0,
        isActive: false,
        isStale: false,
        state: client.getState('k'),
      }),
    ]);
    expect(client.snapshot()[0].policy).toMatchObject({ staleTime: 100, strategy: 'swr' });
    vi.advanceTimersByTime(100);
    expect(client.snapshot()[0].isStale).toBe(true);
  });

  it('can write data that is older than now', () => {
    vi.advanceTimersByTime(1000);
    const updatedAt = Date.now() - 500;
    client.setData('k', 1, { updatedAt, staleTime: 600 });
    expect(client.getState('k')?.dataUpdatedAt).toBe(updatedAt);
    vi.advanceTimersByTime(100);
    expect(client.snapshot()[0].isStale).toBe(true);
  });

  it('stops listening to the environment when destroyed', () => {
    const { client, environment } = createTestClient();
    expect(environment.listenerCount).toBeGreaterThan(0);
    client.destroy();
    expect(environment.listenerCount).toBe(0);
  });

  it('prefetch fills the cache and swallows errors', async () => {
    const { client } = createTestClient();
    await client.prefetch({ key: 'a', loader: () => 1 });
    await client.prefetch({ key: 'b', loader: () => Promise.reject(new Error('x')) });
    expect(client.getData('a')).toBe(1);
    expect(client.getState('b')?.status).toBe('error');
  });
});

describe('QueryClient: edge cases', () => {
  let client: QueryClient;
  let environment: TestEnvironment;

  const mount = <T>(options: ObserverOptions<T>): QueryObserver<T> => {
    const observer = new QueryObserver<T>(client, () => options);
    observer.sync();
    return observer;
  };
  const failing = (message = 'x'): (() => Promise<never>) => {
    return () => Promise.reject(new Error(message));
  };
  const record = (): CacheEvent[] => {
    const events: CacheEvent[] = [];
    client.subscribe((event) => events.push(event));
    return events;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  describe('fetch', () => {
    it('rejects when the loader throws instead of returning a promise', async () => {
      const error = new Error('sync');
      const result = client.fetch({
        key: 'k',
        loader: () => {
          throw error;
        },
      });
      await expect(result).rejects.toBe(error);
      expect(client.getState('k')).toMatchObject({ status: 'error', error, failureCount: 1 });
    });

    it('rejects with whatever the loader rejects with', async () => {
      for (const [index, reason] of ['text', 0, null, undefined, { code: 404 }].entries()) {
        const result = client.fetch({
          key: ['reason', index],
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- on purpose
          loader: () => Promise.reject(reason),
        });
        await expect(result).rejects.toBe(reason);
      }
      expect(client.snapshot().every(({ state }) => state.status === 'error')).toBe(true);
    });

    it.each([
      ['a function', [() => 1]],
      ['a map', [new Map()]],
      ['a symbol', [Symbol('s')]],
      ['a set', [new Set([1])]],
      ['a regular expression', [/x/]],
      ['a bigint', [1n]],
    ])('rejects a key with %s, and creates no entry', async (_, key) => {
      const loader = vi.fn(() => 1);
      await expect(client.fetch({ key, loader })).rejects.toBeInstanceOf(TypeError);
      expect(loader).not.toHaveBeenCalled();
      expect(client.snapshot()).toEqual([]);
    });

    it('throws for an unusable key when reading or writing', () => {
      const key = [new Map()];
      expect(() => client.getData(key)).toThrow(TypeError);
      expect(() => client.getState(key)).toThrow(TypeError);
      expect(() => {
        client.setData(key, 1);
      }).toThrow(TypeError);
      expect(client.snapshot()).toEqual([]);
    });

    it('treats a scalar key and a one-element key as the same entry', async () => {
      const loader = vi.fn(() => 1);
      await client.fetch({ key: 'k', loader });
      await client.fetch({ key: ['k'], loader });
      expect(loader).toHaveBeenCalledTimes(1);
      expect(client.snapshot()).toHaveLength(1);
    });

    it('finds an entry whatever the property order of its key', async () => {
      const loader = vi.fn(() => 1);
      await client.fetch({ key: ['list', { page: 1, sort: 'asc' }], loader });
      await client.fetch({ key: ['list', { sort: 'asc', page: 1 }], loader });
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('keeps different keys apart', async () => {
      const loader = vi.fn(({ key }: { key: unknown }) => key);
      const keys = [['a', 1], ['a', '1'], ['a', [1]], ['a', { id: 1 }], ['a'], ['a', null]];
      for (const key of keys) await client.fetch({ key, loader });
      expect(loader).toHaveBeenCalledTimes(keys.length);
      expect(client.snapshot()).toHaveLength(keys.length);
    });

    it('serves data until it is exactly as old as its stale time', async () => {
      const loader = vi.fn(() => 1);
      const options = { key: 'k', loader, staleTime: 100, strategy: 'cache-first' } as const;
      await client.fetch(options);
      vi.advanceTimersByTime(99);
      await client.fetch(options);
      expect(loader).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      await client.fetch(options);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('never serves from the cache with a stale time of 0', async () => {
      const loader = vi.fn(() => 1);
      const options = { key: 'k', loader, staleTime: 0, strategy: 'cache-first' } as const;
      await client.fetch(options);
      await client.fetch(options);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('always serves from the cache with an infinite stale time', async () => {
      const loader = vi.fn(() => 1);
      const options = { key: 'k', loader, staleTime: Infinity, gcTime: Infinity };
      await client.fetch(options);
      vi.advanceTimersByTime(365 * 24 * 60 * 60 * 1000);
      await client.fetch(options);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('lets every caller decide what counts as fresh', async () => {
      const loader = vi.fn(() => 1);
      await client.fetch({ key: 'k', loader });
      vi.advanceTimersByTime(50);
      await client.fetch({ key: 'k', loader, staleTime: 100 });
      expect(loader).toHaveBeenCalledTimes(1);
      await client.fetch({ key: 'k', loader, staleTime: 10, strategy: 'cache-first' });
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('joins a running request, even if the caller brings another loader', async () => {
      const second = vi.fn(() => 'second');
      const results = Promise.all([
        client.fetch({ key: 'k', loader: () => after(10, 'first') }),
        client.fetch({ key: 'k', loader: second }),
      ]);
      await vi.advanceTimersByTimeAsync(10);
      await expect(results).resolves.toEqual(['first', 'first']);
      expect(second).not.toHaveBeenCalled();
    });

    it('loads different keys at the same time', async () => {
      const loader = vi.fn(({ key }: { key: unknown }) => after(10, key));
      const results = Promise.all([1, 2, 3].map((id) => client.fetch({ key: ['k', id], loader })));
      expect(loader).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(10);
      await expect(results).resolves.toEqual([
        ['k', 1],
        ['k', 2],
        ['k', 3],
      ]);
    });

    it('tries again after a failure, because an error is not data', async () => {
      let fail = true;
      const loader = vi.fn(() => (fail ? failing()() : 'ok'));
      await client.fetch({ key: 'k', loader }).catch(() => {});
      fail = false;
      await expect(client.fetch({ key: 'k', loader })).resolves.toBe('ok');
      expect(client.getState('k')).toMatchObject({ status: 'success', error: null });
    });

    it('rejects a "cache-first" fetch that fails, but keeps the stale data', async () => {
      client.setData('k', 'stale');
      const options = {
        key: 'k',
        loader: failing(),
        staleTime: 0,
        strategy: 'cache-first',
      } as const;
      await expect(client.fetch(options)).rejects.toThrow('x');
      expect(client.getState('k')).toMatchObject({ status: 'error', data: 'stale' });
    });
  });

  describe('retries', () => {
    it('uses the defaults of the client', async () => {
      ({ client } = createTestClient({ defaults: { retry: 1, retryDelay: 10 } }));
      const loader = vi.fn(failing());
      client.fetch({ key: 'k', loader }).catch(() => {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('lets a query override the defaults of the client', async () => {
      ({ client } = createTestClient({ defaults: { retry: 5, retryDelay: 10 } }));
      const loader = vi.fn(failing());
      client.fetch({ key: 'k', loader, retry: 0 }).catch(() => {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('asks a retry function with the number of earlier failures and the error', async () => {
      const error = new Error('x');
      const retry = vi.fn((failureCount: number) => failureCount < 2);
      const retryDelay = vi.fn(() => 10);
      const loader = vi.fn(() => Promise.reject(error));
      client.fetch({ key: 'k', loader, retry, retryDelay }).catch(() => {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(3);
      expect(retry.mock.calls).toEqual([
        [0, error],
        [1, error],
        [2, error],
      ]);
      expect(retryDelay.mock.calls).toEqual([
        [0, error],
        [1, error],
      ]);
    });

    it('succeeds if a retry does', async () => {
      let attempt = 0;
      const result = client.fetch({
        key: 'k',
        loader: () => (++attempt < 3 ? failing()() : 'ok'),
        retry: 5,
        retryDelay: 10,
      });
      await vi.advanceTimersByTimeAsync(20);
      await expect(result).resolves.toBe('ok');
      expect(client.getState('k')).toMatchObject({ failureCount: 0, failureReason: null });
    });

    it('stops retrying when the fetch is cancelled', async () => {
      const loader = vi.fn(failing());
      client.fetch({ key: 'k', loader, retry: true, retryDelay: 10 }).catch(() => {});
      await vi.advanceTimersByTimeAsync(25);
      client.cancel('k');
      const calls = loader.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(calls);
    });

    it('stops retrying when the client is destroyed', async () => {
      const loader = vi.fn(failing());
      client.fetch({ key: 'k', loader, retry: true, retryDelay: 10 }).catch(() => {});
      await flush();
      client.destroy();
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([Infinity, 2 ** 31])('waits with a retry delay of %d', async (retryDelay) => {
      const loader = vi.fn(failing());
      client.fetch({ key: 'k', loader, retry: true, retryDelay }).catch(() => {});
      await vi.advanceTimersByTimeAsync(100);
      client.cancel();
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });

  describe('offline', () => {
    const state = (): unknown => client.getState('k');

    it('waits for the connection, and loads when it returns', async () => {
      environment.goOffline();
      const loader = vi.fn(() => 1);
      const result = client.fetch({ key: 'k', loader });
      await flush();
      expect(loader).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ status: 'pending', fetchStatus: 'paused' });
      environment.goOnline();
      await expect(result).resolves.toBe(1);
      expect(state()).toMatchObject({ status: 'success', fetchStatus: 'idle' });
    });

    it('serves fresh data without the network', async () => {
      await client.fetch({ key: 'k', loader: () => 1 });
      environment.goOffline();
      await expect(client.fetch({ key: 'k', loader: () => 2 })).resolves.toBe(1);
    });

    it('serves stale data at once with "swr", and refreshes it later', async () => {
      client.setData('k', 'stale');
      environment.goOffline();
      const options = { key: 'k', loader: () => 'fresh', staleTime: 0 };
      await expect(client.fetch(options)).resolves.toBe('stale');
      expect(state()).toMatchObject({ fetchStatus: 'paused', data: 'stale' });
      environment.goOnline();
      await flush();
      expect(client.getData('k')).toBe('fresh');
    });

    it('resumes every fetch that waited', async () => {
      environment.goOffline();
      const results = Promise.all(
        [1, 2, 3].map((id) => client.fetch({ key: ['k', id], loader: () => id })),
      );
      environment.goOnline();
      await expect(results).resolves.toEqual([1, 2, 3]);
    });

    it('stops waiting when the fetch is cancelled', async () => {
      const listeners = environment.listenerCount;
      environment.goOffline();
      const loader = vi.fn(() => 1);
      const result = client.fetch({ key: 'k', loader });
      expect(environment.listenerCount).toBe(listeners + 1);
      client.cancel();
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(environment.listenerCount).toBe(listeners);
      environment.goOnline();
      await flush();
      expect(loader).not.toHaveBeenCalled();
    });

    it('waits again if the connection is lost between two attempts', async () => {
      let attempt = 0;
      const result = client.fetch({
        key: 'k',
        loader: () => (++attempt === 1 ? failing()() : 'ok'),
        retry: 1,
        retryDelay: 10,
      });
      await flush();
      environment.goOffline();
      await vi.advanceTimersByTimeAsync(10);
      expect(state()).toMatchObject({ fetchStatus: 'paused', failureCount: 1 });
      environment.goOnline();
      await expect(result).resolves.toBe('ok');
    });

    it('does not wait in "always" mode', async () => {
      environment.goOffline();
      await expect(
        client.fetch({ key: 'k', loader: () => 1, networkMode: 'always' }),
      ).resolves.toBe(1);
    });

    it('tries once in "offlineFirst" mode', async () => {
      environment.goOffline();
      const loader = vi.fn(failing());
      client
        .fetch({ key: 'k', loader, networkMode: 'offlineFirst', retry: 3, retryDelay: 10 })
        .catch(() => {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(state()).toMatchObject({ fetchStatus: 'paused', failureCount: 1 });
    });

    it('can be written to while a fetch waits', async () => {
      environment.goOffline();
      const loader = vi.fn(() => 'loaded');
      const result = client.fetch({ key: 'k', loader });
      client.setData('k', 'written');
      await expect(result).resolves.toBe('written');
      environment.goOnline();
      await flush();
      expect(loader).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ fetchStatus: 'idle', data: 'written' });
    });
  });

  describe('setData', () => {
    it('gives the updater undefined when there is nothing yet', () => {
      const updater = vi.fn((previous: number | undefined) => (previous ?? 0) + 1);
      client.setData('n', updater);
      expect(updater).toHaveBeenCalledWith(undefined);
      expect(client.getData('n')).toBe(1);
    });

    it('stores undefined and other falsy values as data', () => {
      for (const value of [undefined, null, 0, '', false]) {
        client.setData(['falsy', String(value)], value);
        expect(client.getState(['falsy', String(value)])).toMatchObject({
          status: 'success',
          data: value,
          dataUpdatedAt: Date.now(),
        });
      }
    });

    it('uses policy and tags for a new entry only', () => {
      client.setData('k', 1, { tags: ['first'], staleTime: 100 });
      client.setData('k', 2, { tags: ['second'], staleTime: 200 });
      const [entry] = client.snapshot();
      expect(entry.tags).toEqual(['first']);
      expect(entry.policy.staleTime).toBe(100);
      expect(entry.state.data).toBe(2);
    });

    it('shows the new value wherever the key is used, without loading', async () => {
      const loader = vi.fn(() => 'loaded');
      const first = mount({ key: 'k', loader });
      const second = mount({ key: ['k'], loader });
      await flush();
      client.setData('k', 'written');
      expect(first.result().data).toBe('written');
      expect(second.result().data).toBe('written');
      await flush();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('makes the entry fresh', async () => {
      await client.fetch({ key: 'k', loader: () => 1 });
      await client.invalidate();
      client.setData('k', 2);
      expect(client.snapshot()[0]).toMatchObject({
        isStale: false,
        state: { isInvalidated: false },
      });
    });

    it('can write data that is stale from the start', async () => {
      const loader = vi.fn(() => 'loaded');
      client.setData('k', 'seed', { updatedAt: 0 });
      expect(client.snapshot()[0].isStale).toBe(true);
      await expect(client.fetch({ key: 'k', loader })).resolves.toBe('seed');
      await flush();
      expect(client.getData('k')).toBe('loaded');
    });

    it('keeps the references of parts that did not change', () => {
      const untouched = { id: 1 };
      client.setData('list', [untouched, { id: 2 }]);
      const before = client.getData<{ id: number }[]>('list');
      client.setData('list', [{ id: 1 }, { id: 3 }]);
      const after = client.getData<{ id: number }[]>('list');
      expect(after?.[0]).toBe(before?.[0]);
      expect(after?.[1]).toEqual({ id: 3 });
    });

    it('counts every write', () => {
      for (let i = 0; i < 5; i++) client.setData('k', 'same');
      expect(client.getState('k')?.dataUpdateCount).toBe(5);
    });

    it('passes on what the updater throws, and keeps the data', () => {
      const error = new Error('x');
      client.setData('k', 1);
      expect(() => {
        client.setData('k', () => {
          throw error;
        });
      }).toThrow(error);
      expect(client.getData('k')).toBe(1);
    });

    it('leaves no entry behind when the updater of a new entry throws', async () => {
      expect(() => {
        client.setData(
          'k',
          () => {
            throw new Error('x');
          },
          { gcTime: 10 },
        );
      }).toThrow('x');
      await vi.advanceTimersByTimeAsync(10);
      expect(client.snapshot()).toEqual([]);
    });

    describe('with an updater that throws', () => {
      const broken = (): never => {
        throw new Error('x');
      };

      it('keeps the empty entry of a new key until its time is up', () => {
        expect(() => {
          client.setData('k', broken, { gcTime: 10 });
        }).toThrow('x');
        expect(client.getState('k')).toMatchObject({ status: 'pending', data: undefined });
        expect(vi.getTimerCount()).toBe(1);
      });

      it('evicts that entry like any other unused one', () => {
        ({ client } = createTestClient({ maxEntries: 1 }));
        expect(() => {
          client.setData('failed', broken);
        }).toThrow('x');
        client.setData('other', 1);
        expect(client.snapshot().map((entry) => entry.hash)).toEqual(['["other"]']);
      });

      it('keeps no entry at all if nothing unused is kept', () => {
        ({ client } = createTestClient({ maxEntries: 0 }));
        const events = record();
        expect(() => {
          client.setData('k', broken);
        }).toThrow('x');
        expect(client.snapshot()).toEqual([]);
        expect(events.map((event) => event.type)).toEqual(['added', 'removed']);
      });

      it('does not give an existing entry more time', async () => {
        client.setData('k', 1, { gcTime: 100 });
        await vi.advanceTimersByTimeAsync(80);
        expect(() => {
          client.setData('k', broken);
        }).toThrow('x');
        await vi.advanceTimersByTimeAsync(20);
        expect(client.snapshot()).toEqual([]);
      });

      it('leaves an entry that is in use alone', async () => {
        const observer = mount({ key: 'k', loader: () => 1, gcTime: 10 });
        await flush();
        expect(() => {
          client.setData('k', broken);
        }).toThrow('x');
        await vi.advanceTimersByTimeAsync(1000);
        expect(observer.result()).toMatchObject({ status: 'success', data: 1 });
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });

  describe('getData and getState', () => {
    it('find nothing for a key that was never used', () => {
      expect(client.getData('k')).toBeUndefined();
      expect(client.getState('k')).toBeUndefined();
      expect(client.snapshot()).toEqual([]);
    });

    it('never load anything', async () => {
      const loader = vi.fn(() => 1);
      mount({ key: 'k', loader, enabled: false });
      client.getData('k');
      client.getState('k');
      await flush();
      expect(loader).not.toHaveBeenCalled();
    });

    it('return what is in memory, by reference', () => {
      const data = { name: 'Ann' };
      client.setData('k', data);
      expect(client.getData('k')).toBe(data);
      expect(client.getData(['k'])).toBe(data);
      expect(client.getState('k')).toBe(client.getState('k'));
    });

    it('show an entry while it is loading for the first time', () => {
      client.fetch({ key: 'k', loader: () => after(10, 1) }).catch(() => {});
      expect(client.getData('k')).toBeUndefined();
      expect(client.getState('k')).toMatchObject({ status: 'pending', fetchStatus: 'fetching' });
    });

    it('count as use, so that the entry is not the next to be evicted', () => {
      ({ client } = createTestClient({ maxEntries: 2 }));
      client.setData('a', 1);
      client.setData('b', 2);
      client.getData('a');
      client.setData('c', 3);
      expect(client.snapshot().map(({ key }) => key)).toEqual(['a', 'c']);
    });
  });

  describe('invalidate', () => {
    it('resolves when there is nothing to do', async () => {
      await expect(client.invalidate()).resolves.toBeUndefined();
      await expect(client.invalidate('unknown')).resolves.toBeUndefined();
      await expect(client.invalidate({ tags: ['unknown'] })).resolves.toBeUndefined();
      expect(client.snapshot()).toEqual([]);
    });

    it('marks only what matches', async () => {
      client.setData(['a', 1], 1);
      client.setData(['b', 1], 2);
      await client.invalidate(['a']);
      expect(client.getState(['a', 1])?.isInvalidated).toBe(true);
      expect(client.getState(['b', 1])?.isInvalidated).toBe(false);
    });

    it('refetches every observed entry that matches, once', async () => {
      const loader = vi.fn(({ key }: { key: unknown }) => key);
      for (const id of [1, 2, 3]) mount({ key: ['k', id], loader });
      mount({ key: ['k', 1], loader });
      mount({ key: ['other'], loader });
      await flush();
      loader.mockClear();
      await client.invalidate(['k']);
      expect(loader).toHaveBeenCalledTimes(3);
    });

    it('marks an entry stale that only a disabled observer uses, without loading it', async () => {
      client.setData('k', 'cached');
      const loader = vi.fn(() => 'loaded');
      const observer = mount({ key: 'k', loader, enabled: false });
      await client.invalidate();
      expect(loader).not.toHaveBeenCalled();
      expect(observer.result()).toMatchObject({ data: 'cached', isInvalidated: true });
    });

    it('restarts a fetch that an imperative caller waits for', async () => {
      let count = 0;
      const loader = vi.fn(() => after(10, ++count));
      const result = client.fetch({ key: 'k', loader });
      await vi.advanceTimersByTimeAsync(5);
      void client.invalidate();
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(2);
      expect(loader).toHaveBeenCalledTimes(2);
      expect(client.getState('k')).toMatchObject({ data: 2, isInvalidated: false });
    });

    it('can be awaited several times at once', async () => {
      let count = 0;
      const observer = mount({ key: 'k', loader: () => after(10, ++count) });
      await vi.advanceTimersByTimeAsync(10);
      const all = Promise.all([client.invalidate(), client.invalidate(), client.invalidate()]);
      await vi.advanceTimersByTimeAsync(10);
      await all;
      expect(observer.result()).toMatchObject({ data: 4, fetchStatus: 'idle' });
    });

    it('makes the next fetch load again, whatever its stale time', async () => {
      const loader = vi.fn(() => 1);
      const options = { key: 'k', loader, staleTime: Infinity, strategy: 'cache-first' } as const;
      await client.fetch(options);
      await client.invalidate();
      await client.fetch(options);
      expect(loader).toHaveBeenCalledTimes(2);
    });
  });

  describe('cancel', () => {
    it('does nothing when no fetch is running', () => {
      client.setData('k', 1);
      const events = record();
      client.cancel();
      client.cancel('unknown');
      expect(events).toEqual([]);
    });

    it('cancels only what matches', async () => {
      const first = client.fetch({ key: ['a', 1], loader: () => after(10, 1) });
      const second = client.fetch({ key: ['b', 1], loader: () => after(10, 2) });
      const cancelled = expect(first).rejects.toBeInstanceOf(CancelledError);
      client.cancel(['a']);
      await vi.advanceTimersByTimeAsync(10);
      await cancelled;
      await expect(second).resolves.toBe(2);
    });

    it('rejects everyone who waited for the fetch', async () => {
      const loader = (): Promise<number> => after(10, 1);
      const results = [client.fetch({ key: 'k', loader }), client.fetch({ key: 'k', loader })];
      client.cancel();
      await Promise.all(
        results.map((result) => expect(result).rejects.toBeInstanceOf(CancelledError)),
      );
    });

    it('leaves the entry usable', async () => {
      let count = 0;
      const loader = (): Promise<number> => after(10, ++count);
      client.fetch({ key: 'k', loader }).catch(() => {});
      client.cancel();
      const result = client.fetch({ key: 'k', loader });
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(2);
    });

    it('does not report a cancelled fetch as an error', async () => {
      client.fetch({ key: 'k', loader: () => after(10, 1) }).catch(() => {});
      client.cancel();
      await flush();
      expect(client.getState('k')).toMatchObject({ status: 'pending', error: null });
      expect(environment.errors).toEqual([]);
    });

    it('shows observers the state from before', async () => {
      const observer = mount({ key: 'k', loader: () => after(10, 1) });
      expect(observer.result().fetchStatus).toBe('fetching');
      client.cancel();
      expect(observer.result()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result().data).toBeUndefined();
    });
  });

  describe('remove', () => {
    it('does nothing when nothing matches', () => {
      client.setData('k', 1);
      const events = record();
      client.remove('unknown');
      expect(events).toEqual([]);
      expect(client.getData('k')).toBe(1);
    });

    it('removes by tag', () => {
      client.setData('a', 1, { tags: ['x'] });
      client.setData('b', 2, { tags: ['y'] });
      client.setData('c', 3, { tags: ['x', 'y'] });
      client.remove({ tags: ['x'] });
      expect(client.snapshot().map(({ key }) => key)).toEqual(['b']);
    });

    it('rejects a caller who waits for an entry that is removed', async () => {
      const result = client.fetch({ key: 'k', loader: () => after(10, 1) });
      client.remove('k');
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getState('k')).toBeUndefined();
    });

    it('empties an entry that is on screen, and announces that as a reset', async () => {
      const observer = mount({ key: 'k', loader: () => 1 });
      await flush();
      const events = record();
      client.remove('k');
      expect(events.map(({ type }) => type)).toEqual(['reset']);
      expect(observer.result()).toMatchObject({ status: 'pending', data: undefined });
      expect(client.snapshot()).toHaveLength(1);
    });

    it('loads an emptied entry again once it is invalidated', async () => {
      let count = 0;
      const observer = mount({ key: 'k', loader: () => ++count });
      await flush();
      client.remove('k');
      await client.invalidate('k');
      expect(observer.result()).toMatchObject({ status: 'success', data: 2 });
    });

    it('loads an emptied entry again when it is refetched by hand', async () => {
      let count = 0;
      const observer = mount({ key: 'k', loader: () => ++count });
      await flush();
      client.clear();
      await observer.refetch();
      expect(observer.result().data).toBe(2);
    });

    it('releases the timers of what it removes', () => {
      for (let i = 0; i < 10; i++) client.setData(['k', i], i);
      expect(vi.getTimerCount()).toBe(10);
      client.remove(['k']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('collects an emptied entry once it is no longer on screen', async () => {
      const observer = mount({ key: 'k', loader: () => 1, gcTime: 10 });
      await flush();
      client.clear();
      observer.destroy();
      await vi.advanceTimersByTimeAsync(10);
      expect(client.snapshot()).toEqual([]);
    });
  });

  describe('clear', () => {
    it('does nothing when the cache is empty', () => {
      expect(() => {
        client.clear();
      }).not.toThrow();
    });

    it('removes everything that is not on screen', async () => {
      client.setData('a', 1);
      await client.fetch({ key: 'b', loader: () => 2 });
      client.fetch({ key: 'c', loader: () => after(10, 3) }).catch(() => {});
      client.clear();
      expect(client.snapshot()).toEqual([]);
      expect(environment.pending).toBe(0);
    });

    it('can be used again afterwards', async () => {
      client.setData('k', 'old');
      client.clear();
      await expect(client.fetch({ key: 'k', loader: () => 'new' })).resolves.toBe('new');
    });
  });

  describe('events', () => {
    it('describe the entry and its state after the change', () => {
      const events = record();
      client.setData(['user', 1], 'Ann', { tags: ['people'] });
      expect(events).toEqual([
        expect.objectContaining({ type: 'added', key: ['user', 1], hash: '["user",1]' }),
        {
          type: 'set',
          key: ['user', 1],
          hash: '["user",1]',
          tags: ['people'],
          state: client.getState(['user', 1]),
        },
      ]);
    });

    it('include failed attempts, pauses and cancellations', async () => {
      const events = record();
      client.fetch({ key: 'k', loader: failing(), retry: 1, retryDelay: 10 }).catch(() => {});
      await flush();
      environment.goOffline();
      await vi.advanceTimersByTimeAsync(10);
      environment.goOnline();
      await flush();
      client.fetch({ key: 'k', loader: () => after(10, 1) }).catch(() => {});
      client.cancel();
      expect(events.map(({ type }) => type)).toEqual([
        'added',
        'fetch',
        'failure',
        'pause',
        'resume',
        'error',
        'fetch',
        'cancel',
      ]);
    });

    it('announce entries that are collected or evicted', async () => {
      ({ client } = createTestClient({ maxEntries: 1 }));
      const events = record();
      client.setData('a', 1, { gcTime: 10 });
      client.setData('b', 2, { gcTime: 10 });
      await vi.advanceTimersByTimeAsync(10);
      expect(events.map(({ type, key }) => `${type} ${String(key)}`)).toEqual([
        'added a',
        'set a',
        'added b',
        'set b',
        'removed a',
        'removed b',
      ]);
    });

    it('can be unsubscribed from more than once', () => {
      const listener = vi.fn();
      const unsubscribe = client.subscribe(listener);
      unsubscribe();
      unsubscribe();
      client.setData('k', 1);
      expect(listener).not.toHaveBeenCalled();
    });

    it('reach every listener, in the order they subscribed', () => {
      const order: number[] = [];
      for (const id of [1, 2, 3]) client.subscribe(() => order.push(id));
      client.setData('k', 1);
      expect(order).toEqual([1, 2, 3, 1, 2, 3]);
    });

    it('may change the cache from inside a listener', () => {
      client.subscribe((event) => {
        if (event.type === 'set' && event.key === 'source')
          client.setData('copy', event.state.data);
      });
      client.setData('source', 1);
      expect(client.getData('copy')).toBe(1);
    });
  });

  describe('snapshot', () => {
    it('is empty for a new client', () => {
      expect(client.snapshot()).toEqual([]);
    });

    it('counts the consumers of an entry, and says whether one of them is enabled', () => {
      const loader = (): number => 1;
      const disabled = mount({ key: 'k', loader, enabled: false });
      expect(client.snapshot()[0]).toMatchObject({ observers: 1, isActive: false });
      const enabled = mount({ key: 'k', loader });
      expect(client.snapshot()[0]).toMatchObject({ observers: 2, isActive: true });
      enabled.destroy();
      disabled.destroy();
      expect(client.snapshot()[0]).toMatchObject({ observers: 0, isActive: false });
    });

    it('calls an entry without data stale', () => {
      client.fetch({ key: 'k', loader: () => after(10, 1), staleTime: Infinity }).catch(() => {});
      expect(client.snapshot()[0].isStale).toBe(true);
    });

    it('shows the policy of the consumer that came first', () => {
      const loader = (): number => 1;
      const first = mount({ key: 'k', loader, staleTime: 1, tags: ['first'] });
      mount({ key: 'k', loader, staleTime: 2, tags: ['second'] });
      expect(client.snapshot()[0]).toMatchObject({ tags: ['first'], policy: { staleTime: 1 } });
      first.destroy();
      expect(client.snapshot()[0]).toMatchObject({ tags: ['second'], policy: { staleTime: 2 } });
    });

    it('is a new list every time', () => {
      client.setData('k', 1);
      const first = client.snapshot();
      first.pop();
      expect(client.snapshot()).toHaveLength(1);
    });
  });

  describe('garbage collection', () => {
    it('keeps unused data for five minutes by default', async () => {
      ({ client } = createTestClient());
      await client.fetch({ key: 'k', loader: () => 1 });
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      expect(client.getState('k')).toBeDefined();
    });

    it('collects unused data after five minutes by default', async () => {
      await client.fetch({ key: 'k', loader: () => 1 });
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(client.snapshot()).toEqual([]);
    });

    it('collects an entry that failed or was cancelled, too', async () => {
      await client.fetch({ key: 'failed', loader: failing(), gcTime: 10 }).catch(() => {});
      client.fetch({ key: 'cancelled', loader: () => after(100, 1), gcTime: 10 }).catch(() => {});
      client.cancel('cancelled');
      expect(client.snapshot()).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(10);
      expect(client.snapshot()).toEqual([]);
    });

    it('collects an entry with a gcTime of 0 right after its fetch', async () => {
      await expect(client.fetch({ key: 'k', loader: () => 1, gcTime: 0 })).resolves.toBe(1);
      await flush();
      expect(client.snapshot()).toEqual([]);
    });

    it('keeps an entry for the longest time anyone asked for', async () => {
      await client.fetch({ key: 'k', loader: () => 1, gcTime: 100 });
      await client.fetch({ key: 'k', loader: () => 1, gcTime: 10 });
      await vi.advanceTimersByTimeAsync(99);
      expect(client.getState('k')).toBeDefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(client.snapshot()).toEqual([]);
    });

    it('starts over whenever the entry is used', async () => {
      const options = {
        key: 'k',
        loader: () => 1,
        gcTime: 100,
        strategy: 'network-first',
      } as const;
      await client.fetch(options);
      await vi.advanceTimersByTimeAsync(80);
      await client.fetch(options);
      await vi.advanceTimersByTimeAsync(80);
      expect(client.getState('k')).toBeDefined();
    });

    it('does not start over when fresh data is only read', async () => {
      const loader = vi.fn(() => 1);
      await client.fetch({ key: 'k', loader, gcTime: 100 });
      await vi.advanceTimersByTimeAsync(80);
      await expect(client.fetch({ key: 'k', loader, gcTime: 100 })).resolves.toBe(1);
      expect(loader).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(20);
      expect(client.snapshot()).toEqual([]);
    });

    it('keeps one timer per unused entry, and none for entries in use', async () => {
      for (let i = 0; i < 5; i++) client.setData(['idle', i], i);
      const observers = [1, 2, 3].map((id) => mount({ key: ['used', id], loader: () => id }));
      await flush();
      expect(vi.getTimerCount()).toBe(5);
      for (const observer of observers) observer.destroy();
      expect(vi.getTimerCount()).toBe(8);
    });
  });

  describe('lifecycle', () => {
    it('can be destroyed twice', () => {
      client.destroy();
      expect(() => {
        client.destroy();
      }).not.toThrow();
    });

    it('rejects those who wait for a fetch when it is destroyed', async () => {
      const result = client.fetch({ key: 'k', loader: () => after(10, 1) });
      client.destroy();
      await expect(result).rejects.toBeInstanceOf(CancelledError);
    });

    it('stops waiting for the connection when it is destroyed', () => {
      environment.goOffline();
      client.fetch({ key: 'k', loader: () => 1 }).catch(() => {});
      client.destroy();
      expect(environment.listenerCount).toBe(0);
    });

    it('ignores focus and reconnect once it is destroyed', async () => {
      const loader = vi.fn(() => 1);
      mount({ key: 'k', loader, staleTime: 0 });
      await flush();
      client.destroy();
      environment.hide();
      environment.show();
      environment.goOffline();
      environment.goOnline();
      await flush();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('does not share anything with another client', async () => {
      const other = createTestClient().client;
      client.setData('k', 'mine');
      other.setData('k', 'theirs');
      await client.invalidate();
      client.clear();
      expect(other.getState('k')).toMatchObject({ data: 'theirs', isInvalidated: false });
      other.destroy();
    });

    it('leaves no pending work behind, whatever happened', async () => {
      await client.fetch({ key: 'ok', loader: () => 1 });
      await client.fetch({ key: 'failed', loader: failing() }).catch(() => {});
      client.fetch({ key: 'cancelled', loader: () => after(10, 1) }).catch(() => {});
      client.cancel('cancelled');
      client.fetch({ key: 'overwritten', loader: () => after(10, 1) }).catch(() => {});
      client.setData('overwritten', 2);
      client.fetch({ key: 'removed', loader: () => after(10, 1) }).catch(() => {});
      client.remove('removed');
      const observer = mount({ key: 'unmounted', loader: () => after(10, 1) });
      observer.destroy();
      await vi.advanceTimersByTimeAsync(10);
      expect(environment.pending).toBe(0);
    });
  });

  describe('defaults', () => {
    it('apply to every query that does not set its own', async () => {
      ({ client } = createTestClient({ defaults: { staleTime: 0, strategy: 'cache-first' } }));
      const loader = vi.fn(() => 1);
      await client.fetch({ key: 'k', loader });
      await client.fetch({ key: 'k', loader });
      await client.fetch({ key: 'k', loader, staleTime: 1000 });
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('fall back to the built-in policy where they have gaps', () => {
      ({ client } = createTestClient({ defaults: { staleTime: 1 } }));
      client.setData('k', 1);
      expect(client.snapshot()[0].policy).toMatchObject({
        staleTime: 1,
        gcTime: 5 * 60_000,
        strategy: 'swr',
        networkMode: 'online',
        storage: 'memory',
      });
    });

    it('cannot be changed afterwards', () => {
      expect(Object.isFrozen(client.defaults) || !('set' in client.defaults)).toBe(true);
      expect(client.defaults.staleTime).toBe(5 * 60_000);
    });
  });

  describe('prefetch', () => {
    it('does not load what is fresh', async () => {
      const loader = vi.fn(() => 1);
      await client.prefetch({ key: 'k', loader });
      await client.prefetch({ key: 'k', loader });
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('lets an observer start with data', async () => {
      await client.prefetch({ key: 'k', loader: () => 'ready' });
      const loader = vi.fn(() => 'again');
      const observer = mount({ key: 'k', loader });
      expect(observer.result()).toMatchObject({ status: 'success', data: 'ready' });
      expect(loader).not.toHaveBeenCalled();
    });

    it('resolves when its fetch is cancelled', async () => {
      const result = client.prefetch({ key: 'k', loader: () => after(10, 1) });
      client.cancel();
      await expect(result).resolves.toBeUndefined();
    });
  });
});
