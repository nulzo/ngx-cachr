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
