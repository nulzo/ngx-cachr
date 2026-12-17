import { hashKey, matchesKey } from './key';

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
