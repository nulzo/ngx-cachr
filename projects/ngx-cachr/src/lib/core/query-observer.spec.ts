import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import type { QueryClient } from './query-client';
import { QueryObserver } from './query-observer';
import type { CacheKey, ObserverOptions } from './types';

describe('QueryObserver', () => {
  let client: QueryClient;
  let environment: TestEnvironment;

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  const observe = <T>(source: () => ObserverOptions<T>): QueryObserver<T> => {
    const observer = new QueryObserver<T>(client, source);
    observer.sync();
    return observer;
  };

  it('is idle until synced', () => {
    const observer = new QueryObserver(client, () => ({ key: 'k', loader: () => 1 }));
    expect(observer.result()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
    expect(client.snapshot()).toEqual([]);
  });

  it('shares one entry and one request between observers', async () => {
    const loader = vi.fn(async () => 1);
    const first = observe(() => ({ key: 'k', loader }));
    const second = observe(() => ({ key: 'k', loader }));
    await flush();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(first.result()).toEqual(second.result());
  });

  it('never shows one key’s data under another key', async () => {
    let id = 1;
    const observer = observe(() => ({
      key: ['user', id],
      loader: async () => (id === 1 ? 'one' : Promise.reject(new Error('404'))),
    }));
    await flush();
    expect(observer.result().data).toBe('one');
    id = 2;
    observer.sync();
    expect(observer.result()).toMatchObject({ data: undefined, status: 'pending' });
    await flush();
    expect(observer.result()).toMatchObject({ data: undefined, status: 'error' });
  });

  it('aborts the request of a key it left, if the loader uses the signal', async () => {
    let id = 1;
    const signals: AbortSignal[] = [];
    const observer = observe(() => ({
      key: ['user', id],
      loader: ({ abortSignal }) => {
        signals.push(abortSignal);
        return after(10, id);
      },
    }));
    id = 2;
    observer.sync();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
    expect(client.getState(['user', 1])).toMatchObject({ fetchStatus: 'idle', status: 'pending' });
  });

  it('lets an unused request finish into the cache if the loader ignores the signal', async () => {
    const observer = observe(() => ({ key: 'k', loader: () => after(10, 1) }));
    observer.destroy();
    await vi.advanceTimersByTimeAsync(10);
    expect(client.getData('k')).toBe(1);
  });

  it('does not abort a request that an imperative caller is waiting for', async () => {
    const options = {
      key: 'k',
      loader: ({ abortSignal }: { abortSignal: AbortSignal }) => after(10, abortSignal.aborted),
    };
    const observer = observe(() => options);
    const pending = client.fetch(options);
    observer.destroy();
    await vi.advanceTimersByTimeAsync(10);
    await expect(pending).resolves.toBe(false);
  });

  it('stops retrying once nobody is watching', async () => {
    const loader = vi.fn(() => Promise.reject(new Error('x')));
    const observer = observe(() => ({ key: 'k', loader, retry: true, retryDelay: 10 }));
    await flush();
    observer.destroy();
    await vi.advanceTimersByTimeAsync(1000);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('does nothing after being destroyed', async () => {
    const loader = vi.fn(() => 1);
    const observer = observe(() => ({ key: 'k', loader }));
    observer.destroy();
    observer.sync();
    await client.invalidate();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(client.snapshot()[0]).toMatchObject({ observers: 0 });
  });

  describe('when its source has moved on but it has not synced yet', () => {
    it('does not store the new key’s data under the old key', async () => {
      let id = 1;
      observe(() => ({ key: ['user', id], loader: async () => `user-${id}` }));
      await flush();
      id = 2;
      await client.invalidate(['user']);
      expect(client.getData(['user', 1])).toBe('user-1');
      expect(client.getState(['user', 1])).toMatchObject({
        isInvalidated: true,
        fetchStatus: 'idle',
      });
    });

    it('refetches through another observer that is still on the key', async () => {
      let id = 1;
      observe(() => ({ key: ['user', id], loader: async () => `moved-${id}` }));
      const other = observe(() => ({ key: ['user', 1], loader: async () => 'steady' }));
      await flush();
      id = 2;
      await client.invalidate(['user', 1]);
      expect(other.result().data).toBe('steady');
    });
  });

  describe('strategies', () => {
    beforeEach(() => {
      client.setData('k', 'cached');
    });

    it('swr shows stale data while revalidating', async () => {
      const observer = observe(() => ({ key: 'k', loader: async () => 'new', staleTime: 0 }));
      expect(observer.result()).toMatchObject({ data: 'cached', fetchStatus: 'fetching' });
      await flush();
      expect(observer.result().data).toBe('new');
    });

    it('cache-first hides stale data, also after an error', async () => {
      const loader = vi.fn<() => Promise<string>>(() => Promise.reject(new Error('x')));
      const observer = observe(() => ({ key: 'k', loader, staleTime: 0, strategy: 'cache-first' }));
      expect(observer.result()).toMatchObject({ data: undefined, status: 'pending' });
      await flush();
      expect(observer.result()).toMatchObject({ data: undefined, status: 'error' });
      loader.mockResolvedValue('new');
      await client.invalidate();
      expect(observer.result()).toMatchObject({ data: 'new', status: 'success' });
    });

    it('cache-first shows fresh data without a request', () => {
      const loader = vi.fn(() => 'new');
      const observer = observe(() => ({ key: 'k', loader, strategy: 'cache-first' }));
      expect(observer.result().data).toBe('cached');
      expect(loader).not.toHaveBeenCalled();
    });

    it('network-first hides cached data until the network fails', async () => {
      const observer = observe<string>(() => ({
        key: 'k',
        loader: () => Promise.reject(new Error('offline')),
        strategy: 'network-first',
      }));
      expect(observer.result()).toMatchObject({ data: undefined, status: 'pending' });
      await flush();
      expect(observer.result()).toMatchObject({ data: 'cached', status: 'error' });
    });
  });

  it('does not fetch again when only other options change', async () => {
    const loader = vi.fn(() => 1);
    const observer = observe(() => ({ key: 'k', loader, staleTime: 0 }));
    await flush();
    observer.sync();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  describe('enabled', () => {
    it('waits until it is enabled', async () => {
      let enabled = false;
      const events: string[] = [];
      client.subscribe(({ type }) => events.push(type));
      const observer = observe(() => ({ key: 'k', loader: () => 1, enabled }));
      environment.show();
      await client.invalidate();
      expect(events).not.toContain('fetch');
      expect(observer.result()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });

      enabled = true;
      observer.sync();
      await flush();
      expect(observer.result().data).toBe(1);
    });

    it('does not poll on behalf of others while disabled', () => {
      const observer = observe(() => ({
        key: 'k',
        loader: () => 1,
        enabled: false,
        refetchInterval: 100,
      }));
      expect(observer.refetchInterval()).toBe(false);
    });

    it('shows cached data while disabled', () => {
      client.setData('k', 1);
      const observer = observe(() => ({ key: 'k', loader: () => 2, enabled: false }));
      expect(observer.result().data).toBe(1);
    });

    it('can still be refetched by hand', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => 1, enabled: false }));
      await observer.refetch();
      expect(observer.result().data).toBe(1);
    });

    it('does not fetch again when enabled while the data is fresh', async () => {
      let enabled = true;
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, enabled }));
      await flush();
      enabled = false;
      observer.sync();
      enabled = true;
      observer.sync();
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });

  describe('placeholder', () => {
    const load = (key: number, value: string) => ({ key, loader: () => after(10, value) });

    it('is shown until the data arrives, and never cached', async () => {
      const observer = observe(() => ({ ...load(1, 'real'), placeholder: 'fake' }));
      expect(observer.result()).toMatchObject({
        status: 'success',
        data: 'fake',
        isPlaceholder: true,
        fetchStatus: 'fetching',
      });
      expect(client.getData(1)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result()).toMatchObject({ data: 'real', isPlaceholder: false });
    });

    it('can keep the previous key’s data, also across several quick switches', async () => {
      let id = 1;
      const observer = observe(() => ({
        ...load(id, `page ${id}`),
        placeholder: (previous: string | undefined) => previous,
      }));
      await vi.advanceTimersByTimeAsync(10);
      for (id of [2, 3]) {
        observer.sync();
        expect(observer.result()).toMatchObject({ data: 'page 1', isPlaceholder: true });
      }
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result()).toMatchObject({ data: 'page 3', isPlaceholder: false });
    });

    it('gives way to an error', async () => {
      const observer = observe<string>(() => ({
        key: 'k',
        loader: () => Promise.reject(new Error('x')),
        placeholder: 'fake',
      }));
      await flush();
      expect(observer.result()).toMatchObject({ status: 'error', data: undefined });
    });

    it('is gone after the cache is cleared, so a logout leaves nothing behind', async () => {
      let id = 1;
      const observer = observe(() => ({
        ...load(id, 'secret'),
        placeholder: (previous: string | undefined) => previous,
      }));
      await vi.advanceTimersByTimeAsync(10);
      id = 2;
      observer.sync();
      client.clear();
      expect(observer.result().data).toBeUndefined();
    });
  });

  describe('refetching on focus and reconnect', () => {
    const triggers = {
      refetchOnFocus: () => {
        environment.hide();
        environment.show();
      },
      refetchOnReconnect: () => {
        environment.goOffline();
        environment.goOnline();
      },
    };

    describe.each(['refetchOnFocus', 'refetchOnReconnect'] as const)('%s', (option) => {
      it.each([
        { value: true, staleTime: 0, calls: 2 },
        { value: true, staleTime: 1000, calls: 1 },
        { value: 'always', staleTime: 1000, calls: 2 },
        { value: false, staleTime: 0, calls: 1 },
      ] as const)('$value with staleTime $staleTime', async ({ value, staleTime, calls }) => {
        const loader = vi.fn(() => 1);
        observe(() => ({ key: 'k', loader, staleTime, [option]: value }));
        await flush();
        triggers[option]();
        await flush();
        expect(loader).toHaveBeenCalledTimes(calls);
      });
    });

    it('ignores entries that nobody uses', async () => {
      const loader = vi.fn(() => 1);
      await client.fetch({ key: 'k', loader, staleTime: 0 });
      triggers.refetchOnFocus();
      await flush();
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });
});

