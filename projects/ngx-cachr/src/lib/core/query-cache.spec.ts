import { after, TestEnvironment } from '../../testing/test-environment';
import { CancelledError } from './errors';
import { createMatcher } from './filter';
import { DEFAULT_POLICY, resolveOptions, type ResolvedOptions } from './options';
import type { Query, QuerySubscriber } from './query';
import { QueryCache } from './query-cache';
import { QueryPersistence } from './query-persistence';
import type { CacheEvent, CacheKey, QueryOptions } from './types';

describe('QueryCache', () => {
  let environment: TestEnvironment;
  let cache: QueryCache;

  const options = (key: CacheKey, extra: Partial<QueryOptions<unknown>> = {}): ResolvedOptions =>
    resolveOptions<unknown>({ key, ...extra }, { ...DEFAULT_POLICY, retry: false });
  const createCache = (maxEntries = 1000): QueryCache =>
    new QueryCache({ environment, persistence: new QueryPersistence(() => undefined), maxEntries });
  /** Creates a query that nothing uses, so that it may be evicted. */
  const idle = (key: CacheKey): Query => {
    const query = cache.ensure(options(key));
    query.setData(0);
    return query;
  };
  /** Subscribes to a query, like an observer does. */
  const use = (query: Query): QuerySubscriber => {
    const subscriber = { options: query.options, canFetch: () => true };
    query.subscribe(subscriber);
    return subscriber;
  };
  const keys = (): CacheKey[] => cache.all().map(({ key }) => key);
  const record = (): CacheEvent[] => {
    const events: CacheEvent[] = [];
    cache.listen((event) => events.push(event));
    return events;
  };
  const types = (events: CacheEvent[]): string[] => events.map(({ type }) => type);

  beforeEach(() => {
    vi.useFakeTimers();
    environment = new TestEnvironment();
    cache = createCache();
  });

  afterEach(() => {
    cache.destroy();
    vi.useRealTimers();
  });

  describe('ensure', () => {
    it('creates a query for a new key, and finds it from then on', () => {
      const query = cache.ensure(options('a'));
      expect(cache.ensure(options('a'))).toBe(query);
      expect(cache.ensure(options(['a']))).toBe(query);
      expect(cache.all()).toEqual([query]);
    });

    it('creates one query per key', () => {
      const first = cache.ensure(options(['a', 1]));
      const second = cache.ensure(options(['a', 2]));
      const third = cache.ensure(options(['a', { id: 1 }]));
      expect(new Set([first, second, third]).size).toBe(3);
      expect(cache.ensure(options(['a', { id: 1 }]))).toBe(third);
    });

    it('starts a query empty', () => {
      expect(cache.ensure(options('a')).peek()).toMatchObject({
        status: 'pending',
        fetchStatus: 'idle',
        data: undefined,
      });
    });

    it('leaves the options of a query that exists alone', () => {
      cache.ensure(options('a', { staleTime: 1, tags: ['first'] }));
      const found = cache.ensure(options('a', { staleTime: 2, tags: ['second'] }));
      expect(found.options.staleTime).toBe(1);
      expect(found.tags).toEqual(['first']);
    });

    it('announces a new query once', () => {
      const events = record();
      const query = cache.ensure(options(['a', 1], { tags: ['t'] }));
      cache.ensure(options(['a', 1]));
      expect(events).toEqual([
        { type: 'added', key: ['a', 1], hash: '["a",1]', tags: ['t'], state: query.peek() },
      ]);
    });
  });

  describe('get', () => {
    it('finds a query by its hash', () => {
      const query = cache.ensure(options(['a', 1]));
      expect(cache.get('["a",1]')).toBe(query);
    });

    it('finds nothing for a hash it does not know', () => {
      cache.ensure(options('a'));
      expect(cache.get('["b"]')).toBeUndefined();
      expect(cache.get('a')).toBeUndefined();
      expect(cache.get('')).toBeUndefined();
    });

    it('creates nothing', () => {
      const events = record();
      cache.get('["a"]');
      expect(cache.all()).toEqual([]);
      expect(events).toEqual([]);
    });
  });

  describe('all and find', () => {
    it('lists the queries in the order they were created', () => {
      for (const key of ['c', 'a', 'b']) cache.ensure(options(key));
      expect(keys()).toEqual(['c', 'a', 'b']);
    });

    it('lists nothing when empty', () => {
      expect(cache.all()).toEqual([]);
      expect(cache.find(() => true)).toEqual([]);
    });

    it('returns a copy, which callers may change', () => {
      cache.ensure(options('a'));
      cache.all().pop();
      cache.find(() => true).pop();
      expect(cache.all()).toHaveLength(1);
    });

    it('finds the queries that match', () => {
      cache.ensure(options(['user', 1], { tags: ['people'] }));
      cache.ensure(options(['user', 2]));
      cache.ensure(options(['team', 1], { tags: ['people'] }));
      const found = (target: Parameters<typeof createMatcher>[0]): CacheKey[] =>
        cache.find(createMatcher(target)).map(({ key }) => key);

      expect(found(['user'])).toEqual([
        ['user', 1],
        ['user', 2],
      ]);
      expect(found({ tags: ['people'] })).toEqual([
        ['user', 1],
        ['team', 1],
      ]);
      expect(found({ key: ['user', 2], exact: true })).toEqual([['user', 2]]);
      expect(found(['nobody'])).toEqual([]);
    });

    it('can be emptied while iterating over what it found', () => {
      for (let i = 0; i < 10; i++) cache.ensure(options(['a', i]));
      for (const query of cache.find(() => true)) cache.remove(query);
      expect(cache.all()).toEqual([]);
    });
  });

  describe('remove', () => {
    it('forgets the query, and says so', () => {
      const query = idle('a');
      const events = record();
      cache.remove(query);
      expect(cache.get('["a"]')).toBeUndefined();
      expect(cache.all()).toEqual([]);
      expect(events).toMatchObject([{ type: 'removed', key: 'a', hash: '["a"]' }]);
    });

    it('stops what the query was doing', async () => {
      const query = cache.ensure(options('a', { loader: () => after(10, 1) }));
      const result = query.fetch({ options: query.options });
      cache.remove(query);
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(environment.pending).toBe(0);
      expect(vi.getTimerCount()).toBe(1); // the loader's own
    });

    it('cancels the expiry of the query', () => {
      const query = idle('a');
      expect(vi.getTimerCount()).toBe(1);
      cache.remove(query);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores a query that it removed before', () => {
      const query = idle('a');
      const events = record();
      cache.remove(query);
      cache.remove(query);
      expect(types(events)).toEqual(['removed']);
    });

    it('does not remove the successor of a query that it removed before', () => {
      const old = idle('a');
      cache.remove(old);
      const current = idle('a');
      const events = record();
      cache.remove(old);
      expect(cache.get('["a"]')).toBe(current);
      expect(events).toEqual([]);
    });

    it('ignores the query of another cache', () => {
      const other = createCache();
      const foreign = other.ensure(options('a'));
      const own = cache.ensure(options('a'));
      cache.remove(foreign);
      expect(cache.all()).toEqual([own]);
      other.destroy();
    });

    it('lets a new query take the place of the removed one', () => {
      const old = idle('a');
      cache.remove(old);
      const current = cache.ensure(options('a'));
      expect(current).not.toBe(old);
      expect(current.hasData).toBe(false);
    });
  });

  describe('events', () => {
    it('announces every step of a query', async () => {
      const error = new Error('x');
      let attempt = 0;
      const events = record();
      const query = cache.ensure(
        options('a', { loader: () => (++attempt === 1 ? 1 : Promise.reject(error)) }),
      );
      await query.fetch({ options: query.options });
      query.invalidate();
      await query.fetch({ options: query.options }).catch(() => undefined);
      query.setData(2);
      query.reset();
      expect(types(events)).toEqual([
        'added',
        'fetch',
        'success',
        'invalidate',
        'fetch',
        'error',
        'set',
        'reset',
      ]);
    });

    it('announces retries, pauses and cancellations', async () => {
      const events = record();
      const query = cache.ensure(
        options('a', { loader: () => Promise.reject(new Error('x')), retry: 1, retryDelay: 10 }),
      );
      query.fetch({ options: query.options }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      environment.goOffline();
      await vi.advanceTimersByTimeAsync(10);
      environment.goOnline();
      await vi.advanceTimersByTimeAsync(0);

      environment.goOffline();
      query.fetch({ options: query.options }).catch(() => undefined);
      query.cancel();
      expect(types(events)).toEqual([
        'added',
        'fetch',
        'failure',
        'pause',
        'resume',
        'error',
        'fetch',
        'pause',
        'cancel',
      ]);
    });

    it('announces when subscribers come and go', () => {
      const query = cache.ensure(options('a'));
      const events = record();
      const subscriber = use(query);
      query.unsubscribe(subscriber);
      expect(types(events)).toEqual(['observers', 'observers']);
    });

    it('describes the query as it is after the step', async () => {
      const events = record();
      const query = cache.ensure(options(['a', 1], { loader: () => 1, tags: ['t'] }));
      await query.fetch({ options: query.options });
      expect(events.map(({ state }) => [state.status, state.fetchStatus, state.data])).toEqual([
        ['pending', 'idle', undefined],
        ['pending', 'fetching', undefined],
        ['success', 'idle', 1],
      ]);
      for (const event of events) {
        expect(event).toMatchObject({ key: ['a', 1], hash: '["a",1]', tags: ['t'] });
      }
    });

    it('stops telling a listener that left', () => {
      const listener = vi.fn();
      const stop = cache.listen(listener);
      cache.ensure(options('a'));
      stop();
      cache.ensure(options('b'));
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('tells every listener', () => {
      const listeners = [vi.fn(), vi.fn(), vi.fn()];
      for (const listener of listeners) cache.listen(listener);
      cache.ensure(options('a'));
      for (const listener of listeners) expect(listener).toHaveBeenCalledTimes(1);
    });

    it('reports a listener that throws, and carries on', () => {
      const error = new Error('broken');
      const listener = vi.fn();
      cache.listen(() => {
        throw error;
      });
      cache.listen(listener);
      const query = cache.ensure(options('a'));
      query.setData(1);
      expect(environment.errors).toEqual([error, error]);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(query.peek().data).toBe(1);
    });
  });

  describe('destroy', () => {
    it('removes every query, and everything they started', async () => {
      idle('a');
      const fetching = cache.ensure(options('b', { loader: () => new Promise(() => {}) }));
      const result = fetching.fetch({ options: fetching.options });
      use(cache.ensure(options('c')));
      cache.destroy();
      expect(cache.all()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      expect(environment.pending).toBe(0);
      await expect(result).rejects.toBeInstanceOf(CancelledError);
    });

    it('is silent', () => {
      idle('a');
      const events = record();
      cache.destroy();
      cache.ensure(options('b'));
      expect(events).toEqual([]);
    });

    it('can be done twice', () => {
      idle('a');
      cache.destroy();
      expect(() => {
        cache.destroy();
      }).not.toThrow();
    });
  });

  describe('expiry', () => {
    it('removes a query that was not used for its gcTime', () => {
      cache.ensure(options('a', { gcTime: 100 })).setData(1);
      const events = record();
      vi.advanceTimersByTime(99);
      expect(keys()).toEqual(['a']);
      vi.advanceTimersByTime(1);
      expect(keys()).toEqual([]);
      expect(types(events)).toEqual(['removed']);
    });

    it('keeps a query that is in use', () => {
      const query = cache.ensure(options('a', { gcTime: 100 }));
      query.setData(1);
      use(query);
      vi.advanceTimersByTime(1000);
      expect(keys()).toEqual(['a']);
    });

    it('removes each query at its own time', () => {
      cache.ensure(options('short', { gcTime: 10 })).setData(1);
      cache.ensure(options('long', { gcTime: 20 })).setData(1);
      vi.advanceTimersByTime(10);
      expect(keys()).toEqual(['long']);
      vi.advanceTimersByTime(10);
      expect(keys()).toEqual([]);
    });
  });

  describe('eviction', () => {
    it('keeps no more unused queries than allowed, and drops the oldest first', () => {
      cache = createCache(2);
      for (const key of ['a', 'b', 'c', 'd']) idle(key);
      expect(keys()).toEqual(['c', 'd']);
    });

    it('keeps everything up to the limit', () => {
      cache = createCache(3);
      for (const key of ['a', 'b', 'c']) idle(key);
      expect(keys()).toEqual(['a', 'b', 'c']);
    });

    it('counts a query as used when it is looked up', () => {
      cache = createCache(2);
      idle('a');
      idle('b');
      cache.get('["a"]');
      idle('c');
      expect(keys()).toEqual(['a', 'c']);
    });

    it('counts a query as used when it is asked for', () => {
      cache = createCache(2);
      idle('a');
      idle('b');
      cache.ensure(options('a'));
      idle('c');
      expect(keys()).toEqual(['a', 'c']);
    });

    it('counts a query as used when it is written to', () => {
      cache = createCache(2);
      const first = idle('a');
      idle('b');
      first.setData(1);
      idle('c');
      expect(keys()).toEqual(['a', 'c']);
    });

    it('does not count a failed lookup', () => {
      cache = createCache(2);
      idle('a');
      idle('b');
      cache.get('["missing"]');
      idle('c');
      expect(keys()).toEqual(['b', 'c']);
    });

    it('never evicts a query that has subscribers, and does not count it', () => {
      cache = createCache(1);
      const used = idle('used');
      use(used);
      idle('a');
      idle('b');
      expect(keys()).toEqual(['used', 'b']);
    });

    it('does not make a query evictable by looking it up', () => {
      cache = createCache(0);
      use(cache.ensure(options('used')));
      cache.get('["used"]');
      cache.ensure(options('used'));
      idle('a');
      expect(keys()).toEqual(['used']);
    });

    it('never evicts a query that is fetching', async () => {
      cache = createCache(1);
      const fetching = cache.ensure(options('fetching', { loader: () => after(10, 1) }));
      void fetching.fetch({ options: fetching.options });
      idle('a');
      idle('b');
      expect(keys()).toEqual(['fetching', 'b']);

      await vi.advanceTimersByTimeAsync(10);
      expect(keys()).toEqual(['fetching']);
    });

    it('treats a query whose last subscriber left as the most recently used', () => {
      cache = createCache(2);
      const used = cache.ensure(options('used'));
      const subscriber = use(used);
      idle('a');
      idle('b');
      used.unsubscribe(subscriber);
      expect(keys()).toEqual(['used', 'b']);
    });

    it('drops a query as soon as it is unused if nothing may be kept', () => {
      cache = createCache(0);
      const events = record();
      idle('a');
      expect(keys()).toEqual([]);
      expect(types(events)).toEqual(['added', 'set', 'removed']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('cancels the expiry of what it evicts', () => {
      cache = createCache(1);
      for (const key of ['a', 'b', 'c']) idle(key);
      expect(vi.getTimerCount()).toBe(1);
    });

    it('announces what it evicts', () => {
      cache = createCache(1);
      idle('a');
      const events = record();
      idle('b');
      expect(events.map(({ type, key }) => [type, key])).toEqual([
        ['added', 'b'],
        ['set', 'b'],
        ['removed', 'a'],
      ]);
    });

    it('still resolves a fetch whose query it evicts right away', async () => {
      cache = createCache(0);
      const query = cache.ensure(options('a', { loader: () => 1 }));
      await expect(query.fetch({ options: query.options })).resolves.toBe(1);
      expect(keys()).toEqual([]);
    });
  });
});
