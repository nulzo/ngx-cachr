import { after, flush, TestEnvironment } from '../../testing/test-environment';
import { CancelledError } from './errors';
import { DEFAULT_POLICY, resolveOptions, type ResolvedOptions } from './options';
import { Query, type FetchOptions, type QueryHost, type QuerySubscriber } from './query';
import type { QueryOptions, QueryTransition } from './types';

/** Writes down what a query tells its host. */
class RecordingHost implements QueryHost {
  readonly environment = new TestEnvironment();
  readonly log: string[] = [];

  transitioned(_query: Query, transition: QueryTransition): void {
    this.log.push(transition);
  }

  observersChanged(): void {
    this.log.push('observers');
  }

  becameIdle(): void {
    this.log.push('idle');
  }

  becameBusy(): void {
    this.log.push('busy');
  }

  expired(): void {
    this.log.push('expired');
  }

  /** What happened since the last call. */
  take(): string[] {
    return this.log.splice(0);
  }
}

interface TestSubscriber<T> extends QuerySubscriber<T> {
  enabled: boolean;
}

describe('Query', () => {
  let host: RecordingHost;

  const resolve = <T>(options: Partial<QueryOptions<T>> = {}): ResolvedOptions<T> =>
    resolveOptions<T>({ key: 'k', ...options }, { ...DEFAULT_POLICY, retry: false });
  const create = <T>(
    options?: Partial<QueryOptions<T>>,
    restored?: { data: T; updatedAt: number },
  ): Query<T> => new Query<T>(host, resolve(options), restored);
  const subscriber = <T>(options: Partial<QueryOptions<T>> = {}): TestSubscriber<T> => {
    const self: TestSubscriber<T> = {
      options: resolve(options),
      enabled: true,
      canFetch: () => self.enabled,
    };
    return self;
  };
  /** Fetches like `client.fetch` does: with options, on behalf of a caller who waits for the result. */
  const load = <T>(query: Query<T>, request: FetchOptions<T> = {}): Promise<T> =>
    query.fetch({ options: query.options, ...request });
  const failing = (message = 'x'): (() => Promise<never>) => {
    return () => Promise.reject(new Error(message));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    host = new RecordingHost();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('state', () => {
    it('starts pending and idle, without data', () => {
      const query = create();
      expect(query.peek()).toEqual({
        status: 'pending',
        fetchStatus: 'idle',
        data: undefined,
        dataUpdatedAt: undefined,
        dataUpdateCount: 0,
        error: null,
        failureCount: 0,
        failureReason: null,
        isInvalidated: false,
      });
      expect(query).toMatchObject({
        hasData: false,
        isFetching: false,
        isActive: false,
        subscriberCount: 0,
      });
      expect(host.log).toEqual([]);
    });

    it('starts with the data it was restored with', () => {
      const query = create({}, { data: 'saved', updatedAt: 123 });
      expect(query.peek()).toMatchObject({
        status: 'success',
        fetchStatus: 'idle',
        data: 'saved',
        dataUpdatedAt: 123,
        dataUpdateCount: 1,
      });
      expect(query.hasData).toBe(true);
    });

    it('counts a restored undefined as data', () => {
      const query = create<undefined>({}, { data: undefined, updatedAt: 1 });
      expect(query.hasData).toBe(true);
      expect(query.peek().status).toBe('success');
    });

    it('knows its key, its hash and its tags', () => {
      const key = ['user', { id: 1 }];
      const query = create({ key, tags: ['people'] });
      expect(query.key).toBe(key);
      expect(query.hash).toBe('["user",{"id":1}]');
      expect(query.tags).toEqual(['people']);
    });

    it('shows the same state through its signal and through peek', async () => {
      const query = create({ loader: () => 1 });
      expect(query.state()).toBe(query.peek());
      await load(query);
      expect(query.state()).toBe(query.peek());
      expect(query.state().data).toBe(1);
    });

    it('does not let consumers write to its signal', () => {
      expect('set' in create().state).toBe(false);
    });

    it('replaces the state instead of changing it, so that earlier snapshots stay true', async () => {
      const query = create({ loader: () => 1 });
      const before = query.peek();
      await load(query);
      expect(before).toMatchObject({ status: 'pending', data: undefined });
      expect(query.peek()).not.toBe(before);
    });
  });

  describe('options', () => {
    it('uses the options it was last given while nobody subscribes', () => {
      const query = create({ staleTime: 1 });
      expect(query.options.staleTime).toBe(1);
      query.setOptions(resolve({ staleTime: 2, tags: ['later'] }));
      expect(query.options.staleTime).toBe(2);
      expect(query.tags).toEqual(['later']);
    });

    it('takes the options of an imperative fetch', async () => {
      const query = create({ staleTime: 1 });
      await query.fetch({ options: resolve({ staleTime: 3, loader: () => 1 }) });
      expect(query.options.staleTime).toBe(3);
    });

    it('prefers the options of its first subscriber', () => {
      const query = create({ staleTime: 1 });
      const first = subscriber({ staleTime: 10, tags: ['first'] });
      const second = subscriber({ staleTime: 20, tags: ['second'] });
      query.subscribe(first);
      query.subscribe(second);
      query.setOptions(resolve({ staleTime: 99 }));
      expect(query.options).toBe(first.options);
      expect(query.tags).toEqual(['first']);

      query.unsubscribe(first);
      expect(query.options).toBe(second.options);
      query.unsubscribe(second);
      expect(query.options.staleTime).toBe(99);
    });
  });

  describe('staleness', () => {
    it('is stale without data, whatever the stale time', () => {
      expect(create().isStale(Infinity)).toBe(true);
    });

    it('is fresh until the stale time has passed', () => {
      const query = create({}, { data: 1, updatedAt: Date.now() });
      expect(query.isStale(100)).toBe(false);
      vi.advanceTimersByTime(99);
      expect(query.isStale(100)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(query.isStale(100)).toBe(true);
    });

    it('is always stale with a stale time of 0, and never with Infinity', () => {
      const query = create({}, { data: 1, updatedAt: Date.now() });
      expect(query.isStale(0)).toBe(true);
      vi.advanceTimersByTime(10 * 365 * 24 * 60 * 60 * 1000);
      expect(query.isStale(Infinity)).toBe(false);
    });

    it('is stale once invalidated, whatever the stale time', () => {
      const query = create({}, { data: 1, updatedAt: Date.now() });
      query.invalidate();
      expect(query.isStale(Infinity)).toBe(true);
    });

    it('counts from when the data was current, not from when it was written', () => {
      const query = create<number>();
      vi.advanceTimersByTime(1000);
      query.setData(1, Date.now() - 900);
      expect(query.isStale(1000)).toBe(false);
      vi.advanceTimersByTime(100);
      expect(query.isStale(1000)).toBe(true);
    });

    it('is fresh for data from the future', () => {
      const query = create<number>();
      query.setData(1, Date.now() + 500);
      expect(query.isStale(0)).toBe(false);
    });
  });

  describe('subscribers', () => {
    it('tells the host when the first one comes and the last one leaves', () => {
      const query = create();
      const first = subscriber();
      const second = subscriber();

      query.subscribe(first);
      expect(host.take()).toEqual(['busy', 'observers']);
      query.subscribe(second);
      expect(query.subscriberCount).toBe(2);
      host.take();

      query.unsubscribe(first);
      expect(host.take()).toEqual(['observers']);
      query.unsubscribe(second);
      expect(host.take()).toEqual(['observers', 'idle']);
      expect(query.subscriberCount).toBe(0);
    });

    it('counts a subscriber once, however often it subscribes', () => {
      const query = create();
      const only = subscriber();
      query.subscribe(only);
      query.subscribe(only);
      expect(query.subscriberCount).toBe(1);
      query.unsubscribe(only);
      expect(query.subscriberCount).toBe(0);
    });

    it('ignores a subscriber that leaves without having come', () => {
      const query = create();
      query.unsubscribe(subscriber());
      expect(host.log).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('is active as long as one subscriber may fetch', () => {
      const query = create();
      const disabled = subscriber();
      const enabled = subscriber();
      disabled.enabled = false;
      query.subscribe(disabled);
      expect(query.isActive).toBe(false);
      query.subscribe(enabled);
      expect(query.isActive).toBe(true);
      enabled.enabled = false;
      expect(query.isActive).toBe(false);
    });
  });

  describe('expiry', () => {
    it('expires gcTime after its last subscriber left', () => {
      const query = create({ gcTime: 100 });
      const only = subscriber({ gcTime: 100 });
      query.subscribe(only);
      vi.advanceTimersByTime(1000);
      query.unsubscribe(only);
      host.take();
      vi.advanceTimersByTime(99);
      expect(host.log).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(host.log).toEqual(['expired']);
    });

    it('expires gcTime after a fetch that nobody subscribed to', async () => {
      const query = create({ gcTime: 100, loader: () => 1 });
      await load(query);
      vi.advanceTimersByTime(100);
      expect(host.take()).toEqual(['busy', 'fetch', 'success', 'idle', 'expired']);
    });

    it('does not schedule anything while it is in use', () => {
      const query = create({ gcTime: 100 });
      query.subscribe(subscriber({ gcTime: 100 }));
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(host.log).not.toContain('expired');
    });

    it('stays when it is used again in time, and starts over when that ends', () => {
      const query = create({ gcTime: 100 });
      const only = subscriber({ gcTime: 100 });
      query.subscribe(only);
      query.unsubscribe(only);
      vi.advanceTimersByTime(60);
      query.subscribe(only);
      expect(vi.getTimerCount()).toBe(0);
      query.unsubscribe(only);
      vi.advanceTimersByTime(60);
      expect(host.log).not.toContain('expired');
      vi.advanceTimersByTime(40);
      expect(host.log).toContain('expired');
    });

    it('keeps a single timer, however often it becomes idle', () => {
      const query = create<number>({ gcTime: 100 });
      for (let i = 0; i < 20; i++) query.setData(i);
      expect(vi.getTimerCount()).toBe(1);
    });

    it('restarts the countdown with every write', () => {
      const query = create<number>({ gcTime: 100 });
      query.setData(1);
      vi.advanceTimersByTime(80);
      query.setData(2);
      vi.advanceTimersByTime(80);
      expect(host.log).not.toContain('expired');
      vi.advanceTimersByTime(20);
      expect(host.log).toContain('expired');
    });

    it('remembers the longest gcTime it has seen', () => {
      const query = create<number>({ gcTime: 100 });
      const long = subscriber<number>({ gcTime: 500 });
      query.subscribe(long);
      query.unsubscribe(long);
      query.setOptions(resolve({ gcTime: 10 }));
      query.setData(1);
      vi.advanceTimersByTime(499);
      expect(host.log).not.toContain('expired');
      vi.advanceTimersByTime(1);
      expect(host.log).toContain('expired');
    });

    it('expires on the next turn with a gcTime of 0', () => {
      const query = create<number>({ gcTime: 0 });
      query.setData(1);
      expect(host.log).not.toContain('expired');
      vi.advanceTimersByTime(0);
      expect(host.log).toContain('expired');
    });

    it.each([Infinity, 2 ** 31, Number.MAX_SAFE_INTEGER])(
      'never expires with a gcTime of %d, which no timer supports',
      (gcTime) => {
        const query = create<number>({ gcTime });
        query.setData(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(host.log).toEqual(['set', 'idle']);
      },
    );

    it('still expires with the longest gcTime that a timer supports', () => {
      const query = create<number>({ gcTime: 2 ** 31 - 1 });
      query.setData(1);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(2 ** 31 - 1);
      expect(host.log).toContain('expired');
    });

    describe('of a query that nothing has used yet', () => {
      it('does not start by itself', () => {
        create({ gcTime: 10 });
        expect(vi.getTimerCount()).toBe(0);
        expect(host.log).toEqual([]);
      });

      it('starts when asked to', () => {
        const query = create({ gcTime: 10 });
        query.expireIfUnused();
        expect(host.take()).toEqual(['idle']);
        vi.advanceTimersByTime(9);
        expect(host.take()).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(host.take()).toEqual(['expired']);
      });

      it('starts for a restored query, too', () => {
        const query = create({ gcTime: 10 }, { data: 1, updatedAt: Date.now() });
        query.expireIfUnused();
        vi.advanceTimersByTime(10);
        expect(host.take()).toEqual(['idle', 'expired']);
      });

      it('does not start over when asked again', () => {
        const query = create({ gcTime: 100 });
        query.expireIfUnused();
        vi.advanceTimersByTime(80);
        query.expireIfUnused();
        expect(host.take()).toEqual(['idle']);
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(20);
        expect(host.take()).toEqual(['expired']);
      });

      it('does not start over for data that was written', () => {
        const query = create<number>({ gcTime: 100 });
        query.setData(1);
        vi.advanceTimersByTime(80);
        host.take();
        query.expireIfUnused();
        expect(host.take()).toEqual([]);
        vi.advanceTimersByTime(20);
        expect(host.take()).toEqual(['expired']);
      });

      it('does not start while the query is observed', () => {
        const query = create({ gcTime: 10 });
        query.subscribe(subscriber());
        host.take();
        query.expireIfUnused();
        expect(host.take()).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('does not start while the query is fetching', async () => {
        const query = create({ gcTime: 10, loader: () => after(100, 1) });
        const result = load(query);
        host.take();
        query.expireIfUnused();
        expect(host.take()).toEqual([]);
        await vi.advanceTimersByTimeAsync(50);
        expect(host.log).not.toContain('expired');
        await vi.advanceTimersByTimeAsync(50);
        await expect(result).resolves.toBe(1);
      });

      it('starts again after the query was in use', () => {
        const query = create({ gcTime: 10 });
        const only = subscriber({ gcTime: 10 });
        query.expireIfUnused();
        query.subscribe(only);
        vi.advanceTimersByTime(100);
        expect(host.log).not.toContain('expired');
        query.unsubscribe(only);
        vi.advanceTimersByTime(10);
        expect(host.log).toContain('expired');
      });

      it('does nothing for a query that was disposed', () => {
        const query = create({ gcTime: 10 });
        query.dispose();
        query.expireIfUnused();
        expect(host.log).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
      });

      it.each([Infinity, 2 ** 31])(
        'tells the host once, but never ends, with a gcTime of %d',
        (gcTime) => {
          const query = create({ gcTime });
          query.expireIfUnused();
          query.expireIfUnused();
          expect(host.take()).toEqual(['idle']);
          expect(vi.getTimerCount()).toBe(0);
        },
      );
    });

    it('does not expire while it is fetching', async () => {
      const query = create({ gcTime: 10, loader: () => after(100, 1) });
      const result = load(query);
      await vi.advanceTimersByTimeAsync(99);
      expect(host.log).not.toContain('expired');
      await vi.advanceTimersByTimeAsync(1);
      await result;
      await vi.advanceTimersByTimeAsync(10);
      expect(host.log).toContain('expired');
    });

    it('expires after a failure and after a cancelled fetch, too', async () => {
      const failed = create({ gcTime: 10, loader: failing() });
      await load(failed).catch(() => undefined);
      const cancelled = create({ gcTime: 10, loader: () => after(100, 1) });
      load(cancelled).catch(() => undefined);
      cancelled.cancel();
      host.take();
      vi.advanceTimersByTime(10);
      expect(host.log).toEqual(['expired', 'expired']);
    });
  });

  describe('fetch', () => {
    it('goes from fetching to success, and tells the host every step', async () => {
      const query = create({ loader: () => after(10, 'data') });
      const result = load(query);
      expect(host.take()).toEqual(['busy', 'fetch']);
      expect(query.peek()).toMatchObject({ status: 'pending', fetchStatus: 'fetching' });
      expect(query.isFetching).toBe(true);

      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe('data');
      expect(host.take()).toEqual(['success', 'idle']);
      expect(query.peek()).toMatchObject({
        status: 'success',
        fetchStatus: 'idle',
        data: 'data',
        dataUpdatedAt: Date.now(),
        dataUpdateCount: 1,
      });
      expect(query.isFetching).toBe(false);
    });

    it('calls the loader at once, with its key and a signal', () => {
      const key = ['user', 1];
      const loader = vi.fn(() => 1);
      void load(create({ key, loader }));
      expect(loader).toHaveBeenCalledTimes(1);
      const [context] = loader.mock.calls[0] as unknown as [{ key: unknown; abortSignal: unknown }];
      expect(context.key).toBe(key);
      expect(context.abortSignal).toBeInstanceOf(AbortSignal);
    });

    it('accepts a loader that returns a plain value', async () => {
      await expect(load(create({ loader: () => 0 }))).resolves.toBe(0);
    });

    it('treats a loader that throws like one that rejects', async () => {
      const error = new Error('sync');
      const query = create({
        loader: () => {
          throw error;
        },
      });
      await expect(load(query)).rejects.toBe(error);
      expect(query.peek()).toMatchObject({ status: 'error', error });
    });

    it('lets callers join the fetch that is running', async () => {
      const loader = vi.fn(() => after(10, {}));
      const query = create({ loader });
      const first = load(query);
      const second = load(query);
      expect(second).toBe(first);
      expect(host.take()).toEqual(['busy', 'fetch']);
      await vi.advanceTimersByTimeAsync(10);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('replaces the running fetch when told to supersede it', async () => {
      const signals: AbortSignal[] = [];
      let count = 0;
      const query = create({
        loader: ({ abortSignal }) => {
          signals.push(abortSignal);
          return after(10, ++count);
        },
      });
      const first = load(query);
      await vi.advanceTimersByTimeAsync(5);
      const second = load(query, { supersede: true });
      expect(second).toBe(first);
      expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);

      await vi.advanceTimersByTimeAsync(5);
      expect(query.peek()).toMatchObject({ fetchStatus: 'fetching', data: undefined });
      await vi.advanceTimersByTimeAsync(5);
      await expect(first).resolves.toBe(2);
      expect(query.peek().dataUpdateCount).toBe(1);
    });

    it('ignores the failure of a fetch that was superseded', async () => {
      let attempt = 0;
      const query = create<number>({
        loader: () => (++attempt === 1 ? after(5, 0).then(failing('first')) : after(10, 2)),
      });
      const result = load(query);
      void load(query, { supersede: true });
      await vi.advanceTimersByTimeAsync(5);
      expect(query.peek()).toMatchObject({ status: 'pending', error: null });
      await vi.advanceTimersByTimeAsync(5);
      await expect(result).resolves.toBe(2);
    });

    it('cannot load without a loader, and returns to where it was', async () => {
      const query = create();
      await expect(query.fetch()).rejects.toBeInstanceOf(CancelledError);
      expect(host.take()).toEqual(['busy', 'fetch', 'cancel', 'idle']);
      expect(query.peek()).toMatchObject({ status: 'pending', fetchStatus: 'idle', error: null });
    });

    it('does not use the loader it was created with, whose owner may be gone', async () => {
      const loader = vi.fn(() => 1);
      const query = create({ loader });
      await expect(query.fetch()).rejects.toBeInstanceOf(CancelledError);
      expect(loader).not.toHaveBeenCalled();
    });

    it('uses the loader of a subscriber that may fetch', async () => {
      const query = create<string>();
      const disabled = subscriber({ loader: () => 'disabled' });
      disabled.enabled = false;
      query.subscribe(disabled);
      query.subscribe(subscriber({ loader: () => 'enabled' }));
      await expect(query.fetch()).resolves.toBe('enabled');
    });

    it('does not use the loader of a subscriber that may not fetch', async () => {
      const loader = vi.fn(() => 'disabled');
      const query = create<string>();
      const disabled = subscriber({ loader });
      disabled.enabled = false;
      query.subscribe(disabled);
      await expect(query.fetch()).rejects.toBeInstanceOf(CancelledError);
      expect(loader).not.toHaveBeenCalled();
    });

    it('prefers a loader that is given for one fetch only', async () => {
      const query = create({ loader: () => 'usual' });
      await expect(query.fetch({ loader: () => 'special' })).resolves.toBe('special');
      await expect(query.fetch({ options: resolve({ loader: () => 'usual' }) })).resolves.toBe(
        'usual',
      );
    });

    it('keeps showing the data while it fetches again', async () => {
      const query = create({ loader: () => after(10, 'new') }, { data: 'old', updatedAt: 0 });
      void load(query);
      expect(query.peek()).toMatchObject({
        status: 'success',
        fetchStatus: 'fetching',
        data: 'old',
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ data: 'new', dataUpdateCount: 2 });
    });

    it('clears an earlier error when it tries again without data', async () => {
      let fail = true;
      const query = create({ loader: () => (fail ? failing()() : after(10, 1)) });
      await load(query).catch(() => undefined);
      expect(query.peek()).toMatchObject({ status: 'error', failureCount: 1 });
      fail = false;
      void load(query);
      expect(query.peek()).toMatchObject({
        status: 'pending',
        error: null,
        failureCount: 0,
        failureReason: null,
      });
    });

    it('keeps an earlier error visible while it refetches data that it has', async () => {
      const error = new Error('x');
      let attempt = 0;
      const query = create(
        { loader: () => (++attempt === 1 ? Promise.reject(error) : after(10, 'new')) },
        { data: 'old', updatedAt: 0 },
      );
      await load(query).catch(() => undefined);
      void load(query);
      expect(query.peek()).toMatchObject({ status: 'error', error, data: 'old' });
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ status: 'success', error: null, data: 'new' });
    });
  });

  describe('failure', () => {
    it('keeps the error, rejects, and tells the host', async () => {
      const error = new Error('x');
      const query = create({ loader: () => Promise.reject(error) });
      await expect(load(query)).rejects.toBe(error);
      expect(host.take()).toEqual(['busy', 'fetch', 'error', 'idle']);
      expect(query.peek()).toMatchObject({
        status: 'error',
        fetchStatus: 'idle',
        error,
        failureCount: 1,
        failureReason: error,
        data: undefined,
      });
    });

    it('keeps the data from before', async () => {
      const query = create({ loader: failing() }, { data: 'old', updatedAt: 5 });
      await load(query).catch(() => undefined);
      expect(query.peek()).toMatchObject({
        status: 'error',
        data: 'old',
        dataUpdatedAt: 5,
        dataUpdateCount: 1,
      });
    });

    it('counts every failed attempt while it retries', async () => {
      const errors = [new Error('first'), new Error('second'), new Error('third')];
      let attempt = 0;
      const query = create({
        retry: 2,
        retryDelay: 10,
        loader: () => Promise.reject(errors[attempt++]),
      });
      load(query).catch(() => undefined);
      await flush();
      expect(query.peek()).toMatchObject({
        status: 'pending',
        fetchStatus: 'fetching',
        failureCount: 1,
        failureReason: errors[0],
        error: null,
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ failureCount: 2, failureReason: errors[1] });
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({
        status: 'error',
        error: errors[2],
        failureCount: 3,
        failureReason: errors[2],
      });
      expect(host.take()).toEqual(['busy', 'fetch', 'failure', 'failure', 'error', 'idle']);
    });

    it('forgets the failed attempts once it succeeds', async () => {
      let attempt = 0;
      const query = create({
        retry: 3,
        retryDelay: 10,
        loader: () => (++attempt < 3 ? failing()() : 'ok'),
      });
      const result = load(query);
      await vi.advanceTimersByTimeAsync(20);
      await expect(result).resolves.toBe('ok');
      expect(query.peek()).toMatchObject({ failureCount: 0, failureReason: null, error: null });
    });

    it('accepts a rejection that is not an error', async () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- on purpose
      const query = create({ loader: () => Promise.reject('text') });
      await expect(load(query)).rejects.toBe('text');
      expect(query.peek()).toMatchObject({ status: 'error', error: 'text' });
    });

    it('stops retrying once nobody subscribes or waits anymore', async () => {
      const loader = vi.fn(failing());
      const query = create();
      const only = subscriber({ loader, retry: true, retryDelay: 10 });
      query.subscribe(only);
      query.fetch().catch(() => undefined);
      await flush();
      query.unsubscribe(only);
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.peek().fetchStatus).toBe('idle');
    });

    it('keeps retrying for a caller who waits, also without subscribers', async () => {
      let attempt = 0;
      const options = resolve({
        retry: true,
        retryDelay: 10,
        loader: () => (++attempt < 4 ? failing()() : 'ok'),
      });
      const result = create().fetch({ options });
      await vi.advanceTimersByTimeAsync(30);
      await expect(result).resolves.toBe('ok');
    });
  });

  describe('offline', () => {
    it('waits for the connection, and says so', async () => {
      host.environment.goOffline();
      const loader = vi.fn(() => 1);
      const query = create({ loader });
      const result = load(query);
      expect(host.take()).toEqual(['busy', 'fetch', 'pause']);
      expect(query.peek().fetchStatus).toBe('paused');
      expect(query.isFetching).toBe(true);
      expect(loader).not.toHaveBeenCalled();

      host.environment.goOnline();
      await expect(result).resolves.toBe(1);
      expect(host.take()).toEqual(['resume', 'success', 'idle']);
    });

    it('does not wait in "always" mode', async () => {
      host.environment.goOffline();
      const query = create({ networkMode: 'always', loader: () => 1 });
      await expect(load(query)).resolves.toBe(1);
      expect(host.log).not.toContain('pause');
    });

    it('tries once in "offlineFirst" mode, then waits', async () => {
      host.environment.goOffline();
      let attempt = 0;
      const query = create({
        networkMode: 'offlineFirst',
        retry: 1,
        retryDelay: 10,
        loader: () => (++attempt === 1 ? failing()() : 'ok'),
      });
      const result = load(query);
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ fetchStatus: 'paused', failureCount: 1 });
      host.environment.goOnline();
      await expect(result).resolves.toBe('ok');
    });

    it('stops listening for the connection when it is cancelled', () => {
      host.environment.goOffline();
      const query = create({ loader: () => 1 });
      load(query).catch(() => undefined);
      expect(host.environment.listenerCount).toBe(1);
      query.cancel();
      expect(host.environment.listenerCount).toBe(0);
      expect(query.peek().fetchStatus).toBe('idle');
    });

    it('gives up waiting when its last subscriber leaves', () => {
      host.environment.goOffline();
      const query = create();
      const only = subscriber({ loader: () => 1 });
      query.subscribe(only);
      query.fetch().catch(() => undefined);
      query.unsubscribe(only);
      expect(query.peek().fetchStatus).toBe('idle');
      expect(host.environment.listenerCount).toBe(0);
    });
  });

  describe('refetch', () => {
    it('fetches anew, and resolves when that is done', async () => {
      let count = 0;
      const query = create({ loader: () => after(10, ++count) });
      void load(query);
      const done = vi.fn();
      void query.refetch({ options: query.options }).then(done);
      await vi.advanceTimersByTimeAsync(9);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalled();
      expect(query.peek().data).toBe(2);
    });

    it('never rejects', async () => {
      const query = create({ loader: failing() });
      await expect(query.refetch({ options: query.options })).resolves.toBeUndefined();
      expect(query.peek().status).toBe('error');
    });

    it('resolves without data if it cannot fetch', async () => {
      await expect(create().refetch()).resolves.toBeUndefined();
    });

    it('does not wait for the connection', async () => {
      host.environment.goOffline();
      const query = create({ loader: () => 1 });
      await expect(query.refetch({ options: query.options })).resolves.toBeUndefined();
      expect(query.peek().fetchStatus).toBe('paused');
    });
  });

  describe('refetchOn', () => {
    const occasions = ['refetchOnFocus', 'refetchOnReconnect'] as const;

    it.each(occasions)('%s: refetches stale data for a subscriber who wants that', (occasion) => {
      const loader = vi.fn(() => 1);
      const query = create({}, { data: 0, updatedAt: Date.now() });
      query.subscribe(subscriber({ loader, staleTime: 100, [occasion]: true }));
      query.refetchOn(occasion);
      expect(loader).not.toHaveBeenCalled();
      vi.advanceTimersByTime(100);
      query.refetchOn(occasion);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it.each(occasions)('%s: refetches fresh data only if told to do so always', (occasion) => {
      const loader = vi.fn(() => 1);
      const query = create({}, { data: 0, updatedAt: Date.now() });
      query.subscribe(subscriber({ loader, staleTime: Infinity, [occasion]: 'always' }));
      query.refetchOn(occasion);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it.each(occasions)('%s: does nothing when it is turned off', (occasion) => {
      const loader = vi.fn(() => 1);
      const query = create();
      query.subscribe(subscriber({ loader, staleTime: 0, [occasion]: false }));
      query.refetchOn(occasion);
      expect(loader).not.toHaveBeenCalled();
    });

    it('looks at one occasion at a time', () => {
      const loader = vi.fn(() => 1);
      const query = create();
      query.subscribe(subscriber({ loader, refetchOnFocus: false, refetchOnReconnect: true }));
      query.refetchOn('refetchOnFocus');
      expect(loader).not.toHaveBeenCalled();
      query.refetchOn('refetchOnReconnect');
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('does nothing without subscribers, or if none of them may fetch', () => {
      const loader = vi.fn(() => 1);
      const query = create({ loader, staleTime: 0 });
      query.refetchOn('refetchOnFocus');
      const disabled = subscriber({ loader, staleTime: 0 });
      disabled.enabled = false;
      query.subscribe(disabled);
      query.refetchOn('refetchOnFocus');
      expect(loader).not.toHaveBeenCalled();
    });

    it('asks every subscriber, each with its own stale time', () => {
      const loader = vi.fn(() => 1);
      const query = create({}, { data: 0, updatedAt: Date.now() });
      query.subscribe(subscriber({ loader, staleTime: Infinity }));
      query.subscribe(subscriber({ loader, staleTime: 0 }));
      query.refetchOn('refetchOnFocus');
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('fetches once, however many subscribers want it', () => {
      const loader = vi.fn(() => after(10, 1));
      const query = create<number>();
      for (let i = 0; i < 5; i++) query.subscribe(subscriber({ loader, staleTime: 0 }));
      query.refetchOn('refetchOnFocus');
      query.refetchOn('refetchOnReconnect');
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });

  describe('setData', () => {
    it('writes data, and tells the host', () => {
      const query = create<string>();
      query.setData('written');
      expect(host.take()).toEqual(['set', 'idle']);
      expect(query.peek()).toMatchObject({
        status: 'success',
        fetchStatus: 'idle',
        data: 'written',
        dataUpdatedAt: Date.now(),
        dataUpdateCount: 1,
        isInvalidated: false,
      });
    });

    it('accepts the time at which the data was current', () => {
      const query = create<string>();
      query.setData('written', 42);
      expect(query.peek().dataUpdatedAt).toBe(42);
    });

    it('counts undefined as data', () => {
      const query = create<undefined>();
      query.setData(undefined);
      expect(query.hasData).toBe(true);
      expect(query.peek().status).toBe('success');
    });

    it('clears an error, and makes invalidated data fresh', async () => {
      const query = create<number>({ loader: failing() });
      await load(query).catch(() => undefined);
      query.invalidate();
      query.setData(1);
      expect(query.peek()).toMatchObject({
        status: 'success',
        error: null,
        failureCount: 0,
        failureReason: null,
        isInvalidated: false,
      });
    });

    it('wins over a running fetch, whose response may be older', async () => {
      const signals: AbortSignal[] = [];
      const query = create<string>({
        loader: ({ abortSignal }) => {
          signals.push(abortSignal);
          return after(10, 'response');
        },
      });
      const result = load(query);
      host.take();
      query.setData('written');

      await expect(result).resolves.toBe('written');
      expect(signals[0].aborted).toBe(true);
      expect(query.isFetching).toBe(false);
      expect(host.take()).toEqual(['set', 'idle']);
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ data: 'written', dataUpdateCount: 1 });
    });

    it('stays stale after it interrupted a fetch, because that was needed', () => {
      const query = create<string>({ loader: () => after(10, 'response') });
      void load(query);
      query.setData('written');
      expect(query.peek().isInvalidated).toBe(true);
      expect(query.isStale(Infinity)).toBe(true);
    });

    it('does not schedule its expiry while somebody subscribes', () => {
      const query = create<number>({ gcTime: 10 });
      query.subscribe(subscriber<number>({ gcTime: 10 }));
      host.take();
      query.setData(1);
      expect(host.take()).toEqual(['set']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps the reference of equal data, but still counts the write', () => {
      const query = create<{ list: number[] }>();
      query.setData({ list: [1, 2] }, 1);
      const first = query.peek().data;
      query.setData({ list: [1, 2] }, 2);
      expect(query.peek().data).toBe(first);
      expect(query.peek()).toMatchObject({ dataUpdateCount: 2, dataUpdatedAt: 2 });
    });

    it('takes the new reference when structural sharing is off', () => {
      const query = create<{ list: number[] }>({ structuralSharing: false });
      const next = { list: [1, 2] };
      query.setData({ list: [1, 2] });
      query.setData(next);
      expect(query.peek().data).toBe(next);
    });
  });

  describe('invalidate', () => {
    it('marks the data stale, once', () => {
      const query = create({}, { data: 1, updatedAt: Date.now() });
      query.invalidate();
      query.invalidate();
      expect(host.log).toEqual(['invalidate']);
      expect(query.peek().isInvalidated).toBe(true);
    });

    it('is undone by the next successful fetch, but not by a failed one', async () => {
      let fail = true;
      const query = create(
        { loader: () => (fail ? failing()() : 2) },
        { data: 1, updatedAt: Date.now() },
      );
      query.invalidate();
      await load(query).catch(() => undefined);
      expect(query.peek().isInvalidated).toBe(true);
      fail = false;
      await load(query);
      expect(query.peek().isInvalidated).toBe(false);
    });

    it('does not fetch by itself', () => {
      const loader = vi.fn(() => 1);
      const query = create({ loader });
      query.subscribe(subscriber({ loader }));
      query.invalidate();
      expect(loader).not.toHaveBeenCalled();
    });
  });

  describe('cancel', () => {
    it('does nothing if no fetch is running', () => {
      const query = create({}, { data: 1, updatedAt: 0 });
      query.cancel();
      expect(host.log).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects a first load, and returns to pending', async () => {
      const signals: AbortSignal[] = [];
      const query = create({
        loader: ({ abortSignal }) => {
          signals.push(abortSignal);
          return after(10, 1);
        },
      });
      const result = load(query);
      host.take();
      query.cancel();
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(signals[0].aborted).toBe(true);
      expect(host.take()).toEqual(['cancel', 'idle']);
      expect(query.peek()).toMatchObject({ status: 'pending', fetchStatus: 'idle', error: null });
    });

    it('resolves a refetch with the data from before', async () => {
      const query = create({ loader: () => after(10, 'new') }, { data: 'old', updatedAt: 0 });
      const result = load(query);
      query.cancel();
      await expect(result).resolves.toBe('old');
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ data: 'old', dataUpdateCount: 1 });
    });

    it('brings back the error from before the fetch', async () => {
      const error = new Error('x');
      let attempt = 0;
      const query = create({
        loader: () => (++attempt === 1 ? Promise.reject(error) : after(10, 1)),
      });
      await load(query).catch(() => undefined);
      load(query).catch(() => undefined);
      expect(query.peek().status).toBe('pending');
      query.cancel();
      expect(query.peek()).toMatchObject({ status: 'error', error, failureCount: 0 });
    });

    it('stops a retry that is waiting for its delay', async () => {
      const loader = vi.fn(failing());
      const query = create({ loader, retry: true, retryDelay: 100, gcTime: Infinity });
      load(query).catch(() => undefined);
      await flush();
      expect(vi.getTimerCount()).toBe(1);
      query.cancel();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(query.peek()).toMatchObject({ failureCount: 0, failureReason: null });
    });

    it('can be followed by a new fetch', async () => {
      let count = 0;
      const query = create({ loader: () => after(10, ++count) });
      load(query).catch(() => undefined);
      query.cancel();
      const result = load(query);
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(2);
    });
  });

  describe('reset', () => {
    it('forgets everything, as if it had never been fetched', async () => {
      const query = create({ loader: failing() }, { data: 1, updatedAt: 5 });
      await load(query).catch(() => undefined);
      query.invalidate();
      host.take();
      query.reset();
      expect(host.take()).toEqual(['reset']);
      expect(query.peek()).toEqual({
        status: 'pending',
        fetchStatus: 'idle',
        data: undefined,
        dataUpdatedAt: undefined,
        dataUpdateCount: 2,
        error: null,
        failureCount: 0,
        failureReason: null,
        isInvalidated: false,
      });
      expect(query.hasData).toBe(false);
    });

    it('rejects a running fetch, and drops its response', async () => {
      const signals: AbortSignal[] = [];
      const query = create({
        loader: ({ abortSignal }) => {
          signals.push(abortSignal);
          return after(10, 'late');
        },
      });
      const result = load(query);
      query.reset();
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(signals[0].aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek()).toMatchObject({ data: undefined, status: 'pending' });
    });

    it('counts as a change of the data, so that consumers notice', () => {
      const query = create<number>();
      query.reset();
      query.reset();
      expect(query.peek().dataUpdateCount).toBe(2);
    });
  });

  describe('dispose', () => {
    it('rejects a running fetch', async () => {
      const query = create({ loader: () => after(10, 1) });
      const result = load(query);
      query.dispose();
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(query.isFetching).toBe(false);
    });

    it('cancels its expiry', () => {
      const query = create<number>({ gcTime: 10 });
      query.setData(1);
      expect(vi.getTimerCount()).toBe(1);
      query.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('starts no timer afterwards, whatever happens to it', async () => {
      const query = create<number>({ gcTime: 10, loader: () => 1 });
      const only = subscriber<number>({ gcTime: 10 });
      query.subscribe(only);
      query.dispose();
      host.take();

      query.unsubscribe(only);
      query.setData(1);
      await load(query);
      query.cancel();
      expect(vi.getTimerCount()).toBe(0);
      expect(host.log).not.toContain('idle');
    });

    it('can be disposed twice', () => {
      const query = create<number>();
      query.dispose();
      expect(() => {
        query.dispose();
      }).not.toThrow();
    });
  });

  describe('pending work', () => {
    const slow = (): Query<number> => create({ loader: () => after(10, 1), gcTime: Infinity });
    const pending = (): number => host.environment.pending;

    it('is reported while a request is running, and not before or after', async () => {
      const query = slow();
      expect(pending()).toBe(0);
      const result = load(query);
      expect(pending()).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      await result;
      expect(pending()).toBe(0);
    });

    it.each<[string, (query: Query<number>) => void]>([
      [
        'cancelled',
        (query) => {
          query.cancel();
        },
      ],
      [
        'overwritten',
        (query) => {
          query.setData(2);
        },
      ],
      [
        'reset',
        (query) => {
          query.reset();
        },
      ],
      [
        'disposed',
        (query) => {
          query.dispose();
        },
      ],
    ])('ends when the fetch is %s', (_, interrupt) => {
      const query = slow();
      load(query).catch(() => undefined);
      interrupt(query);
      expect(pending()).toBe(0);
    });

    it('ends when the fetch fails', async () => {
      const query = create({ loader: failing() });
      await load(query).catch(() => undefined);
      expect(pending()).toBe(0);
    });

    it('counts once when a fetch is superseded', async () => {
      const query = slow();
      void load(query);
      void load(query, { supersede: true });
      void load(query, { supersede: true });
      expect(pending()).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(pending()).toBe(0);
    });

    it('is still reported between retries', async () => {
      const query = create({ loader: failing(), retry: 1, retryDelay: 100 });
      load(query).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(50);
      expect(pending()).toBe(1);
      await vi.advanceTimersByTimeAsync(50);
      expect(pending()).toBe(0);
    });

    it('is not reported while waiting for the connection', async () => {
      host.environment.goOffline();
      const query = slow();
      const result = load(query);
      expect(pending()).toBe(0);
      host.environment.goOnline();
      await flush();
      expect(pending()).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      await result;
      expect(pending()).toBe(0);
    });

    it('ends when the connection is lost between retries', async () => {
      const query = create({ loader: failing(), retry: true, retryDelay: 10 });
      load(query).catch(() => undefined);
      await flush();
      host.environment.goOffline();
      await vi.advanceTimersByTimeAsync(10);
      expect(query.peek().fetchStatus).toBe('paused');
      expect(pending()).toBe(0);
      query.cancel();
    });
  });

  describe('when its last subscriber leaves during a fetch', () => {
    const setup = (
      readsSignal: boolean,
    ): { query: Query<number>; only: TestSubscriber<number>; signals: AbortSignal[] } => {
      const signals: AbortSignal[] = [];
      const query = create<number>();
      const only = subscriber<number>({
        loader: (context) => {
          if (readsSignal) signals.push(context.abortSignal);
          return after(10, 1);
        },
      });
      query.subscribe(only);
      return { query, only, signals };
    };

    it('cancels the request if the loader asked for the signal', async () => {
      const { query, only, signals } = setup(true);
      const result = query.fetch();
      query.unsubscribe(only);
      expect(signals[0].aborted).toBe(true);
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(query.peek()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
    });

    it('lets the request finish if the loader never asked for the signal', async () => {
      const { query, only } = setup(false);
      const result = query.fetch();
      query.unsubscribe(only);
      expect(query.isFetching).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(1);
    });

    it('lets the request finish if a caller gave options and waits for it', async () => {
      const { query, only, signals } = setup(true);
      void query.fetch();
      const waiting = query.fetch({ options: only.options });
      query.unsubscribe(only);
      expect(signals[0].aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(10);
      await expect(waiting).resolves.toBe(1);
    });

    it('keeps the request while another subscriber remains', () => {
      const { query, only, signals } = setup(true);
      query.subscribe(subscriber<number>());
      void query.fetch();
      query.unsubscribe(only);
      expect(signals[0].aborted).toBe(false);
      expect(query.isFetching).toBe(true);
    });

    it('schedules its expiry only when the request is over', async () => {
      const { query, only } = setup(false);
      void query.fetch();
      query.unsubscribe(only);
      expect(host.log).not.toContain('idle');
      await vi.advanceTimersByTimeAsync(10);
      expect(host.log).toContain('idle');
    });
  });
});
