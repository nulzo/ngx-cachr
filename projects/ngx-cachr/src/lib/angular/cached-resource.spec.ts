import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  input,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CacheClient } from './cache-client';
import { cachedResource, type CachedResource } from './cached-resource';
import type { CachrConfig } from './config';
import { provideNgxCachr } from './provide-ngx-cachr';

const PREFIX = 'audit:';
const wait = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts the application again, like a page load: storage survives and memory does not. */
function boot(config: CachrConfig = {}): CacheClient {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideNgxCachr({
        prefix: PREFIX,
        ...config,
        defaults: { retry: false, ...config.defaults },
      }),
    ],
  });
  return TestBed.inject(CacheClient);
}

const run = <T>(callback: () => T): T => TestBed.runInInjectionContext(callback);

async function settle(ms?: number): Promise<void> {
  TestBed.tick();
  await wait(ms);
  TestBed.tick();
}

const stored = (storage: Storage): string =>
  JSON.stringify(Object.entries(storage).filter(([key]) => key !== `${PREFIX}version`));

/** One test per confirmed finding of the 0.x audit. */
describe('cachedResource: audit regressions', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    boot();
  });

  it('01 clears the error after a successful retry', async () => {
    let fail = true;
    const resource = run(() =>
      cachedResource({ key: 'a', loader: async () => (fail ? Promise.reject(new Error('x')) : 1) }),
    );
    await settle();
    expect(resource.status()).toBe('error');
    fail = false;
    await resource.invalidate();
    expect(resource.status()).toBe('success');
    expect(resource.error()).toBeNull();
  });

  it('02 reports success after moving from a failed key to a cached one', async () => {
    const id = signal(1);
    TestBed.inject(CacheClient).setData(['u', 2], 'two');
    const resource = run(() =>
      cachedResource<string>(() => ({
        key: ['u', id()],
        loader: () => Promise.reject(new Error('x')),
      })),
    );
    await settle();
    id.set(2);
    await settle();
    expect(resource.data()).toBe('two');
    expect(resource.status()).toBe('success');
    expect(resource.error()).toBeNull();
  });

  it('03 does not stick on revalidating after moving to a fresh key', async () => {
    const id = signal(1);
    const client = TestBed.inject(CacheClient);
    client.setData(['u', 1], 'one');
    await client.invalidate(['u', 1]);
    client.setData(['u', 2], 'two');
    const resource = run(() =>
      cachedResource(() => {
        const current = id();
        return { key: ['u', current], loader: () => wait(20).then(() => `net${current}`) };
      }),
    );
    await settle(5);
    expect(resource.status()).toBe('revalidating');
    id.set(2);
    await settle(40);
    expect(resource.status()).toBe('success');
    expect(resource.data()).toBe('two');
  });

  it('04 never shows the previous key’s data under the new key', async () => {
    const id = signal(1);
    const resource = run(() =>
      cachedResource(() => {
        const current = id();
        return {
          key: ['u', current],
          loader: async () => (current === 2 ? Promise.reject(new Error('404')) : 'user1'),
        };
      }),
    );
    await settle();
    expect(resource.data()).toBe('user1');
    id.set(2);
    TestBed.tick();
    expect(resource.data()).toBeUndefined();
    await settle();
    expect(resource.status()).toBe('error');
    expect(resource.data()).toBeUndefined();
  });

  it('05 shares mutate() between resources with the same key', async () => {
    const options = { key: 'k', loader: async () => 'v1' };
    const [a, b] = run(() => [cachedResource(options), cachedResource(options)] as const);
    await settle();
    a.mutate('v2');
    expect(b.data()).toBe('v2');
    b.mutate((previous) => `${previous ?? ''}!`);
    expect(a.data()).toBe('v2!');
  });

  it('06 refetches mounted resources when the client invalidates', async () => {
    let count = 0;
    const resource = run(() => cachedResource({ key: 'k', loader: async () => ++count }));
    await settle();
    await TestBed.inject(CacheClient).invalidate('k');
    expect(resource.data()).toBe(2);
  });

  it('07 falls back to cached data when network-first fails', async () => {
    TestBed.inject(CacheClient).setData('k', 'cached');
    const resource = run(() =>
      cachedResource<string>({
        key: 'k',
        strategy: 'network-first',
        loader: () => Promise.reject(new Error('offline')),
      }),
    );
    await settle();
    expect(resource.data()).toBe('cached');
    expect(resource.error()).toBeInstanceOf(Error);
  });

  it('08 never writes memory-only data to disk, also not through mutate()', async () => {
    boot({ defaults: { storage: 'local' } });
    const resource = run(() =>
      cachedResource({ key: 'secret', storage: 'memory', loader: async () => 'token-1' }),
    );
    await settle();
    resource.mutate('token-2');
    await settle();
    expect(stored(localStorage)).not.toContain('token');
  });

  it('08b persists nothing unless asked to', async () => {
    run(() => cachedResource({ key: 'k', loader: async () => 'value' }));
    await settle();
    expect(stored(localStorage)).toBe('[]');
  });

  it('09 keeps session data in sessionStorage', async () => {
    run(() => cachedResource({ key: 'k', storage: 'session', loader: async () => 'value' }));
    await settle();
    expect(stored(localStorage)).not.toContain('value');
    expect(stored(sessionStorage)).toContain('value');
  });

  it('10 does not let an earlier response overwrite an optimistic update', async () => {
    const resource = run(() =>
      cachedResource({ key: 'k', loader: () => wait(20).then(() => 'old-server') }),
    );
    await settle(5);
    resource.mutate('optimistic');
    await settle(40);
    expect(resource.data()).toBe('optimistic');
  });

  it('11 starts a new request when invalidated during a request', async () => {
    let count = 0;
    const resource = run(() =>
      cachedResource({
        key: 'k',
        loader: () => {
          const value = ++count;
          return wait(20).then(() => value);
        },
      }),
    );
    await settle(5);
    await resource.invalidate();
    expect(count).toBe(2);
    expect(resource.data()).toBe(2);
  });

  it.each([
    ['resource', (resource: CachedResource<string>) => resource.invalidate()],
    ['client', () => TestBed.inject(CacheClient).invalidate(['u'])],
  ])('12 stores a result under the key it was requested for (%s)', async (_, invalidate) => {
    const id = signal(1);
    const client = TestBed.inject(CacheClient);
    const resource = run(() =>
      cachedResource(() => ({ key: ['u', id()], loader: async () => `user-${id()}` })),
    );
    await settle();
    void invalidate(resource);
    id.set(2);
    void invalidate(resource);
    await settle();
    expect(client.getData(['u', 1])).toBe('user-1');
    expect(client.getData(['u', 2])).toBe('user-2');
    expect(resource.data()).toBe('user-2');
  });

  it('13 supports a key named "version"', async () => {
    const options = { key: 'version', storage: 'local', loader: async () => 'v' } as const;
    run(() => cachedResource(options));
    await settle();
    boot();
    const resource = run(() => cachedResource({ ...options, loader: async () => 'network' }));
    expect(resource.data()).toBe('v');
  });

  it('14 treats malformed stored entries as a miss', async () => {
    const options = { key: 'k', storage: 'local', loader: async () => 'v' } as const;
    run(() => cachedResource(options));
    await settle();
    for (const key of Object.keys(localStorage)) {
      if (key !== `${PREFIX}version`) localStorage.setItem(key, '{"foo":1}');
    }
    boot();
    const resource = run(() => cachedResource(options));
    await settle();
    expect(resource.status()).toBe('success');
  });

  it('15 keeps similar keys apart', async () => {
    const [a, b] = run(
      () =>
        [
          cachedResource({ key: ['a', 'b'], loader: async () => 1 }),
          cachedResource({ key: ['a:b'], loader: async () => 2 }),
        ] as const,
    );
    await settle();
    expect([a.data(), b.data()]).toEqual([1, 2]);
  });

  it('16 works when the browser blocks storage', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    try {
      const client = boot({ defaults: { storage: 'local' } });
      const resource = run(() => cachedResource({ key: 'k', loader: async () => 1 }));
      await settle();
      expect(resource.data()).toBe(1);
      client.clear();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      blocked.mockRestore();
      warn.mockRestore();
    }
  });

  it('17 keeps an infinite ttl across reloads', async () => {
    const loader = vi.fn(async () => 'v');
    const options = { key: 'k', ttl: Infinity, storage: 'local', loader } as const;
    run(() => cachedResource(options));
    await settle();
    boot();
    const resource = run(() => cachedResource(options));
    await settle();
    expect(resource.data()).toBe('v');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('18 does not grow without bound when maxEntries is 0', () => {
    const client = boot({ maxEntries: 0 });
    for (let i = 0; i < 50; i++) client.setData(['k', i], i);
    expect(client.snapshot()).toEqual([]);
  });

  it('19 bounds what it persists', () => {
    const client = boot({ defaults: { storage: 'local' }, persistence: { maxEntries: 20 } });
    for (let i = 0; i < 200; i++) client.setData(['k', i], i);
    expect(localStorage.length).toBeLessThanOrEqual(21);
  });

  it('20 reports success for cached undefined', async () => {
    const options = { key: 'k', loader: async () => undefined };
    run(() => cachedResource(options));
    await settle();
    expect(run(() => cachedResource(options)).status()).toBe('success');
  });

  it('21 keeps the application unstable until loaders finish, for SSR', async () => {
    let done = false;
    run(() =>
      cachedResource({
        key: 'k',
        loader: () =>
          wait(30).then(() => {
            done = true;
          }),
      }),
    );
    await TestBed.inject(ApplicationRef).whenStable();
    expect(done).toBe(true);
  });

  it('22 aborts and stops refetching when its owner is destroyed', async () => {
    const owner = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const signals: AbortSignal[] = [];
    const loader = ({ abortSignal }: { abortSignal: AbortSignal }): Promise<void> => {
      signals.push(abortSignal);
      return wait(20);
    };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
    const resource = runInInjectionContext(owner, () => cachedResource({ key: 'k', loader }));
    owner.destroy();
    expect(signals[0].aborted).toBe(true);
    await resource.invalidate();
    await TestBed.inject(CacheClient).invalidate();
    expect(signals).toHaveLength(1);
  });

  it('23 recovers from an error through mutate()', async () => {
    const resource = run(() =>
      cachedResource<string>({ key: 'k', loader: () => Promise.reject(new Error('x')) }),
    );
    await settle();
    resource.mutate('fixed');
    expect(resource.status()).toBe('success');
    expect(resource.error()).toBeNull();
  });

  it('25 logs cache activity in debug mode only', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    boot().setData('k', 1);
    expect(debug).not.toHaveBeenCalled();
    boot({ debug: true }).setData('k', 1);
    expect(debug).toHaveBeenCalled();
    debug.mockRestore();
  });

  it('26 works without provideNgxCachr()', async () => {
    TestBed.resetTestingModule();
    const resource = run(() => cachedResource({ key: 'k', loader: async () => 1 }));
    await settle();
    expect(resource.data()).toBe(1);
  });

  it('27 accepts nullable and structured key parts', () => {
    const category = null as string | null;
    run(() => cachedResource({ key: ['products', category, { page: 1 }], loader: async () => [] }));
  });

  it('28 clears memory and disk together, for logout', async () => {
    const client = boot({ defaults: { storage: 'local' } });
    const resource = run(() => cachedResource({ key: 'me', loader: async () => 'private' }));
    await settle();
    client.clear();
    expect(resource.data()).toBeUndefined();
    expect(resource.status()).toBe('idle');
    expect(stored(localStorage)).toBe('[]');
  });

  it('29 does not restore persisted data that was invalidated while not in memory', async () => {
    const options = { key: ['posts', 1], storage: 'local' } as const;
    run(() => cachedResource({ ...options, loader: async () => 'old' }));
    await settle();
    const client = boot();
    await client.invalidate(['posts']);
    const resource = run(() => cachedResource({ ...options, loader: async () => 'new' }));
    expect(resource.data()).toBeUndefined();
    await settle();
    expect(resource.data()).toBe('new');
  });
});

