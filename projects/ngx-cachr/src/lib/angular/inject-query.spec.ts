import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  createEnvironmentInjector,
  effect,
  EnvironmentInjector,
  PLATFORM_ID,
  runInInjectionContext,
  signal,
  type Provider,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { after } from '../../testing/test-environment';
import type { ObserverState } from '../core/types';
import { CacheClient } from './cache-client';
import type { CachrConfig } from './config';
import { injectQuery } from './inject-query';
import { provideNgxCachr } from './provide-ngx-cachr';

/** For tests at scale, which take seconds instead of milliseconds on a shared CI runner. */
const SCALE_TIMEOUT = 30_000;

describe('injectQuery', () => {
  let client: CacheClient;

  /** Starts an application that does not retry, so that failures surface immediately. */
  const boot = (config: CachrConfig = {}, providers: Provider[] = []): CacheClient => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideNgxCachr({ ...config, defaults: { retry: false, ...config.defaults } }),
        ...providers,
      ],
    });
    client = TestBed.inject(CacheClient);
    return client;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    boot();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const run = <T>(callback: () => T): T => TestBed.runInInjectionContext(callback);
  const tick = async (ms = 0): Promise<void> => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  const createOwner = (): EnvironmentInjector =>
    createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
  const runIn = <T>(owner: EnvironmentInjector, callback: () => T): T =>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
    runInInjectionContext(owner, callback);
  const setVisibility = (state: DocumentVisibilityState): void => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  };
  const goOffline = (): void => void window.dispatchEvent(new Event('offline'));
  const goOnline = (): void => void window.dispatchEvent(new Event('online'));

  it('must be called in an injection context', () => {
    expect(() => injectQuery({ key: 'k', loader: () => 1 })).toThrow(/NG0203/);
    expect(client.snapshot()).toEqual([]);
  });

  describe('options', () => {
    it('given as a value apply immediately', () => {
      const loader = vi.fn(() => after(10, 1));
      const query = run(() => injectQuery({ key: 'k', loader }));
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.isFetching()).toBe(true);
      expect(client.snapshot()).toMatchObject([{ key: 'k', observers: 1, isActive: true }]);
    });

    it('given as a function apply once effects run', async () => {
      const loader = vi.fn(() => 1);
      const query = run(() => injectQuery(() => ({ key: 'k', loader })));
      expect(loader).not.toHaveBeenCalled();
      expect(query.state()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
      expect(client.snapshot()).toEqual([]);

      TestBed.tick();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.isFetching()).toBe(true);
      await tick();
      expect(query.data()).toBe(1);
    });

    it('do not fetch again when a signal changes but the key stays the same', async () => {
      const staleTime = signal(0);
      const loader = vi.fn(() => 1);
      run(() => injectQuery(() => ({ key: 'k', loader, staleTime: staleTime() })));
      await tick();
      staleTime.set(1000);
      await tick();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(client.snapshot()[0].policy.staleTime).toBe(1000);
    });

    it('do not depend on the signals that the loader reads', async () => {
      const token = signal('a');
      const loader = vi.fn(() => token());
      const query = run(() => injectQuery(() => ({ key: 'k', loader })));
      await tick();
      token.set('b');
      await tick();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.data()).toBe('a');
    });

    it('that fail to compute surface as an application error, and recover', async () => {
      const isReady = signal(false);
      const query = run(() =>
        injectQuery(() => {
          if (!isReady()) throw new Error('not ready');
          return { key: 'k', loader: () => 1 };
        }),
      );
      expect(() => {
        TestBed.tick();
      }).toThrow('not ready');
      expect(query.state()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
      expect(client.snapshot()).toEqual([]);

      isReady.set(true);
      await tick();
      expect(query.data()).toBe(1);
    });
  });

  describe('keys', () => {
    it('go back to an entry that is still fresh without a request', async () => {
      const id = signal(1);
      const loader = vi.fn(({ key }: { key: readonly [string, number] }) => `user ${key[1]}`);
      const query = run(() => injectQuery(() => ({ key: ['user', id()], loader })));
      await tick();
      id.set(2);
      await tick();
      id.set(1);
      TestBed.tick();
      expect(query.data()).toBe('user 1');
      expect(query.isFetching()).toBe(false);
      await tick();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('share one entry and one request between consumers', async () => {
      const loader = vi.fn(() => after(10, { id: 1 }));
      const [first, second] = run(
        () =>
          [injectQuery({ key: 'k', loader }), injectQuery(() => ({ key: ['k'], loader }))] as const,
      );
      await tick(10);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(first.data()).toEqual({ id: 1 });
      expect(second.data()).toBe(first.data());
      expect(client.snapshot()).toMatchObject([{ observers: 2 }]);
    });

    it('that cannot be hashed fail the query instead of sharing an entry', () => {
      expect(() => run(() => injectQuery({ key: ['k', new Map()], loader: () => 1 }))).toThrow(
        /cache key/i,
      );
      expect(client.snapshot()).toEqual([]);
    });
  });

  describe('enabled', () => {
    it('waits for its signal before the first request', async () => {
      const enabled = signal(false);
      const loader = vi.fn(() => 1);
      const query = run(() => injectQuery(() => ({ key: 'k', loader, enabled: enabled() })));
      await tick();
      expect(loader).not.toHaveBeenCalled();
      expect(query.state()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
      expect(client.snapshot()).toMatchObject([{ observers: 1, isActive: false }]);

      enabled.set(true);
      await tick();
      expect(query.data()).toBe(1);
      expect(client.snapshot()).toMatchObject([{ observers: 1, isActive: true }]);
    });

    it('shows cached data while off, and leaves it alone', async () => {
      const enabled = signal(false);
      const loader = vi.fn(() => 'fresh');
      client.setData('k', 'cached');
      const query = run(() =>
        injectQuery(() => ({ key: 'k', loader, staleTime: 0, enabled: enabled() })),
      );
      await tick();
      expect(query.data()).toBe('cached');
      await client.invalidate('k');
      expect(loader).not.toHaveBeenCalled();

      enabled.set(true);
      await tick();
      expect(query.data()).toBe('fresh');
    });

    it('stops refetching when switched off, and keeps the data', async () => {
      const enabled = signal(true);
      const loader = vi.fn(() => 1);
      const query = run(() =>
        injectQuery(() => ({ key: 'k', loader, staleTime: 0, enabled: enabled() })),
      );
      await tick();
      enabled.set(false);
      await tick();

      await client.invalidate();
      setVisibility('hidden');
      setVisibility('visible');
      goOffline();
      goOnline();
      await tick();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.data()).toBe(1);
    });

    it('can still be refetched by hand while off', async () => {
      const query = run(() => injectQuery({ key: 'k', loader: () => 1, enabled: false }));
      await tick();
      expect(query.status()).toBe('pending');
      await query.refetch();
      expect(query.data()).toBe(1);
    });
  });

  describe('placeholder', () => {
    it('is shown as data until the real data arrives', async () => {
      const query = run(() =>
        injectQuery({ key: 'k', loader: () => after(10, 'real'), placeholder: 'fake' }),
      );
      expect(query.data()).toBe('fake');
      expect(query.isPlaceholder()).toBe(true);
      expect(query.status()).toBe('success');
      expect(query.isPending()).toBe(false);
      expect(query.isFetching()).toBe(true);
      expect(client.getData('k')).toBeUndefined();

      await tick(10);
      expect(query.data()).toBe('real');
      expect(query.isPlaceholder()).toBe(false);
    });

    it('can keep the previous page on screen while the next one loads', async () => {
      const page = signal(1);
      const query = run(() =>
        injectQuery(() => ({
          key: ['list', page()],
          loader: ({ key: [, current] }) => after(10, `page ${current}`),
          placeholder: (previous) => previous,
        })),
      );
      TestBed.tick();
      expect(query.data()).toBeUndefined();
      await tick(10);
      expect(query.data()).toBe('page 1');

      page.set(2);
      TestBed.tick();
      expect(query.data()).toBe('page 1');
      expect(query.isPlaceholder()).toBe(true);
      await tick(10);
      expect(query.data()).toBe('page 2');
      expect(query.isPlaceholder()).toBe(false);
    });
  });

  describe('failures', () => {
    it('keeps an error that the loader throws synchronously', async () => {
      const error = new Error('sync');
      const query = run(() =>
        injectQuery<number>({
          key: 'k',
          loader: () => {
            throw error;
          },
        }),
      );
      await tick();
      expect(query.status()).toBe('error');
      expect(query.error()).toBe(error);
      expect(query.data()).toBeUndefined();
      expect(query.isFetching()).toBe(false);
      expect(query.isPending()).toBe(false);
    });

    it('keeps the data of an earlier success next to a later error', async () => {
      const error = new Error('x');
      const loader = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1);
      loader.mockRejectedValue(error);
      const query = run(() => injectQuery({ key: 'k', loader }));
      await tick();
      await query.refetch();
      expect(query.status()).toBe('error');
      expect(query.error()).toBe(error);
      expect(query.data()).toBe(1);
    });

    it('retries as the application is configured, unless the query says otherwise', async () => {
      boot({ defaults: { retry: 2, retryDelay: 10 } });
      const retried = vi.fn(() => Promise.reject(new Error('x')));
      const single = vi.fn(() => Promise.reject(new Error('x')));
      run(() => {
        injectQuery({ key: 'retried', loader: retried });
        injectQuery({ key: 'single', loader: single, retry: false });
      });
      await tick(1000);
      expect(retried).toHaveBeenCalledTimes(3);
      expect(single).toHaveBeenCalledTimes(1);
    });

    it('describes retries, timestamps and staleness in its state', async () => {
      const loader = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('x'));
      loader.mockResolvedValueOnce(1).mockImplementation(() => after(10, 2));
      const query = run(() => injectQuery({ key: 'k', loader, retry: 1, retryDelay: 100 }));
      await tick();
      expect(query.state()).toMatchObject({
        status: 'pending',
        fetchStatus: 'fetching',
        failureCount: 1,
        error: null,
        dataUpdatedAt: undefined,
        dataUpdateCount: 0,
      });
      expect(query.state().failureReason).toBeInstanceOf(Error);

      await tick(100);
      expect(query.state()).toEqual({
        status: 'success',
        fetchStatus: 'idle',
        data: 1,
        dataUpdatedAt: Date.now(),
        dataUpdateCount: 1,
        error: null,
        failureCount: 0,
        failureReason: null,
        isInvalidated: false,
        isPlaceholder: false,
      });

      void client.invalidate('k');
      expect(query.state()).toMatchObject({
        isInvalidated: true,
        fetchStatus: 'fetching',
        data: 1,
      });
      await tick(10);
      expect(query.state()).toMatchObject({ isInvalidated: false, data: 2, dataUpdateCount: 2 });
    });
  });

  describe('offline', () => {
    it('waits for the connection, without counting as fetching', async () => {
      goOffline();
      const loader = vi.fn(() => 1);
      const query = run(() => injectQuery({ key: 'k', loader }));
      await tick();
      expect(loader).not.toHaveBeenCalled();
      expect(query.isFetching()).toBe(false);
      expect(query.isPending()).toBe(true);
      expect(query.state().fetchStatus).toBe('paused');

      goOnline();
      await tick();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.data()).toBe(1);
      expect(query.state().fetchStatus).toBe('idle');
    });

    it('does not keep the application from becoming stable while it waits', async () => {
      goOffline();
      run(() => injectQuery({ key: 'k', loader: () => 1 }));
      await tick(100);
      await expect(TestBed.inject(ApplicationRef).whenStable()).resolves.toBeUndefined();
    });

    it('ignores the connection when told that the loader does not need it', async () => {
      goOffline();
      const query = run(() => injectQuery({ key: 'k', loader: () => 1, networkMode: 'always' }));
      await tick();
      expect(query.data()).toBe(1);
    });

    it.each([
      { refetchOnReconnect: true, staleTime: 0, calls: 2 },
      { refetchOnReconnect: true, staleTime: 60_000, calls: 1 },
      { refetchOnReconnect: 'always', staleTime: 60_000, calls: 2 },
      { refetchOnReconnect: false, staleTime: 0, calls: 1 },
    ] as const)(
      'refetches when the connection returns: $refetchOnReconnect with staleTime $staleTime',
      async ({ calls, ...policy }) => {
        const loader = vi.fn(() => 1);
        run(() => injectQuery({ key: 'k', loader, ...policy }));
        await tick();
        goOffline();
        goOnline();
        await tick();
        expect(loader).toHaveBeenCalledTimes(calls);
      },
    );
  });

  describe('signals', () => {
    it('keep their value when a refetch brings the same data', async () => {
      const query = run(() => injectQuery({ key: 'k', loader: () => ({ list: [1, 2, 3] }) }));
      const measure = vi.fn(() => query.data()?.list.length);
      const size = computed(measure);
      const seen: unknown[] = [];
      run(() =>
        effect(() => {
          seen.push(query.data());
        }),
      );
      await tick();
      const first = query.data();
      expect(size()).toBe(3);
      expect(seen).toEqual([undefined, first]);

      await query.refetch();
      await tick();
      expect(query.data()).toBe(first);
      expect(query.state().dataUpdateCount).toBe(2);
      expect(size()).toBe(3);
      expect(measure).toHaveBeenCalledTimes(1);
      expect(seen).toHaveLength(2);
    });

    it('share only the parts that did not change', async () => {
      let name = 'Ada';
      const query = run(() =>
        injectQuery({ key: 'k', loader: () => ({ user: { name }, tags: ['a', 'b'] }) }),
      );
      await tick();
      const first = query.data();
      name = 'Grace';
      await query.refetch();
      expect(query.data()).toEqual({ user: { name: 'Grace' }, tags: ['a', 'b'] });
      expect(query.data()?.tags).toBe(first?.tags);
      expect(query.data()?.user).not.toBe(first?.user);
    });

    it('follow what the client writes', async () => {
      const query = run(() => injectQuery({ key: 'k', loader: () => 'loaded' }));
      await tick();
      client.setData('k', 'written');
      expect(query.data()).toBe('written');
      client.remove('k');
      expect(query.data()).toBeUndefined();
      expect(query.status()).toBe('pending');
    });
  });

  describe('cleanup', () => {
    it('leaves the entry and aborts the request when its owner is destroyed', async () => {
      const owner = createOwner();
      const signals: AbortSignal[] = [];
      runIn(owner, () =>
        injectQuery({
          key: 'k',
          loader: ({ abortSignal }) => {
            signals.push(abortSignal);
            return after(10, 1);
          },
        }),
      );
      expect(client.snapshot()).toMatchObject([{ observers: 1 }]);

      owner.destroy();
      expect(signals[0].aborted).toBe(true);
      expect(client.snapshot()).toMatchObject([
        { observers: 0, state: { status: 'pending', fetchStatus: 'idle' } },
      ]);
      await tick(10);
      expect(client.getData('k')).toBeUndefined();
    });

    it('lets the request finish into the cache if the loader ignores the signal', async () => {
      const owner = createOwner();
      runIn(owner, () => injectQuery({ key: 'k', loader: () => after(10, 1) }));
      owner.destroy();
      await tick(10);
      expect(client.getData('k')).toBe(1);
      expect(client.snapshot()).toMatchObject([{ observers: 0 }]);
    });

    it('no longer follows its signals afterwards', async () => {
      const owner = createOwner();
      const id = signal(1);
      const loader = vi.fn(() => 1);
      const query = runIn(owner, () => injectQuery(() => ({ key: ['k', id()], loader })));
      await tick();
      owner.destroy();
      id.set(2);
      await tick();
      await query.refetch();
      await client.invalidate();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(client.getState(['k', 2])).toBeUndefined();
    });

    it('is released together with its component', async () => {
      @Component({
        selector: 'lib-user',
        changeDetection: ChangeDetectionStrategy.OnPush,
        template: `{{ user.data() }}`,
      })
      class UserComponent {
        readonly user = injectQuery({ key: 'user', loader: () => 'Ada', gcTime: 1000 });
      }
      const fixture = TestBed.createComponent(UserComponent);
      await tick();
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).toBe('Ada');

      fixture.destroy();
      expect(client.snapshot()).toMatchObject([{ observers: 0 }]);
      await tick(1000);
      expect(client.snapshot()).toEqual([]);
    });
  });

  describe('strategy', () => {
    it('swr shows stale data while it is refreshed', async () => {
      client.setData('k', 'stale');
      const query = run(() =>
        injectQuery({ key: 'k', loader: () => after(10, 'fresh'), staleTime: 0 }),
      );
      expect(query.data()).toBe('stale');
      expect(query.status()).toBe('success');
      expect(query.isFetching()).toBe(true);
      await tick(10);
      expect(query.data()).toBe('fresh');
    });

    it('swr leaves fresh data alone', async () => {
      client.setData('k', 'fresh');
      const loader = vi.fn(() => 'loaded');
      const query = run(() => injectQuery({ key: 'k', loader, staleTime: 1000 }));
      await tick(999);
      expect(query.data()).toBe('fresh');
      expect(loader).not.toHaveBeenCalled();
    });

    it('cache-first never shows stale data', async () => {
      client.setData('k', 'stale');
      const query = run(() =>
        injectQuery({
          key: 'k',
          loader: () => after(10, 'fresh'),
          staleTime: 0,
          strategy: 'cache-first',
        }),
      );
      expect(query.data()).toBeUndefined();
      expect(query.status()).toBe('pending');
      expect(query.isFetching()).toBe(true);
      await tick(10);
      expect(query.data()).toBe('fresh');
      expect(query.status()).toBe('success');
    });

    it('cache-first uses fresh data without a request', async () => {
      client.setData('k', 'fresh');
      const loader = vi.fn(() => 'loaded');
      const query = run(() =>
        injectQuery({ key: 'k', loader, staleTime: 60_000, strategy: 'cache-first' }),
      );
      await tick();
      expect(query.data()).toBe('fresh');
      expect(loader).not.toHaveBeenCalled();
    });

    it('network-first asks the network even for fresh data', async () => {
      client.setData('k', 'cached');
      const query = run(() =>
        injectQuery({
          key: 'k',
          loader: () => after(10, 'loaded'),
          staleTime: 60_000,
          strategy: 'network-first',
        }),
      );
      expect(query.data()).toBeUndefined();
      expect(query.isFetching()).toBe(true);
      await tick(10);
      expect(query.data()).toBe('loaded');
    });

    it('network-first falls back to the cache when the network fails', async () => {
      client.setData('k', 'cached');
      const error = new Error('x');
      const query = run(() =>
        injectQuery({
          key: 'k',
          loader: async (): Promise<string> => {
            await after(10, undefined);
            throw error;
          },
          strategy: 'network-first',
        }),
      );
      expect(query.data()).toBeUndefined();
      await tick(10);
      expect(query.data()).toBe('cached');
      expect(query.error()).toBe(error);
    });
  });

  describe('tags', () => {
    it('let the client refetch related queries together', async () => {
      const team = vi.fn(() => 1);
      const billing = vi.fn(() => 1);
      run(() => {
        injectQuery({ key: 'members', loader: team, tags: ['team'] });
        injectQuery({ key: 'roles', loader: team, tags: ['team', 'admin'] });
        injectQuery({ key: 'invoices', loader: billing, tags: ['billing'] });
      });
      await tick();
      await client.invalidate({ tags: ['team'] });
      expect(team).toHaveBeenCalledTimes(4);
      expect(billing).toHaveBeenCalledTimes(1);
    });

    it('follow a signal', async () => {
      const tag = signal('old');
      const loader = vi.fn(() => 1);
      run(() => injectQuery(() => ({ key: 'k', loader, tags: [tag()] })));
      await tick();
      tag.set('new');
      await tick();
      await client.invalidate({ tags: ['old'] });
      expect(loader).toHaveBeenCalledTimes(1);
      await client.invalidate({ tags: ['new'] });
      expect(loader).toHaveBeenCalledTimes(2);
    });
  });

  describe('stability', () => {
    /** Says whether the application is stable by now. */
    const watchStability = (): (() => boolean) => {
      let isStable = false;
      void TestBed.inject(ApplicationRef)
        .whenStable()
        .then(() => (isStable = true));
      return () => isStable;
    };

    it('keeps the application unstable until the first load is done, for server rendering', async () => {
      const query = run(() => injectQuery({ key: 'k', loader: () => after(10, 1) }));
      const isStable = watchStability();
      await tick(9);
      expect(isStable()).toBe(false);
      await tick(1);
      await tick();
      expect(isStable()).toBe(true);
      expect(query.data()).toBe(1);
    });

    it('lets the application become stable after a failure', async () => {
      run(() => injectQuery({ key: 'k', loader: () => Promise.reject(new Error('x')) }));
      const isStable = watchStability();
      await tick();
      await tick();
      expect(isStable()).toBe(true);
    });

    it('counts the time between retries as work that is still going on', async () => {
      const loader = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('x'));
      loader.mockResolvedValue(1);
      run(() => injectQuery({ key: 'k', loader, retry: 1, retryDelay: 100 }));
      const isStable = watchStability();
      await tick(99);
      expect(isStable()).toBe(false);
      await tick(1);
      await tick();
      expect(isStable()).toBe(true);
    });

    it('lets the application become stable once the owner is gone and the request aborted', async () => {
      const owner = createOwner();
      runIn(owner, () =>
        injectQuery({
          key: 'k',
          loader: ({ abortSignal }) =>
            new Promise<number>((_resolve, reject) => {
              abortSignal.addEventListener('abort', () => {
                reject(new Error('aborted'));
              });
            }),
        }),
      );
      const isStable = watchStability();
      await tick(10);
      expect(isStable()).toBe(false);
      owner.destroy();
      await tick();
      await tick();
      expect(isStable()).toBe(true);
    });
  });

  describe('at scale', () => {
    it('serves a thousand consumers of one key with one request', async () => {
      const loader = vi.fn(() => after(10, { id: 1 }));
      const owner = createOwner();
      const queries = runIn(owner, () =>
        Array.from({ length: 1000 }, () => injectQuery({ key: 'k', loader })),
      );
      await tick(10);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(new Set(queries.map((query) => query.data())).size).toBe(1);
      expect(client.snapshot()).toMatchObject([{ observers: 1000 }]);

      client.setData('k', { id: 2 });
      expect(queries.every((query) => query.data()?.id === 2)).toBe(true);
      owner.destroy();
      expect(client.snapshot()).toMatchObject([{ observers: 0 }]);
    });

    it(
      'follows a thousand keys, and lets go of all of them',
      async () => {
        const loader = vi.fn(({ key }: { key: readonly [string, number] }) => key[1]);
        const owner = createOwner();
        const queries = runIn(owner, () =>
          Array.from({ length: 1000 }, (_, id) => injectQuery({ key: ['item', id], loader })),
        );
        await tick();
        expect(loader).toHaveBeenCalledTimes(1000);
        expect(queries.map((query) => query.data())).toEqual(
          Array.from({ length: 1000 }, (_, id) => id),
        );

        owner.destroy();
        expect(client.snapshot().every(({ observers }) => observers === 0)).toBe(true);
        await tick(5 * 60_000);
        expect(client.snapshot()).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
      },
      SCALE_TIMEOUT,
    );

    it('moves one consumer through hundreds of keys, holding on to one at a time', async () => {
      const id = signal(0);
      const loader = vi.fn(({ key }: { key: readonly [string, number] }) => key[1]);
      const query = run(() => injectQuery(() => ({ key: ['item', id()], loader })));
      for (let next = 0; next < 300; next++) {
        id.set(next);
        await tick();
      }
      expect(query.data()).toBe(299);
      expect(loader).toHaveBeenCalledTimes(300);
      expect(client.snapshot().filter(({ observers }) => observers > 0)).toHaveLength(1);
    });

    it('settles on the last key when the key changes many times before effects run', async () => {
      const id = signal(0);
      const loader = vi.fn(({ key }: { key: readonly [string, number] }) => key[1]);
      const query = run(() => injectQuery(() => ({ key: ['item', id()], loader })));
      for (let next = 1; next <= 100; next++) id.set(next);
      await tick();
      expect(query.data()).toBe(100);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(client.snapshot()).toHaveLength(1);
    });

    it('applies a burst of writes without losing the last one', () => {
      const query = run(() => injectQuery({ key: 'k', loader: () => -1, enabled: false }));
      const seen = vi.fn();
      run(() =>
        effect(() => {
          seen(query.data());
        }),
      );
      for (let value = 0; value < 1000; value++) client.setData('k', value);
      TestBed.tick();
      expect(query.data()).toBe(999);
      expect(query.state().dataUpdateCount).toBe(1000);
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen).toHaveBeenLastCalledWith(999);
    });
  });

  describe('refetchInterval', () => {
    it('restarts its timer when the interval changes, and stops for false', async () => {
      const interval = signal<number | false>(100);
      const loader = vi.fn(() => 1);
      run(() => injectQuery(() => ({ key: 'k', loader, refetchInterval: interval() })));
      await tick(250);
      expect(loader).toHaveBeenCalledTimes(3);

      interval.set(1000);
      await tick(999);
      expect(loader).toHaveBeenCalledTimes(3);
      await tick(1);
      expect(loader).toHaveBeenCalledTimes(4);

      interval.set(false);
      await tick(10_000);
      expect(loader).toHaveBeenCalledTimes(4);
    });

    it('does not poll for an interval of 0', async () => {
      const loader = vi.fn(() => 1);
      run(() => injectQuery({ key: 'k', loader, refetchInterval: 0 }));
      await tick(1000);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('asks a function with the state that the consumer sees', async () => {
      const states: ObserverState<number>[] = [];
      run(() =>
        injectQuery({
          key: 'k',
          loader: () => after(10, 1),
          placeholder: 0,
          refetchInterval: (state) => {
            states.push(state);
            return false;
          },
        }),
      );
      await tick(10);
      expect(states[0]).toMatchObject({ status: 'success', data: 0, isPlaceholder: true });
      expect(states.at(-1)).toMatchObject({ status: 'success', data: 1, isPlaceholder: false });
    });

    it('joins a request that is still running instead of stacking another', async () => {
      const loader = vi.fn(() => after(250, 1));
      run(() => injectQuery({ key: 'k', loader, refetchInterval: 100 }));
      await tick(240);
      expect(loader).toHaveBeenCalledTimes(1);
      await tick(100);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it.each([Infinity, 2 ** 31])(
      'does not poll in a tight loop for an interval of %d',
      async (refetchInterval) => {
        const loader = vi.fn(() => 1);
        run(() => injectQuery({ key: 'k', loader, refetchInterval }));
        await tick(100);
        expect(loader).toHaveBeenCalledTimes(1);
      },
    );

    it('does not poll on the server', async () => {
      boot({}, [{ provide: PLATFORM_ID, useValue: 'server' }]);
      const loader = vi.fn(() => 1);
      const query = run(() => injectQuery({ key: 'k', loader, refetchInterval: 100 }));
      await tick(350);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.data()).toBe(1);
    });

    it('does not poll on the server, also not with refetchInBackground', async () => {
      boot({}, [{ provide: PLATFORM_ID, useValue: 'server' }]);
      const loader = vi.fn(() => 1);
      run(() => injectQuery({ key: 'k', loader, refetchInterval: 100, refetchInBackground: true }));
      await tick(350);
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });
});
