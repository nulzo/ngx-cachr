import { computed, createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  CacheClient,
  injectQuery,
  provideNgxCachr,
  type CacheEvent,
  type CacheKey,
  type ObserverOptions,
  type QuerySnapshot,
} from 'ngx-cachr';
import { CacheActions, type Simulation } from './cache-actions';

describe('CacheActions', () => {
  let client: CacheClient;
  let actions: CacheActions;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false, staleTime: 1000 } })],
    });
    client = TestBed.inject(CacheClient);
    actions = TestBed.inject(CacheActions);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    localStorage.clear();
  });

  const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  const find = (key: CacheKey): QuerySnapshot | undefined => {
    const hash = JSON.stringify(typeof key === 'object' ? key : [key]);
    return client.snapshot().find((query) => query.hash === hash);
  };
  const snapshot = (key: CacheKey = 'k'): QuerySnapshot => find(key)!;
  /** Uses a query, like a component would. */
  const use = async <T>(
    key: CacheKey,
    loader: () => T | Promise<T>,
    options: Partial<ObserverOptions<T>> = {},
  ): Promise<void> => {
    TestBed.runInInjectionContext(() => injectQuery({ key, loader, ...options }));
    await flush();
  };
  const record = (): CacheEvent['type'][] => {
    const types: CacheEvent['type'][] = [];
    client.subscribe(({ type }) => types.push(type));
    return types;
  };

  describe('invalidate', () => {
    it('refetches the entry if it is in use', async () => {
      const loader = vi.fn(() => 'loaded');
      await use('k', loader);
      actions.invalidate(snapshot());
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(snapshot().state.isInvalidated).toBe(false);
    });

    it('only marks an unused entry stale', () => {
      client.setData('k', 1);
      actions.invalidate(snapshot());
      expect(snapshot()).toMatchObject({ isStale: true, state: { data: 1, isInvalidated: true } });
    });

    it('leaves the entries below the given one alone', async () => {
      const [parent, child] = [vi.fn(() => 1), vi.fn(() => 2)];
      await use(['a'], parent);
      await use(['a', 'b'], child);
      actions.invalidate(snapshot(['a']));
      await flush();
      expect(parent).toHaveBeenCalledTimes(2);
      expect(child).toHaveBeenCalledTimes(1);
    });

    it('never rejects, also if the refetch fails', async () => {
      const loader = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1);
      loader.mockRejectedValue(new Error('x'));
      await use('k', loader);
      actions.invalidate(snapshot());
      await flush();
      expect(snapshot().state).toMatchObject({ status: 'error', data: 1 });
    });
  });

  it('invalidateAll refetches what is in use, and marks the rest stale', async () => {
    const loader = vi.fn(() => 'loaded');
    await use('used', loader);
    client.setData('unused', 1);
    actions.invalidateAll();
    await flush();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(snapshot('unused').state.isInvalidated).toBe(true);
  });

  describe('cancel', () => {
    it('stops the fetch of the given entry only', async () => {
      const never = (): Promise<never> => new Promise(() => {});
      await use(['a'], never);
      await use(['a', 'b'], never);
      actions.cancel(snapshot(['a']));
      expect(snapshot(['a']).state.fetchStatus).toBe('idle');
      expect(snapshot(['a', 'b']).state.fetchStatus).toBe('fetching');
    });

    it('does nothing to an entry that is not fetching', () => {
      client.setData('k', 1);
      const events = record();
      actions.cancel(snapshot());
      expect(events).toEqual([]);
    });
  });

  describe('remove and reset', () => {
    it('removes an unused entry, and empties one in use', async () => {
      const loader = vi.fn(() => 'loaded');
      await use('used', loader);
      client.setData('unused', 1);
      actions.remove(snapshot('unused'));
      actions.remove(snapshot('used'));
      expect(find('unused')).toBeUndefined();
      expect(snapshot('used').state).toMatchObject({ status: 'pending', data: undefined });
      await flush();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('resets an unused entry by forgetting it', () => {
      client.setData('k', 1);
      actions.reset(snapshot());
      expect(client.snapshot()).toEqual([]);
    });

    it('resets an entry whose only consumer is disabled without loading it', async () => {
      const loader = vi.fn(() => 'loaded');
      client.setData('k', 'cached');
      await use('k', loader, { enabled: false });
      actions.reset(snapshot());
      await flush();
      expect(loader).not.toHaveBeenCalled();
      expect(snapshot().state).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
    });

    it('clear empties everything', async () => {
      await use('used', () => 'loaded');
      client.setData('unused', 1);
      actions.clear();
      expect(client.snapshot().map(({ key, state }) => [key, state.data])).toEqual([
        ['used', undefined],
      ]);
    });
  });

  describe('setData', () => {
    it('shows the new data to consumers', async () => {
      const query = TestBed.runInInjectionContext(() =>
        injectQuery({ key: 'k', loader: () => 'loaded' }),
      );
      await flush();
      actions.setData(snapshot(), 'edited');
      expect(query.data()).toBe('edited');
    });

    it('replaces the data instead of merging it', () => {
      client.setData('k', { a: 1, b: 2 });
      actions.setData(snapshot(), { a: 3 });
      expect(client.getData('k')).toEqual({ a: 3 });
    });

    it.each([undefined, null, 0, '', false])('can write %s', (data) => {
      client.setData('k', 'before');
      actions.setData(snapshot(), data);
      expect(snapshot().state).toMatchObject({ status: 'success', data });
      expect(snapshot().state.dataUpdatedAt).toBe(Date.now());
    });

    it('discards a fetch that is running, so that it cannot undo the edit', async () => {
      let finish: (value: string) => void = () => undefined;
      await use('k', () => new Promise<string>((resolve) => (finish = resolve)));
      actions.setData(snapshot(), 'edited');
      finish('loaded');
      await flush();
      expect(snapshot().state).toMatchObject({ data: 'edited', fetchStatus: 'idle' });
    });
  });

  describe('simulate', () => {
    let loader: ReturnType<typeof vi.fn<() => string>>;

    beforeEach(async () => {
      loader = vi.fn(() => 'loaded');
      await use('k', loader);
    });

    it('is off for an entry that was never simulated', () => {
      expect(actions.simulationOf(snapshot())).toBeUndefined();
    });

    it('shows a first load that does not end, without calling the loader', async () => {
      actions.simulate(snapshot(), 'loading');
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(snapshot().state).toMatchObject({
        status: 'pending',
        fetchStatus: 'fetching',
        data: undefined,
      });
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('shows a failed first load, without calling the loader', async () => {
      actions.simulate(snapshot(), 'error');
      await flush();
      const { state } = snapshot();
      expect(state).toMatchObject({ status: 'error', fetchStatus: 'idle', data: undefined });
      expect(state.error).toEqual(new Error('Simulated by the developer tools'));
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('tells whoever depends on it', async () => {
      const kind = computed(() => actions.simulationOf(snapshot()));
      expect(kind()).toBeUndefined();
      actions.simulate(snapshot(), 'error');
      expect(kind()).toBe('error');
      actions.restore(snapshot());
      expect(kind()).toBeUndefined();
    });

    it('keeps the consumers, the tags and the policy of the entry', async () => {
      client.setData('tagged', 1, { tags: ['team'], staleTime: 77, gcTime: 99 });
      actions.simulate(snapshot('tagged'), 'loading');
      expect(snapshot('tagged')).toMatchObject({
        tags: ['team'],
        policy: { staleTime: 77, gcTime: 99 },
      });
      actions.simulate(snapshot(), 'loading');
      expect(snapshot()).toMatchObject({ observers: 1, isActive: true });
    });

    it('handles entries apart', async () => {
      await use('other', () => 'other');
      actions.simulate(snapshot(), 'loading');
      actions.simulate(snapshot('other'), 'error');
      await flush();
      expect(actions.simulationOf(snapshot())).toBe('loading');
      expect(actions.simulationOf(snapshot('other'))).toBe('error');
      actions.restore(snapshot());
      expect(actions.simulationOf(snapshot())).toBeUndefined();
      expect(actions.simulationOf(snapshot('other'))).toBe('error');
      expect(snapshot('other').state.status).toBe('error');
    });

    describe('ends', () => {
      const endings = {
        set: () => {
          client.setData('k', 'written');
        },
        cancel: () => {
          client.cancel('k');
        },
        reset: () => {
          client.remove('k');
        },
        fetch: () => {
          void client.invalidate('k');
        },
      };

      it.each([
        ['loading', 'set'],
        ['loading', 'cancel'],
        ['loading', 'reset'],
        ['error', 'set'],
        ['error', 'reset'],
        ['error', 'fetch'],
      ] as const)('a simulated %s when the application causes a "%s"', async (kind, end) => {
        actions.simulate(snapshot(), kind);
        await flush();
        const events = record();
        endings[end]();
        expect(events).toContain(end);
        expect(actions.simulationOf(snapshot())).toBeUndefined();
      });

      it.each(['loading', 'error'] as const)(
        'a simulated %s when the entry is removed',
        async (kind) => {
          client.setData('unused', 1);
          const query = snapshot('unused');
          actions.simulate(query, kind);
          await flush();
          expect(actions.simulationOf(query)).toBe(kind);
          const events = record();
          client.remove('unused');
          expect(events).toEqual(['removed']);
          expect(actions.simulationOf(query)).toBeUndefined();
        },
      );

      it.each(['loading', 'error'] as const)(
        'a simulated %s when the cache is cleared',
        async (kind) => {
          actions.simulate(snapshot(), kind);
          await flush();
          actions.clear();
          expect(actions.simulationOf(snapshot())).toBeUndefined();
        },
      );

      it('by a reset, which then loads for real', async () => {
        actions.simulate(snapshot(), 'loading');
        actions.reset(snapshot());
        expect(actions.simulationOf(snapshot())).toBeUndefined();
        await flush();
        expect(snapshot().state).toMatchObject({ status: 'success', data: 'loaded' });
        expect(loader).toHaveBeenCalledTimes(2);
      });
    });

    it('does not end a simulated error when the entry is only marked stale', async () => {
      client.setData('idle', 1);
      await use('idle', () => 2, { enabled: false });
      actions.simulate(snapshot('idle'), 'error');
      await flush();
      const events = record();
      void client.invalidate('idle');
      expect(events).toEqual(['invalidate']);
      expect(actions.simulationOf(snapshot('idle'))).toBe('error');
    });

    describe('restore', () => {
      it('does nothing without a simulation', () => {
        const events = record();
        const before = snapshot().state;
        actions.restore(snapshot());
        expect(events).toEqual([]);
        expect(snapshot().state).toBe(before);
      });

      it('does nothing once the simulation has ended by itself', async () => {
        actions.simulate(snapshot(), 'loading');
        client.setData('k', 'written');
        actions.restore(snapshot());
        await flush();
        expect(snapshot().state.data).toBe('written');
        expect(loader).toHaveBeenCalledTimes(1);
      });

      it('brings back the data with its age, so that it is as fresh or stale as before', async () => {
        const { dataUpdatedAt } = snapshot().state;
        actions.simulate(snapshot(), 'error');
        await vi.advanceTimersByTimeAsync(400);
        actions.restore(snapshot());
        expect(snapshot()).toMatchObject({ isStale: false, state: { dataUpdatedAt } });
        await vi.advanceTimersByTimeAsync(600);
        expect(snapshot().isStale).toBe(true);
      });

      it('brings back data that has become stale in the meantime as stale', async () => {
        actions.simulate(snapshot(), 'loading');
        await vi.advanceTimersByTimeAsync(5000);
        actions.restore(snapshot());
        expect(snapshot()).toMatchObject({ isStale: true, state: { data: 'loaded' } });
      });

      it('shows the data to consumers again', async () => {
        const query = TestBed.runInInjectionContext(() =>
          injectQuery({ key: 'shown', loader: () => 'loaded' }),
        );
        await flush();
        actions.simulate(snapshot('shown'), 'loading');
        expect(query.data()).toBeUndefined();
        expect(query.isPending()).toBe(true);
        actions.restore(snapshot('shown'));
        expect(query.data()).toBe('loaded');
        expect(query.isFetching()).toBe(false);
      });

      it('brings back cached undefined, instead of loading again', async () => {
        const empty = vi.fn(() => undefined);
        await use('nothing', empty);
        actions.simulate(snapshot('nothing'), 'error');
        await flush();
        actions.restore(snapshot('nothing'));
        await flush();
        expect(snapshot('nothing').state).toMatchObject({ status: 'success', data: undefined });
        expect(empty).toHaveBeenCalledTimes(1);
      });

      it('brings back data that was marked stale as stale', async () => {
        client.setData('marked', 'cached');
        await use('marked', () => 'loaded', { enabled: false });
        void client.invalidate('marked');
        expect(snapshot('marked').isStale).toBe(true);
        actions.simulate(snapshot('marked'), 'loading');
        actions.restore(snapshot('marked'));
        expect(snapshot('marked').state.data).toBe('cached');
        expect(snapshot('marked').isStale).toBe(true);
        expect(actions.simulationOf(snapshot('marked'))).toBeUndefined();
      });

      it('refetches data that was marked stale if it is in use', async () => {
        const loader = vi.fn<() => Promise<string>>().mockResolvedValueOnce('loaded');
        loader.mockRejectedValueOnce(new Error('down')).mockResolvedValue('again');
        await use('used', loader);
        await client.invalidate('used');
        expect(snapshot('used')).toMatchObject({
          isStale: true,
          state: { data: 'loaded', isInvalidated: true },
        });
        actions.simulate(snapshot('used'), 'loading');
        actions.restore(snapshot('used'));
        expect(snapshot('used').state.data).toBe('loaded');
        await flush();
        expect(loader).toHaveBeenCalledTimes(3);
        expect(snapshot('used').state).toMatchObject({ data: 'again', isInvalidated: false });
      });

      it('brings back fresh data as fresh, without a request', async () => {
        const loader = vi.fn(() => 'loaded');
        await use('fresh', loader);
        actions.simulate(snapshot('fresh'), 'error');
        await flush();
        actions.restore(snapshot('fresh'));
        await flush();
        expect(snapshot('fresh')).toMatchObject({
          isStale: false,
          state: { data: 'loaded', isInvalidated: false },
        });
        expect(loader).toHaveBeenCalledTimes(1);
      });

      it('does not save data again that was marked stale', async () => {
        await use('kept', () => 'loaded', { storage: 'local', enabled: false });
        client.setData('kept', 'cached', { storage: 'local' });
        void client.invalidate('kept');
        actions.simulate(snapshot('kept'), 'loading');
        actions.restore(snapshot('kept'));
        expect(snapshot('kept')).toMatchObject({ isStale: true, state: { data: 'cached' } });
        expect(localStorage.getItem('ngx-cachr:["kept"]')).toBeNull();
      });
    });

    describe('of a persisted entry', () => {
      const NAME = 'ngx-cachr:["saved"]';

      beforeEach(async () => {
        await use('saved', () => 'loaded', { storage: 'local' });
      });

      it.each(['loading', 'error'] as const)(
        'never persists the simulated %s, and persists the data again when restored',
        async (kind: Simulation) => {
          const before = localStorage.getItem(NAME);
          expect(before).toContain('loaded');
          actions.simulate(snapshot('saved'), kind);
          await flush();
          expect(localStorage.getItem(NAME)).toBeNull();
          actions.restore(snapshot('saved'));
          expect(localStorage.getItem(NAME)).toBe(before);
        },
      );
    });
  });

  it('stops following the cache when its injector is destroyed', async () => {
    const injector = createEnvironmentInjector([CacheActions], TestBed.inject(EnvironmentInjector));
    const own = injector.get(CacheActions);
    await use('k', () => 'loaded');
    own.simulate(snapshot(), 'loading');
    injector.destroy();
    client.cancel('k');
    expect(own.simulationOf(snapshot())).toBe('loading');
    expect(actions.simulationOf(snapshot())).toBeUndefined();
  });
});
