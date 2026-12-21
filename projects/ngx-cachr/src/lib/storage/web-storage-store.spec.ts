import { hashKey } from '../core/key';
import type { StoredEntry } from '../core/entry-store';
import { createMatcher } from '../core/filter';
import { WebStorageStore, type WebStorageStoreConfig } from './web-storage-store';

describe('WebStorageStore', () => {
  const open = (config: Partial<WebStorageStoreConfig> = {}): WebStorageStore =>
    new WebStorageStore(localStorage, {
      prefix: 'app:',
      version: 1,
      maxEntries: 10,
      maxAge: 1000,
      now: () => 0,
      ...config,
    });
  const entry = (data: unknown, updatedAt = 0, tags: string[] = []): StoredEntry => ({
    data,
    updatedAt,
    tags,
  });
  const hash = (...key: unknown[]): string => hashKey(key);

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('round-trips entries across instances', () => {
    const value = entry({ name: 'line\nbreak', list: [1, null] }, 5, ['t']);
    open().write(hash('k'), value);
    expect(open().read(hash('k'))).toEqual(value);
  });

  it('returns undefined for unknown entries', () => {
    expect(open().read(hash('nope'))).toBeUndefined();
  });

  it('does not let any key clash with its own bookkeeping', () => {
    open().write(hash('version'), entry('v'));
    expect(open().read(hash('version'))?.data).toBe('v');
  });

  it.each(['{"foo":1}', 'not json', '', '{"updatedAt":1,"tags":[]}\n{broken', 'null\n1'])(
    'treats malformed content %j as a miss and removes it',
    (content) => {
      open();
      localStorage.setItem(`app:${hash('k')}`, content);
      expect(open().read(hash('k'))).toBeUndefined();
      expect(localStorage.getItem(`app:${hash('k')}`)).toBeNull();
    },
  );

  it('drops everything when the version changes', () => {
    open().write(hash('k'), entry(1));
    expect(open({ version: 2 }).read(hash('k'))).toBeUndefined();
    open({ version: 2 }).write(hash('k'), entry(2));
    expect(open({ version: 2 }).read(hash('k'))?.data).toBe(2);
  });

  it('leaves other prefixes alone, including longer ones', () => {
    open({ prefix: 'app:admin:' }).write(hash('k'), entry(1));
    localStorage.setItem('app:settings', 'dark');
    open().clear();
    open({ version: 9 });
    expect(open({ prefix: 'app:admin:' }).read(hash('k'))?.data).toBe(1);
    expect(localStorage.getItem('app:settings')).toBe('dark');
  });

  it('removes entries written by ngx-cachr 0.x', () => {
    localStorage.setItem('app:version', '1');
    localStorage.setItem(
      'app:user:1',
      '{"data":"token","metadata":{"createdAt":1,"ttl":1,"tags":[],"version":1}}',
    );
    open();
    expect(localStorage.getItem('app:user:1')).toBeNull();
  });

  it('expires entries older than maxAge', () => {
    open().write(hash('k'), entry(1, 0));
    expect(open({ now: () => 999 }).read(hash('k'))).toBeDefined();
    open({ now: () => 1000 });
    expect(localStorage.getItem(`app:${hash('k')}`)).toBeNull();
  });

  it('never holds more than maxEntries, dropping the oldest first', () => {
    const store = open({ maxEntries: 2 });
    for (let i = 0; i < 200; i++) store.write(hash(i), entry(i, i));
    expect(store.read(hash(197))).toBeUndefined();
    expect([198, 199].map((i) => store.read(hash(i))?.data)).toEqual([198, 199]);
    const reopened = open({ maxEntries: 2 });
    reopened.write(hash('new'), entry('new', 200));
    expect(reopened.read(hash(198))).toBeUndefined();
  });

  it('deletes by key and tag, including entries written by another tab', () => {
    const store = open();
    open().write(hash('user', 1), entry(1, 0, ['people']));
    open().write(hash('team', 1), entry(2));
    const seen: unknown[] = [];
    store.deleteMatching((identity) => {
      seen.push(identity);
      return identity.tags.includes('people');
    });
    expect(seen).toContainEqual({ hash: hash('user', 1), key: ['user', 1], tags: ['people'] });
    expect(store.read(hash('user', 1))).toBeUndefined();
    expect(store.read(hash('team', 1))?.data).toBe(2);
  });

  it.each([
    ['undefined', undefined],
    ['a bigint', 1n],
  ])('skips %s, which JSON cannot hold, and drops the outdated copy', (_, data) => {
    const store = open();
    store.write(hash('k'), entry('old'));
    store.write(hash('k'), entry(data));
    expect(store.read(hash('k'))).toBeUndefined();
  });

  describe('when the quota is exceeded', () => {
    const limitTo = (bytes: number): void => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the right `this` below
      const original = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        let used = 0;
        for (let i = 0; i < this.length; i++) {
          const name = this.key(i)!;
          if (name !== key) used += this.getItem(name)!.length;
        }
        if (used + value.length > bytes) throw new DOMException('full', 'QuotaExceededError');
        original.call(this, key, value);
      });
    };

    it('makes room by dropping the oldest entries', () => {
      const store = open();
      for (let i = 0; i < 5; i++) store.write(hash(i), entry('x'.repeat(100), i));
      limitTo(800);
      store.write(hash('new'), entry('y'.repeat(300), 10));
      expect(store.read(hash('new'))).toBeDefined();
      expect(store.read(hash(0))).toBeUndefined();
      expect(store.read(hash(4))).toBeDefined();
    });

    it('does not sacrifice the cache for an entry that can never fit', () => {
      const store = open();
      for (let i = 0; i < 5; i++) store.write(hash(i), entry('x'.repeat(100), i));
      limitTo(800);
      expect(() => {
        store.write(hash('huge'), entry('y'.repeat(5000), 10));
      }).not.toThrow();
      expect(store.read(hash('huge'))).toBeUndefined();
      expect(store.read(hash(0))).toBeDefined();
    });
  });
});

