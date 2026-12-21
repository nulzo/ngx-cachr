import { after, createTestClient, flush } from '../../testing/test-environment';
import type { EntryStore, StoredEntry } from './entry-store';
import type { EntryMatcher } from './filter';
import type { QueryClient } from './query-client';
import { QueryObserver } from './query-observer';
import type { PersistentStorageKind, StoreResolver } from './query-persistence';
import type { CacheKey, ObserverOptions } from './types';

/** Keeps entries in a map, and writes down how it was used. */
class FakeStore implements EntryStore {
  readonly entries = new Map<string, StoredEntry>();
  readonly calls: string[] = [];

  read(hash: string): StoredEntry | undefined {
    this.calls.push(`read ${hash}`);
    return this.entries.get(hash);
  }

  write(hash: string, entry: StoredEntry): void {
    this.calls.push(`write ${hash}`);
    this.entries.set(hash, entry);
  }

  delete(hash: string): void {
    this.calls.push(`delete ${hash}`);
    this.entries.delete(hash);
  }

  deleteMatching(matches: EntryMatcher): void {
    this.calls.push('deleteMatching');
    for (const [hash, { tags }] of [...this.entries]) {
      if (matches({ hash, key: JSON.parse(hash) as CacheKey, tags })) this.entries.delete(hash);
    }
  }

  clear(): void {
    this.calls.push('clear');
    this.entries.clear();
  }

  /** What was done since the last call. */
  take(): string[] {
    return this.calls.splice(0);
  }

  hashes(): string[] {
    return [...this.entries.keys()];
  }
}