describe('QueryObserver: edge cases', () => {
  let client: QueryClient;
  let environment: TestEnvironment;

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  const observe = <T>(source: () => ObserverOptions<T>): QueryObserver<T> => {
    const observer = new QueryObserver<T>(client, source);
    observer.sync();
    return observer;
  };
  const observers = (key: CacheKey): number | undefined =>
    client.snapshot().find((entry) => entry.hash === JSON.stringify([key].flat()))?.observers;

  describe('result', () => {
    it('is empty before the first sync, whatever is cached', () => {
      client.setData('k', 'cached');
      const observer = new QueryObserver(client, () => ({ key: 'k', loader: () => 'loaded' }));
      expect(observer.result()).toEqual({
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
      });
      expect(observer.query).toBeUndefined();
    });

    it('is the same object as long as nothing changes', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      await flush();
      expect(observer.result()).toBe(observer.result());
    });

    it('follows the entry: writes, invalidations and removals', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => 'loaded', enabled: false }));
      client.setData('k', 'written');
      expect(observer.result()).toMatchObject({ status: 'success', data: 'written' });
      await client.invalidate('k');
      expect(observer.result().isInvalidated).toBe(true);
      client.remove('k');
      expect(observer.result()).toMatchObject({ status: 'pending', data: undefined });
    });

    it('shows the failed attempts while the query retries', async () => {
      const error = new Error('x');
      const observer = observe<number>(() => ({
        key: 'k',
        loader: () => Promise.reject(error),
        retry: 1,
        retryDelay: 10,
      }));
      await flush();
      expect(observer.result()).toMatchObject({
        status: 'pending',
        fetchStatus: 'fetching',
        failureCount: 1,
        failureReason: error,
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result()).toMatchObject({ status: 'error', error, failureCount: 2 });
    });

    it('says when the query waits for the network', async () => {
      environment.goOffline();
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      expect(observer.result()).toMatchObject({ status: 'pending', fetchStatus: 'paused' });
      environment.goOnline();
      await flush();
      expect(observer.result()).toMatchObject({ status: 'success', fetchStatus: 'idle', data: 1 });
    });

    it('keeps the data when a refetch fails', async () => {
      let fail = false;
      const observer = observe(() => ({
        key: 'k',
        loader: () => (fail ? Promise.reject(new Error('x')) : 'good'),
      }));
      await flush();
      fail = true;
      await observer.refetch();
      expect(observer.result()).toMatchObject({ status: 'error', data: 'good' });
    });
  });

  describe('changing the key', () => {
    it('leaves the old entry and joins the new one', async () => {
      let id = 1;
      const observer = observe(() => ({ key: ['user', id], loader: () => id }));
      await flush();
      expect(observer.query?.hash).toBe('["user",1]');
      id = 2;
      observer.sync();
      expect(observer.query?.hash).toBe('["user",2]');
      expect(observers(['user', 1])).toBe(0);
      expect(observers(['user', 2])).toBe(1);
    });

    it('shows what is cached for a key it returns to, without loading again', async () => {
      let id = 1;
      const loader = vi.fn(() => `user ${id}`);
      const observer = observe(() => ({ key: ['user', id], loader }));
      await flush();
      id = 2;
      observer.sync();
      await flush();
      id = 1;
      observer.sync();
      expect(observer.result()).toMatchObject({ data: 'user 1', fetchStatus: 'idle' });
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('refreshes a key it returns to if that has become stale', async () => {
      let id = 1;
      let revision = 'a';
      const observer = observe(() => ({
        key: ['user', id],
        loader: () => `${id}${revision}`,
        staleTime: 100,
      }));
      await flush();
      id = 2;
      observer.sync();
      await vi.advanceTimersByTimeAsync(100);
      revision = 'b';
      id = 1;
      observer.sync();
      expect(observer.result()).toMatchObject({ data: '1a', fetchStatus: 'fetching' });
      await flush();
      expect(observer.result().data).toBe('1b');
    });

    it('lets the entry it left be collected', async () => {
      let id = 1;
      const observer = observe(() => ({ key: ['user', id], loader: () => id, gcTime: 10 }));
      await flush();
      id = 2;
      observer.sync();
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getState(['user', 1])).toBeUndefined();
      expect(client.getState(['user', 2])).toBeDefined();
    });

    it('does not count twice on an entry when synced repeatedly', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      for (let i = 0; i < 5; i++) observer.sync();
      expect(observers('k')).toBe(1);
      observer.destroy();
      expect(observers('k')).toBe(0);
    });

    it('treats equal keys as the same entry, whatever their shape', async () => {
      let key: CacheKey = 'k';
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key, loader, staleTime: 0 }));
      await flush();
      const query = observer.query;
      key = ['k'];
      observer.sync();
      expect(observer.query).toBe(query);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('drops the late answer of a key it left', async () => {
      let id = 1;
      const observer = observe(() => ({ key: ['user', id], loader: () => after(id * 10, id) }));
      id = 2;
      observer.sync();
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result().data).toBeUndefined();
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result().data).toBe(2);
    });
  });

  describe('sharing an entry', () => {
    it('uses the options of the observer that came first', async () => {
      const first = vi.fn(() => 'first');
      const second = vi.fn(() => 'second');
      const a = observe(() => ({ key: 'k', loader: first, tags: ['first'] }));
      const b = observe(() => ({ key: 'k', loader: second, tags: ['second'] }));
      await flush();
      expect(second).not.toHaveBeenCalled();
      expect([a.result().data, b.result().data]).toEqual(['first', 'first']);
      expect(client.snapshot()[0].tags).toEqual(['first']);
    });

    it('falls back to the next observer when the first one leaves', async () => {
      const second = vi.fn(() => 'second');
      const a = observe(() => ({ key: 'k', loader: () => 'first' }));
      const b = observe(() => ({ key: 'k', loader: second }));
      await flush();
      a.destroy();
      await client.invalidate();
      expect(b.result().data).toBe('second');
    });

    it('skips an observer that is disabled when looking for a loader', async () => {
      const disabled = vi.fn(() => 'disabled');
      observe(() => ({ key: 'k', loader: disabled, enabled: false }));
      const enabled = observe(() => ({ key: 'k', loader: () => 'enabled' }));
      await flush();
      expect(disabled).not.toHaveBeenCalled();
      expect(enabled.result().data).toBe('enabled');
    });

    it('keeps the request for the observers that stay', async () => {
      const signals: AbortSignal[] = [];
      const source = (): ObserverOptions<number> => ({
        key: 'k',
        loader: ({ abortSignal }) => {
          signals.push(abortSignal);
          return after(10, 1);
        },
      });
      const leaving = observe(source);
      const staying = observe(source);
      leaving.destroy();
      expect(signals[0].aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(staying.result().data).toBe(1);
    });

    it('lets each observer judge freshness by its own stale time', async () => {
      const loader = vi.fn(() => 1);
      observe(() => ({ key: 'k', loader, staleTime: Infinity }));
      await flush();
      vi.advanceTimersByTime(1000);
      observe(() => ({ key: 'k', loader, staleTime: 10 }));
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('shows each observer the entry the way its own strategy says', () => {
      client.setData('k', 'stale', { updatedAt: 0 });
      const loader = (): Promise<string> => after(10, 'new');
      const patient = observe(() => ({ key: 'k', loader, strategy: 'cache-first' }));
      const eager = observe(() => ({ key: 'k', loader, strategy: 'swr' }));
      expect(eager.result()).toMatchObject({ status: 'success', data: 'stale' });
      expect(patient.result()).toMatchObject({ status: 'pending', data: undefined });
    });
  });

  describe('strategies', () => {
    it('cache-first shows what the refetch brings', async () => {
      client.setData('k', 'stale', { updatedAt: 0 });
      const observer = observe(() => ({
        key: 'k',
        loader: () => after(10, 'new'),
        strategy: 'cache-first',
      }));
      expect(observer.result()).toMatchObject({
        status: 'pending',
        fetchStatus: 'fetching',
        data: undefined,
        dataUpdatedAt: undefined,
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result()).toMatchObject({ status: 'success', data: 'new' });
    });

    it('network-first shows what the network brings', async () => {
      client.setData('k', 'cached');
      const observer = observe(() => ({
        key: 'k',
        loader: () => after(10, 'new'),
        strategy: 'network-first',
      }));
      expect(observer.result()).toMatchObject({ status: 'pending', data: undefined });
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result()).toMatchObject({ status: 'success', data: 'new' });
    });

    it('network-first refetches fresh data on every mount', async () => {
      const loader = vi.fn(() => 1);
      const source = (): ObserverOptions<number> => ({
        key: 'k',
        loader,
        strategy: 'network-first',
      });
      observe(source).destroy();
      await flush();
      observe(source);
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('shows nothing hidden once the entry is written to', () => {
      client.setData('k', 'stale', { updatedAt: 0 });
      const observer = observe(() => ({
        key: 'k',
        loader: () => after(10, 'new'),
        strategy: 'cache-first',
      }));
      client.setData('k', 'written');
      expect(observer.result()).toMatchObject({ status: 'success', data: 'written' });
    });

    it('does not reveal anything under a key that it has left', async () => {
      client.setData('a', 'stale a', { updatedAt: 0 });
      client.setData('b', 'stale b', { updatedAt: 0 });
      let key = 'a';
      const observer = observe(() => ({
        key,
        loader: () => (key === 'a' ? Promise.reject(new Error('x')) : after(20, 'new b')),
        strategy: 'network-first' as const,
      }));
      key = 'b';
      observer.sync();
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result()).toMatchObject({ status: 'pending', data: undefined });
      await vi.advanceTimersByTimeAsync(10);
      expect(observer.result().data).toBe('new b');
    });
  });

  describe('enabled', () => {
    it('does not load on mount, on focus, on reconnect or on invalidation', async () => {
      const loader = vi.fn(() => 1);
      observe(() => ({ key: 'k', loader, enabled: false, staleTime: 0 }));
      environment.hide();
      environment.show();
      environment.goOffline();
      environment.goOnline();
      await client.invalidate();
      expect(loader).not.toHaveBeenCalled();
    });

    it('loads when it is enabled later, if the data is stale by then', async () => {
      let enabled = false;
      client.setData('k', 'cached', { updatedAt: 0 });
      const loader = vi.fn(() => 'loaded');
      const observer = observe(() => ({ key: 'k', loader, enabled }));
      expect(observer.result().data).toBe('cached');
      enabled = true;
      observer.sync();
      await flush();
      expect(observer.result().data).toBe('loaded');
    });

    it('stops loading for the query once it is disabled', async () => {
      let enabled = true;
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, enabled, staleTime: 0 }));
      await flush();
      enabled = false;
      observer.sync();
      await client.invalidate();
      environment.hide();
      environment.show();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('loads for a refetch by hand, and keeps that request when it leaves', async () => {
      const observer = observe(() => ({
        key: 'k',
        loader: ({ abortSignal }) => after(10, abortSignal.aborted),
        enabled: false,
      }));
      const done = observer.refetch();
      observer.destroy();
      await vi.advanceTimersByTimeAsync(10);
      await done;
      expect(client.getData('k')).toBe(false);
    });
  });

  describe('refetch', () => {
    it('syncs first, so that it loads the key that is wanted now', async () => {
      let id = 1;
      const observer = new QueryObserver(client, () => ({ key: ['user', id], loader: () => id }));
      id = 2;
      await observer.refetch();
      expect(observer.result().data).toBe(2);
      expect(client.getState(['user', 1])).toBeUndefined();
    });

    it('replaces a request that is running', async () => {
      let count = 0;
      const loader = vi.fn(() => after(10, ++count));
      const observer = observe(() => ({ key: 'k', loader }));
      await vi.advanceTimersByTimeAsync(5);
      const done = observer.refetch();
      await vi.advanceTimersByTimeAsync(10);
      await done;
      expect(loader).toHaveBeenCalledTimes(2);
      expect(observer.result().data).toBe(2);
    });

    it('loads even if the data is fresh', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, staleTime: Infinity }));
      await flush();
      await observer.refetch();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('resolves when the refetch fails', async () => {
      const observer = observe<number>(() => ({
        key: 'k',
        loader: () => Promise.reject(new Error('x')),
      }));
      await expect(observer.refetch()).resolves.toBeUndefined();
      expect(observer.result().status).toBe('error');
    });

    it('resolves at once while offline, and loads when the connection returns', async () => {
      environment.goOffline();
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      await expect(observer.refetch()).resolves.toBeUndefined();
      expect(observer.result().fetchStatus).toBe('paused');
      environment.goOnline();
      await flush();
      expect(observer.result().data).toBe(1);
    });

    it('does nothing once the observer is destroyed', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader }));
      await flush();
      observer.destroy();
      await expect(observer.refetch()).resolves.toBeUndefined();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(observer.query).toBeUndefined();
    });
  });

  describe('destroy', () => {
    it('can be done before the first sync, and more than once', () => {
      const observer = new QueryObserver(client, () => ({ key: 'k', loader: () => 1 }));
      expect(() => {
        observer.destroy();
        observer.destroy();
      }).not.toThrow();
      expect(client.snapshot()).toEqual([]);
    });

    it('leaves the entry once, however often it is called', async () => {
      const events: string[] = [];
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      await flush();
      client.subscribe(({ type }) => events.push(type));
      observer.destroy();
      observer.destroy();
      expect(events).toEqual(['observers']);
    });

    it('keeps showing what it showed last', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      await flush();
      observer.destroy();
      expect(observer.result().data).toBe(1);
    });

    it('gives up a request that waits for the network', () => {
      const listeners = environment.listenerCount;
      environment.goOffline();
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      expect(environment.listenerCount).toBe(listeners + 1);
      observer.destroy();
      expect(environment.listenerCount).toBe(listeners);
      expect(client.getState('k')).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
    });

    it('leaves no pending work behind', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => after(10, 1) }));
      expect(environment.pending).toBe(1);
      observer.destroy();
      await vi.advanceTimersByTimeAsync(10);
      expect(environment.pending).toBe(0);
    });
  });

  describe('placeholder', () => {
    it.each([0, '', false, null])('shows %j, which is a value like any other', (placeholder) => {
      const observer = observe<unknown>(() => ({
        key: 'k',
        loader: () => after(10, 'real'),
        placeholder,
      }));
      expect(observer.result()).toMatchObject({
        status: 'success',
        data: placeholder,
        isPlaceholder: true,
      });
    });

    it('is not used when there is data in the cache', () => {
      client.setData('k', 'cached');
      const observer = observe(() => ({ key: 'k', loader: () => 'new', placeholder: 'fake' }));
      expect(observer.result()).toMatchObject({ data: 'cached', isPlaceholder: false });
    });

    it('stands in for stale data that its strategy hides', () => {
      client.setData('k', 'stale', { updatedAt: 0 });
      const observer = observe(() => ({
        key: 'k',
        loader: () => after(10, 'new'),
        strategy: 'cache-first',
        placeholder: 'fake',
      }));
      expect(observer.result()).toMatchObject({ data: 'fake', isPlaceholder: true });
    });

    it('is shown while the observer is disabled', () => {
      const observer = observe(() => ({
        key: 'k',
        loader: () => 'real',
        enabled: false,
        placeholder: 'fake',
      }));
      expect(observer.result()).toMatchObject({
        status: 'success',
        fetchStatus: 'idle',
        data: 'fake',
        isPlaceholder: true,
      });
    });

    it('gets undefined as the previous value at first', () => {
      const placeholder = vi.fn((previous: string | undefined) => previous ?? 'none');
      const observer = observe(() => ({ key: 'k', loader: () => after(10, 'real'), placeholder }));
      expect(placeholder).toHaveBeenCalledWith(undefined);
      expect(observer.result().data).toBe('none');
    });

    it('is computed once per key, not on every read', () => {
      const placeholder = vi.fn(() => 'fake');
      const observer = observe(() => ({ key: 'k', loader: () => after(10, 'real'), placeholder }));
      observer.result();
      observer.result();
      observer.sync();
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it('is seen by this observer only', () => {
      const loader = (): Promise<string> => after(10, 'real');
      const withPlaceholder = observe(() => ({ key: 'k', loader, placeholder: 'fake' }));
      const without = observe(() => ({ key: 'k', loader }));
      expect(withPlaceholder.result().data).toBe('fake');
      expect(without.result()).toMatchObject({ status: 'pending', data: undefined });
    });

    it('stays while the first load waits for the network', () => {
      environment.goOffline();
      const observer = observe(() => ({ key: 'k', loader: () => 'real', placeholder: 'fake' }));
      expect(observer.result()).toMatchObject({
        data: 'fake',
        isPlaceholder: true,
        fetchStatus: 'paused',
      });
    });

    it('returns when a first load is cancelled', () => {
      const observer = observe(() => ({
        key: 'k',
        loader: () => after(10, 'real'),
        placeholder: 'fake',
      }));
      client.cancel();
      expect(observer.result()).toMatchObject({
        data: 'fake',
        isPlaceholder: true,
        fetchStatus: 'idle',
      });
    });
  });

  describe('refetchInterval', () => {
    it('is off by default', () => {
      expect(observe(() => ({ key: 'k', loader: () => 1 })).refetchInterval()).toBe(false);
    });

    it('is the number that was given', () => {
      const observer = observe(() => ({ key: 'k', loader: () => 1, refetchInterval: 250 }));
      expect(observer.refetchInterval()).toBe(250);
    });

    it('can depend on what the observer shows', async () => {
      let done = false;
      const refetchInterval = vi.fn(({ data }: { data: { done: boolean } | undefined }) =>
        data?.done ? false : 100,
      );
      const observer = observe(() => ({ key: 'job', loader: () => ({ done }), refetchInterval }));
      expect(observer.refetchInterval()).toBe(100);
      expect(refetchInterval).toHaveBeenLastCalledWith(observer.result());
      await flush();
      expect(observer.refetchInterval()).toBe(100);
      done = true;
      await observer.refetch();
      expect(observer.refetchInterval()).toBe(false);
    });

    it('is off while the observer is disabled, without asking the function', () => {
      const refetchInterval = vi.fn(() => 100);
      const observer = observe(() => ({
        key: 'k',
        loader: () => 1,
        enabled: false,
        refetchInterval,
      }));
      expect(observer.refetchInterval()).toBe(false);
      expect(refetchInterval).not.toHaveBeenCalled();
    });
  });

  describe('poll', () => {
    it('loads again every interval, also if the data is fresh', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, staleTime: Infinity }));
      await flush();
      const stop = observer.poll(100);
      await vi.advanceTimersByTimeAsync(99);
      expect(loader).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(loader).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(300);
      expect(loader).toHaveBeenCalledTimes(5);
      stop();
    });

    it('stops when told to, and that can be done twice', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader }));
      await flush();
      const stop = observer.poll(100);
      await vi.advanceTimersByTimeAsync(100);
      stop();
      stop();
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps a single timer', async () => {
      const observer = observe(() => ({ key: 'k', loader: () => 1 }));
      await flush();
      const stop = observer.poll(10);
      await vi.advanceTimersByTimeAsync(1000);
      expect(vi.getTimerCount()).toBe(1);
      stop();
    });

    it('skips the turns at which the page is hidden', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, refetchOnFocus: false }));
      await flush();
      const stop = observer.poll(100);
      environment.hide();
      await vi.advanceTimersByTimeAsync(500);
      expect(loader).toHaveBeenCalledTimes(1);
      environment.show();
      await vi.advanceTimersByTimeAsync(100);
      expect(loader).toHaveBeenCalledTimes(2);
      stop();
    });

    it('carries on while the page is hidden if told to', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, refetchInBackground: true }));
      await flush();
      const stop = observer.poll(100);
      environment.hide();
      await vi.advanceTimersByTimeAsync(300);
      expect(loader).toHaveBeenCalledTimes(4);
      stop();
    });

    it('joins a request that is still running instead of starting another', async () => {
      const loader = vi.fn(() => after(250, 1));
      const observer = observe(() => ({ key: 'k', loader }));
      const stop = observer.poll(100);
      await vi.advanceTimersByTimeAsync(240);
      expect(loader).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(loader).toHaveBeenCalledTimes(2);
      stop();
    });

    it('follows the observer to another key', async () => {
      let id = 1;
      const loader = vi.fn(({ key }: { key: unknown }) => key);
      const observer = observe(() => ({ key: ['k', id], loader }));
      await flush();
      const stop = observer.poll(100);
      id = 2;
      observer.sync();
      await flush();
      loader.mockClear();
      await vi.advanceTimersByTimeAsync(100);
      expect(loader.mock.calls.map(([{ key }]) => key)).toEqual([['k', 2]]);
      stop();
    });

    it('loads nothing for an observer that is disabled', async () => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader, enabled: false }));
      const stop = observer.poll(100);
      await vi.advanceTimersByTimeAsync(300);
      expect(loader).not.toHaveBeenCalled();
      expect(observer.result()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
      stop();
    });

    it('loads nothing before the first sync or after the observer is destroyed', async () => {
      const loader = vi.fn(() => 1);
      const observer = new QueryObserver(client, () => ({ key: 'k', loader }));
      const stop = observer.poll(100);
      await vi.advanceTimersByTimeAsync(100);
      expect(loader).not.toHaveBeenCalled();
      observer.sync();
      await flush();
      observer.destroy();
      await vi.advanceTimersByTimeAsync(300);
      expect(loader).toHaveBeenCalledTimes(1);
      stop();
    });

    it('keeps going after a failure', async () => {
      let count = 0;
      const loader = vi.fn(() => (++count === 2 ? Promise.reject(new Error('x')) : count));
      const observer = observe(() => ({ key: 'k', loader }));
      await flush();
      const stop = observer.poll(100);
      await vi.advanceTimersByTimeAsync(100);
      expect(observer.result()).toMatchObject({ status: 'error', data: 1 });
      await vi.advanceTimersByTimeAsync(100);
      expect(observer.result()).toMatchObject({ status: 'success', data: 3 });
      stop();
    });

    it.each([Infinity, 2 ** 31])('does not hammer with an interval of %d', async (interval) => {
      const loader = vi.fn(() => 1);
      const observer = observe(() => ({ key: 'k', loader }));
      await flush();
      const stop = observer.poll(interval);
      await vi.advanceTimersByTimeAsync(100);
      stop();
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });
});
