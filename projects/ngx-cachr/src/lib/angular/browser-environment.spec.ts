import { ApplicationRef, ErrorHandler, NgZone, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TestEnvironment } from '../../testing/test-environment';
import { CACHE_ENVIRONMENT } from './browser-environment';
import { CacheClient } from './cache-client';
import { provideNgxCachr } from './provide-ngx-cachr';

describe('CACHE_ENVIRONMENT', () => {
  it('follows the browser’s online and offline events', () => {
    const environment = TestBed.inject(CACHE_ENVIRONMENT);
    const listener = vi.fn();
    const stop = environment.onReconnect(listener);
    expect(environment.isOnline()).toBe(true);
    window.dispatchEvent(new Event('offline'));
    expect(environment.isOnline()).toBe(false);
    window.dispatchEvent(new Event('online'));
    expect(environment.isOnline()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new Event('online'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps timers out of the Angular zone, where they would block stability', () => {
    const zone = TestBed.inject(NgZone);
    const environment = TestBed.inject(CACHE_ENVIRONMENT);
    const runOutside = vi.spyOn(zone, 'runOutsideAngular');
    environment.schedule(() => {}, 1)();
    expect(runOutside).toHaveBeenCalledTimes(1);
  });

  it('reports errors to the ErrorHandler', () => {
    const handleError = vi.fn();
    TestBed.configureTestingModule({
      providers: [{ provide: ErrorHandler, useValue: { handleError } }],
    });
    const error = new Error('x');
    TestBed.inject(CACHE_ENVIRONMENT).reportError(error);
    expect(handleError).toHaveBeenCalledWith(error);
  });

  it('stops listening when the application is destroyed', () => {
    const environment = TestBed.inject(CACHE_ENVIRONMENT);
    TestBed.resetTestingModule();
    window.dispatchEvent(new Event('offline'));
    expect(environment.isOnline()).toBe(true);
  });
});

describe('on the server', () => {
  it('loads once, without retries, storage or lingering timers', async () => {
    vi.useFakeTimers();
    try {
      const storage = vi.spyOn(window, 'localStorage', 'get');
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM_ID, useValue: 'server' },
          provideNgxCachr({ defaults: { storage: 'local' } }),
        ],
      });
      const client = TestBed.inject(CacheClient);
      const loader = vi.fn(() => Promise.reject(new Error('x')));
      await expect(client.fetch({ key: 'k', loader })).rejects.toThrow('x');
      client.setData('other', 1);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(storage).not.toHaveBeenCalled();
      // Angular schedules change detection within a frame. Only a lingering timer would remain.
      vi.advanceTimersByTime(100);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});

describe('CACHE_ENVIRONMENT: in detail', () => {
  const setVisibility = (state: DocumentVisibilityState): void => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  };
  /** Says whether the application is stable by now. */
  const watchStability = (): (() => boolean) => {
    let isStable = false;
    void TestBed.inject(ApplicationRef)
      .whenStable()
      .then(() => (isStable = true));
    return () => isStable;
  };

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is one environment for the application, and the one the client uses', () => {
    const environment = TestBed.inject(CACHE_ENVIRONMENT);
    expect(TestBed.inject(CACHE_ENVIRONMENT)).toBe(environment);
    expect(TestBed.inject(CacheClient).environment).toBe(environment);
  });

  it('can be replaced, for example in tests', async () => {
    const custom = new TestEnvironment();
    TestBed.configureTestingModule({
      providers: [{ provide: CACHE_ENVIRONMENT, useValue: custom }],
    });
    const client = TestBed.inject(CacheClient);
    custom.goOffline();
    const loader = vi.fn(() => 1);
    void client.prefetch({ key: 'k', loader });
    await Promise.resolve();
    expect(loader).not.toHaveBeenCalled();
    expect(client.getState('k')?.fetchStatus).toBe('paused');
    custom.goOnline();
    await client.fetch({ key: 'k', loader });
    expect(client.getData('k')).toBe(1);
  });

  describe('time', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('tells the current time', () => {
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      vi.setSystemTime(1_700_000_000_000);
      expect(environment.now()).toBe(1_700_000_000_000);
      vi.advanceTimersByTime(250);
      expect(environment.now()).toBe(1_700_000_000_250);
    });

    it('runs a scheduled callback once, after its delay', () => {
      const callback = vi.fn();
      TestBed.inject(CACHE_ENVIRONMENT).schedule(callback, 100);
      vi.advanceTimersByTime(99);
      expect(callback).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(callback).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('does not run a callback that was cancelled', () => {
      const callback = vi.fn();
      const other = vi.fn();
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const cancel = environment.schedule(callback, 100);
      environment.schedule(other, 100);
      cancel();
      cancel();
      vi.advanceTimersByTime(100);
      expect(callback).not.toHaveBeenCalled();
      expect(other).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('allows cancelling after the callback ran', () => {
      const callback = vi.fn();
      const cancel = TestBed.inject(CACHE_ENVIRONMENT).schedule(callback, 0);
      vi.advanceTimersByTime(0);
      expect(() => {
        cancel();
      }).not.toThrow();
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('does not keep the application unstable with a scheduled callback', async () => {
      TestBed.inject(CACHE_ENVIRONMENT).schedule(() => {}, 60_000);
      const isStable = watchStability();
      await vi.advanceTimersByTimeAsync(100);
      expect(isStable()).toBe(true);
    });
  });

  describe('the connection', () => {
    it('counts as online at first, whatever the browser claims', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      expect(TestBed.inject(CACHE_ENVIRONMENT).isOnline()).toBe(true);
    });

    it('tells every listener when it returns, but not when it is lost', () => {
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const first = vi.fn();
      const second = vi.fn();
      const stopFirst = environment.onReconnect(first);
      environment.onReconnect(second);

      window.dispatchEvent(new Event('offline'));
      expect(first).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('online'));
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);

      stopFirst();
      stopFirst();
      window.dispatchEvent(new Event('online'));
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(2);
    });

    it('is already online again when the listeners hear of it', () => {
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const seen: boolean[] = [];
      window.dispatchEvent(new Event('offline'));
      environment.onReconnect(() => seen.push(environment.isOnline()));
      window.dispatchEvent(new Event('online'));
      expect(seen).toEqual([true]);
    });

    it('listens outside the Angular zone', () => {
      const runOutside = vi.spyOn(TestBed.inject(NgZone), 'runOutsideAngular');
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      expect(runOutside).toHaveBeenCalledTimes(2);
      environment.onReconnect(() => {})();
      environment.onVisible(() => {})();
      expect(runOutside).toHaveBeenCalledTimes(4);
    });
  });

  describe('visibility', () => {
    it.each([
      ['visible', true],
      ['hidden', false],
    ] as const)('says whether the page is visible: %s', (state, isVisible) => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      expect(TestBed.inject(CACHE_ENVIRONMENT).isVisible()).toBe(isVisible);
    });

    it('tells its listeners when the page becomes visible, not when it is hidden', () => {
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const listener = vi.fn();
      const stop = environment.onVisible(listener);

      setVisibility('hidden');
      expect(listener).not.toHaveBeenCalled();
      expect(environment.isVisible()).toBe(false);
      setVisibility('visible');
      expect(listener).toHaveBeenCalledTimes(1);
      expect(environment.isVisible()).toBe(true);

      stop();
      setVisibility('hidden');
      setVisibility('visible');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('removes the listeners of the application when that is destroyed', () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      TestBed.inject(CacheClient);
      const watched = ['online', 'offline', 'visibilitychange'];
      const added = add.mock.calls.filter(([type]) => watched.includes(type));
      expect(new Set(added.map(([type]) => type))).toEqual(new Set(watched));

      TestBed.resetTestingModule();
      for (const [type, listener] of added) expect(remove).toHaveBeenCalledWith(type, listener);
      window.dispatchEvent(new Event('offline'));
      expect(environment.isOnline()).toBe(true);
    });
  });

  describe('pending work', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('keeps the application unstable until it is released', async () => {
      const release = TestBed.inject(CACHE_ENVIRONMENT).trackPending();
      const isStable = watchStability();
      await vi.advanceTimersByTimeAsync(1000);
      expect(isStable()).toBe(false);

      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(isStable()).toBe(true);
    });

    it('counts every piece of work on its own', async () => {
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const [first, second] = [environment.trackPending(), environment.trackPending()];
      const isStable = watchStability();
      first();
      first();
      await vi.advanceTimersByTimeAsync(0);
      expect(isStable()).toBe(false);
      second();
      await vi.advanceTimersByTimeAsync(0);
      expect(isStable()).toBe(true);
    });
  });

  describe('on the server', () => {
    beforeEach(() => {
      TestBed.configureTestingModule({ providers: [{ provide: PLATFORM_ID, useValue: 'server' }] });
    });

    it('is online and never visible', () => {
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      expect(environment.isOnline()).toBe(true);
      expect(environment.isVisible()).toBe(false);
      window.dispatchEvent(new Event('offline'));
      expect(environment.isOnline()).toBe(true);
    });

    it('does not listen to a window', () => {
      const add = vi.spyOn(window, 'addEventListener');
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const listener = vi.fn();
      const stops = [environment.onReconnect(listener), environment.onVisible(listener)];
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      expect(listener).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
      expect(() => {
        for (const stop of stops) stop();
      }).not.toThrow();
    });

    it('still schedules and tracks work', async () => {
      vi.useFakeTimers();
      const environment = TestBed.inject(CACHE_ENVIRONMENT);
      const callback = vi.fn();
      environment.schedule(callback, 10);
      const release = environment.trackPending();
      const isStable = watchStability();
      await vi.advanceTimersByTimeAsync(10);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(isStable()).toBe(false);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(isStable()).toBe(true);
    });
  });
});
