import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import { Mutation, type MutationOptions } from './mutation';
import type { MutationEvent } from './mutation-cache';
import type { QueryClient } from './query-client';
import { QueryObserver } from './query-observer';

describe('Mutation', () => {
  let client: QueryClient;
  let environment: TestEnvironment;

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  const create = <T, V = void, C = unknown>(options: MutationOptions<T, V, C>): Mutation<T, V, C> =>
    new Mutation(client, options);

  it('goes from idle to success', async () => {
    const mutation = create({ mutator: (n: number) => after(10, n * 2) });
    expect(mutation.state().status).toBe('idle');
    const result = mutation.mutate(2);
    expect(mutation.state()).toMatchObject({ status: 'pending', variables: 2 });
    expect(environment.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    await expect(result).resolves.toBe(4);
    expect(mutation.state()).toMatchObject({ status: 'success', data: 4, variables: 2 });
    expect(environment.pending).toBe(0);
  });

  it('rejects for callers who wait, and keeps the error for those who do not', async () => {
    const error = new Error('x');
    const mutation = create({ mutator: () => Promise.reject(error) });
    void mutation.mutate();
    await flush();
    expect(mutation.state()).toMatchObject({ status: 'error', error });
    await expect(mutation.mutate()).rejects.toBe(error);
  });

  it('does not retry unless asked to, whatever the default for queries', async () => {
    ({ client, environment } = createTestClient({ defaults: { retry: 3 } }));
    const mutator = vi.fn(() => Promise.reject(new Error('x')));
    void create({ mutator }).mutate();
    await vi.runAllTimersAsync();
    expect(mutator).toHaveBeenCalledTimes(1);

    mutator.mockClear();
    const mutation = create({ mutator, retry: 2, retryDelay: 10 });
    void mutation.mutate();
    await flush();
    expect(mutation.state()).toMatchObject({ status: 'pending', failureCount: 1 });
    await vi.runAllTimersAsync();
    expect(mutator).toHaveBeenCalledTimes(3);
  });

  it('waits for the network', async () => {
    const mutation = create({ mutator: () => 1 });
    environment.goOffline();
    void mutation.mutate();
    await flush();
    expect(mutation.state()).toMatchObject({ status: 'pending', isPaused: true });
    environment.goOnline();
    await flush();
    expect(mutation.state()).toMatchObject({ status: 'success', isPaused: false });
  });

  describe('callbacks', () => {
    const record = (calls: unknown[][]) => ({
      onSuccess: (...args: unknown[]) => void calls.push(['success', ...args]),
      onError: (...args: unknown[]) => void calls.push(['error', ...args]),
      onSettled: (...args: unknown[]) => void calls.push(['settled', ...args]),
    });

    it('run in order, with what onMutate returned', async () => {
      const calls: unknown[][] = [];
      const onMutate = (n: number): string => `context ${n}`;
      await create({ mutator: (n: number) => n * 2, onMutate, ...record(calls) }).mutate(1);
      expect(calls).toEqual([
        ['success', 2, 1, 'context 1'],
        ['settled', 2, null, 1, 'context 1'],
      ]);
    });

    it('allow rolling back an optimistic update', async () => {
      client.setData('name', 'old');
      const mutation = create({
        mutator: async (name: string) => {
          await after(10, undefined);
          throw new Error(`${name} is taken`);
        },
        onMutate: (name) => {
          const previous = client.getData<string>('name');
          client.setData('name', name);
          return previous;
        },
        onError: (_error, _name, previous) => {
          client.setData('name', previous);
        },
      });
      void mutation.mutate('new');
      expect(client.getData('name')).toBe('new');
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getData('name')).toBe('old');
    });

    it('keep the mutation pending until they are done', async () => {
      const mutation = create({ mutator: () => 1, onSuccess: () => after(10, undefined) });
      void mutation.mutate();
      await flush();
      expect(mutation.state().status).toBe('pending');
      await vi.advanceTimersByTimeAsync(10);
      expect(mutation.state().status).toBe('success');
    });

    it.each(['onMutate', 'onSuccess'])('fail the mutation if %s throws', async (hook) => {
      const error = new Error('x');
      const calls: unknown[][] = [];
      const mutation = create({
        mutator: () => 1,
        ...record(calls),
        [hook]: () => {
          throw error;
        },
      });
      await expect(mutation.mutate()).rejects.toBe(error);
      expect(calls.map(([name]) => name)).toEqual(['error', 'settled']);
    });

    it('report their own errors without hiding the original one', async () => {
      const original = new Error('original');
      const broken = new Error('broken');
      const onSettled = vi.fn();
      const mutation = create({
        mutator: () => Promise.reject(original),
        onError: () => Promise.reject(broken),
        onSettled,
      });
      await expect(mutation.mutate()).rejects.toBe(original);
      expect(environment.errors).toEqual([broken]);
      expect(onSettled).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the latest call, but completes every one', async () => {
    const onSuccess = vi.fn();
    const mutation = create({ mutator: (ms: number) => after(ms, ms), onSuccess });
    void mutation.mutate(20);
    void mutation.mutate(10);
    await vi.advanceTimersByTimeAsync(20);
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(mutation.state().data).toBe(10);
  });

  it('forgets a running call on reset', async () => {
    const mutation = create({ mutator: () => after(10, 1) });
    void mutation.mutate();
    mutation.reset();
    await vi.advanceTimersByTimeAsync(10);
    expect(mutation.state().status).toBe('idle');
  });

  it('runs mutations with the same scope one after another, also after a failure', async () => {
    const log: string[] = [];
    const scoped = (name: string, ms: number, scope?: string): Mutation<unknown> =>
      create<unknown>({
        scope,
        mutator: async () => {
          log.push(`${name} starts`);
          await after(ms, undefined);
          log.push(`${name} ends`);
          throw new Error(name);
        },
      });
    for (const mutation of [scoped('a', 10, 's'), scoped('b', 10, 's'), scoped('c', 5)]) {
      void mutation.mutate();
    }
    await vi.advanceTimersByTimeAsync(20);
    expect(log).toEqual(['a starts', 'c starts', 'c ends', 'a ends', 'b starts', 'b ends']);
  });

  describe('mutation feed', () => {
    let events: MutationEvent[];
    const types = (): string[] => events.map(({ type }) => type);

    beforeEach(() => {
      events = [];
      client.mutations.subscribe((event) => events.push(event));
    });

    it('publishes each step, with the state afterwards', async () => {
      const startedAt = Date.now();
      const mutation = create({ name: 'rename', scope: 's', mutator: (n: number) => after(10, n) });
      void mutation.mutate(1);
      await vi.advanceTimersByTimeAsync(10);
      const identity = { id: 1, name: 'rename', scope: 's', startedAt };
      expect(events).toMatchObject([
        { type: 'start', ...identity, state: { status: 'pending', variables: 1 } },
        { type: 'success', ...identity, state: { status: 'success', data: 1, variables: 1 } },
      ]);
    });

    it('publishes failures and pauses', async () => {
      let attempts = 0;
      const mutator = (): Promise<number> =>
        attempts++ ? Promise.reject(new Error('second')) : Promise.reject(new Error('first'));
      void create({ mutator, retry: 1, retryDelay: 10 }).mutate();
      await flush();
      environment.goOffline();
      await vi.advanceTimersByTimeAsync(10);
      environment.goOnline();
      await flush();
      expect(types()).toEqual(['start', 'failure', 'pause', 'resume', 'error']);
    });

    it('follows every call, not just the latest', async () => {
      const mutation = create({ mutator: (n: number) => after(n, n) });
      void mutation.mutate(20);
      void mutation.mutate(10);
      await vi.advanceTimersByTimeAsync(20);
      expect(events.map(({ type, id }) => [type, id])).toEqual([
        ['start', 1],
        ['start', 2],
        ['success', 2],
        ['success', 1],
      ]);
      expect(mutation.state().data).toBe(10);
    });

    it('lists only what is running', async () => {
      void create({ name: 'slow', mutator: () => after(10, 1) }).mutate();
      expect(client.mutations.snapshot()).toMatchObject([
        { id: 1, name: 'slow', state: { status: 'pending' } },
      ]);
      await vi.advanceTimersByTimeAsync(10);
      expect(client.mutations.snapshot()).toEqual([]);
    });

    it('isolates mutations from listeners that throw', async () => {
      const error = new Error('broken listener');
      client.mutations.subscribe(() => {
        throw error;
      });
      await expect(create({ mutator: () => 1 }).mutate()).resolves.toBe(1);
      expect(environment.errors).toEqual([error, error]);
    });

    it('is silent after the client was destroyed', async () => {
      void create({ mutator: () => after(10, 1) }).mutate();
      client.destroy();
      await vi.advanceTimersByTimeAsync(10);
      expect(types()).toEqual(['start']);
    });
  });
});

describe('Mutation: edge cases', () => {
  let client: QueryClient;
  let environment: TestEnvironment;

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  const create = <T, V = void, C = unknown>(options: MutationOptions<T, V, C>): Mutation<T, V, C> =>
    new Mutation(client, options);
  const record = (): MutationEvent[] => {
    const events: MutationEvent[] = [];
    client.mutations.subscribe((event) => events.push(event));
    return events;
  };

  describe('state', () => {
    it('is idle and empty at first', () => {
      expect(create({ mutator: () => 1 }).state()).toEqual({
        status: 'idle',
        data: undefined,
        error: null,
        variables: undefined,
        isPaused: false,
        failureCount: 0,
      });
    });

    it('cannot be written to by consumers', () => {
      expect('set' in create({ mutator: () => 1 }).state).toBe(false);
    });

    it('does not call the mutator until asked to', async () => {
      const mutator = vi.fn(() => 1);
      create({ mutator });
      await flush();
      expect(mutator).not.toHaveBeenCalled();
    });

    it('accepts a mutator that returns a plain value', async () => {
      const mutation = create({ mutator: (n: number) => n + 1 });
      await expect(mutation.mutate(1)).resolves.toBe(2);
      expect(mutation.state()).toMatchObject({ status: 'success', data: 2 });
    });

    it('treats a mutator that throws like one that rejects', async () => {
      const error = new Error('sync');
      const mutation = create({
        mutator: () => {
          throw error;
        },
      });
      await expect(mutation.mutate()).rejects.toBe(error);
      expect(mutation.state()).toMatchObject({ status: 'error', error, data: undefined });
    });

    it('keeps a rejection that is not an error as it is', async () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- on purpose
      const mutation = create({ mutator: () => Promise.reject('text') });
      await expect(mutation.mutate()).rejects.toBe('text');
      expect(mutation.state()).toMatchObject({ status: 'error', error: 'text' });
    });

    it.each([undefined, null, 0, '', false])('succeeds with %j as its result', async (value) => {
      const mutation = create({ mutator: () => value });
      await expect(mutation.mutate()).resolves.toBe(value);
      expect(mutation.state()).toMatchObject({ status: 'success', data: value, error: null });
    });

    it('passes the variables on by reference', async () => {
      const variables = { name: 'Ann' };
      const mutator = vi.fn((input: { name: string }) => input.name);
      const mutation = create({ mutator });
      await mutation.mutate(variables);
      expect(mutator.mock.calls[0][0]).toBe(variables);
      expect(mutation.state().variables).toBe(variables);
    });

    it('starts every call from scratch', async () => {
      let fail = false;
      const mutation = create({
        mutator: (n: number) => (fail ? Promise.reject(new Error('x')) : n),
      });
      await mutation.mutate(1);
      fail = true;
      await mutation.mutate(2).catch(() => {});
      expect(mutation.state()).toMatchObject({ status: 'error', data: undefined, variables: 2 });
      fail = false;
      void mutation.mutate(3);
      expect(mutation.state()).toMatchObject({ status: 'pending', error: null, variables: 3 });
      await flush();
      expect(mutation.state()).toMatchObject({ status: 'success', data: 3, error: null });
    });

    it('never rejects for callers who ignore the promise', async () => {
      const mutation = create({ mutator: () => Promise.reject(new Error('x')) });
      void mutation.mutate();
      void mutation.mutate();
      await flush();
      expect(mutation.state().status).toBe('error');
      expect(environment.errors).toEqual([]);
    });
  });

  describe('reset', () => {
    it('returns to idle, and can be used again', async () => {
      const mutation = create({ mutator: (n: number) => n });
      await mutation.mutate(1);
      mutation.reset();
      expect(mutation.state()).toMatchObject({ status: 'idle', data: undefined });
      await mutation.mutate(2);
      expect(mutation.state()).toMatchObject({ status: 'success', data: 2 });
    });

    it('clears an error', async () => {
      const mutation = create({ mutator: () => Promise.reject(new Error('x')) });
      await mutation.mutate().catch(() => {});
      mutation.reset();
      expect(mutation.state()).toMatchObject({ status: 'idle', error: null });
    });

    it('does nothing to a mutation that was never called', () => {
      const mutation = create({ mutator: () => 1 });
      const before = mutation.state();
      mutation.reset();
      expect(mutation.state()).toBe(before);
    });

    it('lets a running call finish for whoever waits, with its callbacks', async () => {
      const onSuccess = vi.fn();
      const events = record();
      const mutation = create({ mutator: () => after(10, 1), onSuccess });
      const result = mutation.mutate();
      mutation.reset();
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(1);
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(events.map(({ type }) => type)).toEqual(['start', 'success']);
      expect(mutation.state().status).toBe('idle');
    });
  });

  describe('callbacks', () => {
    it('wait for onMutate before the mutator runs', async () => {
      const order: string[] = [];
      const mutation = create({
        onMutate: async () => {
          await after(10, undefined);
          order.push('onMutate');
        },
        mutator: () => order.push('mutator'),
      });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(9);
      expect(order).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(order).toEqual(['onMutate', 'mutator']);
    });

    it('do not run the mutator if onMutate fails, and have no context then', async () => {
      const error = new Error('x');
      const mutator = vi.fn(() => 1);
      const onError = vi.fn();
      const onSettled = vi.fn();
      const mutation = create({
        mutator,
        onMutate: () => Promise.reject(error),
        onError,
        onSettled,
      });
      await expect(mutation.mutate()).rejects.toBe(error);
      expect(mutator).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(error, undefined, undefined);
      expect(onSettled).toHaveBeenCalledWith(undefined, error, undefined, undefined);
    });

    it('get the error, the variables and the context after a failure', async () => {
      const error = new Error('x');
      const onSuccess = vi.fn();
      const onError = vi.fn();
      const onSettled = vi.fn();
      const mutation = create<never, string, { previous: string }>({
        mutator: () => Promise.reject(error),
        onMutate: (name) => ({ previous: `before ${name}` }),
        onSuccess,
        onError,
        onSettled,
      });
      await mutation.mutate('Ann').catch(() => {});
      expect(onSuccess).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(error, 'Ann', { previous: 'before Ann' });
      expect(onSettled).toHaveBeenCalledWith(undefined, error, 'Ann', { previous: 'before Ann' });
    });

    it('run onError once the retries are used up, not after each attempt', async () => {
      const onError = vi.fn();
      const mutation = create({
        mutator: () => Promise.reject(new Error('x')),
        retry: 2,
        retryDelay: 10,
        onError,
      });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(15);
      expect(onError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('keep the mutation pending until onError and onSettled are done', async () => {
      const mutation = create({
        mutator: () => Promise.reject(new Error('x')),
        onError: () => after(10, undefined),
        onSettled: () => after(10, undefined),
      });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(19);
      expect(mutation.state().status).toBe('pending');
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mutation.state().status).toBe('error');
      expect(environment.pending).toBe(0);
    });

    it('still succeed if onSettled fails, and report that failure', async () => {
      const broken = new Error('broken');
      const mutation = create({
        mutator: () => 1,
        onSettled: () => {
          throw broken;
        },
      });
      await expect(mutation.mutate()).resolves.toBe(1);
      expect(mutation.state().status).toBe('success');
      expect(environment.errors).toEqual([broken]);
    });

    it('report a failing onSettled after a failure, and keep the original error', async () => {
      const original = new Error('original');
      const broken = new Error('broken');
      const mutation = create({
        mutator: () => Promise.reject(original),
        onSettled: () => Promise.reject(broken),
      });
      await expect(mutation.mutate()).rejects.toBe(original);
      expect(mutation.state().error).toBe(original);
      expect(environment.errors).toEqual([broken]);
    });

    it('run for every call, each with its own variables and context', async () => {
      const settled: unknown[][] = [];
      const mutation = create({
        mutator: (ms: number) => after(ms, ms),
        onMutate: (ms) => `context ${ms}`,
        onSettled: (...args) => void settled.push(args),
      });
      void mutation.mutate(20);
      void mutation.mutate(10);
      await vi.advanceTimersByTimeAsync(20);
      expect(settled).toEqual([
        [10, null, 10, 'context 10'],
        [20, null, 20, 'context 20'],
      ]);
    });

    it('may invalidate queries, which are then refetched before the mutation is done', async () => {
      let name = 'old';
      const observer = new QueryObserver(client, () => ({ key: 'name', loader: () => name }));
      observer.sync();
      await flush();
      const mutation = create({
        mutator: (next: string) => {
          name = next;
        },
        onSuccess: () => client.invalidate('name'),
      });
      await mutation.mutate('new');
      expect(observer.result().data).toBe('new');
      observer.destroy();
    });
  });

  describe('retries', () => {
    it('counts the attempts that were retried', async () => {
      const mutation = create({
        mutator: () => Promise.reject(new Error('x')),
        retry: 2,
        retryDelay: 10,
      });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(20);
      expect(mutation.state()).toMatchObject({ status: 'error', failureCount: 2 });
    });

    it('succeeds if a retry does, and keeps the count', async () => {
      let attempt = 0;
      const mutation = create({
        mutator: () => (++attempt < 3 ? Promise.reject(new Error('x')) : 'ok'),
        retry: 5,
        retryDelay: 10,
      });
      const result = mutation.mutate();
      await vi.advanceTimersByTimeAsync(20);
      await expect(result).resolves.toBe('ok');
      expect(mutation.state()).toMatchObject({ status: 'success', failureCount: 2 });
    });

    it('asks a retry function with the number of earlier failures and the error', async () => {
      const error = new Error('x');
      const retry = vi.fn((failureCount: number) => failureCount < 1);
      const retryDelay = vi.fn(() => 10);
      const mutation = create({ mutator: () => Promise.reject(error), retry, retryDelay });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(10);
      expect(retry.mock.calls).toEqual([
        [0, error],
        [1, error],
      ]);
      expect(retryDelay.mock.calls).toEqual([[0, error]]);
    });

    it('uses the retry delay of the client unless it has its own', async () => {
      ({ client, environment } = createTestClient({ defaults: { retryDelay: 50 } }));
      const mutator = vi.fn(() => Promise.reject(new Error('x')));
      void create({ mutator, retry: 1 }).mutate();
      await vi.advanceTimersByTimeAsync(49);
      expect(mutator).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mutator).toHaveBeenCalledTimes(2);
    });

    it('starts counting anew with every call', async () => {
      const mutation = create({
        mutator: () => Promise.reject(new Error('x')),
        retry: 1,
        retryDelay: 10,
      });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(10);
      void mutation.mutate();
      expect(mutation.state().failureCount).toBe(0);
      await vi.advanceTimersByTimeAsync(10);
      expect(mutation.state().failureCount).toBe(1);
    });
  });

  describe('offline', () => {
    it('does not call the mutator until the connection returns', async () => {
      const mutator = vi.fn(() => 1);
      const mutation = create({ mutator });
      environment.goOffline();
      const result = mutation.mutate();
      await flush();
      expect(mutator).not.toHaveBeenCalled();
      environment.goOnline();
      await expect(result).resolves.toBe(1);
      expect(mutator).toHaveBeenCalledTimes(1);
    });

    it('runs onMutate at once, so that optimistic updates show while offline', async () => {
      environment.goOffline();
      const onMutate = vi.fn();
      void create({ mutator: () => 1, onMutate }).mutate();
      await flush();
      expect(onMutate).toHaveBeenCalledTimes(1);
      environment.goOnline();
      await flush();
    });

    it('does not wait in "always" mode', async () => {
      environment.goOffline();
      const mutation = create({ mutator: () => 1, networkMode: 'always' });
      await expect(mutation.mutate()).resolves.toBe(1);
      expect(mutation.state().isPaused).toBe(false);
    });

    it('tries once in "offlineFirst" mode, then waits', async () => {
      environment.goOffline();
      const mutator = vi.fn(() => Promise.reject(new Error('x')));
      const mutation = create({ mutator, networkMode: 'offlineFirst', retry: 3, retryDelay: 10 });
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(1000);
      expect(mutator).toHaveBeenCalledTimes(1);
      expect(mutation.state()).toMatchObject({ status: 'pending', isPaused: true });
      environment.goOnline();
      await vi.advanceTimersByTimeAsync(1000);
      expect(mutator).toHaveBeenCalledTimes(4);
    });

    it('resumes every mutation that waited, in the order they were made', async () => {
      environment.goOffline();
      const order: number[] = [];
      const mutation = create({ mutator: (n: number) => order.push(n) });
      for (const n of [1, 2, 3]) void mutation.mutate(n);
      await flush();
      environment.goOnline();
      await flush();
      expect(order).toEqual([1, 2, 3]);
    });

    it('does not block the application while it waits for the network', async () => {
      environment.goOffline();
      void create({ mutator: () => 1 }).mutate();
      await flush();
      const whileWaiting = environment.pending;
      environment.goOnline();
      await flush();
      expect(whileWaiting).toBe(0);
      expect(environment.pending).toBe(0);
    });

    it('blocks the application again while the mutator runs', async () => {
      environment.goOffline();
      const mutation = create({ mutator: () => after(10, 1) });
      const result = mutation.mutate();
      await flush();
      expect(environment.pending).toBe(0);
      environment.goOnline();
      await flush();
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(1);
      expect(environment.pending).toBe(0);
    });

    it('blocks the application while onMutate runs, before it waits', async () => {
      environment.goOffline();
      void create({ mutator: () => 1, onMutate: () => after(10, undefined) }).mutate();
      await flush();
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(environment.pending).toBe(0);
    });

    it('does not block the application before a retry that waits for the network', async () => {
      const mutator = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('x'));
      mutator.mockResolvedValue(1);
      const mutation = create({ mutator, retry: 1, retryDelay: 10, networkMode: 'offlineFirst' });
      const result = mutation.mutate();
      await flush();
      expect(environment.pending).toBe(1);
      environment.goOffline();
      await vi.advanceTimersByTimeAsync(10);
      expect(mutation.state()).toMatchObject({ isPaused: true, failureCount: 1 });
      expect(environment.pending).toBe(0);
      environment.goOnline();
      await expect(result).resolves.toBe(1);
      expect(environment.pending).toBe(0);
    });

    it('blocks the application once for each mutation that resumes', async () => {
      environment.goOffline();
      const mutations = [1, 2, 3].map((n) => create({ mutator: () => after(10, n) }));
      for (const mutation of mutations) void mutation.mutate();
      await flush();
      expect(environment.pending).toBe(0);
      environment.goOnline();
      await flush();
      expect(environment.pending).toBe(3);
      await vi.advanceTimersByTimeAsync(10);
      expect(environment.pending).toBe(0);
    });
  });

  describe('scope', () => {
    const slow = (log: string[], name: string, scope?: string): Mutation<string> =>
      create({
        scope,
        mutator: async () => {
          log.push(`${name} starts`);
          await after(10, undefined);
          log.push(`${name} ends`);
          return name;
        },
      });

    it('runs mutations with different scopes at the same time', async () => {
      const log: string[] = [];
      void slow(log, 'a', 'one').mutate();
      void slow(log, 'b', 'two').mutate();
      await vi.advanceTimersByTimeAsync(10);
      expect(log).toEqual(['a starts', 'b starts', 'a ends', 'b ends']);
    });

    it('queues the calls of one mutation, too', async () => {
      const log: string[] = [];
      const mutation = slow(log, 'a', 's');
      void mutation.mutate();
      void mutation.mutate();
      await vi.advanceTimersByTimeAsync(20);
      expect(log).toEqual(['a starts', 'a ends', 'a starts', 'a ends']);
    });

    it('keeps a queued mutation pending, but not paused', async () => {
      const log: string[] = [];
      void slow(log, 'a', 's').mutate();
      const queued = slow(log, 'b', 's');
      void queued.mutate();
      await flush();
      expect(queued.state()).toMatchObject({ status: 'pending', isPaused: false });
      expect(log).toEqual(['a starts']);
      await vi.advanceTimersByTimeAsync(20);
      expect(queued.state()).toMatchObject({ status: 'success', data: 'b' });
    });

    it('blocks the application once while one works and another waits for its turn', async () => {
      const log: string[] = [];
      void slow(log, 'a', 's').mutate();
      void slow(log, 'b', 's').mutate();
      await flush();
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(log).toEqual(['a starts', 'a ends', 'b starts']);
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(environment.pending).toBe(0);
    });

    it('does not block the application while it waits behind one that waits for the network', async () => {
      environment.goOffline();
      const log: string[] = [];
      void slow(log, 'a', 's').mutate();
      void slow(log, 'b', 's').mutate();
      await flush();
      expect(log).toEqual([]);
      expect(environment.pending).toBe(0);
      environment.goOnline();
      await flush();
      expect(log).toEqual(['a starts']);
      expect(environment.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(20);
      expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
      expect(environment.pending).toBe(0);
    });

    it('keeps hold of the application from the start to the end of the first in a scope', async () => {
      const release = vi.fn();
      const track = vi.spyOn(environment, 'trackPending').mockReturnValue(release);
      void create({ scope: 's', mutator: () => after(10, 1) }).mutate();
      await vi.advanceTimersByTimeAsync(9);
      expect(track).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('runs onMutate of a queued mutation at once', async () => {
      const log: string[] = [];
      void slow(log, 'a', 's').mutate();
      const onMutate = vi.fn();
      void create({ scope: 's', mutator: () => 1, onMutate }).mutate();
      await flush();
      expect(onMutate).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10);
    });

    it('holds the queue while the first mutation waits for the network', async () => {
      environment.goOffline();
      const log: string[] = [];
      void slow(log, 'a', 's').mutate();
      void slow(log, 'b', 's').mutate();
      await vi.advanceTimersByTimeAsync(100);
      expect(log).toEqual([]);
      environment.goOnline();
      await vi.advanceTimersByTimeAsync(20);
      expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
    });

    it('holds the queue while a mutation retries', async () => {
      const log: string[] = [];
      let attempt = 0;
      void create({
        scope: 's',
        retry: 1,
        retryDelay: 50,
        mutator: () => {
          log.push(`a attempt ${++attempt}`);
          return Promise.reject(new Error('x'));
        },
      }).mutate();
      void slow(log, 'b', 's').mutate();
      await vi.advanceTimersByTimeAsync(49);
      expect(log).toEqual(['a attempt 1']);
      await vi.advanceTimersByTimeAsync(11);
      expect(log).toEqual(['a attempt 1', 'a attempt 2', 'b starts', 'b ends']);
    });

    it('does not share a queue between clients', async () => {
      const other = createTestClient().client;
      const log: string[] = [];
      void slow(log, 'a', 's').mutate();
      void new Mutation(other, {
        scope: 's',
        mutator: () => log.push('b starts'),
      }).mutate();
      await flush();
      expect(log).toEqual(['a starts', 'b starts']);
      await vi.advanceTimersByTimeAsync(10);
      other.destroy();
    });

    it('treats an empty scope as a scope', async () => {
      const log: string[] = [];
      void slow(log, 'a', '').mutate();
      void slow(log, 'b', '').mutate();
      await vi.advanceTimersByTimeAsync(20);
      expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
    });
  });

  describe('feed', () => {
    it('numbers the calls of all mutations together', async () => {
      const events = record();
      const first = create({ name: 'first', mutator: () => 1 });
      const second = create({ name: 'second', mutator: () => 2 });
      await first.mutate();
      await second.mutate();
      await first.mutate();
      expect(
        events.filter(({ type }) => type === 'start').map(({ id, name }) => [id, name]),
      ).toEqual([
        [1, 'first'],
        [2, 'second'],
        [3, 'first'],
      ]);
    });

    it('has no name or scope for a mutation that was given none', async () => {
      const events = record();
      await create({ mutator: () => 1 }).mutate();
      expect(events[0]).toMatchObject({ name: undefined, scope: undefined });
    });

    it('says when each call started, not when the event happened', async () => {
      const events = record();
      vi.setSystemTime(5000);
      void create({ mutator: () => after(10, 1) }).mutate();
      await vi.advanceTimersByTimeAsync(10);
      expect(events.map(({ type, startedAt }) => [type, startedAt])).toEqual([
        ['start', 5000],
        ['success', 5000],
      ]);
    });

    it('publishes a failure for every attempt that is retried', async () => {
      const events = record();
      void create({
        mutator: () => Promise.reject(new Error('x')),
        retry: 2,
        retryDelay: 10,
      }).mutate();
      await vi.advanceTimersByTimeAsync(20);
      expect(events.map(({ type, state }) => [type, state.failureCount])).toEqual([
        ['start', 0],
        ['failure', 1],
        ['failure', 2],
        ['error', 2],
      ]);
    });

    it('still publishes a call that is no longer shown', async () => {
      const events = record();
      const mutation = create({ mutator: (ms: number) => after(ms, ms) });
      void mutation.mutate(20);
      void mutation.mutate(10);
      mutation.reset();
      await vi.advanceTimersByTimeAsync(20);
      expect(events.map(({ type, state }) => [type, state.data])).toEqual([
        ['start', undefined],
        ['start', undefined],
        ['success', 10],
        ['success', 20],
      ]);
    });

    it('lists a mutation as running while its callbacks run', async () => {
      void create({ mutator: () => 1, onSuccess: () => after(10, undefined) }).mutate();
      await flush();
      expect(client.mutations.snapshot()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(client.mutations.snapshot()).toEqual([]);
    });

    it('lists nothing once everything has settled, however it went', async () => {
      const failing = create({ mutator: () => Promise.reject(new Error('x')) });
      const working = create({ mutator: () => 1 });
      await Promise.allSettled([failing.mutate(), working.mutate(), failing.mutate()]);
      expect(client.mutations.snapshot()).toEqual([]);
      expect(environment.pending).toBe(0);
    });
  });
});
