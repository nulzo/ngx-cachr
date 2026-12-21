import { createMatcher } from './filter';
import { hashKey } from './key';
import type { CacheKey, EntryIdentity, QueryTarget } from './types';

const entry = (key: CacheKey, tags: readonly string[] = []): EntryIdentity => ({
  key,
  hash: hashKey(key),
  tags,
});

describe('createMatcher', () => {
  const entries = [
    entry('user'),
    entry(['user', 1], ['people']),
    entry(['user', 1, 'posts'], ['posts']),
    entry(['users']),
    entry(['team', 1], ['people', 'teams']),
    entry(['list', { page: 1, sort: 'asc' }]),
  ];
  const select = (target?: QueryTarget): CacheKey[] =>
    entries.filter(createMatcher(target)).map(({ key }) => key);
  const all = entries.map(({ key }) => key);

  it.each<[string, QueryTarget | undefined]>([
    ['no target', undefined],
    ['an empty filter', {}],
    ['an empty key', []],
    ['a filter with an empty key', { key: [] }],
  ])('selects everything with %s', (_, target) => {
    expect(select(target)).toEqual(all);
  });

  describe('by key', () => {
    it('selects the entries below a key, and the key itself', () => {
      expect(select(['user'])).toEqual(['user', ['user', 1], ['user', 1, 'posts']]);
      expect(select(['user', 1])).toEqual([
        ['user', 1],
        ['user', 1, 'posts'],
      ]);
    });

    it('treats a scalar like a one-element key', () => {
      expect(select('user')).toEqual(select(['user']));
      expect(select({ key: 'user' })).toEqual(select(['user']));
    });

    it('compares whole parts, not the start of a string', () => {
      expect(select('use')).toEqual([]);
      expect(select(['users'])).toEqual([['users']]);
    });

    it('matches objects that contain the properties of the target', () => {
      expect(select(['list', { page: 1 }])).toEqual([['list', { page: 1, sort: 'asc' }]]);
      expect(select(['list', { page: 2 }])).toEqual([]);
    });

    it('selects nothing for a key that no entry starts with', () => {
      expect(select(['user', 2])).toEqual([]);
      expect(select(['user', 1, 'posts', 'comments'])).toEqual([]);
    });

    it.each<CacheKey>([0, '', [0], [false], [null]])('tells the falsy key %j apart', (key) => {
      const falsy = [entry(0), entry(''), entry([false]), entry([null])];
      const matches = falsy.filter(createMatcher(key));
      expect(matches.map(({ hash }) => hash)).toEqual([hashKey(key)]);
    });
  });

  describe('exact', () => {
    it('selects only the entry with that key', () => {
      expect(select({ key: ['user', 1], exact: true })).toEqual([['user', 1]]);
      expect(select({ key: 'user', exact: true })).toEqual(['user']);
      expect(select({ key: ['user'], exact: true })).toEqual(['user']);
    });

    it('compares by value, whatever the property order', () => {
      expect(select({ key: ['list', { sort: 'asc', page: 1 }], exact: true })).toEqual([
        ['list', { page: 1, sort: 'asc' }],
      ]);
    });

    it('does not select an entry that merely contains the key', () => {
      expect(select({ key: ['list', { page: 1 }], exact: true })).toEqual([]);
      expect(select({ key: [], exact: true })).toEqual([]);
    });

    it('is ignored without a key', () => {
      expect(select({ exact: true })).toEqual(all);
    });

    it('is off when set to false', () => {
      expect(select({ key: ['user', 1], exact: false })).toEqual(select(['user', 1]));
    });

    it('rejects a key that cannot be hashed, before testing any entry', () => {
      expect(() => createMatcher({ key: ['user', new Map()], exact: true })).toThrow(/cache key/i);
    });
  });

  describe('by tags', () => {
    it('selects the entries with at least one of the tags', () => {
      expect(select({ tags: ['people'] })).toEqual([
        ['user', 1],
        ['team', 1],
      ]);
      expect(select({ tags: ['posts', 'teams'] })).toEqual([
        ['user', 1, 'posts'],
        ['team', 1],
      ]);
    });

    it('selects nothing for an unknown tag or an empty list of tags', () => {
      expect(select({ tags: ['unknown'] })).toEqual([]);
      expect(select({ tags: [] })).toEqual([]);
    });

    it('compares tags exactly', () => {
      expect(select({ tags: ['People'] })).toEqual([]);
      expect(select({ tags: ['peopl'] })).toEqual([]);
    });
  });

  describe('combined', () => {
    it('requires every condition', () => {
      expect(select({ key: ['user'], tags: ['people'] })).toEqual([['user', 1]]);
      expect(select({ key: ['team'], tags: ['posts'] })).toEqual([]);
      expect(select({ key: ['team', 1], exact: true, tags: ['teams'] })).toEqual([['team', 1]]);
    });
  });

  it('can be reused for many entries', () => {
    const matches = createMatcher({ key: ['user'], tags: ['people'] });
    expect(matches(entry(['user', 2], ['people']))).toBe(true);
    expect(matches(entry(['user', 2], ['staff']))).toBe(false);
    expect(matches(entry(['user', 2], ['people']))).toBe(true);
  });

  it('does not depend on later changes to the target', () => {
    const filter = { key: ['user'] as CacheKey, exact: true };
    const matches = createMatcher(filter);
    filter.key = ['team'];
    filter.exact = false;
    expect(entries.filter(matches).map(({ key }) => key)).toEqual(['user']);
  });
});
