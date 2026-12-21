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

describe('childrenOf', () => {
  const parts = (value: unknown): unknown =>
    childrenOf(value)?.map(({ key, label, value }) => [key, label, value]);

  it('has nothing to show for empty containers', () => {
    for (const empty of [[], {}, new Map(), new Set(), Object.create(null)]) {
      expect(childrenOf(empty)).toEqual([]);
    }
  });

  it.each([
    ['text'],
    [0],
    [true],
    [10n],
    [Symbol('s')],
    [null],
    [undefined],
    [new Date(0)],
    [() => 1],
  ])('treats %o as a leaf', (leaf) => {
    expect(childrenOf(leaf)).toBeUndefined();
  });

  it('keeps nested values as they are, for the next level', () => {
    const inner = { b: [1] };
    expect(childrenOf({ a: inner })![0].value).toBe(inner);
    expect(childrenOf([inner])![0].value).toBe(inner);
  });

  it('numbers the entries of a map, and labels them by their key', () => {
    const key = { id: 1 };
    const map = new Map<unknown, unknown>([
      ['a', 1],
      [2, 'b'],
      [key, null],
      [null, undefined],
    ]);
    expect(parts(map)).toEqual([
      [0, '"a"', 1],
      [1, '2', 'b'],
      [2, '1 key', null],
      [3, 'null', undefined],
    ]);
  });

  it('numbers the items of lists and sets', () => {
    expect(parts(['a', 'b'])).toEqual([
      [0, '0', 'a'],
      [1, '1', 'b'],
    ]);
    expect(parts(new Set(['a', 'b']))).toEqual([
      [0, '0', 'a'],
      [1, '1', 'b'],
    ]);
  });

  it('shows the fields of an error, which are not enumerable', () => {
    expect(parts(new RangeError('too far'))).toEqual([
      ['name', 'name', 'RangeError'],
      ['message', 'message', 'too far'],
    ]);
    expect(parts(new Error('x', { cause: null }))).toContainEqual(['cause', 'cause', null]);
  });

  it('shows a field of an error once, also if it was assigned', () => {
    const error = Object.assign(new Error('original'), { name: 'Custom', status: 404 });
    expect(parts(error)).toEqual([
      ['name', 'name', 'Custom'],
      ['message', 'message', 'original'],
      ['status', 'status', 404],
    ]);
  });

  it('shows the own properties of other objects', () => {
    class Point {
      x = 1;
      get length(): number {
        return this.x;
      }
    }
    expect(parts(new Point())).toEqual([['x', 'x', 1]]);
    expect(parts(Object.assign(Object.create(null), { a: 1 }))).toEqual([['a', 'a', 1]]);
    expect(parts(new Uint8Array([7, 8]))).toEqual([
      ['0', '0', 7],
      ['1', '1', 8],
    ]);
    expect(parts({ [Symbol('hidden')]: 1, shown: 2 })).toEqual([['shown', 'shown', 2]]);
  });
});

describe('preview', () => {
  it('shortens text beyond 80 characters, quotes included', () => {
    const fits = 'x'.repeat(78);
    expect(preview(fits)).toBe(`"${fits}"`);
    expect(preview(`${fits}x`)).toBe(`"${fits}x…`);
    expect(preview(`${fits}x`)).toHaveLength(81);
  });

  it('escapes text, so that it stays on one line', () => {
    expect(preview('a\n"b"')).toBe('"a\\n\\"b\\""');
    expect(preview('')).toBe('""');
  });

  it('shortens long error messages', () => {
    const text = preview(new Error('m'.repeat(200)));
    expect(text).toBe(`Error: ${'m'.repeat(73)}…`);
  });

  it.each([
    [NaN, 'NaN'],
    [-0, '0'],
    [Infinity, 'Infinity'],
    [-1.5, '-1.5'],
    [false, 'false'],
  ])('writes %s as it is', (value, expected) => {
    expect(preview(value)).toBe(expected);
  });

  it('counts only the top level of nested values', () => {
    expect(preview([[1, 2], [3]])).toBe('2 items');
    expect(preview({ a: { b: 1, c: 2 } })).toBe('1 key');
    expect(preview([])).toBe('0 items');
  });

  it('names the class of an object, if it has one', () => {
    class Bag extends Set<number> {}
    class Lookup extends Map<string, number> {}
    expect(preview(new Bag([1]))).toBe('Bag of 1 item');
    expect(preview(new Lookup())).toBe('Lookup of 0 items');
    expect(preview(new Uint8Array(2))).toBe('Uint8Array with 2 keys');
    expect(
      preview(
        new (class {
          amount = 5;
        })(),
      ),
    ).toBe('Object with 1 key');
    expect(preview(Object.create({ inherited: 1 }))).toBe('Object with 0 keys');
    expect(preview(Object.assign(Object.create({}), { constructor: 5 }))).toBe('Object with 1 key');
  });

  it('names functions of every kind', () => {
    const arrow = (): void => {};
    expect(preview(arrow)).toBe('ƒ arrow()');
    expect(preview(async function load() {})).toBe('ƒ load()');
    expect(
      preview(
        class User {
          name = 'Ada';
        },
      ),
    ).toBe('ƒ User()');
  });
});

