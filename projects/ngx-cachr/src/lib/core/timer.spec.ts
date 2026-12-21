import { TestEnvironment } from '../../testing/test-environment';
import { scheduleSafely } from './timer';

describe('scheduleSafely', () => {
  let environment: TestEnvironment;

  beforeEach(() => {
    vi.useFakeTimers();
    environment = new TestEnvironment();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls back once, after the delay', () => {
    const callback = vi.fn();
    scheduleSafely(environment, callback, 100);
    vi.advanceTimersByTime(99);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('returns a function that cancels', () => {
    const callback = vi.fn();
    const cancel = scheduleSafely(environment, callback, 100);
    cancel();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(100);
    expect(callback).not.toHaveBeenCalled();
  });

  it('leaves the waiting to the environment', () => {
    const cancel = vi.fn();
    const schedule = vi.spyOn(environment, 'schedule').mockReturnValue(cancel);
    const callback = (): void => undefined;
    expect(scheduleSafely(environment, callback, 5)).toBe(cancel);
    expect(schedule).toHaveBeenCalledExactlyOnceWith(callback, 5);
  });

  it('still waits for the longest delay that a timer supports', () => {
    const callback = vi.fn();
    scheduleSafely(environment, callback, 2 ** 31 - 1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(2 ** 31 - 2);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it.each([2 ** 31, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, Infinity])(
    'never calls back for a delay of %d, which a timer would end at once',
    (delay) => {
      const schedule = vi.spyOn(environment, 'schedule');
      const callback = vi.fn();
      const cancel = scheduleSafely(environment, callback, delay);
      expect(schedule).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(60_000);
      expect(callback).not.toHaveBeenCalled();
      expect(() => {
        cancel();
        cancel();
      }).not.toThrow();
    },
  );

  it.each([0, -1, -Infinity])('calls back on the next turn for a delay of %d', (delay) => {
    const callback = vi.fn();
    scheduleSafely(environment, callback, delay);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('keeps timers apart', () => {
    const calls: string[] = [];
    const cancelFirst = scheduleSafely(environment, () => calls.push('first'), 10);
    scheduleSafely(environment, () => calls.push('second'), 10);
    scheduleSafely(environment, () => calls.push('never'), Infinity);
    cancelFirst();
    vi.advanceTimersByTime(10);
    expect(calls).toEqual(['second']);
  });
});
