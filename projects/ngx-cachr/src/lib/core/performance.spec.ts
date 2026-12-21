import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import { InfiniteObserver } from './infinite';
import { hashKey } from './key';
import { Mutation } from './mutation';
import type { QueryClient, QueryClientConfig } from './query-client';
import { QueryObserver } from './query-observer';
import { shareStructure } from './structural-sharing';
import type { ObserverOptions } from './types';

/**
 * How the cache behaves with many entries, consumers and requests.
 *
 * Most of these tests count what happened, which is exact. The few that measure time have a budget
 * that is far above what the work takes: they are there to catch work that grows quadratically, not
 * to compare machines.
 */
/** For tests at scale, which take seconds instead of milliseconds on a shared CI runner. */
const SCALE_TIMEOUT = 30_000;

describe('performance', () => {
  describe('work and resources', () => {
    let client: QueryClient;
    let environment: TestEnvironment;

    const recreate = (config: Partial<QueryClientConfig>): void => {
      client.destroy();
      ({ client, environment } = createTestClient(config));
    };
    const mount = <T>(options: ObserverOptions<T>): QueryObserver<T> => {
      const observer = new QueryObserver<T>(client, () => options);
      observer.sync();
      return observer;
    };

    beforeEach(() => {
      vi.useFakeTimers();
      ({ client, environment } = createTestClient());
    });

    afterEach(() => {
      client.destroy();
      vi.useRealTimers();
    });

    describe('requests', () => {
      it('loads once for a thousand callers that ask at the same time', async () => {
        const loader = vi.fn(() => after(10, { id: 1 }));
        const results = Promise.all(
          Array.from({ length: 1000 }, () => client.fetch({ key: 'k', loader })),
        );
        await vi.advanceTimersByTimeAsync(10);
        expect(new Set(await results).size).toBe(1);
        expect(loader).toHaveBeenCalledTimes(1);
      });

      it('loads once for a thousand consumers of one key', async () => {
        const loader = vi.fn(() => 1);
        const observers = Array.from({ length: 1000 }, () => mount({ key: 'k', loader }));
        await flush();
        expect(loader).toHaveBeenCalledTimes(1);
        expect(client.snapshot()[0].observers).toBe(1000);
        expect(observers.every((observer) => observer.result().data === 1)).toBe(true);
      });

      it('refetches once for a thousand consumers when the key is invalidated', async () => {
        const loader = vi.fn(() => 1);
        for (let i = 0; i < 1000; i++) mount({ key: 'k', loader });
        await flush();
        await client.invalidate();
        environment.hide();
        environment.show();
        await flush();
        expect(loader).toHaveBeenCalledTimes(2);
      });

      it('refetches only what is in use when everything is invalidated', async () => {
        const loader = vi.fn(({ key }: { key: unknown }) => key);
        for (let i = 0; i < 800; i++) client.setData(['unused', i], i);
        for (let i = 0; i < 50; i++) mount({ key: ['used', i], loader });
        await flush();
        loader.mockClear();
        await client.invalidate();
        expect(loader).toHaveBeenCalledTimes(50);
        expect(client.snapshot().filter(({ state }) => state.isInvalidated)).toHaveLength(800);
      });

      it('makes exactly as many attempts as the retry policy allows', async () => {
        const loader = vi.fn(() => Promise.reject(new Error('x')));
        for (let i = 0; i < 100; i++) {
          client.fetch({ key: ['k', i], loader, retry: 3, retryDelay: 1 }).catch(() => {});
        }
        await vi.advanceTimersByTimeAsync(10);
        expect(loader).toHaveBeenCalledTimes(400);
        expect(environment.pending).toBe(0);
      });

      it('polls with one timer, however long it runs', async () => {
        const loader = vi.fn(() => 1);
        const observer = mount({ key: 'k', loader });
        await flush();
        const stop = observer.poll(10);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(loader).toHaveBeenCalledTimes(1001);
        expect(vi.getTimerCount()).toBe(1);
        stop();
        expect(vi.getTimerCount()).toBe(0);
      });

      it('refetches a long list one page at a time, and no page twice', async () => {
        const loader = vi.fn(({ pageParam }: { pageParam: number }) => pageParam);
        const observer = new InfiniteObserver<number, number>(client, () => ({
          key: 'list',
          loader,
          initialPageParam: 0,
          getNextPageParam: (page) => page + 1,
        }));
        observer.sync();
        await flush();
        for (let i = 0; i < 100; i++) await observer.fetchNextPage();
        expect(loader).toHaveBeenCalledTimes(101);

        loader.mockClear();
        await observer.refetch();
        expect(loader.mock.calls.map(([{ pageParam }]) => pageParam)).toEqual(
          Array.from({ length: 101 }, (_, page) => page),
        );
      });
    });

    describe('events', () => {
      it('publishes one event per change, in order', () => {
        const events: string[] = [];
        client.subscribe(({ type, hash }) => events.push(`${type} ${hash}`));
        for (let i = 0; i < 500; i++) client.setData(i, i);
        expect(events).toHaveLength(1000);
        expect(events.slice(0, 4)).toEqual(['added [0]', 'set [0]', 'added [1]', 'set [1]']);
      });

      it('announces a change once, however many consumers there are', async () => {
        const observers = Array.from({ length: 500 }, () => mount({ key: 'k', loader: () => 1 }));
        await flush();
        const events: string[] = [];
        client.subscribe(({ type }) => events.push(type));
        client.setData('k', 2);
        expect(events).toEqual(['set']);
        expect(observers.every((observer) => observer.result().data === 2)).toBe(true);
      });
    });

    describe('memory', () => {
      it('never keeps more unused entries than allowed', () => {
        recreate({ maxEntries: 100 });
        for (let i = 0; i < 5000; i++) {
          client.setData(['k', i], i);
          if (i % 500 === 0) expect(client.snapshot().length).toBeLessThanOrEqual(100);
        }
        expect(client.snapshot().map(({ state }) => state.data)).toEqual(
          Array.from({ length: 100 }, (_, i) => 4900 + i),
        );
        expect(vi.getTimerCount()).toBe(100);
      });

      it('keeps a thousand unused entries by default', () => {
        for (let i = 0; i < 1200; i++) client.setData(['k', i], i);
        expect(client.snapshot()).toHaveLength(1000);
      });

      it('keeps entries in use beyond the limit, and drops them once they are not', async () => {
        recreate({ maxEntries: 10 });
        const observers = Array.from({ length: 100 }, (_, i) =>
          mount({ key: ['k', i], loader: () => i }),
        );
        await flush();
        expect(client.snapshot()).toHaveLength(100);
        for (const observer of observers) observer.destroy();
        expect(client.snapshot()).toHaveLength(10);
      });

      it(
        'keeps one timer per unused entry, and none once they are collected',
        async () => {
          for (let i = 0; i < 1000; i++) client.setData(['k', i], i, { gcTime: 100 });
          expect(vi.getTimerCount()).toBe(1000);
          await vi.advanceTimersByTimeAsync(100);
          expect(client.snapshot()).toEqual([]);
          expect(vi.getTimerCount()).toBe(0);
        },
        SCALE_TIMEOUT,
      );

      it('does not pile up timers when one entry is written again and again', () => {
        for (let i = 0; i < 10_000; i++) client.setData('k', i);
        expect(vi.getTimerCount()).toBe(1);
        expect(client.getState('k')?.dataUpdateCount).toBe(10_000);
      });

      it('releases every timer when it is destroyed', () => {
        for (let i = 0; i < 1000; i++) client.setData(['k', i], i);
        client.destroy();
        expect(vi.getTimerCount()).toBe(0);
        expect(client.snapshot()).toEqual([]);
      });

      it('forgets a thousand consumers when they leave', async () => {
        const observers = Array.from({ length: 1000 }, () => mount({ key: 'k', loader: () => 1 }));
        await flush();
        expect(vi.getTimerCount()).toBe(0);
        for (const observer of observers) observer.destroy();
        expect(client.snapshot()[0].observers).toBe(0);
        expect(vi.getTimerCount()).toBe(1);
      });

      it('leaves nothing behind after thousands of mounts and unmounts', async () => {
        const listeners = environment.listenerCount;
        const loader = vi.fn(() => after(1, 1));
        for (let i = 0; i < 2000; i++) {
          const observer = mount({ key: ['k', i % 10], loader });
          if (i % 3 === 0) await vi.advanceTimersByTimeAsync(1);
          observer.destroy();
        }
        await vi.advanceTimersByTimeAsync(1);
        expect(environment.pending).toBe(0);
        expect(environment.listenerCount).toBe(listeners);
        expect(client.snapshot()).toHaveLength(10);
        expect(client.snapshot().every(({ observers }) => observers === 0)).toBe(true);
        expect(vi.getTimerCount()).toBe(10);
      });

      it('follows a consumer through hundreds of keys, and stays attached to the last only', async () => {
        let id = 0;
        const loader = vi.fn(({ key }: { key: unknown }) => key);
        const observer = new QueryObserver(client, () => ({ key: ['k', id], loader, gcTime: 100 }));
        for (let next = 0; next < 500; next++) {
          id = next;
          observer.sync();
        }
        await flush();
        expect(loader).toHaveBeenCalledTimes(500);
        expect(environment.pending).toBe(0);
        expect(
          client
            .snapshot()
            .filter(({ observers }) => observers > 0)
            .map(({ key }) => key),
        ).toEqual([['k', 499]]);

        await vi.advanceTimersByTimeAsync(100);
        expect(client.snapshot()).toHaveLength(1);
      });

      it('keeps a long list bounded with maxPages', async () => {
        const observer = new InfiniteObserver<number, number>(client, () => ({
          key: 'list',
          loader: ({ pageParam }) => pageParam,
          initialPageParam: 0,
          getNextPageParam: (page) => page + 1,
          maxPages: 5,
        }));
        observer.sync();
        await flush();
        for (let i = 0; i < 300; i++) await observer.fetchNextPage();
        expect(observer.result().data).toEqual({
          pages: [296, 297, 298, 299, 300],
          pageParams: [296, 297, 298, 299, 300],
        });
      });
    });

    describe('network', () => {
      it('waits for the connection with one listener per fetch, and releases them all', async () => {
        const listeners = environment.listenerCount;
        environment.goOffline();
        const results = Array.from({ length: 500 }, (_, i) =>
          client.fetch({ key: ['k', i], loader: () => i }),
        );
        expect(environment.listenerCount).toBe(listeners + 500);
        expect(environment.pending).toBe(0);
        environment.goOnline();
        await expect(Promise.all(results)).resolves.toHaveLength(500);
        expect(environment.listenerCount).toBe(listeners);
      });

      it('releases the listeners of fetches that are cancelled while they wait', async () => {
        const listeners = environment.listenerCount;
        environment.goOffline();
        const results = Array.from({ length: 500 }, (_, i) =>
          client.fetch({ key: ['k', i], loader: () => i }),
        );
        client.cancel();
        const outcomes = await Promise.allSettled(results);
        expect(outcomes.every(({ status }) => status === 'rejected')).toBe(true);
        expect(environment.listenerCount).toBe(listeners);
      });

      it('survives a connection that drops and returns a hundred times', async () => {
        const listeners = environment.listenerCount;
        const loader = vi.fn(() => 1);
        mount({ key: 'k', loader, staleTime: Infinity, refetchOnReconnect: 'always' });
        await flush();
        for (let i = 0; i < 100; i++) {
          environment.goOffline();
          environment.goOnline();
          await flush();
        }
        expect(loader).toHaveBeenCalledTimes(101);
        expect(environment.listenerCount).toBe(listeners);
        expect(environment.pending).toBe(0);
      });
    });

    describe('mutations', () => {
      it('runs a long queue of scoped mutations in order, and forgets them', async () => {
        const order: number[] = [];
        const mutation = new Mutation(client, {
          scope: 's',
          mutator: (n: number) => order.push(n),
        });
        await Promise.all(Array.from({ length: 2000 }, (_, n) => mutation.mutate(n)));
        expect(order).toEqual(Array.from({ length: 2000 }, (_, n) => n));
        expect(client.mutations.snapshot()).toEqual([]);
        expect(environment.pending).toBe(0);
        expect(mutation.state().variables).toBe(1999);
      });

      it(
        'gives every one of many parallel calls its own id',
        async () => {
          const ids = new Set<number>();
          client.mutations.subscribe(({ id }) => ids.add(id));
          const mutation = new Mutation(client, { mutator: (n: number) => after(n % 7, n) });
          const results = Array.from({ length: 1000 }, (_, n) => mutation.mutate(n));
          expect(client.mutations.snapshot()).toHaveLength(1000);
          await vi.advanceTimersByTimeAsync(7);
          await Promise.all(results);
          expect(ids.size).toBe(1000);
          expect(client.mutations.snapshot()).toEqual([]);
          expect(environment.pending).toBe(0);
        },
        SCALE_TIMEOUT,
      );
    });
  });

  describe('time', () => {
    /** Milliseconds. Each of these takes a few dozen at most. */
    const BUDGET = 3000;

    const time = (work: () => void): number => {
      const start = performance.now();
      work();
      return performance.now() - start;
    };
    const createItems = (changed?: number): { id: number; name: string; done: boolean }[] =>
      Array.from({ length: 50_000 }, (_, id) => ({
        id,
        name: `item ${id}`,
        done: id === changed,
      }));

    it('hashes ten thousand keys', () => {
      const keys = Array.from({ length: 10_000 }, (_, page) => [
        'list',
        { page, filter: { tags: ['a', 'b'], sort: 'asc' } },
      ]);
      let hashes: string[] = [];
      const duration = time(() => {
        hashes = keys.map((key) => hashKey(key));
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(new Set(hashes).size).toBe(10_000);
    });

    it('hashes a key with a thousand properties', () => {
      const wide = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`p${999 - i}`, i]));
      let hash = '';
      const duration = time(() => {
        for (let i = 0; i < 100; i++) hash = hashKey(['k', wide]);
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(hash.startsWith('["k",{"p0":999,"p1":998,"p10":989,')).toBe(true);
    });

    it('writes twenty thousand entries while evicting the oldest', () => {
      const { client } = createTestClient({ maxEntries: 1000, defaults: { gcTime: Infinity } });
      const duration = time(() => {
        for (let i = 0; i < 20_000; i++) client.setData(['k', i], i);
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(client.snapshot()).toHaveLength(1000);
      client.destroy();
    });

    it('reads ten thousand entries, each of which counts as used', () => {
      const { client } = createTestClient({ maxEntries: 10_000, defaults: { gcTime: Infinity } });
      for (let i = 0; i < 10_000; i++) client.setData(['k', i], i);
      let sum = 0;
      const duration = time(() => {
        for (let round = 0; round < 5; round++) {
          for (let i = 0; i < 10_000; i++) sum += client.getData<number>(['k', i]) ?? 0;
        }
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(sum).toBe(5 * ((9999 * 10_000) / 2));
      client.destroy();
    });

    it('invalidates, describes and removes among ten thousand entries', async () => {
      const { client } = createTestClient({ maxEntries: 10_000, defaults: { gcTime: Infinity } });
      for (let i = 0; i < 10_000; i++) {
        client.setData(['list', i % 10, { id: i }], i, { tags: [`t${i % 5}`] });
      }
      const start = performance.now();
      await client.invalidate(['list', 3]);
      await client.invalidate({ tags: ['t1'] });
      const snapshot = client.snapshot();
      client.remove(['list', 4]);
      expect(performance.now() - start).toBeLessThan(BUDGET);
      expect(snapshot.filter(({ state }) => state.isInvalidated)).toHaveLength(3000);
      expect(client.snapshot()).toHaveLength(9000);
      client.destroy();
    });

    it('shares the structure of a large list of which one item changed', () => {
      const previous = createItems();
      const next = createItems(25_000);
      let result = next;
      const duration = time(() => {
        result = shareStructure(previous, next);
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(result).not.toBe(previous);
      expect(result.filter((item, index) => item !== previous[index])).toEqual([next[25_000]]);
    });

    it('returns the old list itself when a large refetch changed nothing', () => {
      const previous = createItems();
      const next = createItems();
      let result = next;
      const duration = time(() => {
        result = shareStructure(previous, next);
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(result).toBe(previous);
    });

    it('mounts and unmounts ten thousand consumers', () => {
      const { client } = createTestClient({ defaults: { gcTime: Infinity } });
      client.setData('k', 1);
      let seen = 0;
      const duration = time(() => {
        for (let i = 0; i < 10_000; i++) {
          const observer = new QueryObserver(client, () => ({ key: 'k', loader: () => 2 }));
          observer.sync();
          seen += observer.result().data ?? 0;
          observer.destroy();
        }
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(seen).toBe(10_000);
      expect(client.snapshot()[0].observers).toBe(0);
      client.destroy();
    });

    it('tells a thousand listeners about a thousand changes', () => {
      const { client } = createTestClient({ defaults: { gcTime: Infinity } });
      let calls = 0;
      for (let i = 0; i < 1000; i++) client.subscribe(() => calls++);
      const duration = time(() => {
        for (let i = 0; i < 1000; i++) client.setData('k', i);
      });
      expect(duration).toBeLessThan(BUDGET);
      expect(calls).toBe(1000 * 1001);
      client.destroy();
    });
  });
});