describe('cachedResource: persistence', () => {
  it('does not restore a write that discarded a request as if it were fresh', async () => {
    localStorage.clear();
    boot();
    const options = { key: 'k', storage: 'local' } as const;
    const resource = run(() =>
      cachedResource({ ...options, loader: () => wait(20).then(() => 'server') }),
    );
    resource.mutate('optimistic');
    boot();
    const loader = vi.fn(async () => 'server');
    const reloaded = run(() => cachedResource({ ...options, loader }));
    await settle();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(reloaded.data()).toBe('server');
  });
});

describe('cachedResource in a component', () => {
  it('renders required inputs, follows them and cleans up', async () => {
    @Component({
      selector: 'lib-user',
      template: `{{ user.status() }}:{{ user.data() }}`,
      changeDetection: ChangeDetectionStrategy.OnPush,
    })
    class UserComponent {
      readonly id = input.required<number>();
      readonly user = cachedResource(() => ({
        key: ['user', this.id()],
        loader: async ({ key: [, id] }) => `#${id}`,
      }));
    }

    boot();
    const fixture = TestBed.createComponent(UserComponent);
    fixture.componentRef.setInput('id', 1);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toBe('loading:');
    await fixture.whenStable();
    expect(element.textContent).toBe('success:#1');
    fixture.componentRef.setInput('id', 2);
    await fixture.whenStable();
    expect(element.textContent).toBe('success:#2');
    fixture.destroy();
    expect(
      TestBed.inject(CacheClient)
        .snapshot()
        .map(({ observers }) => observers),
    ).toEqual([0, 0]);
  });
});

