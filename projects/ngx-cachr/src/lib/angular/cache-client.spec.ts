import {
  createEnvironmentInjector,
  EnvironmentInjector,
  PLATFORM_ID,
  type Provider,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { createApplication } from '@angular/platform-browser';
import { CancelledError } from '../core/errors';
import { hashKey } from '../core/key';
import { QueryClient } from '../core/query-client';
import type { CacheEvent, QueryPolicy } from '../core/types';
import { CacheClient } from './cache-client';
import type { CachrConfig } from './config';
import { injectQuery } from './inject-query';
import { provideNgxCachr } from './provide-ngx-cachr';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe('CacheClient', () => {
  /** Starts the application again, like a page load: storage survives and memory does not. */
  const boot = (config?: CachrConfig, providers: Provider[] = []): CacheClient => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [...(config ? [provideNgxCachr(config)] : []), ...providers],
    });
    return TestBed.inject(CacheClient);
  };
  const run = <T>(callback: () => T): T => TestBed.runInInjectionContext(callback);
  const tick = async (ms = 0): Promise<void> => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  /** The names of what is stored, without the version marker. */
  const stored = (storage: Storage, prefix = 'ngx-cachr:'): string[] =>
    Object.keys(storage)
      .filter((name) => name !== `${prefix}version`)
      .sort();
  /** The policy that the client applies to an entry it creates for `key`. */
  const policyOf = (client: CacheClient, key: string): Readonly<QueryPolicy> => {
    client.setData(key, 1);
    return client.snapshot().find((entry) => entry.key === key)!.policy;
  };
  const SERVER: Provider[] = [{ provide: PLATFORM_ID, useValue: 'server' }];

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('is one core client for the whole application', () => {
    const client = boot({});
    const child = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    expect(client).toBeInstanceOf(QueryClient);
    expect(TestBed.inject(CacheClient)).toBe(client);
    expect(child.get(CacheClient)).toBe(client);
    expect(run(() => injectQuery({ key: 'k', loader: () => 1 }))).toBeDefined();
    expect(client.snapshot()).toMatchObject([{ key: 'k', observers: 1 }]);
  });

  it('is a new one for every application start', () => {
    const first = boot({});
    first.setData('k', 1);
    const second = boot({});
    expect(second).not.toBe(first);
    expect(second.getData('k')).toBeUndefined();
  });

  describe('configuration', () => {
    it('has the documented defaults without provideNgxCachr', () => {
      const { retryDelay, ...policy } = policyOf(boot(), 'k');
      expect(policy).toMatchObject({
        staleTime: 5 * MINUTE,
        gcTime: 5 * MINUTE,
        strategy: 'swr',
        retry: 3,
        networkMode: 'online',
        refetchOnFocus: true,
        refetchOnReconnect: true,
        storage: 'memory',
        structuralSharing: true,
      });
      const delay = retryDelay as (failureCount: number, error: unknown) => number;
      expect([0, 1, 2, 3, 4, 5, 50].map((failures) => delay(failures, null))).toEqual([
        1000, 2000, 4000, 8000, 16_000, 30_000, 30_000,
      ]);
    });

    it('has the same defaults with an empty configuration', () => {
      expect(policyOf(boot({}), 'k')).toMatchObject({ staleTime: 5 * MINUTE, retry: 3 });
      expect(policyOf(boot({ defaults: {} }), 'k')).toMatchObject({ staleTime: 5 * MINUTE });
    });

    it('applies its defaults to every entry that does not set its own', () => {
      const client = boot({
        defaults: { staleTime: 1000, gcTime: 2000, strategy: 'cache-first', retry: 1 },
      });
      expect(policyOf(client, 'a')).toMatchObject({
        staleTime: 1000,
        gcTime: 2000,
        strategy: 'cache-first',
        retry: 1,
        refetchOnFocus: true,
      });

      client.setData('b', 1, { staleTime: 5 });
      expect(client.snapshot()[1].policy).toMatchObject({ staleTime: 5, gcTime: 2000 });
    });

    it('treats an undefined default as not given', () => {
      const client = boot({ defaults: { staleTime: undefined, retry: undefined } });
      expect(policyOf(client, 'k')).toMatchObject({ staleTime: 5 * MINUTE, retry: 3 });
    });

    it('lets queries and fetches use the defaults', async () => {
      vi.useFakeTimers();
      const client = boot({ defaults: { retry: 2, retryDelay: 10, staleTime: 0 } });
      const loader = vi.fn(() => Promise.reject(new Error('x')));
      const query = run(() => injectQuery({ key: 'k', loader }));
      await tick(100);
      expect(loader).toHaveBeenCalledTimes(3);
      expect(query.state()).toMatchObject({ status: 'error', failureCount: 3 });
      expect(client.snapshot()[0].isStale).toBe(true);
    });

    describe('maxEntries', () => {
      it('limits the entries that nothing uses, least recently used first', () => {
        const client = boot({ maxEntries: 2 });
        for (const key of ['a', 'b', 'c']) client.setData(key, key);
        expect(client.snapshot().map(({ key }) => key)).toEqual(['b', 'c']);

        client.getData('b');
        client.setData('d', 'd');
        expect(client.snapshot().map(({ key }) => key)).toEqual(['b', 'd']);
      });

      it('does not count entries in use', () => {
        const client = boot({ maxEntries: 1 });
        run(() => [
          injectQuery({ key: 'a', loader: () => 1, enabled: false }),
          injectQuery({ key: 'b', loader: () => 1, enabled: false }),
        ]);
        client.setData('c', 1);
        client.setData('d', 1);
        expect(client.snapshot().map(({ key }) => key)).toEqual(['a', 'b', 'd']);
      });

      it('is 1000 by default', () => {
        const client = boot({});
        for (let i = 0; i < 1005; i++) client.setData(['k', i], i);
        expect(client.snapshot()).toHaveLength(1000);
        expect(client.getData(['k', 4])).toBeUndefined();
        expect(client.getData(['k', 5])).toBe(5);
      });
    });
  });

  describe('persistence', () => {
    it('keeps everything in memory unless asked to persist', () => {
      const client = boot({});
      client.setData('k', 1);
      expect(stored(localStorage)).toEqual([]);
      expect(stored(sessionStorage)).toEqual([]);
    });

    it.each([
      ['local', () => localStorage, () => sessionStorage],
      ['session', () => sessionStorage, () => localStorage],
    ] as const)('writes %s entries to their storage only', (storage, used, unused) => {
      boot({}).setData(['user', 1], 'Ada', { storage, tags: ['people'] });
      expect(stored(used())).toEqual([`ngx-cachr:${hashKey(['user', 1])}`]);
      expect(stored(unused())).toEqual([]);
      const [header, data] = used()
        .getItem(`ngx-cachr:${hashKey(['user', 1])}`)!
        .split('\n');
      const parsed = JSON.parse(header) as { updatedAt: number; tags: string[] };
      expect(Object.keys(parsed)).toEqual(['updatedAt', 'tags']);
      expect(parsed.updatedAt).toBeTypeOf('number');
      expect(parsed.tags).toEqual(['people']);
      expect(JSON.parse(data)).toBe('Ada');
    });

    it.each(['local', 'session'] as const)(
      'finds %s entries again after a restart, and loads nothing',
      async (storage) => {
        const loader = vi.fn(() => 'loaded');
        boot({}).setData('k', 'persisted', { storage });
        await expect(boot({}).fetch({ key: 'k', loader, storage })).resolves.toBe('persisted');
        expect(loader).not.toHaveBeenCalled();
      },
    );

    it('does not look in a storage that the query does not ask for', async () => {
      boot({}).setData('k', 'persisted', { storage: 'local' });
      const client = boot({});
      await expect(client.fetch({ key: 'k', loader: () => 'loaded' })).resolves.toBe('loaded');
      await expect(
        boot({}).fetch({ key: 'k', loader: () => 'loaded', storage: 'session' }),
      ).resolves.toBe('loaded');
    });

    it('survives the end of the application', () => {
      boot({}).setData('k', 1, { storage: 'local' });
      TestBed.resetTestingModule();
      expect(stored(localStorage)).toEqual(['ngx-cachr:["k"]']);
    });

    describe('prefix', () => {
      it('is ngx-cachr: by default', () => {
        boot({}).setData('k', 1, { storage: 'local' });
        expect(Object.keys(localStorage).sort()).toEqual(['ngx-cachr:["k"]', 'ngx-cachr:version']);
      });

      it('separates applications on the same origin', async () => {
        boot({ prefix: 'shop:' }).setData('k', 'shop', { storage: 'local' });
        boot({ prefix: 'blog:' }).setData('k', 'blog', { storage: 'local' });
        expect(Object.keys(localStorage).sort()).toEqual([
          'blog:["k"]',
          'blog:version',
          'shop:["k"]',
          'shop:version',
        ]);

        boot({ prefix: 'blog:' }).clear();
        expect(stored(localStorage, 'shop:')).toEqual(['blog:version', 'shop:["k"]']);
        const options = { key: 'k', loader: () => 'loaded', storage: 'local' } as const;
        await expect(boot({ prefix: 'shop:' }).fetch(options)).resolves.toBe('shop');
      });
    });

    describe('version', () => {
      it.each([
        [undefined, 'v1:1'],
        [2, 'v1:2'],
        ['2026-12', 'v1:2026-12'],
      ])('%j is recorded as %j', (version, marker) => {
        boot({ version }).setData('k', 1, { storage: 'local' });
        expect(localStorage.getItem('ngx-cachr:version')).toBe(marker);
      });

      it.each([
        [1, 2],
        ['a', 'b'],
        [1, '1.0'],
      ])('discards what was persisted when it changes from %j to %j', async (before, after) => {
        const options = { key: 'k', loader: () => 'loaded', storage: 'local' } as const;
        boot({ version: before }).setData('k', 'persisted', { storage: 'local' });
        await expect(boot({ version: before }).fetch(options)).resolves.toBe('persisted');
        await expect(boot({ version: after }).fetch(options)).resolves.toBe('loaded');
      });
    });

    describe('limits', () => {
      it('persists at most persistence.maxEntries per storage, newest last', () => {
        const client = boot({ persistence: { maxEntries: 3 } });
        for (let i = 0; i < 10; i++) client.setData(i, i, { storage: 'local' });
        for (let i = 10; i < 15; i++) client.setData(i, i, { storage: 'session' });
        expect(stored(localStorage)).toEqual(['ngx-cachr:[7]', 'ngx-cachr:[8]', 'ngx-cachr:[9]']);
        expect(stored(sessionStorage)).toEqual([
          'ngx-cachr:[12]',
          'ngx-cachr:[13]',
          'ngx-cachr:[14]',
        ]);
        expect(client.snapshot()).toHaveLength(15);
      });

      it('persists 100 entries by default', () => {
        const client = boot({});
        for (let i = 0; i < 120; i++) client.setData(i, i, { storage: 'local' });
        expect(stored(localStorage)).toHaveLength(100);
        expect(localStorage.getItem('ngx-cachr:[19]')).toBeNull();
        expect(localStorage.getItem('ngx-cachr:[20]')).not.toBeNull();
      });

      it.each([
        ['persistence.maxAge', { persistence: { maxAge: 1000 } }, 1000],
        ['a day by default', {}, DAY],
      ])('forgets entries older than %s', async (_, config, maxAge) => {
        vi.useFakeTimers();
        const options = {
          key: 'k',
          loader: () => 'loaded',
          storage: 'local',
          staleTime: Infinity,
        } as const;
        boot(config).setData('k', 'persisted', options);

        vi.advanceTimersByTime(maxAge - 1);
        await expect(boot(config).fetch(options)).resolves.toBe('persisted');
        vi.advanceTimersByTime(1);
        await expect(boot(config).fetch(options)).resolves.toBe('loaded');
      });
    });
  });

  describe('debug', () => {
    it('logs every change with its type, key and state', () => {
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const client = boot({ debug: true });
      client.setData(['user', 1], 'Ada');
      client.remove(['user', 1]);
      expect(debug.mock.calls.map(([message]) => message as string)).toEqual([
        '[ngx-cachr] added ["user",1]',
        '[ngx-cachr] set ["user",1]',
        '[ngx-cachr] removed ["user",1]',
      ]);
      expect(debug.mock.calls[1][1]).toMatchObject({ status: 'success', data: 'Ada' });
    });

    it('is off by default, and when set to false', () => {
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
      boot({}).setData('k', 1);
      boot({ debug: false }).setData('k', 1);
      boot().setData('k', 1);
      expect(debug).not.toHaveBeenCalled();
    });

    it('stops when the application ends', () => {
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const client = boot({ debug: true });
      client.setData('k', 1);
      debug.mockClear();
      TestBed.resetTestingModule();
      expect(debug).not.toHaveBeenCalled();
    });
  });

  describe('when the application ends', () => {
    it('rejects the fetches that someone waits for', async () => {
      const client = boot({});
      const pending = client.fetch({ key: 'k', loader: () => new Promise<number>(() => {}) });
      const expectation = expect(pending).rejects.toBeInstanceOf(CancelledError);
      TestBed.resetTestingModule();
      await expectation;
    });

    it('aborts the loaders that are running', () => {
      const client = boot({});
      const signals: AbortSignal[] = [];
      const loader = ({ abortSignal }: { abortSignal: AbortSignal }): Promise<number> => {
        signals.push(abortSignal);
        return new Promise(() => {});
      };
      void client.prefetch({ key: 'fetched', loader });
      run(() => injectQuery({ key: 'mounted', loader }));
      TestBed.resetTestingModule();
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    });

    it('leaves no timers behind', async () => {
      vi.useFakeTimers();
      const client = boot({ defaults: { retry: 3, retryDelay: 1000 } });
      const polled = vi.fn(() => 1);
      const failing = vi.fn(() => Promise.reject(new Error('x')));
      run(() => injectQuery({ key: 'polled', loader: polled, refetchInterval: 100 }));
      client.setData('unused', 1, { gcTime: 500 });
      client.fetch({ key: 'failing', loader: failing }).catch(() => undefined);
      await tick();
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(3);

      TestBed.resetTestingModule();
      // Angular schedules change detection within a frame. Only a lingering timer would remain.
      await vi.advanceTimersByTimeAsync(100);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(polled).toHaveBeenCalledTimes(1);
      expect(failing).toHaveBeenCalledTimes(1);
    });

    it('stops listening to the window', async () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      boot({});
      window.dispatchEvent(new Event('offline'));
      const loader = vi.fn(() => 1);
      run(() => injectQuery({ key: 'waiting', loader }));
      TestBed.resetTestingModule();

      const watched = ['online', 'offline', 'visibilitychange'];
      const added = add.mock.calls.filter(([type]) => watched.includes(type));
      expect(new Set(added.map(([type]) => type))).toEqual(new Set(watched));
      for (const [type, listener] of added) expect(remove).toHaveBeenCalledWith(type, listener);

      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
      expect(loader).not.toHaveBeenCalled();
    });

    it('tells its listeners nothing more', () => {
      const client = boot({});
      const events: CacheEvent['type'][] = [];
      client.subscribe(({ type }) => events.push(type));
      client.setData('k', 1);
      expect(events).toEqual(['added', 'set']);
      TestBed.resetTestingModule();
      expect(events).toEqual(['added', 'set']);
    });

    it('empties its memory', () => {
      const client = boot({});
      client.setData('k', 1);
      TestBed.resetTestingModule();
      expect(client.snapshot()).toEqual([]);
      expect(client.getData('k')).toBeUndefined();
    });
  });

  describe('two applications', () => {
    it('have caches of their own', async () => {
      const [first, second] = await Promise.all([
        createApplication({ providers: [provideNgxCachr({ prefix: 'first:' })] }),
        createApplication({ providers: [provideNgxCachr({ prefix: 'second:' })] }),
      ]);
      try {
        const [a, b] = [first.injector.get(CacheClient), second.injector.get(CacheClient)];
        expect(a).not.toBe(b);
        a.setData('k', 'first', { storage: 'local' });
        expect(b.getData('k')).toBeUndefined();
        b.setData('k', 'second', { storage: 'local' });
        expect(a.getData('k')).toBe('first');

        a.clear();
        expect(a.getData('k')).toBeUndefined();
        expect(b.getData('k')).toBe('second');
        expect(stored(localStorage, 'first:')).toEqual(['second:["k"]', 'second:version']);

        first.destroy();
        expect(a.snapshot()).toEqual([]);
        b.setData('other', 1);
        expect(b.snapshot()).toHaveLength(2);
      } finally {
        for (const application of [first, second]) {
          if (!application.destroyed) application.destroy();
        }
      }
    });
  });

  describe('on the server', () => {
    it('never touches the storage, whatever is asked for', async () => {
      const local = vi.spyOn(window, 'localStorage', 'get');
      const session = vi.spyOn(window, 'sessionStorage', 'get');
      const client = boot({ defaults: { storage: 'local' } }, SERVER);
      client.setData('a', 1);
      client.setData('b', 1, { storage: 'session' });
      await client.fetch({ key: 'c', loader: () => 1, storage: 'session' });
      await client.invalidate();
      client.remove('a');
      client.clear();
      expect(local).not.toHaveBeenCalled();
      expect(session).not.toHaveBeenCalled();
    });

    it('does not retry, and keeps entries until the request is over', async () => {
      vi.useFakeTimers();
      const client = boot({}, SERVER);
      expect(policyOf(client, 'k')).toMatchObject({ retry: false, gcTime: Infinity });

      const loader = vi.fn(() => Promise.reject(new Error('x')));
      await expect(client.fetch({ key: 'failing', loader })).rejects.toThrow('x');
      expect(loader).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(DAY);
      expect(client.getData('k')).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps the other defaults, and those of the application', () => {
      const client = boot({ defaults: { staleTime: 1000 } }, SERVER);
      expect(policyOf(client, 'k')).toMatchObject({
        staleTime: 1000,
        retry: false,
        gcTime: Infinity,
        strategy: 'swr',
      });
    });

    it('renders queries once, without waiting for timers', async () => {
      vi.useFakeTimers();
      boot({}, SERVER);
      const loader = vi.fn(() => 1);
      const query = run(() => injectQuery({ key: 'k', loader }));
      await tick();
      expect(query.data()).toBe(1);

      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      await tick(DAY);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
