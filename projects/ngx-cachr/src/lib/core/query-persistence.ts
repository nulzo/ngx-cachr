import type { EntryStore } from './entry-store';
import type { EntryMatcher } from './filter';
import type { ResolvedOptions } from './options';
import type { Query } from './query';
import type { StorageKind } from './types';

export type PersistentStorageKind = Exclude<StorageKind, 'memory'>;

/** Finds the store of a kind, or `undefined` if it is unavailable here. */
export type StoreResolver = (kind: PersistentStorageKind) => EntryStore | undefined;

const PERSISTENT_KINDS: readonly PersistentStorageKind[] = ['local', 'session'];

/** Copies queries to and from the stores they ask for. */
export class QueryPersistence {
  readonly #resolve: StoreResolver;

  constructor(resolve: StoreResolver) {
    this.#resolve = resolve;
  }

  restore<T>(options: ResolvedOptions<T>): { data: T; updatedAt: number } | undefined {
    const entry = this.#storeOf(options)?.read(options.hash);
    return entry && { data: entry.data as T, updatedAt: entry.updatedAt };
  }

  save(query: Query): void {
    const store = this.#storeOf(query.options);
    const { data, dataUpdatedAt, isInvalidated } = query.peek();
    if (!store || dataUpdatedAt === undefined) return;
    // Stores do not track staleness, so stale data would look fresh after a reload.
    if (isInvalidated) store.delete(query.hash);
    else store.write(query.hash, { data, updatedAt: dataUpdatedAt, tags: query.tags });
  }

  forget(matches: EntryMatcher): void {
    for (const kind of PERSISTENT_KINDS) this.#resolve(kind)?.deleteMatching(matches);
  }

  clear(): void {
    for (const kind of PERSISTENT_KINDS) this.#resolve(kind)?.clear();
  }

  #storeOf({ storage }: Pick<ResolvedOptions, 'storage'>): EntryStore | undefined {
    return storage === 'memory' ? undefined : this.#resolve(storage);
  }
}