describe('cachedResource: status, ttl, mutate and invalidate', () => {
  let client: CacheClient;

  const tick = async (ms = 0): Promise<void> => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  /** Resolves with `value` after `ms` of fake time. */
  const later = <T>(ms: number, value: T): Promise<T> =>
    new Promise((resolve) => setTimeout(resolve, ms, value));
  const goOffline = (): void => void window.dispatchEvent(new Event('offline'));
  const goOnline = (): void => void window.dispatchEvent(new Event('online'));

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
    client = boot();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('must be called in an injection context', () => {
    expect(() => cachedResource({ key: 'k', loader: () => 1 })).toThrow(/NG0203/);
    expect(client.snapshot()).toEqual([]);
  });

  describe('status', () => {
    it('is loading until the first data arrives, then success', async () => {
      const resource = run(() => cachedResource({ key: 'k', loader: () => later(10, 1) }));
      expect(resource.status()).toBe('loading');
      expect(resource.data()).toBeUndefined();
      expect(resource.error()).toBeNull();
      await tick(10);
      expect(resource.status()).toBe('success');
      expect(resource.data()).toBe(1);
    });

    it('is idle while disabled, and loads once enabled', async () => {
      const enabled = signal(false);
      const loader = vi.fn(() => later(10, 1));
      const resource = run(() => cachedResource(() => ({ key: 'k', loader, enabled: enabled() })));
      await tick(100);
      expect(resource.status()).toBe('idle');
      expect(loader).not.toHaveBeenCalled();

      enabled.set(true);
      TestBed.tick();
      expect(resource.status()).toBe('loading');
      await tick(10);
      expect(resource.status()).toBe('success');
    });

    it('is idle until the first effect ran, for options that are a function', async () => {
      const resource = run(() => cachedResource(() => ({ key: 'k', loader: () => 1 })));
      expect(resource.status()).toBe('idle');
      await tick();
      expect(resource.status()).toBe('success');
    });

    it('is success right away for fresh data, without a request', async () => {
      client.setData('k', 'cached');
      const loader = vi.fn(() => 'loaded');
      const resource = run(() => cachedResource({ key: 'k', loader, ttl: 60_000 }));
      expect(resource.status()).toBe('success');
      expect(resource.data()).toBe('cached');
      await tick(100);
      expect(loader).not.toHaveBeenCalled();
    });

    it('is success for cached data while disabled', () => {
      client.setData('k', 'cached');
      const resource = run(() =>
        cachedResource({ key: 'k', loader: () => 'loaded', ttl: 0, enabled: false }),
      );
      expect(resource.status()).toBe('success');
      expect(resource.data()).toBe('cached');
    });

    it('is revalidating while newer data is requested, and keeps showing the data', async () => {
      let version = 1;
      const resource = run(() => cachedResource({ key: 'k', loader: () => later(10, version++) }));
      await tick(10);

      void resource.invalidate();
      expect(resource.status()).toBe('revalidating');
      expect(resource.data()).toBe(1);
      await tick(10);
      expect(resource.status()).toBe('success');
      expect(resource.data()).toBe(2);
    });

    it('is revalidating for stale data that is shown while it is refreshed', async () => {
      client.setData('k', 'stale');
      const resource = run(() =>
        cachedResource({ key: 'k', loader: () => later(10, 'new'), ttl: 0 }),
      );
      expect(resource.status()).toBe('revalidating');
      expect(resource.data()).toBe('stale');
      await tick(10);
      expect(resource.status()).toBe('success');
      expect(resource.data()).toBe('new');
    });

    it('is error without data when the first request fails, and loading on the next try', async () => {
      const error = new Error('x');
      const loader = vi.fn<() => Promise<number>>().mockRejectedValueOnce(error);
      loader.mockImplementation(() => later(10, 1));
      const resource = run(() => cachedResource({ key: 'k', loader }));
      await tick();
      expect(resource.status()).toBe('error');
      expect(resource.error()).toBe(error);
      expect(resource.data()).toBeUndefined();

      void resource.invalidate();
      expect(resource.status()).toBe('loading');
      expect(resource.error()).toBeNull();
      await tick(10);
      expect(resource.status()).toBe('success');
    });

    it('is error with the earlier data when a later request fails', async () => {
      const error = new Error('x');
      const loader = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1);
      loader.mockRejectedValueOnce(error).mockResolvedValue(3);
      const resource = run(() => cachedResource({ key: 'k', loader }));
      await tick();

      await resource.invalidate();
      expect(resource.status()).toBe('error');
      expect(resource.error()).toBe(error);
      expect(resource.data()).toBe(1);

      void resource.invalidate();
      expect(resource.status()).toBe('revalidating');
      expect(resource.error()).toBe(error);
      await tick();
      expect(resource.status()).toBe('success');
      expect(resource.error()).toBeNull();
      expect(resource.data()).toBe(3);
    });

    it('is loading while the first request waits for the network', async () => {
      goOffline();
      const loader = vi.fn(() => 1);
      const resource = run(() => cachedResource({ key: 'k', loader }));
      await tick(100);
      expect(resource.status()).toBe('loading');
      expect(loader).not.toHaveBeenCalled();

      goOnline();
      await tick();
      expect(resource.status()).toBe('success');
    });

    it('is revalidating while a refetch waits for the network', async () => {
      const loader = vi.fn(() => 1);
      const resource = run(() => cachedResource({ key: 'k', loader }));
      await tick();
      goOffline();
      await resource.invalidate();
      expect(resource.status()).toBe('revalidating');
      expect(resource.data()).toBe(1);
      expect(loader).toHaveBeenCalledTimes(1);

      goOnline();
      await tick();
      expect(resource.status()).toBe('success');
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('goes through loading again when the key changes', async () => {
      const id = signal(1);
      const resource = run(() =>
        cachedResource(() => ({ key: ['u', id()], loader: ({ key: [, n] }) => later(10, n) })),
      );
      await tick(10);
      expect(resource.status()).toBe('success');
      id.set(2);
      TestBed.tick();
      expect(resource.status()).toBe('loading');
      expect(resource.data()).toBeUndefined();
      await tick(10);
      expect(resource.status()).toBe('success');
      expect(resource.data()).toBe(2);
    });
  });

  describe('ttl', () => {
    it('is how long data stays fresh', async () => {
      const loader = vi.fn(() => 1);
      const options = { key: 'k', loader, ttl: 1000 } as const;
      run(() => cachedResource(options));
      await tick();
      expect(client.snapshot()[0]).toMatchObject({ isStale: false, policy: { staleTime: 1000 } });

      await tick(999);
      run(() => cachedResource(options));
      await tick();
      expect(loader).toHaveBeenCalledTimes(1);

      await tick(1);
      expect(client.snapshot()[0].isStale).toBe(true);
      const late = run(() => cachedResource(options));
      expect(late.status()).toBe('revalidating');
      await tick();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['missing', {}],
      ['undefined', { ttl: undefined }],
    ])('falls back to the configured staleTime when %s', async (_, ttl) => {
      client = boot({ defaults: { staleTime: 5000 } });
      run(() => cachedResource({ key: 'k', loader: () => 1, ...ttl }));
      await tick();
      expect(client.snapshot()[0].policy.staleTime).toBe(5000);
    });

    it('falls back to five minutes without any configuration', async () => {
      run(() => cachedResource({ key: 'k', loader: () => 1 }));
      await tick();
      expect(client.snapshot()[0].policy.staleTime).toBe(5 * 60_000);
    });

    it.each([
      [0, 2],
      [Infinity, 1],
    ])('can be %d: a later consumer then causes %d requests in total', async (ttl, calls) => {
      const loader = vi.fn(() => 1);
      run(() => cachedResource({ key: 'k', loader, ttl }));
      await tick(365 * 24 * 60 * 60_000);
      run(() => cachedResource({ key: 'k', loader, ttl }));
      await tick();
      expect(loader).toHaveBeenCalledTimes(calls);
    });

    it('follows a signal', async () => {
      const ttl = signal(1000);
      run(() => cachedResource(() => ({ key: 'k', loader: () => 1, ttl: ttl() })));
      await tick();
      ttl.set(2000);
      await tick();
      expect(client.snapshot()[0].policy.staleTime).toBe(2000);
    });

    it('does not accept staleTime under its new name', () => {
      // @ts-expect-error -- `staleTime` is called `ttl` here
      const resource = run(() => cachedResource({ key: 'k', loader: () => 1, staleTime: 1 }));
      expect(resource).toBeDefined();
    });
  });

  describe('mutate', () => {
    it('targets the current key before the first effect ran', async () => {
      const id = signal(1);
      const loader = vi.fn(() => later(10, 'loaded'));
      const resource = run(() => cachedResource(() => ({ key: ['u', id()], loader })));
      resource.mutate('one');
      expect(client.getData(['u', 1])).toBe('one');
      expect(resource.data()).toBe('one');
      expect(resource.status()).toBe('success');

      id.set(2);
      resource.mutate('two');
      expect(client.getData(['u', 2])).toBe('two');
      expect(client.getData(['u', 1])).toBe('one');
      expect(resource.data()).toBe('two');

      // The requests that started along the way were discarded, so they change nothing.
      await tick(10);
      expect(client.getData(['u', 1])).toBe('one');
      expect(resource.data()).toBe('two');
    });

    it('derives the new value from the current one, also when there is none', () => {
      const counter = run(() =>
        cachedResource<number>({ key: 'count', loader: () => 0, enabled: false }),
      );
      const increment = vi.fn((previous?: number) => (previous ?? 0) + 1);
      counter.mutate(increment);
      counter.mutate(increment);
      expect(increment.mock.calls).toEqual([[undefined], [1]]);
      expect(counter.data()).toBe(2);
      expect(counter.status()).toBe('success');
    });

    it('creates the entry with the policy and tags of the resource', () => {
      const resource = run(() =>
        cachedResource({
          key: 'k',
          loader: () => 'loaded',
          enabled: false,
          storage: 'session',
          tags: ['mine'],
          ttl: 1000,
        }),
      );
      resource.mutate('written');
      expect(client.snapshot()[0]).toMatchObject({
        tags: ['mine'],
        policy: { storage: 'session', staleTime: 1000 },
      });
      expect(sessionStorage.getItem(`${PREFIX}["k"]`)).toContain('"written"');
      expect(stored(localStorage)).toBe('[]');
    });

    it('counts as fresh data, so nothing is fetched because of it', async () => {
      const loader = vi.fn(() => later(10, 'loaded'));
      const resource = run(() => cachedResource({ key: 'k', loader, enabled: false }));
      resource.mutate('written');
      run(() => cachedResource({ key: 'k', loader }));
      await tick(100);
      expect(loader).not.toHaveBeenCalled();
      expect(resource.data()).toBe('written');
    });

    it('reaches every consumer of the key, and the client', () => {
      const [first, second] = run(() => [
        cachedResource<string>({ key: ['k'], loader: () => 'loaded', enabled: false }),
        cachedResource<string>({ key: 'k', loader: () => 'loaded', enabled: false }),
      ]);
      first.mutate('written');
      expect(second.data()).toBe('written');
      expect(client.getData('k')).toBe('written');
    });
  });

  describe('invalidate', () => {
    it('refetches its own key only, not the keys below it', async () => {
      const list = vi.fn(() => ['a']);
      const item = vi.fn(() => 'a');
      const [posts] = run(() => [
        cachedResource({ key: ['posts'], loader: list }),
        cachedResource({ key: ['posts', 1], loader: item }),
      ]);
      await tick();

      await posts.invalidate();
      expect(list).toHaveBeenCalledTimes(2);
      expect(item).toHaveBeenCalledTimes(1);
      expect(client.getState(['posts', 1])?.isInvalidated).toBe(false);
    });

    it('refetches for every consumer of the key', async () => {
      const loader = vi.fn(() => 1);
      const [first, second] = run(() => [
        cachedResource({ key: 'k', loader }),
        cachedResource({ key: 'k', loader }),
      ]);
      await tick();
      void first.invalidate();
      expect(second.status()).toBe('revalidating');
      await tick();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('targets the current key before the first effect ran', async () => {
      const id = signal(1);
      const loader = vi.fn(({ key }: { key: readonly [string, number] }) => key[1]);
      const resource = run(() => cachedResource(() => ({ key: ['u', id()], loader })));
      await tick();
      id.set(2);
      await resource.invalidate();
      const requested = loader.mock.calls.map(([{ key }]) => key[1]);
      expect(requested.filter((requestedId) => requestedId === 1)).toHaveLength(1);
      expect(requested.at(-1)).toBe(2);
      expect(resource.data()).toBe(2);
      expect(resource.status()).toBe('success');
      expect(client.getState(['u', 1])?.isInvalidated).toBe(false);
    });

    it('resolves when the refetch is done, also if that fails', async () => {
      const loader = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1);
      loader.mockImplementation(async () => {
        await later(10, undefined);
        throw new Error('x');
      });
      const resource = run(() => cachedResource({ key: 'k', loader }));
      await tick();

      let isDone = false;
      void resource.invalidate().then(() => (isDone = true));
      await tick(9);
      expect(isDone).toBe(false);
      await tick(1);
      expect(isDone).toBe(true);
      expect(resource.status()).toBe('error');
    });

    it('forgets the persisted copy, so that a restart does not bring it back', async () => {
      const options = { key: 'k', storage: 'local', ttl: Infinity } as const;
      const resource = run(() =>
        cachedResource({ ...options, loader: () => 'old', enabled: false }),
      );
      resource.mutate('old');
      expect(stored(localStorage)).not.toBe('[]');

      await resource.invalidate();
      expect(stored(localStorage)).toBe('[]');
      client = boot();
      const reloaded = run(() => cachedResource({ ...options, loader: () => 'new' }));
      await tick();
      expect(reloaded.data()).toBe('new');
    });
  });
});
