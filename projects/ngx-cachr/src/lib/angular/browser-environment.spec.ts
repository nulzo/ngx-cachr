import { ErrorHandler, NgZone, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