describe('WebStorageStore: in detail', () => {
  const open = (config: Partial<WebStorageStoreConfig> = {}, storage = localStorage) =>
    new WebStorageStore(storage, {
      prefix: 'app:',
      version: 1,
      maxEntries: 10,
      maxAge: 1000,
      now: () => 0,
      ...config,
    });
  const entry = (data: unknown, updatedAt = 0, tags: string[] = []): StoredEntry => ({
    data,
    updatedAt,
    tags,
  });
  const hash = (...key: unknown[]): string => hashKey(key);
  const name = (...key: unknown[]): string => `app:${hash(...key)}`;
  /** Lets the storage hold at most `bytes` characters of values. */
  const limitTo = (bytes: number): void => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the right `this` below
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      let used = 0;
      for (let i = 0; i < this.length; i++) {
        const other = this.key(i)!;
        if (other !== key) used += this.getItem(other)!.length;
      }
      if (used + value.length > bytes) throw new DOMException('full', 'QuotaExceededError');
      original.call(this, key, value);
    });
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('the format', () => {
    it('is a header line and a data line under prefix + hash', () => {
      open().write(hash('user', 1), entry({ name: 'Ada' }, 5, ['people']));
      expect(Object.keys(localStorage).sort()).toEqual(['app:["user",1]', 'app:version']);
      expect(localStorage.getItem('app:["user",1]')).toBe(
        '{"updatedAt":5,"tags":["people"]}\n{"name":"Ada"}',
      );
      expect(localStorage.getItem('app:version')).toBe('v1:1');
    });

    it('returns exactly what was written', () => {
      const store = open();
      store.write(hash('k'), entry([1, 'two', { three: [null] }], 7, ['a', 'b']));
      expect(store.read(hash('k'))).toStrictEqual({
        data: [1, 'two', { three: [null] }],
        updatedAt: 7,
        tags: ['a', 'b'],
      });
    });

    it('works on sessionStorage just the same, apart from localStorage', () => {
      const session = open({}, sessionStorage);
      session.write(hash('k'), entry('session'));
      open().write(hash('k'), entry('local'));
      expect(open({}, sessionStorage).read(hash('k'))?.data).toBe('session');
      expect(open().read(hash('k'))?.data).toBe('local');
      session.clear();
      expect(sessionStorage.getItem(name('k'))).toBeNull();
      expect(localStorage.getItem(name('k'))).not.toBeNull();
    });

    it.each([[null], [0], [''], [false], [[]], [{}]])('round-trips %j', (data) => {
      open().write(hash('k'), entry(data));
      const restored = open().read(hash('k'));
      expect(restored).toBeDefined();
      expect(restored?.data).toStrictEqual(data);
    });

    it.each([
      ['emoji', '👩‍🚀 ok'],
      ['line breaks', 'one\ntwo\r\nthree'],
      ['line separators', 'one\u2028two\u2029three'],
      ['quotes and backslashes', '"quoted" \\ {braces}'],
      ['a lone surrogate', 'a\ud800b'],
      ['a long text', 'x'.repeat(100_000)],
    ])('round-trips %s in data, tags and keys', (_, text) => {
      const stored = entry({ [text]: [text] }, 1, [text, 'other']);
      open().write(hash('k', text), stored);
      const reopened = open();
      expect(reopened.read(hash('k', text))).toStrictEqual(stored);

      const seen: unknown[] = [];
      reopened.deleteMatching((identity) => {
        seen.push(identity.key, identity.tags);
        return identity.tags.includes(text);
      });
      expect(seen).toEqual([
        ['k', text],
        [text, 'other'],
      ]);
      expect(reopened.read(hash('k', text))).toBeUndefined();
    });

    it.each([
      [
        'circular data',
        () => {
          const data: Record<string, unknown> = {};
          data['self'] = data;
          return data;
        },
      ],
      ['a function', () => () => 1],
      ['a symbol', () => Symbol('s')],
      [
        'data whose toJSON throws',
        () => ({
          toJSON: () => {
            throw new Error('x');
          },
        }),
      ],
    ])('skips %s without throwing', (_, create) => {
      const store = open();
      expect(() => {
        store.write(hash('k'), entry(create()));
      }).not.toThrow();
      expect(store.read(hash('k'))).toBeUndefined();
      expect(localStorage.getItem(name('k'))).toBeNull();
    });

    it('keeps the entries of different keys apart, however similar', () => {
      const store = open();
      const keys: unknown[][] = [['a'], ['a', 1], ['a', '1'], [['a']], ['a', null], [{ a: 1 }], []];
      keys.forEach((key, index) => {
        store.write(hash(...key), entry(index));
      });
      expect(keys.map((key) => store.read(hash(...key))?.data)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    it('works with an empty prefix, and still leaves foreign keys alone', () => {
      localStorage.setItem('theme', 'dark');
      localStorage.setItem('[not json', 'kept');
      const store = open({ prefix: '' });
      store.write(hash('k'), entry(1));
      expect(open({ prefix: '' }).read(hash('k'))?.data).toBe(1);
      store.clear();
      open({ prefix: '', version: 2 });
      expect(Object.keys(localStorage).sort()).toEqual(['[not json', 'theme', 'version']);
    });
  });

  describe('malformed content', () => {
    it.each([
      ['a text as updatedAt', '{"updatedAt":"1","tags":[]}\n1'],
      ['no updatedAt', '{"tags":[]}\n1'],
      ['null as updatedAt', '{"updatedAt":null,"tags":[]}\n1'],
      ['tags that are not a list', '{"updatedAt":1,"tags":"a"}\n1'],
      ['no tags', '{"updatedAt":1}\n1'],
      ['a list as header', '[1,[]]\n1'],
      ['a header without data', '{"updatedAt":1,"tags":[]}'],
      ['empty data', '{"updatedAt":1,"tags":[]}\n'],
      ['data that is not JSON', '{"updatedAt":1,"tags":[]}\nundefined'],
    ])('with %s is dropped, when opening or when reading', (_, content) => {
      localStorage.setItem(name('opened'), content);
      const store = open();
      localStorage.setItem(name('read'), content);
      expect(store.read(hash('opened'))).toBeUndefined();
      expect(store.read(hash('read'))).toBeUndefined();
      expect(Object.keys(localStorage)).toEqual(['app:version']);
    });

    it('does not count towards maxEntries', () => {
      for (let i = 0; i < 5; i++) localStorage.setItem(name('bad', i), 'garbage');
      const store = open({ maxEntries: 2 });
      store.write(hash('a'), entry('a', 1));
      store.write(hash('b'), entry('b', 2));
      expect([store.read(hash('a'))?.data, store.read(hash('b'))?.data]).toEqual(['a', 'b']);
      expect(localStorage).toHaveLength(3);
    });

    it('is not handed to a matcher', () => {
      const store = open();
      localStorage.setItem(name('bad'), 'garbage');
      const matcher = vi.fn(() => false);
      store.deleteMatching(matcher);
      expect(matcher).not.toHaveBeenCalled();
      expect(localStorage.getItem(name('bad'))).toBeNull();
    });
  });

  describe('foreign keys under the prefix', () => {
    const foreign = {
      'app:settings': 'dark',
      'app:': 'empty',
      'app:{"an":"object"}': '{"updatedAt":0,"tags":[]}\n1',
      'app:"text"': '{"updatedAt":0,"tags":[]}\n1',
      'app:12': '{"updatedAt":0,"tags":[]}\n1',
      'app:null': 'x',
      'app:[1,2': 'unterminated',
      'application:["k"]': 'other application',
    };

    beforeEach(() => {
      for (const [key, value] of Object.entries(foreign)) localStorage.setItem(key, value);
    });

    it('survive opening, clearing, deleting and a new version', () => {
      const store = open();
      store.write(hash('k'), entry(1));
      store.deleteMatching(() => true);
      store.clear();
      open({ version: 2 }).clear();
      expect(Object.fromEntries(Object.entries(localStorage))).toEqual({
        ...foreign,
        'app:version': 'v1:2',
      });
    });

    it('do not count towards maxEntries', () => {
      const store = open({ maxEntries: 1 });
      store.write(hash('a'), entry('a', 1));
      expect(store.read(hash('a'))?.data).toBe('a');
      expect(localStorage).toHaveLength(Object.keys(foreign).length + 2);
    });
  });

  describe('versions', () => {
    it('keeps everything when reopened with the same version', () => {
      for (const version of [1, 'beta', '']) {
        localStorage.clear();
        open({ version }).write(hash('k'), entry(version));
        expect(open({ version }).read(hash('k'))?.data).toBe(version);
        expect(localStorage.getItem('app:version')).toBe(`v1:${version}`);
      }
    });

    it.each([
      [1, 2],
      [2, 1],
      ['a', 'b'],
      ['1', '1.0'],
      [1, 'v1:1'],
    ])('drops everything when it changes from %j to %j', (before, after) => {
      open({ version: before }).write(hash('k'), entry(1));
      const store = open({ version: after });
      expect(store.read(hash('k'))).toBeUndefined();
      expect(Object.keys(localStorage)).toEqual(['app:version']);
      expect(localStorage.getItem('app:version')).toBe(`v1:${after}`);
    });

    it('is tracked per prefix and per storage', () => {
      open({ version: 1 }).write(hash('k'), entry('app'));
      open({ version: 1, prefix: 'other:' }).write(hash('k'), entry('other'));
      open({ version: 1 }, sessionStorage).write(hash('k'), entry('session'));
      open({ version: 2 });
      expect(open({ version: 1, prefix: 'other:' }).read(hash('k'))?.data).toBe('other');
      expect(open({ version: 1 }, sessionStorage).read(hash('k'))?.data).toBe('session');
    });

    it('replaces a version marker of an unknown layout', () => {
      localStorage.setItem('app:version', 'v2:1');
      localStorage.setItem(name('k'), '{"updatedAt":0,"tags":[]}\n1');
      expect(open().read(hash('k'))).toBeUndefined();
      expect(localStorage.getItem('app:version')).toBe('v1:1');
    });

    it('keeps 0.x entries of other prefixes, and what is not an entry', () => {
      const legacy = '{"data":"token","metadata":{"createdAt":1,"ttl":1,"tags":[],"version":1}}';
      localStorage.setItem('app:user:1', legacy);
      localStorage.setItem('other:user:1', legacy);
      localStorage.setItem('app:theme', '{"metadata":{"createdAt":"yesterday"}}');
      localStorage.setItem('app:count', '3');
      open();
      expect(Object.keys(localStorage).sort()).toEqual([
        'app:count',
        'app:theme',
        'app:version',
        'other:user:1',
      ]);
    });

    it('does not look for 0.x entries again once it has a version marker', () => {
      open();
      const legacy = '{"data":1,"metadata":{"createdAt":1}}';
      localStorage.setItem('app:user:1', legacy);
      open({ version: 2 });
      expect(localStorage.getItem('app:user:1')).toBe(legacy);
    });
  });

  describe('maxEntries', () => {
    it('counts a rewritten entry once, as the most recent one', () => {
      const store = open({ maxEntries: 2 });
      store.write(hash('a'), entry('a', 1));
      store.write(hash('b'), entry('b', 2));
      store.write(hash('a'), entry('a again', 3));
      expect(localStorage).toHaveLength(3);
      expect(store.read(hash('a'))?.data).toBe('a again');

      store.write(hash('c'), entry('c', 4));
      expect(store.read(hash('b'))).toBeUndefined();
      expect([store.read(hash('a'))?.data, store.read(hash('c'))?.data]).toEqual(['a again', 'c']);
    });

    it('persists nothing when it is 0', () => {
      const store = open({ maxEntries: 0 });
      store.write(hash('k'), entry(1));
      expect(store.read(hash('k'))).toBeUndefined();
      expect(Object.keys(localStorage)).toEqual(['app:version']);
    });

    it('holds a single entry when it is 1', () => {
      const store = open({ maxEntries: 1 });
      store.write(hash('a'), entry('a', 1));
      store.write(hash('b'), entry('b', 2));
      expect(store.read(hash('a'))).toBeUndefined();
      expect(store.read(hash('b'))?.data).toBe('b');
    });

    it('applies to what an earlier session left behind, oldest first', () => {
      const first = open();
      [3, 1, 2].forEach((updatedAt) => {
        first.write(hash(updatedAt), entry(updatedAt, updatedAt));
      });
      const second = open({ maxEntries: 3 });
      second.write(hash(4), entry(4, 4));
      expect([1, 2, 3, 4].map((key) => second.read(hash(key))?.data)).toEqual([undefined, 2, 3, 4]);
    });

    it('does not drop anything when an entry is deleted and written again', () => {
      const store = open({ maxEntries: 2 });
      store.write(hash('a'), entry('a', 1));
      store.write(hash('b'), entry('b', 2));
      store.delete(hash('a'));
      store.write(hash('c'), entry('c', 3));
      expect([store.read(hash('b'))?.data, store.read(hash('c'))?.data]).toEqual(['b', 'c']);
    });
  });

  describe('maxAge', () => {
    it('expires an entry while the store is open, exactly when it is maxAge old', () => {
      let now = 0;
      const store = open({ now: () => now, maxAge: 1000 });
      store.write(hash('k'), entry(1, 0));
      now = 999;
      expect(store.read(hash('k'))?.data).toBe(1);
      now = 1000;
      expect(store.read(hash('k'))).toBeUndefined();
      expect(localStorage.getItem(name('k'))).toBeNull();
    });

    it('goes by when the data was current, not by when it was written', () => {
      const store = open({ now: () => 5000, maxAge: 1000 });
      store.write(hash('old'), entry('old', 4000));
      store.write(hash('recent'), entry('recent', 4001));
      expect(store.read(hash('old'))).toBeUndefined();
      expect(store.read(hash('recent'))?.data).toBe('recent');
    });

    it('never expires anything when it is Infinity', () => {
      open({ maxAge: Infinity }).write(hash('k'), entry(1, 0));
      const later = open({ maxAge: Infinity, now: () => Number.MAX_SAFE_INTEGER });
      expect(later.read(hash('k'))?.data).toBe(1);
    });

    it('keeps an entry from the future, as a clock that was set back would produce', () => {
      open().write(hash('k'), entry(1, 5000));
      expect(open({ now: () => 0 }).read(hash('k'))?.data).toBe(1);
      expect(open({ now: () => 5999 }).read(hash('k'))?.data).toBe(1);
      expect(open({ now: () => 6000 }).read(hash('k'))).toBeUndefined();
    });

    it('does not hand expired entries to a matcher', () => {
      let now = 0;
      const store = open({ now: () => now });
      store.write(hash('old'), entry(1, 0));
      store.write(hash('new'), entry(2, 500));
      now = 1200;
      const seen: string[] = [];
      store.deleteMatching((identity) => {
        seen.push(identity.hash);
        return false;
      });
      expect(seen).toEqual([hash('new')]);
      expect(localStorage.getItem(name('old'))).toBeNull();
    });
  });

  describe('deleting', () => {
    it('removes one entry, and tolerates one that is not there', () => {
      const store = open();
      store.write(hash('a'), entry(1));
      store.write(hash('b'), entry(2));
      store.delete(hash('a'));
      store.delete(hash('a'));
      store.delete(hash('never'));
      expect(store.read(hash('a'))).toBeUndefined();
      expect(store.read(hash('b'))?.data).toBe(2);
    });

    it('removes exactly what the matcher selects', () => {
      const store = open();
      store.write(hash('user', 1), entry(1, 0, ['people']));
      store.write(hash('user', 2), entry(2, 0, ['people']));
      store.write(hash('users'), entry(3));
      store.deleteMatching((identity) => identity.hash === hash('user', 1));
      expect([
        store.read(hash('user', 1)),
        store.read(hash('user', 2))?.data,
        store.read(hash('users'))?.data,
      ]).toEqual([undefined, 2, 3]);
    });

    it('works with the matchers that the client builds', () => {
      const store = open();
      store.write(hash('user', 1), entry(1, 0, ['people']));
      store.write(hash('user', 2, 'posts'), entry(2));
      store.write(hash('users'), entry(3));
      store.write(hash('team'), entry(4, 0, ['people']));

      store.deleteMatching(createMatcher({ key: ['user', 2], exact: true }));
      expect(store.read(hash('user', 2, 'posts'))?.data).toBe(2);
      store.deleteMatching(createMatcher(['user']));
      expect([hash('user', 1), hash('user', 2, 'posts')].map((key) => store.read(key))).toEqual([
        undefined,
        undefined,
      ]);
      expect(store.read(hash('users'))?.data).toBe(3);
      store.deleteMatching(createMatcher({ tags: ['people'] }));
      expect(store.read(hash('team'))).toBeUndefined();
      expect(store.read(hash('users'))?.data).toBe(3);
    });

    it('removes nothing if nothing matches, and everything if everything does', () => {
      const store = open();
      store.write(hash('a'), entry(1));
      store.write(hash('b'), entry(2));
      store.deleteMatching(() => false);
      expect(localStorage).toHaveLength(3);
      store.deleteMatching(() => true);
      expect(Object.keys(localStorage)).toEqual(['app:version']);
    });

    it('clears its entries, also those of another tab, and can be used afterwards', () => {
      const store = open();
      store.write(hash('mine'), entry(1));
      open().write(hash('theirs'), entry(2));
      store.clear();
      store.clear();
      expect(Object.keys(localStorage)).toEqual(['app:version']);
      store.write(hash('next'), entry(3));
      expect(store.read(hash('next'))?.data).toBe(3);
    });

    it('reads what another tab wrote, and misses what another tab deleted', () => {
      const [mine, theirs] = [open(), open()];
      theirs.write(hash('k'), entry('theirs'));
      expect(mine.read(hash('k'))?.data).toBe('theirs');
      theirs.delete(hash('k'));
      expect(mine.read(hash('k'))).toBeUndefined();
    });
  });

  describe('a full storage', () => {
    it('skips the entry when there is nothing to make room with', () => {
      const store = open();
      limitTo(20);
      expect(() => {
        store.write(hash('k'), entry('x'.repeat(100)));
      }).not.toThrow();
      expect(store.read(hash('k'))).toBeUndefined();
      expect(Object.keys(localStorage)).toEqual(['app:version']);
    });

    it('drops the outdated copy of an entry that no longer fits', () => {
      const store = open();
      store.write(hash('k'), entry('small'));
      limitTo(60);
      store.write(hash('k'), entry('x'.repeat(100)));
      expect(store.read(hash('k'))).toBeUndefined();
      expect(localStorage.getItem(name('k'))).toBeNull();
    });

    it('keeps working once there is room again', () => {
      const store = open();
      limitTo(20);
      store.write(hash('k'), entry('x'.repeat(100)));
      vi.restoreAllMocks();
      store.write(hash('k'), entry('fits now'));
      expect(store.read(hash('k'))?.data).toBe('fits now');
    });

    it('drops only as many old entries as the new one needs', () => {
      const store = open();
      for (let i = 0; i < 6; i++) store.write(hash(i), entry('x'.repeat(100), i));
      limitTo(
        localStorage.getItem('app:version')!.length + 6 * localStorage.getItem(name(0))!.length,
      );
      // As long as the others, so that dropping one of them is enough.
      store.write(hash('new'), entry('y'.repeat(100), 9));
      expect([0, 1, 2, 3, 4, 5].map((i) => store.read(hash(i)) !== undefined)).toEqual([
        false,
        true,
        true,
        true,
        true,
        true,
      ]);
      expect(store.read(hash('new'))).toBeDefined();
    });

    it('cannot be opened if not even the version marker fits', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      expect(() => open()).toThrow('full');
    });

    it('can be opened read-only when the version marker is already there', () => {
      open().write(hash('k'), entry('kept'));
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      const store = open();
      expect(store.read(hash('k'))?.data).toBe('kept');
      expect(() => {
        store.write(hash('other'), entry(1));
      }).not.toThrow();
      expect(store.read(hash('other'))).toBeUndefined();
    });

    it('cannot be opened if the storage cannot be read', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
      expect(() => open()).toThrow('denied');
    });
  });

  describe('with many entries', () => {
    it('keeps the newest maxEntries of thousands of writes', () => {
      const store = open({ maxEntries: 50 });
      for (let i = 0; i < 2000; i++) store.write(hash('item', i), entry({ id: i }, i));
      expect(localStorage).toHaveLength(51);
      expect(store.read(hash('item', 1949))).toBeUndefined();
      expect(store.read(hash('item', 1950))?.data).toEqual({ id: 1950 });
      expect(store.read(hash('item', 1999))?.data).toEqual({ id: 1999 });
    });

    it('opens over hundreds of entries and deletes a subset of them', () => {
      const writer = open({ maxEntries: 1000 });
      for (let i = 0; i < 500; i++) {
        writer.write(hash('item', i), entry(i, i % 7, i % 2 === 0 ? ['even'] : []));
      }
      const store = open({ maxEntries: 1000 });
      store.deleteMatching(createMatcher({ tags: ['even'] }));
      expect(localStorage).toHaveLength(251);
      expect(store.read(hash('item', 2))).toBeUndefined();
      expect(store.read(hash('item', 3))?.data).toBe(3);
    });
  });
});