describe('isEditable', () => {
  it('accepts lists and object literals', () => {
    for (const value of [[], [1], {}, { a: 1 }, Object.create(null), JSON.parse('{"a":[]}')]) {
      expect(isEditable(value)).toBe(true);
    }
  });

  it('rejects everything else', () => {
    const values = [
      new Map(),
      new Set(),
      new Date(),
      new Error('x'),
      new Uint8Array(1),
      new Money(),
      Object.create({}),
      () => 1,
      'text',
      1,
      true,
      null,
      undefined,
    ];
    for (const value of values) expect(isEditable(value)).toBe(false);
  });
});

describe('withChild', () => {
  it('accepts the index of a list as text', () => {
    expect(withChild(['a', 'b'], '1', 'c')).toEqual(['a', 'c']);
  });

  it('extends a list for an index beyond its end', () => {
    const result = withChild(['a'], 2, 'c') as unknown[];
    expect(result).toHaveLength(3);
    expect(result[2]).toBe('c');
    expect(1 in result).toBe(false);
  });

  it('adds a property that an object does not have yet', () => {
    const object = { a: 1 };
    expect(withChild(object, 'b', 2)).toEqual({ a: 1, b: 2 });
    expect(object).toEqual({ a: 1 });
  });

  it('keeps the other parts by reference', () => {
    const kept = { deep: true };
    const list = withChild([kept, 'b'], 1, 'c') as unknown[];
    const object = withChild({ kept, b: 1 }, 'b', 2) as { kept: unknown };
    expect(list[0]).toBe(kept);
    expect(object.kept).toBe(kept);
  });

  it('always returns a copy', () => {
    const list = ['a'];
    const object = { a: 1 };
    expect(withChild(list, 0, 'a')).not.toBe(list);
    expect(withChild(object, 'a', 1)).not.toBe(object);
    expect(Array.isArray(withChild(list, 0, 'b'))).toBe(true);
  });

  it('can set a property named __proto__ without touching the prototype', () => {
    const result = withChild({ a: 1 }, '__proto__', { polluted: true });
    expect(Object.keys(result)).toEqual(['a', '__proto__']);
    expect((result as { polluted?: boolean }).polluted).toBeUndefined();
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });
});

describe('toJson', () => {
  it('writes compact JSON unless told to indent', () => {
    expect(toJson({ a: [1, { b: null }] })).toBe('{"a":[1,{"b":null}]}');
    expect(toJson([1], 2)).toBe('[\n  1\n]');
    expect(toJson('text')).toBe('"text"');
    expect(toJson(null)).toBe('null');
  });

  it('has nothing to write for values that JSON leaves out', () => {
    expect(toJson(undefined)).toBeUndefined();
    expect(toJson(() => 1)).toBeUndefined();
    expect(toJson(Symbol('s'))).toBeUndefined();
  });

  it('survives values that refuse to be written', () => {
    const broken = {
      toJSON: (): never => {
        throw new Error('no');
      },
    };
    expect(toJson(broken)).toBeUndefined();
    expect(toJson({ nested: { big: 1n } })).toBeUndefined();
  });
});
