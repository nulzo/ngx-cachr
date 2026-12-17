import { shareStructure } from './structural-sharing';

describe('shareStructure', () => {
  it('returns the previous reference when nothing changed', () => {
    const previous = { a: [1, { b: 2 }], c: null };
    expect(shareStructure(previous, { a: [1, { b: 2 }], c: null })).toBe(previous);
  });

  it('keeps unchanged branches and replaces changed ones', () => {
    const previous = { same: { x: 1 }, changed: { y: 1 } };
    const result = shareStructure(previous, { same: { x: 1 }, changed: { y: 2 } });
    expect(result).toEqual({ same: { x: 1 }, changed: { y: 2 } });
    expect(result.same).toBe(previous.same);
    expect(result.changed).not.toBe(previous.changed);
  });

  it('keeps unchanged list items when the list grows or shrinks', () => {
    const previous = [{ id: 1 }, { id: 2 }];
    const grown = shareStructure(previous, [{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(grown).toHaveLength(3);
    expect(grown[0]).toBe(previous[0]);
    const shrunk = shareStructure(previous, [{ id: 1 }]);
    expect(shrunk).toEqual([{ id: 1 }]);
    expect(shrunk[0]).toBe(previous[0]);
  });

  it('tells a missing property from an undefined one', () => {
    const result = shareStructure({ a: 1 }, { b: undefined });
    expect(result).toEqual({ b: undefined });
    expect('b' in result).toBe(true);
  });

  it('does not mutate either input', () => {
    const previous = Object.freeze({ a: Object.freeze({ b: 1 }) });
    const next = Object.freeze({ a: Object.freeze({ b: 2 }) });
    expect(shareStructure(previous, next)).toEqual({ a: { b: 2 } });
  });

  it('never merges values that are not plain data', () => {
    const next = new Date(0);
    expect(shareStructure(new Date(0), next)).toBe(next);
    const map = new Map([[1, 1]]);
    expect(shareStructure(new Map([[1, 1]]), map)).toBe(map);
    const list = [1];
    expect(shareStructure({ 0: 1 }, list)).toBe(list);
  });

  it('survives cyclic data', () => {
    const cyclic = (): Record<string, unknown> => {
      const value: Record<string, unknown> = {};
      value['self'] = value;
      return value;
    };
    expect(() => shareStructure(cyclic(), cyclic())).not.toThrow();
  });
});
