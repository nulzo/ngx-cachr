import { hashKey, matchesKey } from './key';
import type { CacheKey } from './types';

describe('hashKey', () => {
  it('treats a scalar key as a one-element key', () => {
    expect(hashKey('user')).toBe(hashKey(['user']));
    expect(hashKey(1)).toBe(hashKey([1]));
  });

  it.each([
    [['a', 'b'], ['a:b']],
    [['a', 'b'], ['a,b']],
    [[1], ['1']],
    [[null], ['null']],
    [[true], ['true']],
    [[['a'], 'b'], [['a', 'b']]],
    [[{ a: 1 }], [{ a: '1' }]],
  ])('keeps %j and %j apart', (left, right) => {
    expect(hashKey(left)).not.toBe(hashKey(right));
  });

  it('ignores object property order at every depth', () => {
    expect(hashKey(['list', { page: 1, sort: { by: 'name', dir: 'asc' } }])).toBe(
      hashKey(['list', { sort: { dir: 'asc', by: 'name' }, page: 1 }]),
    );
  });

  it('ignores undefined object properties', () => {
    expect(hashKey(['list', { page: 1, filter: undefined }])).toBe(hashKey(['list', { page: 1 }]));
  });

  it('produces JSON that parses back to the key', () => {
    const key = ['a"b', 1, null, true, { nested: ['x'] }];
    expect(JSON.parse(hashKey(key))).toEqual(key);
  });

  it('hashes dates by value', () => {
    expect(hashKey([new Date(0)])).toBe(hashKey([new Date(0)]));
    expect(hashKey([new Date(0)])).not.toBe(hashKey([new Date(1)]));
  });

  it.each([
    ['Map', new Map([[1, 2]])],
    ['Set', new Set([1])],
    ['function', () => 1],
    ['symbol', Symbol('s')],
    ['bigint', 1n],
  ])('rejects a %s, which would silently collide', (_, part) => {
    expect(() => hashKey(['k', part])).toThrow(/cache key/i);
  });
});

