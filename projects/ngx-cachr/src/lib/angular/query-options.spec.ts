import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CacheClient } from './cache-client';
import { injectQuery } from './inject-query';
import { provideNgxCachr } from './provide-ngx-cachr';
import { queryOptions } from './query-options';

describe('queryOptions', () => {
  let client: CacheClient;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false } })],
    });
    client = TestBed.inject(CacheClient);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const tick = async (ms = 0): Promise<void> => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };

  it('returns the options it was given, untouched', () => {
    const options = { key: ['user', 1], loader: () => 'Ada', staleTime: 1000 } as const;
    expect(queryOptions(options)).toBe(options);
    expect(Object.keys(queryOptions(options))).toEqual(['key', 'loader', 'staleTime']);
  });

  it('needs no injection context and no client', () => {
    TestBed.resetTestingModule();
    expect(() => queryOptions({ key: 'k', loader: () => 1 })).not.toThrow();
  });

  it('describes a query for the client', async () => {
    const loader = vi.fn(({ key: [, id] }: { key: readonly ['user', number] }) => `user ${id}`);
    const userQuery = (id: number) =>
      queryOptions({ key: ['user', id], loader, staleTime: 60_000 });

    await expect(client.fetch(userQuery(1))).resolves.toBe('user 1');
    await client.prefetch(userQuery(2));
    await expect(client.fetch(userQuery(2))).resolves.toBe('user 2');
    expect(loader).toHaveBeenCalledTimes(2);
    expect(client.getData<string>(userQuery(1).key)).toBe('user 1');
    expect(client.getState(userQuery(2).key)).toMatchObject({ status: 'success' });
  });

  it('lets a component read what the client fetched from the same options', async () => {
    const loader = vi.fn(() => 'Ada');
    const userQuery = queryOptions({ key: ['user', 1], loader, staleTime: 60_000 });
    await client.prefetch(userQuery);

    const query = TestBed.runInInjectionContext(() => injectQuery(userQuery));
    expect(query.data()).toBe('Ada');
    expect(query.isFetching()).toBe(false);
    await tick();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('can be extended where it is used', async () => {
    const id = signal(1);
    const loader = vi.fn(({ key: [, current] }: { key: readonly ['user', number] }) => current);
    const userQuery = (current: number) => queryOptions({ key: ['user', current], loader });
    const query = TestBed.runInInjectionContext(() =>
      injectQuery(() => ({ ...userQuery(id()), enabled: id() > 1 })),
    );
    await tick();
    expect(loader).not.toHaveBeenCalled();

    id.set(2);
    await tick();
    expect(query.data()).toBe(2);
    await client.invalidate(userQuery(2).key);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
