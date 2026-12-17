import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import type { QueryClient } from './query-client';
import { QueryObserver } from './query-observer';
import type { ObserverOptions } from './types';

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
