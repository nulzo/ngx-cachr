import { TestBed } from '@angular/core/testing';
import {
  CacheClient,
  injectMutation,
  injectQuery,
  provideNgxCachr,
  type QuerySnapshot,
} from 'ngx-cachr';
import { CacheActions } from './cache-actions';
import { CacheMonitor } from './cache-monitor';
import { freshFor, queryStatus } from './query-status';
import { DevtoolsSettings } from './settings';

describe('Devtools state', () => {
  let client: CacheClient;
  let loader: ReturnType<typeof vi.fn<() => Promise<string>>>;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false, staleTime: 1000 } })],
    });
    client = TestBed.inject(CacheClient);
    loader = vi.fn(async () => 'loaded');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  const snapshot = (): QuerySnapshot => client.snapshot()[0];
  const mount = async (enabled = true): Promise<void> => {
    TestBed.runInInjectionContext(() => injectQuery({ key: 'k', loader, enabled }));
    await flush();
  };

  describe('queryStatus', () => {
    it('is fresh, then stale', async () => {
      await mount();
      expect(queryStatus(snapshot())).toBe('fresh');
      expect(freshFor(snapshot(), Date.now() + 400)).toBe(600);
      await vi.advanceTimersByTimeAsync(1000);
      expect(queryStatus(snapshot())).toBe('stale');
      expect(freshFor(snapshot(), Date.now())).toBe(0);
    });

    it('tells apart entries without data', async () => {
      await mount(false);
      expect(queryStatus(snapshot())).toBe('empty');
      void client.invalidate();
      void client.fetch({ key: 'k', loader: () => new Promise(() => {}) }).catch(() => {});
      expect(queryStatus(snapshot())).toBe('fetching');
    });

    it('notices errors and unused entries', async () => {
      client.setData('k', 1);
      expect(queryStatus(snapshot())).toBe('unused');
      client.remove();
      await client.prefetch({ key: 'k', loader: () => Promise.reject(new Error('x')) });
      expect(queryStatus(snapshot())).toBe('error');
    });
  });

  describe('CacheMonitor', () => {
    it('records always, but only updates signals while watched', async () => {
      const monitor = TestBed.inject(CacheMonitor);
      client.setData('a', 1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(monitor.queries()).toEqual([]);

      const stop = monitor.watch();
      expect(monitor.queries()).toHaveLength(1);
      expect(monitor.events().map(({ type }) => type)).toEqual(['added', 'set']);

      client.setData('b', 1);
      client.setData('c', 1);
      expect(monitor.queries()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(50);
      expect(monitor.queries()).toHaveLength(3);

      stop();
      client.setData('d', 1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(monitor.queries()).toHaveLength(3);
    });

    it('follows the passing of time', async () => {
      await mount();
      const monitor = TestBed.inject(CacheMonitor);
      const stop = monitor.watch();
      const before = monitor.now();
      await vi.advanceTimersByTimeAsync(1000);
      expect(monitor.now() - before).toBe(1000);
      expect(monitor.queries()[0].isStale).toBe(true);
      stop();
    });

    it('stops only when nobody watches anymore', () => {
      const monitor = TestBed.inject(CacheMonitor);
      const timers = vi.getTimerCount();
      const stops = [monitor.watch(), monitor.watch()];
      stops[0]();
      expect(vi.getTimerCount()).toBe(timers + 1);
      stops[1]();
      expect(vi.getTimerCount()).toBe(timers);
    });

    it('knows the mutations that were running before it', () => {
      const save = TestBed.runInInjectionContext(() =>
        injectMutation({ name: 'save', mutator: () => new Promise(() => {}) }),
      );
      void save.mutate();
      const monitor = TestBed.inject(CacheMonitor);
      const stop = monitor.watch();
      expect(monitor.mutations()).toMatchObject([{ name: 'save', state: { status: 'pending' } }]);
      stop();
    });

    it('can forget events', () => {
      const monitor = TestBed.inject(CacheMonitor);
      client.setData('a', 1);
      const stop = monitor.watch();
      monitor.clearEvents();
      expect(monitor.events()).toEqual([]);
      stop();
    });
  });

  describe('CacheActions', () => {
    let actions: CacheActions;

    beforeEach(() => {
      actions = TestBed.inject(CacheActions);
    });

    it('only affects the given entry, not those below it', async () => {
      client.setData(['a'], 1);
      client.setData(['a', 'b'], 1);
      actions.remove(snapshot());
      expect(client.snapshot().map(({ key }) => key)).toEqual([['a', 'b']]);
    });

    it('writes functions as data instead of calling them', () => {
      client.setData('k', 1);
      const data = (): number => 2;
      actions.setData(snapshot(), data);
      expect(client.getData('k')).toBe(data);
    });

    it('resets entries to their first load', async () => {
      await mount();
      actions.reset(snapshot());
      expect(snapshot().state).toMatchObject({ status: 'pending', data: undefined });
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(snapshot().state.data).toBe('loaded');
    });

    it('simulates loading, and restores the data as it was', async () => {
      await mount();
      const before = snapshot().state;
      await vi.advanceTimersByTimeAsync(500);
      actions.simulate(snapshot(), 'loading');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(snapshot().state).toMatchObject({ status: 'pending', fetchStatus: 'fetching' });
      expect(actions.simulationOf(snapshot())).toBe('loading');

      actions.restore(snapshot());
      const { data, dataUpdatedAt, isInvalidated, fetchStatus } = before;
      expect(snapshot().state).toMatchObject({ data, dataUpdatedAt, isInvalidated, fetchStatus });
      expect(actions.simulationOf(snapshot())).toBeUndefined();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('can go from one simulation to the other, and still restore', async () => {
      await mount();
      actions.simulate(snapshot(), 'loading');
      actions.simulate(snapshot(), 'error');
      await flush();
      expect(snapshot().state).toMatchObject({ status: 'error', data: undefined });
      expect(actions.simulationOf(snapshot())).toBe('error');
      actions.restore(snapshot());
      expect(snapshot().state).toMatchObject({ status: 'success', data: 'loaded', error: null });
    });

    it('simulates whatever the query is set up to do', async () => {
      TestBed.runInInjectionContext(() =>
        injectQuery({ key: 'k', loader, strategy: 'cache-first', retry: 3 }),
      );
      await flush();
      window.dispatchEvent(new Event('offline'));
      actions.simulate(snapshot(), 'error');
      await flush();
      const { state } = snapshot();
      window.dispatchEvent(new Event('online'));
      expect(state).toMatchObject({ status: 'error', fetchStatus: 'idle' });
    });

    it('loads for real if there was no data to restore', async () => {
      loader.mockRejectedValueOnce(new Error('x'));
      await mount();
      actions.simulate(snapshot(), 'loading');
      actions.restore(snapshot());
      await flush();
      expect(snapshot().state.data).toBe('loaded');
    });

    it('keeps loading when the application refetches', async () => {
      await mount();
      actions.simulate(snapshot(), 'loading');
      void client.invalidate('k');
      await flush();
      expect(snapshot().state.fetchStatus).toBe('fetching');
      expect(actions.simulationOf(snapshot())).toBe('loading');
    });

    it.each(['loading', 'error'] as const)('ends a simulated %s with a refetch', async (kind) => {
      await mount();
      actions.simulate(snapshot(), kind);
      await flush();
      actions.invalidate(snapshot());
      await flush();
      expect(actions.simulationOf(snapshot())).toBeUndefined();
      expect(snapshot().state).toMatchObject({ status: 'success', data: 'loaded' });
    });
  });

  describe('DevtoolsSettings', () => {
    it('survive a reload', () => {
      TestBed.inject(DevtoolsSettings).update({ side: 'right' });
      TestBed.resetTestingModule();
      expect(TestBed.inject(DevtoolsSettings).current()).toMatchObject({
        side: 'right',
        isOpen: false,
      });
    });

    it('tolerate broken storage', () => {
      localStorage.setItem('ngx-cachr-devtools', '{');
      const settings = TestBed.inject(DevtoolsSettings);
      expect(settings.current().side).toBe('bottom');
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('full');
      });
      settings.update({ isOpen: true });
      setItem.mockRestore();
      expect(settings.current().isOpen).toBe(true);
    });
  });
});
