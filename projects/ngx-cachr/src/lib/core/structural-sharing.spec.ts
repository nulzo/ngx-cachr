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

/** A small seeded generator, so that failures can be reproduced. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEAVES = ['a', 'b', '', 0, 1, 2.5, true, false, null, undefined];

function randomValue(random: () => number, depth = 0): unknown {
  const kind = depth > 3 ? 0 : Math.floor(random() * 4);
  if (kind === 1) {
    return Array.from({ length: Math.floor(random() * 4) }, () => randomValue(random, depth + 1));
  }
  if (kind === 2) {
    const names = ['x', 'y', 'z', 'w'].filter(() => random() < 0.6);
    return Object.fromEntries(names.map((name) => [name, randomValue(random, depth + 1)]));
  }
  return LEAVES[Math.floor(random() * LEAVES.length)];
}

type Container = Record<string, unknown>;

const isContainer = (value: unknown): value is Container =>
  typeof value === 'object' && value !== null;

function isEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isContainer(a) || !isContainer(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const names = Object.keys(a);
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => Object.hasOwn(b, name) && isEqual(a[name], b[name]))
  );
}

/** Wherever the two values are equal, the result must be the previous one. */
function expectShared(previous: unknown, next: unknown, result: unknown): void {
  if (!isContainer(previous) || !isContainer(next) || !isContainer(result)) return;
  if (isEqual(previous, next)) {
    expect(result).toBe(previous);
  } else if (Array.isArray(previous) === Array.isArray(next)) {
    for (const name of Object.keys(next)) expectShared(previous[name], next[name], result[name]);
  }
}

describe('shareStructure: values', () => {
  it.each([
    [1, 2],
    ['a', 'b'],
    [true, false],
    [null, undefined],
    [undefined, null],
    [0, ''],
    [1, { a: 1 }],
    [{ a: 1 }, 1],
    [[1], 'text'],
    [undefined, [1]],
  ])('replaces %j by %j', (previous, next) => {
    expect(shareStructure(previous, next)).toBe(next);
  });

  it('returns the same value when it is given twice', () => {
    const value = { a: [1] };
    expect(shareStructure(value, value)).toBe(value);
    expect(shareStructure(NaN, NaN)).toBeNaN();
  });

  it('returns the new value if there was none before', () => {
    const next = { a: [1, { b: 2 }] };
    expect(shareStructure(undefined, next)).toBe(next);
    expect(shareStructure(null, next)).toBe(next);
  });

  it('never returns a list for an object, or an object for a list', () => {
    expect(shareStructure([1, 2], { 0: 1, 1: 2 })).toEqual({ 0: 1, 1: 2 });
    expect(Array.isArray(shareStructure({ 0: 1, length: 1 }, [1]))).toBe(true);
  });

  it('keeps the previous reference for equal empty containers', () => {
    const list: unknown[] = [];
    const object = {};
    expect(shareStructure(list, [])).toBe(list);
    expect(shareStructure(object, {})).toBe(object);
  });

  it('keeps the previous reference when only the property order differs', () => {
    const previous = { a: 1, b: { c: 2, d: 3 } };
    expect(shareStructure(previous, { b: { d: 3, c: 2 }, a: 1 })).toBe(previous);
  });
});