describe('WebStorageStore: when another tab changes the storage in between', () => {
  const open = (): WebStorageStore =>
    new WebStorageStore(localStorage, {
      prefix: 'app:',
      version: 1,
      maxEntries: 10,
      maxAge: 1000,
      now: () => 0,
    });
  const entry = (data: unknown, updatedAt = 0): StoredEntry => ({ data, updatedAt, tags: [] });
  const hash = (...key: unknown[]): string => hashKey(key);

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('still makes room if an entry it wanted to drop is gone already', () => {
    const store = open();
    for (let i = 0; i < 5; i++) store.write(hash(i), entry('x'.repeat(100), i));
    localStorage.removeItem(`app:${hash(0)}`);

    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the right `this` below
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      let used = 0;
      for (let i = 0; i < this.length; i++) {
        const other = this.key(i)!;
        if (other !== key) used += this.getItem(other)!.length;
      }
      if (used + value.length > 700) throw new DOMException('full', 'QuotaExceededError');
      original.call(this, key, value);
    });

    store.write(hash('new'), entry('y'.repeat(300), 10));
    expect(store.read(hash('new'))?.data).toBe('y'.repeat(300));
    expect(store.read(hash(4))?.data).toBe('x'.repeat(100));
    expect(store.read(hash(1))).toBeUndefined();
  });

  it('can be opened if an entry from before 1.0 disappears while it is looked at', () => {
    localStorage.setItem('app:old', JSON.stringify({ metadata: { createdAt: 1 }, data: 'old' }));
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the right `this` below
    const original = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
      return key === 'app:old' ? null : original.call(this, key);
    });

    const store = open();
    store.write(hash('k'), entry('new'));
    expect(store.read(hash('k'))?.data).toBe('new');
  });
});
