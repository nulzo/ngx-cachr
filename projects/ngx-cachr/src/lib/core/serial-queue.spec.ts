import { createDeferred, type Deferred } from './deferred';
import { SerialQueue } from './serial-queue';

/** Lets every promise that is already settled run its continuations. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('SerialQueue', () => {
  let queue: SerialQueue;
  let log: string[];

  /** A task that starts, waits for its gate and ends. */
  const gated = (name: string, gate: Deferred<undefined>) => async (): Promise<string> => {
    log.push(`${name} starts`);
    await gate.promise;
    log.push(`${name} ends`);
    return name;
  };

  beforeEach(() => {
    queue = new SerialQueue();
    log = [];
  });

  it('starts the first task synchronously', () => {
    const task = vi.fn(async () => 1);
    void queue.run('a', task);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('resolves with what the task returns', async () => {
    await expect(queue.run('a', async () => 'result')).resolves.toBe('result');
  });

  it('rejects with what the task rejects with', async () => {
    const error = new Error('x');
    await expect(queue.run('a', () => Promise.reject(error))).rejects.toBe(error);
  });

  it('rejects if the task throws before returning a promise', async () => {
    const error = new Error('sync');
    const broken = (): Promise<number> => {
      throw error;
    };
    await expect(queue.run('a', broken)).rejects.toBe(error);
    await expect(queue.run('a', async () => 1)).resolves.toBe(1);
  });

  it('runs tasks with the same name one after another, in the order they were added', async () => {
    const gates = [
      createDeferred<undefined>(),
      createDeferred<undefined>(),
      createDeferred<undefined>(),
    ];
    const results = Promise.all(
      gates.map((gate, index) => queue.run('a', gated(`task ${index}`, gate))),
    );
    // The later tasks are ready first, but still have to wait.
    gates[2].resolve(undefined);
    gates[1].resolve(undefined);
    await settle();
    expect(log).toEqual(['task 0 starts']);

    gates[0].resolve(undefined);
    await expect(results).resolves.toEqual(['task 0', 'task 1', 'task 2']);
    expect(log).toEqual([
      'task 0 starts',
      'task 0 ends',
      'task 1 starts',
      'task 1 ends',
      'task 2 starts',
      'task 2 ends',
    ]);
  });

  it('runs tasks with different names side by side', async () => {
    const slow = createDeferred<undefined>();
    const fast = createDeferred<undefined>();
    void queue.run('a', gated('slow', slow));
    const second = queue.run('b', gated('fast', fast));
    expect(log).toEqual(['slow starts', 'fast starts']);
    fast.resolve(undefined);
    await expect(second).resolves.toBe('fast');
    expect(log).toEqual(['slow starts', 'fast starts', 'fast ends']);
    slow.resolve(undefined);
  });

  it('continues with the next task after one fails', async () => {
    const failing = queue.run('a', () => Promise.reject(new Error('first')));
    const next = queue.run('a', async () => 'second');
    await expect(failing).rejects.toThrow('first');
    await expect(next).resolves.toBe('second');
  });

  it('does not pass a failure on to the tasks behind it', async () => {
    const results = await Promise.allSettled([
      queue.run('a', () => Promise.reject(new Error('x'))),
      queue.run('a', async () => 1),
      queue.run('a', () => Promise.reject(new Error('y'))),
      queue.run('a', async () => 2),
    ]);
    expect(results.map(({ status }) => status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
  });

  it('accepts a task that is added while another one runs', async () => {
    const gate = createDeferred<undefined>();
    let inner: Promise<string> | undefined;
    const outer = queue.run('a', async () => {
      await Promise.resolve();
      inner = queue.run('a', gated('inner', createResolved()));
      await gate.promise;
      log.push('outer ends');
      return 'outer';
    });
    await settle();
    expect(log).toEqual([]);
    gate.resolve(undefined);
    await expect(outer).resolves.toBe('outer');
    await expect(inner).resolves.toBe('inner');
    expect(log).toEqual(['outer ends', 'inner starts', 'inner ends']);
  });

  it('forgets a name once its tasks are done, so the next one starts at once', async () => {
    await queue.run('a', async () => 1);
    await queue.run('a', () => Promise.reject(new Error('x'))).catch(() => undefined);
    const task = vi.fn(async () => 2);
    void queue.run('a', task);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('is busy with a name from the start of its first task to the end of its last', async () => {
    const [first, second] = [createDeferred<undefined>(), createDeferred<undefined>()];
    expect(queue.isBusy('a')).toBe(false);
    const done = Promise.all([
      queue.run('a', gated('1', first)),
      queue.run('a', gated('2', second)),
    ]);
    expect(queue.isBusy('a')).toBe(true);
    first.resolve(undefined);
    await settle();
    expect(log).toEqual(['1 starts', '1 ends', '2 starts']);
    expect(queue.isBusy('a')).toBe(true);
    second.resolve(undefined);
    await done;
    expect(queue.isBusy('a')).toBe(false);
  });

  it('is busy with one name only', () => {
    void queue.run('a', () => new Promise<never>(() => undefined));
    expect(queue.isBusy('a')).toBe(true);
    expect(queue.isBusy('b')).toBe(false);
    expect(queue.isBusy('')).toBe(false);
  });

  it('is no longer busy after a task that failed', async () => {
    await queue.run('a', () => Promise.reject(new Error('x'))).catch(() => undefined);
    expect(queue.isBusy('a')).toBe(false);
  });

  it('does not share its queues with another instance', () => {
    const other = new SerialQueue();
    void queue.run('a', () => new Promise<never>(() => undefined));
    const task = vi.fn(async () => 1);
    void other.run('a', task);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('keeps the order of many tasks', async () => {
    const order: number[] = [];
    const tasks = Array.from({ length: 1000 }, (_, index) =>
      queue.run('a', async () => {
        order.push(index);
      }),
    );
    await Promise.all(tasks);
    expect(order).toEqual(Array.from({ length: 1000 }, (_, index) => index));
  });
});

function createResolved(): Deferred<undefined> {
  const deferred = createDeferred<undefined>();
  deferred.resolve(undefined);
  return deferred;
}
