import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CacheClient, injectMutation, injectQuery, provideNgxCachr } from 'ngx-cachr';
import { CacheMonitor } from './cache-monitor';

describe('CacheMonitor', () => {
  let client: CacheClient;
  let monitor: CacheMonitor;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false, staleTime: 1000 } })],
    });
    client = TestBed.inject(CacheClient);
    monitor = TestBed.inject(CacheMonitor);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const tick = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const mutate = <T>(mutator: () => T | Promise<T>, name?: string): Promise<T> =>
    TestBed.runInInjectionContext(() => injectMutation({ mutator, name })).mutate();
  const types = (): string[] => monitor.events().map(({ type }) => type);

  it('shows nothing before somebody watches', () => {
    client.setData('a', 1);
    expect(monitor.queries()).toEqual([]);
    expect(monitor.mutations()).toEqual([]);
    expect(monitor.events()).toEqual([]);
    expect(monitor.now()).toBe(Date.now());
  });

  it('shows everything at once to the first watcher', async () => {
    client.setData('a', 1);
    await mutate(() => 1, 'save');
    await tick(250);
    const stop = monitor.watch();
    expect(monitor.now()).toBe(Date.now());
    expect(monitor.queries().map(({ key }) => key)).toEqual(['a']);
    expect(monitor.mutations()).toMatchObject([{ name: 'save', state: { status: 'success' } }]);
    expect(types()).toEqual(['added', 'set', 'start', 'success']);
    stop();
  });

  describe('while watched', () => {
    let stop: () => void;
    let snapshot: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      stop = monitor.watch();
      snapshot = vi.spyOn(client, 'snapshot');
    });

    afterEach(() => {
      stop();
    });

    it('shows a burst of events together, 50 ms after the first one', async () => {
      for (let i = 0; i < 20; i++) client.setData(['k', i], i);
      await tick(49);
      expect(snapshot).not.toHaveBeenCalled();
      expect(monitor.queries()).toEqual([]);
      await tick(1);
      expect(snapshot).toHaveBeenCalledTimes(1);
      expect(monitor.queries()).toHaveLength(20);
      expect(monitor.events()).toHaveLength(40);
    });

    it('takes one refresh and a bounded timeline for thousands of events', async () => {
      for (let round = 0; round < 5; round++) {
        for (let i = 0; i < 500; i++) client.setData(['k', i], round);
      }
      await tick(50);
      expect(snapshot).toHaveBeenCalledTimes(1);
      expect(monitor.queries()).toHaveLength(500);
      expect(monitor.events()).toHaveLength(500);
      expect(monitor.events().at(-1)).toMatchObject({ id: 3000, type: 'set', label: 'k / 499' });
    });

    it('does not wait longer for events that keep coming', async () => {
      client.setData('a', 1);
      await tick(40);
      client.setData('b', 1);
      await tick(10);
      expect(monitor.queries()).toHaveLength(2);
      expect(snapshot).toHaveBeenCalledTimes(1);
      await tick(50);
      expect(snapshot).toHaveBeenCalledTimes(1);
    });

    it('starts a new burst after showing one', async () => {
      client.setData('a', 1);
      await tick(50);
      client.setData('b', 1);
      expect(monitor.queries()).toHaveLength(1);
      await tick(50);
      expect(monitor.queries()).toHaveLength(2);
      expect(snapshot).toHaveBeenCalledTimes(2);
    });

    it('follows the clock every second, also if nothing happens', async () => {
      const start = monitor.now();
      await tick(999);
      expect(monitor.now()).toBe(start);
      await tick(1);
      expect(monitor.now()).toBe(start + 1000);
      await tick(3000);
      expect(monitor.now()).toBe(start + 4000);
      expect(snapshot).toHaveBeenCalledTimes(4);
    });

    it('notices data becoming stale without any event', async () => {
      client.setData('a', 1);
      await tick(50);
      expect(monitor.queries()[0].isStale).toBe(false);
      await tick(1000);
      expect(monitor.queries()[0].isStale).toBe(true);
    });

    it('keeps the lists of events and mutations as they are while nothing happens', async () => {
      client.setData('a', 1);
      await mutate(() => 1);
      await tick(50);
      const events = monitor.events();
      const mutations = monitor.mutations();
      await tick(3000);
      expect(monitor.events()).toBe(events);
      expect(monitor.mutations()).toBe(mutations);
    });

    it('lists mutations newest first, and follows them to their end', async () => {
      void mutate(() => new Promise((resolve) => setTimeout(resolve, 200, 'done')), 'slow');
      void mutate(() => Promise.reject(new Error('x')), 'broken').catch(() => {});
      await tick(50);
      expect(monitor.mutations()).toMatchObject([
        { name: 'broken', state: { status: 'error' }, finishedAt: Date.now() - 50 },
        { name: 'slow', state: { status: 'pending' }, finishedAt: undefined },
      ]);
      await tick(200);
      expect(monitor.mutations()[1]).toMatchObject({
        state: { status: 'success', data: 'done' },
        finishedAt: Date.now() - 50,
      });
    });

    it('puts queries and mutations on one timeline', async () => {
      void client.fetch({ key: 'user', loader: () => 'Ada' });
      await mutate(() => 1, 'save');
      await tick(50);
      expect(monitor.events().map(({ type, label, target }) => [type, label, target])).toEqual([
        ['added', 'user', '["user"]'],
        ['fetch', 'user', '["user"]'],
        ['start', 'save', 1],
        ['success', 'user', '["user"]'],
        ['success', 'save', 1],
      ]);
    });

    it('leaves consumers that come and go out of the timeline, but counts them', async () => {
      client.setData('k', 1);
      TestBed.runInInjectionContext(() => injectQuery({ key: 'k', loader: () => 1 }));
      await tick(50);
      expect(types()).toEqual(['added', 'set']);
      expect(monitor.queries()[0].observers).toBe(1);
    });

    it('forgets finished mutations on request, at once', async () => {
      await mutate(() => 1, 'done');
      void mutate(() => new Promise(() => {}), 'running');
      await tick(50);
      monitor.clearMutations();
      expect(monitor.mutations()).toMatchObject([{ name: 'running' }]);
      expect(types()).toEqual(['start', 'success', 'start']);
    });

    it('forgets events on request, at once, and goes on recording', async () => {
      client.setData('a', 1);
      monitor.clearEvents();
      expect(monitor.events()).toEqual([]);
      expect(monitor.queries()).toHaveLength(1);
      client.setData('a', 2);
      await tick(50);
      expect(types()).toEqual(['set']);
    });
  });

  it('records mutations while nobody watches', async () => {
    await mutate(() => 1, 'early');
    void mutate(() => Promise.reject(new Error('x')), 'failed').catch(() => {});
    await tick(5000);
    expect(monitor.mutations()).toEqual([]);
    const stop = monitor.watch();
    expect(monitor.mutations().map(({ name }) => name)).toEqual(['failed', 'early']);
    expect(types()).toEqual(['start', 'success', 'start', 'error']);
    stop();
  });

  it('does no work for events while nobody watches', async () => {
    const snapshot = vi.spyOn(client, 'snapshot');
    for (let i = 0; i < 20; i++) client.setData(['k', i], i);
    await mutate(() => 1);
    await tick(5000);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('drops a refresh that is still to come when the last watcher leaves', async () => {
    const stop = monitor.watch();
    const snapshot = vi.spyOn(client, 'snapshot');
    client.setData('a', 1);
    stop();
    await tick(5000);
    expect(snapshot).not.toHaveBeenCalled();
    expect(monitor.queries()).toEqual([]);
  });

  it('refreshes after events again for the next watcher', async () => {
    const first = monitor.watch();
    client.setData('a', 1);
    first();
    const second = monitor.watch();
    expect(monitor.queries()).toHaveLength(1);
    client.setData('b', 1);
    await tick(50);
    expect(monitor.queries()).toHaveLength(2);
    second();
  });

  it('keeps one clock for all watchers', async () => {
    const stops = [monitor.watch(), monitor.watch(), monitor.watch()];
    const snapshot = vi.spyOn(client, 'snapshot');
    await tick(3000);
    expect(snapshot).toHaveBeenCalledTimes(3);
    stops[0]();
    stops[1]();
    await tick(1000);
    expect(snapshot).toHaveBeenCalledTimes(4);
    stops[2]();
    await tick(5000);
    expect(snapshot).toHaveBeenCalledTimes(4);
  });

  it('survives a watcher that stops twice', () => {
    const stop = monitor.watch();
    stop();
    stop();
    client.setData('a', 1);
    monitor.watch();
    expect(monitor.queries()).toHaveLength(1);
  });

  it('keeps going for the other watchers when one stops twice', async () => {
    const [first, second] = [monitor.watch(), monitor.watch()];
    first();
    first();
    client.setData('a', 1);
    await tick(50);
    expect(monitor.queries()).toHaveLength(1);
    second();
    client.setData('b', 2);
    await tick(5000);
    expect(monitor.queries()).toHaveLength(1);
  });

  it('runs one clock for a watcher that comes after one that stopped twice', async () => {
    const stop = monitor.watch();
    stop();
    stop();
    const snapshot = vi.spyOn(client, 'snapshot');
    const again = monitor.watch();
    await tick(3000);
    expect(snapshot).toHaveBeenCalledTimes(4);
    again();
    await tick(3000);
    expect(snapshot).toHaveBeenCalledTimes(4);
  });

  describe('when its injector is destroyed', () => {
    let own: CacheMonitor;
    let destroy: () => void;

    beforeEach(() => {
      const injector = createEnvironmentInjector(
        [CacheMonitor],
        TestBed.inject(EnvironmentInjector),
      );
      own = injector.get(CacheMonitor);
      destroy = () => {
        injector.destroy();
      };
    });

    it('stops its clock and drops the refresh that was still to come', async () => {
      own.watch();
      client.setData('a', 1);
      destroy();
      const snapshot = vi.spyOn(client, 'snapshot');
      await tick(5000);
      expect(snapshot).not.toHaveBeenCalled();
      expect(own.queries()).toEqual([]);
    });

    it('stops listening to queries and mutations', async () => {
      const stop = own.watch();
      client.setData('before', 1);
      await mutate(() => 1, 'before');
      destroy();
      client.setData('after', 1);
      await mutate(() => 1, 'after');
      stop();
      own.watch()();
      expect(own.events().map(({ label }) => label)).toEqual([
        'before',
        'before',
        'before',
        'before',
      ]);
      expect(own.mutations().map(({ name }) => name)).toEqual(['before']);
    });
  });

  it('leaves no timer behind when the application is destroyed', async () => {
    monitor.watch();
    client.setData('a', 1);
    TestBed.resetTestingModule();
    // Angular schedules change detection within a frame. Only a lingering timer would remain.
    await tick(100);
    expect(vi.getTimerCount()).toBe(0);
  });
});
