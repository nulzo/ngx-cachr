import { childrenOf, isEditable, preview, toJson, withChild } from './inspect';

class Money {
  amount = 5;
}

describe('inspect', () => {
  it.each([
    ['text', '"text"'],
    ['x'.repeat(100), `"${'x'.repeat(79)}…`],
    [1, '1'],
    [10n, '10n'],
    [true, 'true'],
    [null, 'null'],
    [undefined, 'undefined'],
    [Symbol('s'), 'Symbol(s)'],
    [[1], '1 item'],
    [[1, 2], '2 items'],
    [{ a: 1 }, '1 key'],
    [Object.create(null), '0 keys'],
    [new Money(), 'Money with 1 key'],
    [new Map([[1, 2]]), 'Map of 1 item'],
    [new Set(), 'Set of 0 items'],
    [new Date(0), '1970-01-01T00:00:00.000Z'],
    [new Date(NaN), 'Invalid Date'],
    [new TypeError('x'), 'TypeError: x'],
    [function save() {}, 'ƒ save()'],
    [() => {}, 'ƒ anonymous()'],
  ])('previews %o', (value, expected) => {
    expect(preview(value)).toBe(expected);
  });

  it('lists the parts of containers', () => {
    const parts = (value: unknown): unknown =>
      childrenOf(value)?.map(({ label, value }) => [label, value]);
    expect(parts(['a'])).toEqual([['0', 'a']]);
    expect(parts({ a: 1 })).toEqual([['a', 1]]);
    expect(parts(new Set(['a']))).toEqual([['0', 'a']]);
    expect(parts(new Map([[{ id: 1 }, 'a']]))).toEqual([['1 key', 'a']]);
    const error = Object.assign(new Error('x', { cause: 'y' }), { code: 1, message: 'x' });
    expect(parts(error)).toEqual([
      ['name', 'Error'],
      ['message', 'x'],
      ['cause', 'y'],
      ['code', 1],
    ]);
    for (const leaf of ['text', 1, null, undefined, new Date()])
      expect(parts(leaf)).toBe(undefined);
  });

  it('replaces parts without changing the original', () => {
    const list = ['a', 'b'];
    const object = { a: 1, b: 2 };
    expect(withChild(list, 1, 'c')).toEqual(['a', 'c']);
    expect(withChild(object, 'b', 3)).toEqual({ a: 1, b: 3 });
    expect([list, object]).toEqual([['a', 'b'], { a: 1, b: 2 }]);
  });

  it('only edits what it can copy faithfully', () => {
    expect([[], {}, Object.create(null)].every(isEditable)).toBe(true);
    expect([new Money(), new Map(), new Date(), null, 'x'].some(isEditable)).toBe(false);
  });

  it('gives up on values that are not JSON', () => {
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    expect(toJson({ a: 1 }, 2)).toBe('{\n  "a": 1\n}');
    expect(toJson(cycle)).toBeUndefined();
    expect(toJson(1n)).toBeUndefined();
  });
});
