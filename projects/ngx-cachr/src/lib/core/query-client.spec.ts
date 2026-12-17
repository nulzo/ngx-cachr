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
import type { CacheEvent, QueryOptions } from './types';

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
