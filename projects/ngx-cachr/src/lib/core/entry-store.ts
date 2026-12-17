import type { EntryMatcher } from './filter';

export interface StoredEntry {
  readonly data: unknown;
  readonly updatedAt: number;
  readonly tags: readonly string[];
}

/**
 * Keeps entries beyond the lifetime of the page. Persistence is best effort, so no method may throw:
 * an entry that cannot be stored or read back is simply missing.
 */
export interface EntryStore {
  read(hash: string): StoredEntry | undefined;
  write(hash: string, entry: StoredEntry): void;
  delete(hash: string): void;
  deleteMatching(matches: EntryMatcher): void;
  clear(): void;
}
