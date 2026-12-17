import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import { Mutation, type MutationOptions } from './mutation';
import type { MutationEvent } from './mutation-cache';
import type { QueryClient } from './query-client';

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
