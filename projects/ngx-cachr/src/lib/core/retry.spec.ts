import { TestEnvironment } from '../../testing/test-environment';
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