describe('matchesKey', () => {
  it.each([
    [['user', 1, 'posts'], ['user']],
    [
      ['user', 1, 'posts'],
      ['user', 1],
    ],
    [['user', 1], 'user'],
    [
      ['list', { page: 1, sort: 'asc' }],
      ['list', { page: 1 }],
    ],
    [['a'], []],
    [[new Date(0)], [new Date(0)]],
  ])('%j matches prefix %j', (key, prefix) => {
    expect(matchesKey(key, prefix)).toBe(true);
  });

  it.each([
    [['user'], ['user', 1]],
    [
      ['user', 1],
      ['user', '1'],
    ],
    [['users'], ['user']],
    [
      ['list', { page: 1 }],
      ['list', { page: 2 }],
    ],
    [
      ['list', null],
      ['list', { page: 2 }],
    ],
    [
      ['list', ['a']],
      ['list', { 0: 'a' }],
    ],
  ])('%j does not match prefix %j', (key, prefix) => {
    expect(matchesKey(key, prefix)).toBe(false);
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

const LEAVES = ['a', 'b', '', 0, 1, -1, 2.5, true, false, null];

function randomPart(random: () => number, depth: number): unknown {
  const kind = depth > 2 ? 0 : Math.floor(random() * 4);
  if (kind === 1) {
    return Array.from({ length: Math.floor(random() * 3) }, () => randomPart(random, depth + 1));
  }
  if (kind === 2) {
    const names = ['x', 'y', 'z'].filter(() => random() < 0.6);
    return Object.fromEntries(names.map((name) => [name, randomPart(random, depth + 1)]));
  }
  return LEAVES[Math.floor(random() * LEAVES.length)];
}

/** An equal key that is built differently: other property order, and properties that are undefined. */
function rebuild(part: unknown, random: () => number): unknown {
  if (Array.isArray(part)) return part.map((item) => rebuild(item, random));
  if (typeof part !== 'object' || part === null) return part;
  const entries = Object.entries(part).map(([name, value]) => [name, rebuild(value, random)]);
  if (random() < 0.5) entries.reverse();
  if (random() < 0.5) entries.push(['unset', undefined]);
  return Object.fromEntries(entries) as unknown;
}

describe('hashKey: edge cases', () => {
  it('treats undefined and null parts alike', () => {
    expect(hashKey(['products', undefined])).toBe(hashKey(['products', null]));
    expect(hashKey(['products', { category: undefined }])).toBe(hashKey(['products', {}]));
  });

  it('keeps an explicit null property apart from a missing one', () => {
    expect(hashKey(['products', { category: null }])).not.toBe(hashKey(['products', {}]));
  });

  it.each<[CacheKey, string]>([
    [[], '[]'],
    ['', '[""]'],
    [[[]], '[[]]'],
    [[{}], '[{}]'],
    [0, '[0]'],
    [[0, false, null, ''], '[0,false,null,""]'],
  ])('hashes the empty or falsy key %j as %s', (key, expected) => {
    expect(hashKey(key)).toBe(expected);
  });

  it('hashes 0 and -0 alike', () => {
    expect(hashKey([-0])).toBe(hashKey([0]));
  });

  it('keeps the order of list items, but not that of object properties', () => {
    expect(hashKey([['a', 'b']])).not.toBe(hashKey([['b', 'a']]));
    expect(hashKey([{ a: 1, b: 2 }])).toBe(hashKey([{ b: 2, a: 1 }]));
  });

  it('sorts the properties of objects inside lists', () => {
    expect(hashKey(['list', [{ b: 1, a: 2 }]])).toBe('["list",[{"a":2,"b":1}]]');
  });

  it('accepts objects without a prototype', () => {
    const bare = Object.assign(Object.create(null) as object, { page: 1 });
    expect(hashKey(['list', bare])).toBe(hashKey(['list', { page: 1 }]));
  });

  it('escapes quotes, backslashes, line breaks and unicode', () => {
    const key = ['a"b', 'c\\d', 'line\nbreak', 'ünï©ödé 🚀'];
    expect(JSON.parse(hashKey(key))).toEqual(key);
    expect(hashKey(['a"', 'b'])).not.toBe(hashKey(['a', '"b']));
  });

  it('is stable: hashing the parsed hash gives the same hash', () => {
    const hash = hashKey(['list', { sort: { dir: 'asc', by: 'name' }, page: 1 }, new Date(5)]);
    expect(hashKey(JSON.parse(hash) as unknown[])).toBe(hash);
  });

  it('does not change the key', () => {
    const key = Object.freeze(['list', Object.freeze({ b: 1, a: Object.freeze([2, 1]) })]);
    hashKey(key);
    expect(key).toEqual(['list', { b: 1, a: [2, 1] }]);
    expect(Object.keys(key[1] as object)).toEqual(['b', 'a']);
  });

  it.each([
    ['inside an object', { filter: new Map() }],
    ['inside a list', [new Set()]],
    ['deep down', { a: [{ b: { c: () => 1 } }] }],
  ])('rejects an unsupported value %s', (_, part) => {
    expect(() => hashKey(['k', part])).toThrow(/cache key/i);
  });

  it('rejects class instances, whose identity it cannot know', () => {
    class Filter {
      page = 1;
    }
    expect(() => hashKey(['list', new Filter()])).toThrow(TypeError);
  });

  it('names the kind of value it cannot hash', () => {
    expect(() => hashKey(['k', new Map()])).toThrow('[object Map]');
    expect(() => hashKey(['k', Symbol('s')])).toThrow('[object Symbol]');
  });

  it('copes with deeply nested keys', () => {
    let nested: unknown = 'leaf';
    for (let depth = 0; depth < 500; depth++) nested = depth % 2 ? [nested] : { nested };
    expect(() => hashKey(['deep', nested])).not.toThrow();
  });

  it.each([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['Invalid Date', new Date(NaN)],
  ])('rejects %s, which JSON would write as null', (name, part) => {
    expect(() => hashKey(['page', part])).toThrow(TypeError);
    expect(() => hashKey(['page', part])).toThrow(`Unsupported value in a cache key: ${name}.`);
  });

  it.each([
    ['a list', [1, NaN]],
    ['an object', { page: Infinity }],
    ['an object in a list', [{ since: new Date('nonsense') }]],
  ])('rejects a value without a JSON form inside %s', (_, part) => {
    expect(() => hashKey(['list', part])).toThrow(/cache key/i);
  });

  it('rejects such a value as the whole key', () => {
    expect(() => hashKey(NaN)).toThrow('NaN');
  });

  it.each([
    [-0, '[0]'],
    [0.1 + 0.2, '[0.30000000000000004]'],
    [Number.MAX_VALUE, '[1.7976931348623157e+308]'],
    [Number.MIN_VALUE, '[5e-324]'],
    [Number.MIN_SAFE_INTEGER, '[-9007199254740991]'],
    [new Date(0), '["1970-01-01T00:00:00.000Z"]'],
    [new Date(8.64e15), '["+275760-09-13T00:00:00.000Z"]'],
  ])('still accepts %s', (part, hash) => {
    expect(hashKey([part])).toBe(hash);
  });

  it('keeps an own "__proto__" property of an object from JSON', () => {
    const part = JSON.parse('{"__proto__":{"role":"admin"},"id":1}') as object;
    expect(hashKey(['user', part])).toBe('["user",{"__proto__":{"role":"admin"},"id":1}]');
    expect(hashKey(['user', part])).not.toBe(hashKey(['user', { id: 1 }]));
  });

  it('sorts a "__proto__" property like any other, also below the top', () => {
    const first = JSON.parse('{"filter":{"z":1,"__proto__":{"b":1,"a":2}}}') as object;
    const second = JSON.parse('{"filter":{"__proto__":{"a":2,"b":1},"z":1}}') as object;
    expect(hashKey([first])).toBe('[{"filter":{"__proto__":{"a":2,"b":1},"z":1}}]');
    expect(hashKey([second])).toBe(hashKey([first]));
  });

  it('gives a key with a "__proto__" property back when the hash is parsed', () => {
    const key = ['user', JSON.parse('{"__proto__":{"role":"admin"}}') as object];
    const parsed = JSON.parse(hashKey(key)) as CacheKey;
    expect(hashKey(parsed)).toBe(hashKey(key));
  });

  it('never changes the prototype of other objects', () => {
    hashKey([JSON.parse('{"__proto__":{"polluted":true}}') as object]);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('leaves out a "__proto__" property that is undefined, like any other', () => {
    const part = Object.defineProperty({ id: 1 }, '__proto__', {
      value: undefined,
      enumerable: true,
    });
    expect(hashKey([part])).toBe('[{"id":1}]');
  });
});

describe('matchesKey: edge cases', () => {
  it('does not take a number without a JSON form for null', () => {
    expect(() => matchesKey(['page', null], ['page', NaN])).toThrow(/cache key/i);
    expect(() => matchesKey(['page', 1], ['page', Infinity])).toThrow(/cache key/i);
  });

  it('matches a "__proto__" property of a prefix against that of the key', () => {
    const key = [JSON.parse('{"__proto__":{"role":"admin"},"id":1}') as object];
    expect(matchesKey(key, [JSON.parse('{"__proto__":{"role":"admin"}}') as object])).toBe(true);
    expect(matchesKey(key, [JSON.parse('{"__proto__":{"role":"guest"}}') as object])).toBe(false);
  });

  it.each<[CacheKey]>([
    ['user'],
    [0],
    [''],
    [[]],
    [['user', 1, 'posts']],
    [['list', { page: 1, sort: { by: 'name' } }]],
    [['list', [1, [2, 3]], null]],
    [[new Date(0), true, false]],
  ])('%j matches itself', (key) => {
    expect(matchesKey(key, key)).toBe(true);
  });

  it('treats a scalar and a one-element key alike, on both sides', () => {
    expect(matchesKey('user', 'user')).toBe(true);
    expect(matchesKey('user', ['user'])).toBe(true);
    expect(matchesKey(['user'], 'user')).toBe(true);
    expect(matchesKey('user', 'users')).toBe(false);
  });

  it('treats undefined and null alike, as the hash does', () => {
    expect(matchesKey(['products', null], ['products', undefined])).toBe(true);
    expect(matchesKey(['products', undefined], ['products', null])).toBe(true);
  });

  it('ignores undefined properties of the prefix, as the hash does', () => {
    expect(matchesKey(['list', { page: 1 }], ['list', { page: 1, filter: undefined }])).toBe(true);
  });

  it('matches every object with an empty object', () => {
    expect(matchesKey(['list', { page: 1 }], ['list', {}])).toBe(true);
    expect(matchesKey(['list', 'text'], ['list', {}])).toBe(false);
  });

  it('matches nested objects partially', () => {
    const key = ['list', { sort: { by: 'name', dir: 'asc' }, page: 1 }];
    expect(matchesKey(key, ['list', { sort: { by: 'name' } }])).toBe(true);
    expect(matchesKey(key, ['list', { sort: { by: 'date' } }])).toBe(false);
    expect(matchesKey(key, ['list', { sort: { by: 'name', missing: 1 } }])).toBe(false);
  });

  it('does not confuse values of different types', () => {
    expect(matchesKey(['list', 0], ['list', false])).toBe(false);
    expect(matchesKey(['list', 0], ['list', null])).toBe(false);
    expect(matchesKey(['list', ''], ['list', null])).toBe(false);
    expect(matchesKey(['list', 'null'], ['list', null])).toBe(false);
    expect(matchesKey(['list', [1]], ['list', 1])).toBe(false);
    expect(matchesKey(['list', { a: 1 }], ['list', 'a'])).toBe(false);
  });

  it('compares dates by value', () => {
    expect(matchesKey(['day', new Date(1)], ['day', new Date(1)])).toBe(true);
    expect(matchesKey(['day', new Date(1)], ['day', new Date(2)])).toBe(false);
  });

  it('does not match when the prefix is longer than the key', () => {
    expect(matchesKey([], ['user'])).toBe(false);
    expect(matchesKey('user', ['user', 1])).toBe(false);
  });
});

describe('keys: properties that hold for any key', () => {
  const random = createRandom(20261220);
  const keys = Array.from({ length: 300 }, () =>
    Array.from({ length: 1 + Math.floor(random() * 3) }, () => randomPart(random, 0)),
  );

  it('gives equal keys the same hash, however they are built', () => {
    for (const key of keys) {
      expect(hashKey(rebuild(key, random) as unknown[])).toBe(hashKey(key));
    }
  });

  it('round-trips every hash through JSON', () => {
    for (const key of keys) {
      const hash = hashKey(key);
      expect(hashKey(JSON.parse(hash) as unknown[])).toBe(hash);
    }
  });

  it('matches a key with itself, with its start and with nothing', () => {
    for (const key of keys) {
      expect(matchesKey(key, key)).toBe(true);
      expect(matchesKey(key, key.slice(0, -1))).toBe(true);
      expect(matchesKey(key, [])).toBe(true);
    }
  });

  it('matches keys with equal hashes in both directions', () => {
    for (const key of keys) {
      const twin = rebuild(key, random) as unknown[];
      expect(matchesKey(key, twin)).toBe(true);
      expect(matchesKey(twin, key)).toBe(true);
    }
  });

  it('never matches a key with a longer one', () => {
    for (const key of keys) {
      expect(matchesKey(key, [...key, 'more'])).toBe(false);
    }
  });

  it('gives different keys different hashes', () => {
    const hashes = new Map<string, unknown>();
    for (const key of keys) {
      const hash = hashKey(key);
      // Only keys that are equal may share a hash.
      if (hashes.has(hash)) expect(hashes.get(hash)).toEqual(key);
      hashes.set(hash, key);
    }
    expect(hashes.size).toBeGreaterThan(150);
  });
});
