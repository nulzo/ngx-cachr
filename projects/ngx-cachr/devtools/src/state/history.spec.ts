import { History } from './history';

describe('History', () => {
  const filled = (limit: number, count: number): History<number> => {
    const history = new History<number>(limit);
    for (let i = 1; i <= count; i++) history.add(i);
    return history;
  };

  it('starts empty', () => {
    expect(new History<number>(3).items).toEqual([]);
  });

  it('keeps everything up to the limit', () => {
    expect(filled(3, 2).items).toEqual([1, 2]);
    expect(filled(3, 3).items).toEqual([1, 2, 3]);
    expect(filled(3, 4).items).toEqual([2, 3, 4]);
  });

  it('can keep a single item', () => {
    const history = new History<string>(1);
    history.add('a');
    history.add('b');
    expect(history.items).toEqual(['b']);
  });

  it('stays correct across many rounds of trimming', () => {
    const history = new History<number>(500);
    for (let i = 1; i <= 10_250; i++) history.add(i);
    expect(history.items).toHaveLength(500);
    expect(history.items[0]).toBe(9751);
    expect(history.items.at(-1)).toBe(10_250);
  });

  it('returns the same list until something changes', () => {
    const history = filled(3, 5);
    const before = history.items;
    expect(history.items).toBe(before);
    history.add(6);
    expect(history.items).not.toBe(before);
    expect(before).toEqual([3, 4, 5]);
  });

  it('returns a new list after being cleared', () => {
    const history = filled(3, 2);
    const before = history.items;
    history.clear();
    expect(history.items).toEqual([]);
    expect(history.items).not.toBe(before);
    expect(before).toEqual([1, 2]);
  });

  it('can be used again after being cleared', () => {
    const history = filled(2, 5);
    history.clear();
    history.add(9);
    expect(history.items).toEqual([9]);
  });

  it('keeps items that are equal, or undefined', () => {
    const history = new History<number | undefined>(3);
    history.add(1);
    history.add(1);
    history.add(undefined);
    expect(history.items).toEqual([1, 1, undefined]);
  });

  it('keeps nothing with a limit of zero', () => {
    expect(filled(0, 3).items).toEqual([]);
  });

  it.each([0, -1])('stays empty with a limit of %d, however much is added', (limit) => {
    const history = filled(limit, 1000);
    expect(history.items).toEqual([]);
    history.add(1001);
    expect(history.items).toEqual([]);
  });

  it('keeps everything while there is less than the limit', () => {
    expect(filled(1000, 3).items).toEqual([1, 2, 3]);
    expect(filled(Infinity, 3).items).toEqual([1, 2, 3]);
  });
});
