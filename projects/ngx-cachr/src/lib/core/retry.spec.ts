import { TestEnvironment } from '../../testing/test-environment';
import { CancelledError } from './errors';
import { runWithRetry, type RetryHooks, type RetryPolicy } from './retry';

describe('runWithRetry', () => {
  let environment: TestEnvironment;
  let controller: AbortController;
  let hooks: { [K in keyof RetryHooks]: ReturnType<typeof vi.fn<RetryHooks[K]>> };

  const run = <T>(attempt: () => T | Promise<T>, policy: Partial<RetryPolicy> = {}): Promise<T> =>
    runWithRetry(attempt, {
      policy: { retry: 3, retryDelay: 10, networkMode: 'online', ...policy },
      signal: controller.signal,
      environment,
      hooks,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    environment = new TestEnvironment();
    controller = new AbortController();
    hooks = {
      onFailure: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
      isAbandoned: vi.fn(() => false),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('makes the first attempt synchronously', () => {
    const attempt = vi.fn(() => 1);
    void run(attempt);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('retries a numeric number of times, then rejects with the last error', async () => {
    let calls = 0;
    const result = run(() => Promise.reject(new Error(`#${++calls}`)), { retry: 2 });
    const expectation = expect(result).rejects.toThrow('#3');
    await vi.runAllTimersAsync();
    await expectation;
    expect(hooks.onFailure.mock.calls.map(([count]) => count)).toEqual([1, 2]);
  });

  it('turns a synchronous throw into a retryable failure', async () => {
    let calls = 0;
    const result = run(() => {
      if (++calls === 1) throw new Error('sync');
      return 'ok';
    });
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe('ok');
  });

  it('lets predicates decide, counting earlier failures from zero', async () => {
    const retry = vi.fn((failureCount: number) => failureCount < 1);
    const retryDelay = vi.fn(() => 5);
    const result = run(() => Promise.reject(new Error('x')), { retry, retryDelay });
    const expectation = expect(result).rejects.toThrow('x');
    await vi.runAllTimersAsync();
    await expectation;
    expect(retry.mock.calls.map(([count]) => count)).toEqual([0, 1]);
    expect(retryDelay).toHaveBeenCalledTimes(1);
  });

  it('waits for the delay between attempts', async () => {
    const attempt = vi.fn(() => Promise.reject(new Error('x')));
    run(attempt, { retry: true, retryDelay: 100 }).catch(() => {});
    await vi.advanceTimersByTimeAsync(99);
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempt).toHaveBeenCalledTimes(2);
    controller.abort();
  });

  it('stops retrying and clears its timer when aborted', async () => {
    const attempt = vi.fn(() => Promise.reject(new Error('x')));
    const result = run(attempt, { retry: true });
    const expectation = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await expectation;
    expect(vi.getTimerCount()).toBe(0);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('notices being aborted by its own failure hook', async () => {
    const attempt = vi.fn(() => Promise.reject(new Error('x')));
    hooks.onFailure.mockImplementation(() => {
      controller.abort();
    });
    await expect(run(attempt)).rejects.toThrow(/abort/i);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up with the last error once abandoned', async () => {
    const attempt = vi.fn(() => Promise.reject(new Error('x')));
    const result = run(attempt, { retry: true });
    const expectation = expect(result).rejects.toThrow('x');
    await vi.advanceTimersByTimeAsync(0);
    hooks.isAbandoned.mockReturnValue(true);
    await vi.runAllTimersAsync();
    await expectation;
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  describe('when offline', () => {
    beforeEach(() => {
      environment.goOffline();
    });

    it('waits for the network before the first attempt', async () => {
      const attempt = vi.fn(() => 'ok');
      const result = run(attempt);
      expect(attempt).not.toHaveBeenCalled();
      expect(hooks.onPause).toHaveBeenCalledTimes(1);
      environment.goOnline();
      await expect(result).resolves.toBe('ok');
      expect(hooks.onResume).toHaveBeenCalledTimes(1);
    });

    it('attempts immediately in "always" mode', async () => {
      await expect(run(() => 'ok', { networkMode: 'always' })).resolves.toBe('ok');
      expect(hooks.onPause).not.toHaveBeenCalled();
    });

    it('attempts once, then waits, in "offlineFirst" mode', async () => {
      let calls = 0;
      const result = run(() => (++calls === 1 ? Promise.reject(new Error('x')) : 'ok'), {
        networkMode: 'offlineFirst',
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(calls).toBe(1);
      expect(hooks.onPause).toHaveBeenCalledTimes(1);
      environment.goOnline();
      await expect(result).resolves.toBe('ok');
    });

    it('can be aborted while waiting', async () => {
      const result = run(() => 'ok');
      const expectation = expect(result).rejects.toThrow();
      controller.abort();
      await expectation;
      expect(hooks.onResume).not.toHaveBeenCalled();
    });
  });
});

describe('runWithRetry: policies and bookkeeping', () => {
  let environment: TestEnvironment;
  let controller: AbortController;
  let hooks: { [K in keyof RetryHooks]: ReturnType<typeof vi.fn<RetryHooks[K]>> };

  const run = <T>(attempt: () => T | Promise<T>, policy: Partial<RetryPolicy> = {}): Promise<T> =>
    runWithRetry(attempt, {
      policy: { retry: 3, retryDelay: 10, networkMode: 'online', ...policy },
      signal: controller.signal,
      environment,
      hooks,
    });
  const failing = (): ReturnType<typeof vi.fn<() => Promise<never>>> =>
    vi.fn(() => Promise.reject(new Error('x')));

  beforeEach(() => {
    vi.useFakeTimers();
    environment = new TestEnvironment();
    controller = new AbortController();
    hooks = {
      onFailure: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
      isAbandoned: vi.fn(() => false),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves with a value that is not a promise', async () => {
    await expect(run(() => 'sync')).resolves.toBe('sync');
    await expect(run(() => undefined)).resolves.toBeUndefined();
  });

  it('calls no hook when the first attempt succeeds', async () => {
    await run(() => 1);
    expect(hooks.onFailure).not.toHaveBeenCalled();
    expect(hooks.onPause).not.toHaveBeenCalled();
    expect(hooks.onResume).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, 0, -1, NaN])('makes one attempt when retry is %s', async (retry) => {
    const attempt = failing();
    await expect(run(attempt, { retry })).rejects.toThrow('x');
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(hooks.onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('makes one attempt more than the number of retries', async () => {
    const attempt = failing();
    const result = run(attempt, { retry: 5 });
    const expectation = expect(result).rejects.toThrow('x');
    await vi.runAllTimersAsync();
    await expectation;
    expect(attempt).toHaveBeenCalledTimes(6);
  });

  it('keeps retrying when retry is true, until an attempt succeeds', async () => {
    let calls = 0;
    const result = run(() => (++calls < 50 ? Promise.reject(new Error('x')) : 'finally'), {
      retry: true,
    });
    await vi.advanceTimersByTimeAsync(49 * 10);
    await expect(result).resolves.toBe('finally');
    expect(hooks.onFailure).toHaveBeenCalledTimes(49);
  });

  it('gives the failure count and the error to the hooks and the policy', async () => {
    const errors = [new Error('first'), new Error('second'), new Error('third')];
    let calls = 0;
    const retry = vi.fn(() => true);
    const retryDelay = vi.fn(() => 10);
    const result = run(() => (calls < 3 ? Promise.reject(errors[calls++]) : 'ok'), {
      retry,
      retryDelay,
    });
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe('ok');
    const expected = errors.map((error, index) => [index, error]);
    expect(retry.mock.calls).toEqual(expected);
    expect(retryDelay.mock.calls).toEqual(expected);
    expect(hooks.onFailure.mock.calls).toEqual(errors.map((error, index) => [index + 1, error]));
  });

  it('retries with whatever the attempt rejects with, even if it is not an error', async () => {
    let calls = 0;
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- on purpose
    const result = run(() => (++calls === 1 ? Promise.reject('text') : 'ok'));
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe('ok');
    expect(hooks.onFailure).toHaveBeenCalledWith(1, 'text');
  });

  it('still waits for a timer when the delay is 0', async () => {
    const attempt = failing();
    run(attempt, { retry: 1, retryDelay: 0 }).catch(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('never retries a cancelled fetch, whatever the policy', async () => {
    const attempt = vi.fn(() => Promise.reject(new CancelledError()));
    await expect(run(attempt, { retry: true })).rejects.toBeInstanceOf(CancelledError);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(hooks.onFailure).not.toHaveBeenCalled();
  });

  it('does not ask the policy once it is abandoned', async () => {
    const retry = vi.fn(() => true);
    hooks.isAbandoned.mockReturnValue(true);
    await expect(run(failing(), { retry })).rejects.toThrow('x');
    expect(retry).not.toHaveBeenCalled();
    expect(hooks.onFailure).not.toHaveBeenCalled();
  });

  it('gives up after the delay if it was abandoned in the meantime', async () => {
    const attempt = failing();
    const result = run(attempt, { retry: true, retryDelay: 100 });
    const expectation = expect(result).rejects.toThrow('x');
    await vi.advanceTimersByTimeAsync(50);
    hooks.isAbandoned.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(50);
    await expectation;
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(hooks.onFailure).toHaveBeenCalledTimes(1);
  });

  it('rejects with the reason of the abort, not with a failure that came later', async () => {
    let fail = (): void => undefined;
    const attempt = (): Promise<never> =>
      new Promise((_, reject) => {
        fail = () => {
          reject(new Error('too late'));
        };
      });
    const result = run(attempt, { retry: true });
    const expectation = expect(result).rejects.toThrow(/abort/i);
    controller.abort();
    fail();
    await expectation;
    expect(hooks.onFailure).not.toHaveBeenCalled();
  });

  it('rejects with a custom abort reason', async () => {
    const reason = new Error('replaced');
    const result = run(failing(), { retry: true });
    const expectation = expect(result).rejects.toBe(reason);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(reason);
    await expectation;
  });

  it('resolves with a result that arrives after the abort', async () => {
    const result = run(() => new Promise<string>((resolve) => setTimeout(resolve, 10, 'late')));
    controller.abort();
    await vi.advanceTimersByTimeAsync(10);
    await expect(result).resolves.toBe('late');
  });

  describe('network', () => {
    it('does not listen for the connection while online', async () => {
      const listeners = environment.listenerCount;
      await run(() => 1);
      expect(environment.listenerCount).toBe(listeners);
    });

    it('stops listening for the connection once it is back', async () => {
      environment.goOffline();
      const result = run(() => 'ok');
      expect(environment.listenerCount).toBe(1);
      environment.goOnline();
      await expect(result).resolves.toBe('ok');
      expect(environment.listenerCount).toBe(0);
    });

    it('stops listening for the connection when aborted', async () => {
      environment.goOffline();
      const result = run(() => 'ok');
      const expectation = expect(result).rejects.toThrow();
      controller.abort();
      await expectation;
      expect(environment.listenerCount).toBe(0);
    });

    it('waits again if the connection is lost between two attempts', async () => {
      let calls = 0;
      const result = run(() => (++calls === 1 ? Promise.reject(new Error('x')) : 'ok'));
      await vi.advanceTimersByTimeAsync(5);
      environment.goOffline();
      await vi.advanceTimersByTimeAsync(1000);
      expect(calls).toBe(1);
      expect(hooks.onPause).toHaveBeenCalledTimes(1);
      environment.goOnline();
      await expect(result).resolves.toBe('ok');
      expect(hooks.onResume).toHaveBeenCalledTimes(1);
    });

    it('pauses once per interruption, however often the connection flaps', async () => {
      environment.goOffline();
      const attempt = vi.fn(() => 'ok');
      const result = run(attempt);
      environment.goOnline();
      environment.goOffline();
      environment.goOnline();
      await expect(result).resolves.toBe('ok');
      expect(hooks.onPause).toHaveBeenCalledTimes(1);
      expect(hooks.onResume).toHaveBeenCalledTimes(1);
      expect(attempt).toHaveBeenCalledTimes(1);
    });

    it('retries without waiting for the connection in "always" mode', async () => {
      environment.goOffline();
      let calls = 0;
      const result = run(() => (++calls < 3 ? Promise.reject(new Error('x')) : 'ok'), {
        networkMode: 'always',
      });
      await vi.runAllTimersAsync();
      await expect(result).resolves.toBe('ok');
      expect(hooks.onPause).not.toHaveBeenCalled();
      expect(environment.listenerCount).toBe(0);
    });

    it('never pauses in "offlineFirst" mode while the connection holds', async () => {
      let calls = 0;
      const result = run(() => (++calls < 3 ? Promise.reject(new Error('x')) : 'ok'), {
        networkMode: 'offlineFirst',
      });
      await vi.runAllTimersAsync();
      await expect(result).resolves.toBe('ok');
      expect(hooks.onPause).not.toHaveBeenCalled();
    });

    it('rejects without an attempt when aborted before it could start', async () => {
      environment.goOffline();
      controller.abort();
      const attempt = vi.fn(() => 'ok');
      await expect(run(attempt)).rejects.toThrow(/abort/i);
      expect(attempt).not.toHaveBeenCalled();
      expect(environment.listenerCount).toBe(0);
    });
  });
});