describe('shareStructure: objects', () => {
  it('notices a property that was removed', () => {
    const previous = { a: { x: 1 }, b: 2 };
    const result = shareStructure(previous, { a: { x: 1 } });
    expect(result).toEqual({ a: { x: 1 } });
    expect(result).not.toBe(previous);
    expect(result.a).toBe(previous.a);
  });

  it('notices a property that was added', () => {
    const previous = { a: { x: 1 } };
    const result = shareStructure(previous, { a: { x: 1 }, b: 2 });
    expect(result).toEqual({ a: { x: 1 }, b: 2 });
    expect(result.a).toBe(previous.a);
  });

  it('notices a property that was renamed, although the count is the same', () => {
    const previous = { a: 1 };
    const result = shareStructure(previous, { b: 1 });
    expect(result).toEqual({ b: 1 });
    expect('a' in result).toBe(false);
  });

  it('notices a property that became undefined, or stopped being so', () => {
    expect(shareStructure({ a: 1 }, { a: undefined })).toEqual({ a: undefined });
    const previous = { a: undefined };
    expect(shareStructure(previous, { a: 1 })).toEqual({ a: 1 });
    expect(shareStructure(previous, { a: undefined })).toBe(previous);
  });

  it('keeps references below a parent that changed, at any depth', () => {
    const previous = { user: { profile: { name: 'Ada', tags: ['a', 'b'] }, visits: 1 } };
    const result = shareStructure(previous, {
      user: { profile: { name: 'Ada', tags: ['a', 'b'] }, visits: 2 },
    });
    expect(result).not.toBe(previous);
    expect(result.user).not.toBe(previous.user);
    expect(result.user.profile).toBe(previous.user.profile);
    expect(result.user.profile.tags).toBe(previous.user.profile.tags);
  });

  it('keeps the references of objects without a prototype', () => {
    const bare = (properties: object): object =>
      Object.assign(Object.create(null) as object, properties);
    const previous = bare({ a: { b: 1 } });
    expect(shareStructure(previous, bare({ a: { b: 1 } }))).toBe(previous);
  });

  it('takes values that are not plain data from the new value, inside plain data', () => {
    const previous = { when: new Date(0), list: [1] };
    const next = { when: new Date(0), list: [1] };
    const result = shareStructure(previous, next);
    expect(result.when).toBe(next.when);
    expect(result.list).toBe(previous.list);
    expect(result).not.toBe(previous);
  });

  it('keeps one and the same instance that both values contain', () => {
    const shared = new Map([['a', 1]]);
    const previous = { shared, count: 1 };
    expect(shareStructure(previous, { shared, count: 1 })).toBe(previous);
  });

  it('keeps an own "__proto__" property of data from JSON', () => {
    const next = JSON.parse('{"__proto__":{"admin":true},"id":1}') as Record<string, unknown>;
    const result = shareStructure({ id: 0 }, next);
    expect(Object.keys(result)).toEqual(Object.keys(next));
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(JSON.stringify(result)).toBe('{"__proto__":{"admin":true},"id":1}');
  });

  it('makes that property an ordinary one', () => {
    const next = JSON.parse('{"__proto__":{"admin":true}}') as Record<string, unknown>;
    const result = shareStructure({ id: 0 }, next);
    expect(Object.getOwnPropertyDescriptor(result, '__proto__')).toEqual({
      value: { admin: true },
      writable: true,
      enumerable: true,
      configurable: true,
    });
  });

  it('returns the previous value if nothing changed, also with a "__proto__" property', () => {
    const json = '{"__proto__":{"admin":true},"id":1}';
    const previous = JSON.parse(json) as Record<string, unknown>;
    expect(shareStructure(previous, JSON.parse(json))).toBe(previous);
  });

  it('reuses the value of a "__proto__" property that did not change', () => {
    const previous = JSON.parse('{"__proto__":{"admin":true},"id":1}') as Record<string, unknown>;
    const next = JSON.parse('{"__proto__":{"admin":true},"id":2}') as Record<string, unknown>;
    const result = shareStructure(previous, next);
    expect(result).not.toBe(previous);
    expect(Object.getOwnPropertyDescriptor(result, '__proto__')?.value).toBe(
      Object.getOwnPropertyDescriptor(previous, '__proto__')?.value,
    );
  });

  it('notices that a "__proto__" property was added', () => {
    const previous = { id: 1 };
    const next = JSON.parse('{"__proto__":{},"id":1}') as Record<string, unknown>;
    const result = shareStructure(previous as Record<string, unknown>, next);
    expect(result).not.toBe(previous);
    expect(Object.keys(result)).toEqual(['__proto__', 'id']);
  });

  it('does not hand out the prototype of all objects as data', () => {
    const next = JSON.parse('{"__proto__":{}}') as Record<string, unknown>;
    const result = shareStructure({}, next);
    const value: unknown = Object.getOwnPropertyDescriptor(result, '__proto__')?.value;
    expect(value).not.toBe(Object.prototype);
    expect(value).toBe(Object.getOwnPropertyDescriptor(next, '__proto__')?.value);
  });

  it.each(['toString', 'constructor', 'hasOwnProperty'])(
    'does not take the inherited "%s" for a previous value',
    (name) => {
      const previous = { id: 1 };
      const result = shareStructure(previous as Record<string, unknown>, { id: 1, [name]: 'x' });
      expect(result).toEqual({ id: 1, [name]: 'x' });
      expect(Object.hasOwn(result, name)).toBe(true);
    },
  );

  it('never changes the prototype of other objects', () => {
    const next = JSON.parse('{"__proto__":{"admin":true}}') as Record<string, unknown>;
    shareStructure({}, next);
    expect(({} as Record<string, unknown>)['admin']).toBeUndefined();
  });
});

