import type { EntryStore } from '../core/entry-store';
import type { PersistentStorageKind, StoreResolver } from '../core/query-persistence';
import { WebStorageStore, type WebStorageStoreConfig } from './web-storage-store';

/** Opens the stores of `window` when they are first needed. Blocked ones count as unavailable. */
export function createWebStores(window: Window, config: WebStorageStoreConfig): StoreResolver {
  const stores = new Map<PersistentStorageKind, EntryStore | undefined>();

  const open = (kind: PersistentStorageKind): EntryStore | undefined => {
    try {
      const storage = kind === 'local' ? window.localStorage : window.sessionStorage;
      return new WebStorageStore(storage, config);
    } catch (error) {
      // eslint-disable-next-line no-console -- the app keeps working, but developers should know
      console.warn(`[ngx-cachr] ${kind}Storage is unavailable, so nothing is persisted.`, error);
      return undefined;
    }
  };

  return (kind) => {
    if (!stores.has(kind)) stores.set(kind, open(kind));
    return stores.get(kind);
  };
}
