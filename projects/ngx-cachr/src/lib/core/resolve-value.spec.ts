import { resolveValue } from './resolve-value';

describe('resolveValue', () => {
  it.each([1, 'text', true, null, undefined, 0, '', false])(
    'returns the value %j as it is',
    (value) => {
      expect(resolveValue<unknown, string>(value, 'argument')).toBe(value);
    },
  );

  it('returns objects and arrays by reference', () => {
    const object = { a: 1 };
    const list = [1];
    expect(resolveValue(object, undefined)).toBe(object);
    expect(resolveValue(list, undefined)).toBe(list);
  });

  it('calls a function with the argument, and returns its result', () => {
    const compute = vi.fn((count: number) => count * 2);
    expect(resolveValue(compute, 21)).toBe(42);
    expect(compute).toHaveBeenCalledExactlyOnceWith(21);
  });

  it('passes on a falsy argument and a falsy result', () => {
    const compute = vi.fn<(count: number | undefined) => number>(() => 0);
    expect(resolveValue(compute, undefined)).toBe(0);
    expect(compute).toHaveBeenCalledWith(undefined);
  });

  it('computes again on every call', () => {
    let count = 0;
    const next = (): number => ++count;
    expect([resolveValue(next, null), resolveValue(next, null)]).toEqual([1, 2]);
  });

  it('lets the function throw', () => {
    const error = new Error('x');
    expect(() =>
      resolveValue(() => {
        throw error;
      }, null),
    ).toThrow(error);
  });
});