describe('shareStructure: lists', () => {
  it('compares items by position', () => {
    const previous = [{ id: 1 }, { id: 2 }];
    const result = shareStructure(previous, [{ id: 2 }, { id: 1 }]);
    expect(result).toEqual([{ id: 2 }, { id: 1 }]);
    expect(result[0]).not.toBe(previous[0]);
    expect(result[0]).not.toBe(previous[1]);
  });

  it('keeps the items before an inserted one, and replaces those after it', () => {
    const previous = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const result = shareStructure(previous, [{ id: 1 }, { id: 9 }, { id: 2 }, { id: 3 }]);
    expect(result[0]).toBe(previous[0]);
    expect(result.slice(1)).toEqual([{ id: 9 }, { id: 2 }, { id: 3 }]);
  });

  it('returns a new empty list when a list was emptied', () => {
    const previous = [1, 2];
    const result = shareStructure(previous, []);
    expect(result).toEqual([]);
    expect(result).not.toBe(previous);
  });

  it('shares nested lists', () => {
    const previous = [
      [1, 2],
      [3, 4],
    ];
    const result = shareStructure(previous, [
      [1, 2],
      [3, 5],
    ]);
    expect(result[0]).toBe(previous[0]);
    expect(result[1]).toEqual([3, 5]);
  });

  it('keeps a large list that did not change', () => {
    const create = (): { id: number; tags: string[] }[] =>
      Array.from({ length: 10_000 }, (_, id) => ({ id, tags: ['a', 'b'] }));
    const previous = create();
    expect(shareStructure(previous, create())).toBe(previous);
  });

  it('replaces one changed item of a large list, and nothing else', () => {
    const create = (): { id: number; name: string }[] =>
      Array.from({ length: 10_000 }, (_, id) => ({ id, name: `item ${id}` }));
    const previous = create();
    const next = create();
    next[5000] = { id: 5000, name: 'renamed' };
    const result = shareStructure(previous, next);
    const replaced = result.filter((item, index) => item !== previous[index]);
    expect(replaced).toEqual([{ id: 5000, name: 'renamed' }]);
  });
});

describe('shareStructure: limits', () => {
  const nest = (depth: number, leaf: unknown): unknown => {
    let value = leaf;
    for (let level = 0; level < depth; level++) value = level % 2 ? [value] : { value };
    return value;
  };
  const leafOf = (value: unknown): unknown => {
    let current = value;
    while (typeof current === 'object' && current !== null) {
      current = Array.isArray(current) ? current[0] : (current as { value: unknown }).value;
    }
    return current;
  };

  it('shares data that is nested deeply', () => {
    const previous = nest(400, 'leaf');
    expect(shareStructure(previous, nest(400, 'leaf'))).toBe(previous);
  });

  it('still returns the new data beyond the depth it compares', () => {
    const result = shareStructure(nest(5000, 'old'), nest(5000, 'new'));
    expect(leafOf(result)).toBe('new');
  });

  it('survives data that refers to itself through a list', () => {
    const cyclic = (): unknown[] => {
      const list: unknown[] = [1];
      list.push({ list });
      return list;
    };
    expect(() => shareStructure(cyclic(), cyclic())).not.toThrow();
  });
});

describe('shareStructure: properties that hold for any data', () => {
  const random = createRandom(20261220);
  const pairs = Array.from({ length: 300 }, () => [randomValue(random), randomValue(random)]);

  it('returns a value equal to the new one', () => {
    for (const [previous, next] of pairs) {
      expect(shareStructure(previous, next)).toStrictEqual(next);
    }
  });

  it('returns the previous value for an equal copy', () => {
    for (const [value] of pairs) {
      expect(shareStructure(value, structuredClone(value))).toBe(value);
    }
  });

  it('changes neither value', () => {
    for (const [previous, next] of pairs) {
      const before = [structuredClone(previous), structuredClone(next)];
      shareStructure(previous, next);
      expect([previous, next]).toStrictEqual(before);
    }
  });

  it('reuses every part of the previous value that is equal in the new one', () => {
    for (const [previous, next] of pairs) {
      expectShared(previous, next, shareStructure(previous, next));
    }
  });

  it('is settled after one pass: sharing again changes nothing', () => {
    for (const [previous, next] of pairs) {
      const result = shareStructure(previous, next);
      expect(shareStructure(result, structuredClone(next))).toBe(result);
    }
  });
});