describe('persistence', () => {
  let local: FakeStore;
  let session: FakeStore;
  let stores: ReturnType<typeof vi.fn<StoreResolver>>;
  let client: QueryClient;

  const createClient = (resolve: StoreResolver = stores): QueryClient => {
    client.destroy();
    ({ client } = createTestClient({ stores: resolve }));
    return client;
  };
  const observe = <T>(options: ObserverOptions<T>): QueryObserver<T> => {
    const observer = new QueryObserver<T>(client, () => options);
    observer.sync();
    return observer;
  };
  const saved = (data: unknown, updatedAt = Date.now(), tags: string[] = []): StoredEntry => ({
    data,
    updatedAt,
    tags,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    local = new FakeStore();
    session = new FakeStore();
    stores = vi.fn<StoreResolver>((kind: PersistentStorageKind) =>
      kind === 'local' ? local : session,
    );
    ({ client } = createTestClient({ stores }));
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  describe('entries that stay in memory', () => {
    it('never ask for a store', async () => {
      await client.fetch({ key: 'a', loader: () => 1 });
      client.setData('b', 2);
      observe({ key: 'c', loader: () => 3 });
      await flush();
      expect(stores).not.toHaveBeenCalled();
    });

    it('are not read from a store that happens to have them', async () => {
      local.entries.set('["a"]', saved('persisted'));
      await expect(client.fetch({ key: 'a', loader: () => 'loaded' })).resolves.toBe('loaded');
      expect(local.calls).toEqual([]);
    });

    it('are the default', async () => {
      await client.fetch({ key: 'a', loader: () => 1, storage: undefined });
      expect(local.entries.size + session.entries.size).toBe(0);
    });
  });

  describe('saving', () => {
    it('writes what a fetch loaded, with its time and tags', async () => {
      await client.fetch({ key: ['user', 1], loader: () => 'Ann', storage: 'local', tags: ['t'] });
      expect(local.entries).toEqual(
        new Map([['["user",1]', { data: 'Ann', updatedAt: Date.now(), tags: ['t'] }]]),
      );
      expect(session.entries.size).toBe(0);
    });

    it.each([
      ['local', 'session'],
      ['session', 'local'],
    ] as const)('writes to the %s store only when asked to', async (storage, other) => {
      const used = { local, session }[storage];
      const unused = { local, session }[other];
      await client.fetch({ key: 'a', loader: () => 1, storage });
      expect(used.hashes()).toEqual(['["a"]']);
      expect(unused.calls).toEqual([]);
    });

    it('writes what was set by hand', () => {
      client.setData(['user', 1], 'Ann', { storage: 'session', tags: ['people'], updatedAt: 5 });
      expect(session.entries.get('["user",1]')).toEqual({
        data: 'Ann',
        updatedAt: 5,
        tags: ['people'],
      });
    });

    it('writes every new version', async () => {
      let count = 0;
      const options = { key: 'a', loader: () => ++count, storage: 'local', staleTime: 0 } as const;
      await client.fetch({ ...options, strategy: 'network-first' });
      await client.fetch({ ...options, strategy: 'network-first' });
      client.setData<number>('a', (previous = 0) => previous + 10);
      expect(local.entries.get('["a"]')?.data).toBe(12);
      expect(local.calls.filter((entry) => entry.startsWith('write'))).toHaveLength(3);
    });

    it('writes falsy data like any other', async () => {
      for (const value of [null, 0, '', false]) {
        await client.fetch({
          key: ['falsy', String(value)],
          loader: () => value,
          storage: 'local',
        });
      }
      expect([...local.entries.values()].map(({ data }) => data)).toEqual([null, 0, '', false]);
    });

    it('writes nothing when a fetch fails', async () => {
      await client
        .fetch({ key: 'a', loader: () => Promise.reject(new Error('x')), storage: 'local' })
        .catch(() => undefined);
      expect(local.calls).toEqual(['read ["a"]']);
    });

    it('keeps the saved copy when a refetch fails', async () => {
      let fail = false;
      const options = {
        key: 'a',
        loader: () => (fail ? Promise.reject(new Error('x')) : 'good'),
        storage: 'local',
        strategy: 'network-first',
      } as const;
      await client.fetch(options);
      fail = true;
      await client.fetch(options);
      expect(local.entries.get('["a"]')?.data).toBe('good');
    });

    it('writes nothing for a fetch that was cancelled', async () => {
      const result = client.fetch({ key: 'a', loader: () => after(10, 1), storage: 'local' });
      client.cancel();
      await result.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10);
      expect(local.entries.size).toBe(0);
    });

    it('writes for a query that an observer loads', async () => {
      observe({ key: 'a', loader: () => 1, storage: 'local' });
      await flush();
      expect(local.entries.get('["a"]')?.data).toBe(1);
    });

    it('deletes the copy of data that is known to be outdated', async () => {
      local.entries.set('["a"]', saved('old'));
      void client.fetch({
        key: 'a',
        loader: () => after(10, 'new'),
        storage: 'local',
        staleTime: 0,
      });
      local.take();
      // The write interrupts the fetch, so the entry stays stale and must not look fresh later.
      client.setData('a', 'written');
      expect(client.getState('a')?.isInvalidated).toBe(true);
      expect(local.take()).toEqual(['delete ["a"]']);
      expect(local.entries.size).toBe(0);
    });
  });

  describe('restoring', () => {
    it('serves a saved entry without loading it', async () => {
      local.entries.set('["a"]', saved('persisted'));
      const loader = vi.fn(() => 'loaded');
      await expect(client.fetch({ key: 'a', loader, storage: 'local' })).resolves.toBe('persisted');
      expect(loader).not.toHaveBeenCalled();
    });

    it('restores the time at which the data was current', async () => {
      local.entries.set('["a"]', saved('persisted', Date.now() - 500));
      await client.fetch({ key: 'a', loader: () => 'loaded', storage: 'local', staleTime: 1000 });
      expect(client.getState('a')).toMatchObject({
        status: 'success',
        data: 'persisted',
        dataUpdatedAt: Date.now() - 500,
        dataUpdateCount: 1,
        isInvalidated: false,
      });
    });

    it('refreshes a saved entry that is stale, and saves the new one', async () => {
      local.entries.set('["a"]', saved('persisted', Date.now() - 500));
      const options = { key: 'a', loader: () => 'loaded', storage: 'local', staleTime: 100 };
      await expect(client.fetch({ ...options, storage: 'local' })).resolves.toBe('persisted');
      await flush();
      expect(client.getData('a')).toBe('loaded');
      expect(local.entries.get('["a"]')).toEqual(saved('loaded'));
    });

    it('does not use a stale saved entry with "cache-first"', async () => {
      local.entries.set('["a"]', saved('persisted', Date.now() - 500));
      await expect(
        client.fetch({
          key: 'a',
          loader: () => 'loaded',
          storage: 'local',
          staleTime: 100,
          strategy: 'cache-first',
        }),
      ).resolves.toBe('loaded');
    });

    it('falls back to a saved entry when the network fails', async () => {
      local.entries.set('["a"]', saved('persisted'));
      await expect(
        client.fetch({
          key: 'a',
          loader: () => Promise.reject(new Error('offline')),
          storage: 'local',
          strategy: 'network-first',
        }),
      ).resolves.toBe('persisted');
    });

    it('shows a saved entry to an observer at once', () => {
      session.entries.set('["a"]', saved({ name: 'Ann' }));
      const loader = vi.fn(() => ({ name: 'Bob' }));
      const observer = observe({ key: 'a', loader, storage: 'session' });
      expect(observer.result()).toMatchObject({
        status: 'success',
        fetchStatus: 'idle',
        data: { name: 'Ann' },
      });
      expect(loader).not.toHaveBeenCalled();
    });

    it('restores what a write is based on', () => {
      local.entries.set('["n"]', saved(41));
      client.setData<number>('n', (previous = 0) => previous + 1, { storage: 'local' });
      expect(client.getData('n')).toBe(42);
    });

    it('reads the store once per entry', async () => {
      local.entries.set('["a"]', saved('persisted'));
      const options = { key: 'a', loader: () => 'loaded', storage: 'local' } as const;
      await client.fetch(options);
      await client.fetch(options);
      observe(options);
      expect(local.calls).toEqual(['read ["a"]']);
    });

    it('reads the store again once the entry has left the memory', async () => {
      const options = { key: 'a', loader: () => 'loaded', storage: 'local', gcTime: 10 } as const;
      await client.fetch(options);
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getState('a')).toBeUndefined();
      local.take();

      const loader = vi.fn(() => 'again');
      await expect(client.fetch({ ...options, loader })).resolves.toBe('loaded');
      expect(local.take()).toEqual(['read ["a"]']);
      expect(loader).not.toHaveBeenCalled();
    });

    it('reads from the store that was asked for', async () => {
      local.entries.set('["a"]', saved('from local'));
      session.entries.set('["a"]', saved('from session'));
      await expect(
        client.fetch({ key: 'a', loader: () => 'loaded', storage: 'session' }),
      ).resolves.toBe('from session');
    });

    it('survives a new client, which stands for a reload', async () => {
      await client.fetch({ key: ['user', 1], loader: () => ({ name: 'Ann' }), storage: 'local' });
      const loader = vi.fn(() => ({ name: 'Bob' }));
      await expect(
        createClient().fetch({ key: ['user', 1], loader, storage: 'local' }),
      ).resolves.toEqual({ name: 'Ann' });
      expect(loader).not.toHaveBeenCalled();
    });

    it('does not peek at the store through getData', () => {
      local.entries.set('["a"]', saved('persisted'));
      expect(client.getData('a')).toBeUndefined();
      expect(client.getState('a')).toBeUndefined();
      expect(local.calls).toEqual([]);
    });

    it('collects a restored entry that was only read', async () => {
      local.entries.set('["a"]', saved('persisted'));
      await client.fetch({ key: 'a', loader: () => 'loaded', storage: 'local', gcTime: 10 });
      await vi.advanceTimersByTimeAsync(9);
      expect(client.getData('a')).toBe('persisted');
      await vi.advanceTimersByTimeAsync(1);
      expect(client.getState('a')).toBeUndefined();
      expect(local.hashes()).toEqual(['["a"]']);
    });

    it('does not give a restored entry more time by reading it again', async () => {
      local.entries.set('["a"]', saved('persisted'));
      const options = { key: 'a', loader: () => 'loaded', storage: 'local', gcTime: 100 } as const;
      await client.fetch(options);
      await vi.advanceTimersByTimeAsync(80);
      await expect(client.fetch(options)).resolves.toBe('persisted');
      await vi.advanceTimersByTimeAsync(20);
      expect(client.getState('a')).toBeUndefined();
    });

    it('evicts restored entries that were only read when there are too many', async () => {
      client.destroy();
      ({ client } = createTestClient({ stores, maxEntries: 2 }));
      for (const name of ['a', 'b', 'c']) {
        local.entries.set(`["${name}"]`, saved(name));
        await client.fetch({ key: name, loader: () => 'loaded', storage: 'local' });
      }
      expect(client.snapshot().map((entry) => entry.state.data)).toEqual(['b', 'c']);
    });

    it('keeps no restored entry that was only read if nothing unused is kept', async () => {
      client.destroy();
      ({ client } = createTestClient({ stores, maxEntries: 0 }));
      local.entries.set('["a"]', saved('persisted'));
      const loader = vi.fn(() => 'loaded');
      await expect(client.fetch({ key: 'a', loader, storage: 'local' })).resolves.toBe('persisted');
      expect(client.snapshot()).toEqual([]);
      expect(loader).not.toHaveBeenCalled();
    });

    it('keeps a restored entry that is observed', async () => {
      local.entries.set('["a"]', saved('persisted'));
      const options = { key: 'a', loader: () => 'loaded', storage: 'local', gcTime: 10 } as const;
      const observer = observe(options);
      await client.fetch(options);
      await vi.advanceTimersByTimeAsync(1000);
      expect(observer.result().data).toBe('persisted');
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('invalidating', () => {
    beforeEach(() => {
      local.entries.set('["user",1]', saved('Ann', Date.now(), ['people']));
      local.entries.set('["user",2]', saved('Bob'));
      session.entries.set('["team",1]', saved('Core', Date.now(), ['people']));
    });

    it('deletes the saved copies, because a store cannot tell that they are stale', async () => {
      await client.invalidate();
      expect(local.entries.size + session.entries.size).toBe(0);
    });

    it('deletes only what matches, in both stores', async () => {
      await client.invalidate(['user', 1]);
      expect(local.hashes()).toEqual(['["user",2]']);
      expect(session.hashes()).toEqual(['["team",1]']);

      await client.invalidate({ tags: ['people'] });
      expect(session.hashes()).toEqual([]);
      expect(local.hashes()).toEqual(['["user",2]']);
    });

    it('deletes copies of entries that are not in memory', async () => {
      expect(client.snapshot()).toEqual([]);
      await client.invalidate(['user']);
      expect(local.hashes()).toEqual([]);
    });

    it('saves the entry again once it was refetched', async () => {
      const observer = observe({ key: ['user', 1], loader: () => 'Ann 2', storage: 'local' });
      expect(observer.result().data).toBe('Ann');
      await client.invalidate(['user', 1]);
      expect(local.entries.get('["user",1]')?.data).toBe('Ann 2');
    });

    it('loads an invalidated entry anew after a reload', async () => {
      await client.fetch({ key: ['user', 2], loader: () => 'unused', storage: 'local' });
      await client.invalidate(['user', 2]);
      const loader = vi.fn(() => 'Bob 2');
      await expect(
        createClient().fetch({ key: ['user', 2], loader, storage: 'local' }),
      ).resolves.toBe('Bob 2');
    });
  });

  describe('removing and clearing', () => {
    beforeEach(() => {
      local.entries.set('["user",1]', saved('Ann'));
      local.entries.set('["team",1]', saved('Core'));
      session.entries.set('["user",2]', saved('Bob'));
    });

    it('removes matching entries from memory and from the stores', async () => {
      await client.fetch({ key: ['user', 1], loader: () => 'unused', storage: 'local' });
      client.remove(['user']);
      expect(client.snapshot()).toEqual([]);
      expect(local.hashes()).toEqual(['["team",1]']);
      expect(session.hashes()).toEqual([]);
    });

    it('clears both stores', () => {
      client.clear();
      expect(local.calls).toEqual(['clear']);
      expect(session.calls).toEqual(['clear']);
      expect(local.entries.size + session.entries.size).toBe(0);
    });

    it('leaves nothing behind for the next visitor', async () => {
      const observer = observe({ key: ['user', 1], loader: () => 'Ann 2', storage: 'local' });
      client.clear();
      expect(observer.result().data).toBeUndefined();
      const loader = vi.fn(() => 'someone else');
      await expect(
        createClient().fetch({ key: ['user', 1], loader, storage: 'local' }),
      ).resolves.toBe('someone else');
    });

    it('keeps what was saved when the client is destroyed', () => {
      client.destroy();
      expect(local.hashes()).toEqual(['["user",1]', '["team",1]']);
      expect(session.hashes()).toEqual(['["user",2]']);
    });

    it('keeps the saved copy of an entry that left the memory', async () => {
      await client.fetch({ key: 'a', loader: () => 1, storage: 'local', gcTime: 10 });
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getState('a')).toBeUndefined();
      expect(local.entries.get('["a"]')?.data).toBe(1);
    });
  });

  describe('without a store', () => {
    beforeEach(() => {
      createClient(() => undefined);
    });

    it('keeps the data in memory', async () => {
      const loader = vi.fn(() => 1);
      const options = { key: 'a', loader, storage: 'local' } as const;
      await expect(client.fetch(options)).resolves.toBe(1);
      await expect(client.fetch(options)).resolves.toBe(1);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('can still write, invalidate, remove and clear', async () => {
      client.setData('a', 1, { storage: 'session' });
      await client.invalidate();
      expect(client.getState('a')?.isInvalidated).toBe(true);
      client.remove('a');
      client.clear();
      expect(client.snapshot()).toEqual([]);
    });

    it('is what a client has by default', async () => {
      client.destroy();
      ({ client } = createTestClient());
      await expect(client.fetch({ key: 'a', loader: () => 1, storage: 'local' })).resolves.toBe(1);
    });

    it('uses the one store that is available', async () => {
      createClient((kind) => (kind === 'local' ? local : undefined));
      await client.fetch({ key: 'a', loader: () => 1, storage: 'local' });
      await client.fetch({ key: 'b', loader: () => 2, storage: 'session' });
      client.clear();
      expect(local.calls).toEqual(['read ["a"]', 'write ["a"]', 'clear']);
    });
  });
});
