import { hashKey } from '../core/key';
import type { StoredEntry } from '../core/entry-store';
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
