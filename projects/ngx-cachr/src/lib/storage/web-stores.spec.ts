import type { StoredEntry } from '../core/entry-store';
import { hashKey } from '../core/key';
import type { WebStorageStoreConfig } from './web-storage-store';
import { WebStorageStore } from './web-storage-store';
import { createWebStores } from './web-stores';

describe('createWebStores', () => {
  const config: WebStorageStoreConfig = {
    prefix: 'app:',
    version: 1,
    maxEntries: 10,
    maxAge: 1000,
    now: () => 0,
  };
  const hash = hashKey(['k']);
  const entry = (data: unknown): StoredEntry => ({ data, updatedAt: 0, tags: [] });
  const denied = (): never => {
    throw new DOMException('denied', 'SecurityError');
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

  it('does not touch the storage until a store is asked for', () => {
    const local = vi.spyOn(window, 'localStorage', 'get');
    const session = vi.spyOn(window, 'sessionStorage', 'get');
    const stores = createWebStores(window, config);
    expect(local).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();

    stores('session');
    expect(session).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
    // Reading the globals below counts as access too, so this comes last.
    expect(Object.keys(sessionStorage)).toEqual(['app:version']);
    expect(localStorage).toHaveLength(0);
  });

  it('opens each kind once and hands out the same store afterwards', () => {
    const local = vi.spyOn(window, 'localStorage', 'get');
    const stores = createWebStores(window, config);
    const first = stores('local');
    expect(first).toBeInstanceOf(WebStorageStore);
    expect(stores('local')).toBe(first);
    expect(stores('session')).not.toBe(first);
    expect(stores('session')).toBe(stores('session'));
    expect(local).toHaveBeenCalledTimes(1);
  });

  it('keeps each kind in its own storage', () => {
    const stores = createWebStores(window, config);
    stores('local')!.write(hash, entry('kept'));
    stores('session')!.write(hash, entry('for now'));
    expect(localStorage.getItem(`app:${hash}`)).toContain('"kept"');
    expect(sessionStorage.getItem(`app:${hash}`)).toContain('"for now"');
    expect(stores('local')!.read(hash)?.data).toBe('kept');
    expect(stores('session')!.read(hash)?.data).toBe('for now');
  });

  it('applies the configuration to the stores it opens', () => {
    const stores = createWebStores(window, { ...config, prefix: 'shop:', version: 'beta' });
    stores('local')!.write(hash, entry(1));
    expect(localStorage.getItem('shop:version')).toBe('v1:beta');
    expect(localStorage.getItem(`shop:${hash}`)).not.toBeNull();
  });

  it('gives separate resolvers separate stores over the same storage', () => {
    const first = createWebStores(window, config);
    const second = createWebStores(window, config);
    first('local')!.write(hash, entry(1));
    expect(second('local')).not.toBe(first('local'));
    expect(second('local')!.read(hash)?.data).toBe(1);
  });

  it('counts a blocked storage as unavailable, and says so once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const local = vi.spyOn(window, 'localStorage', 'get').mockImplementation(denied);
    const stores = createWebStores(window, config);

    expect(stores('local')).toBeUndefined();
    expect(stores('local')).toBeUndefined();
    expect(local).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[ngx-cachr] localStorage is unavailable, so nothing is persisted.',
      expect.objectContaining({ name: 'SecurityError' }),
    );
  });

  it('keeps the other kind working when one is blocked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(denied);
    const stores = createWebStores(window, config);

    expect(stores('session')).toBeUndefined();
    expect(stores('local')).toBeInstanceOf(WebStorageStore);
    stores('local')!.write(hash, entry(1));
    expect(stores('local')!.read(hash)?.data).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      '[ngx-cachr] sessionStorage is unavailable, so nothing is persisted.',
    );
  });

  it('stays unavailable for good, even if the storage starts working later', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const local = vi.spyOn(window, 'localStorage', 'get').mockImplementation(denied);
    const stores = createWebStores(window, config);
    expect(stores('local')).toBeUndefined();

    local.mockRestore();
    expect(stores('local')).toBeUndefined();
    expect(createWebStores(window, config)('local')).toBeInstanceOf(WebStorageStore);
  });

  it('counts a storage that cannot be written to as unavailable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const stores = createWebStores(window, config);

    expect(stores('local')).toBeUndefined();
    expect(stores('session')).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map(([message]) => message as string)).toEqual([
      '[ngx-cachr] localStorage is unavailable, so nothing is persisted.',
      '[ngx-cachr] sessionStorage is unavailable, so nothing is persisted.',
    ]);
  });

  it('counts a storage that cannot be read as unavailable', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
    expect(createWebStores(window, config)('local')).toBeUndefined();
  });

  it('works with any window that has the two storages', () => {
    const fake = { localStorage: sessionStorage, sessionStorage: localStorage } as Window;
    const stores = createWebStores(fake, config);
    stores('local')!.write(hash, entry(1));
    expect(sessionStorage.getItem(`app:${hash}`)).not.toBeNull();
    expect(localStorage.getItem(`app:${hash}`)).toBeNull();
  });
});
