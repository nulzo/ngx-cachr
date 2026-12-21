import type { EntryStore, StoredEntry } from '../core/entry-store';
import type { EntryMatcher } from '../core/filter';
import type { CacheKey } from '../core/types';

export interface WebStorageStoreConfig {
  /** Separates this application from others on the same origin. */
  readonly prefix: string;
  /** Changing it discards everything that was stored before. */
  readonly version: number | string;
  readonly maxEntries: number;
  /** How long an entry may be kept, in milliseconds. */
  readonly maxAge: number;
  readonly now: () => number;
}

type Header = Omit<StoredEntry, 'data'>;

/** Identifies the storage layout, so that a future layout can replace it. */
const FORMAT = 'v1';

/**
 * Keeps entries in `localStorage` or `sessionStorage`.
 *
 * Each entry is stored under `prefix + hash`. Hashes are JSON arrays and therefore start with `[`, so
 * an entry cannot clash with the version marker or with a longer prefix. The value is a header and the
 * data, as two lines of JSON: the header can be read without parsing the data.
 */
export class WebStorageStore implements EntryStore {
  readonly #storage: Storage;
  readonly #config: WebStorageStoreConfig;
  readonly #versionKey: string;
  /** The stored entries, oldest first. */
  #headers: Map<string, Header>;

  /** @throws if the browser denies access to the storage. */
  constructor(storage: Storage, config: WebStorageStoreConfig) {
    this.#storage = storage;
    this.#config = config;
    this.#versionKey = `${config.prefix}version`;
    this.#checkVersion();
    this.#headers = this.#scan();
  }

  read(hash: string): StoredEntry | undefined {
    const [header, data] = split(this.#storage.getItem(this.#name(hash)));
    if (header && this.#isRecent(header)) {
      const parsed = parseJson(data);
      if (parsed) return { ...header, data: parsed.value };
    }
    this.delete(hash);
    return undefined;
  }

  write(hash: string, { data, updatedAt, tags }: StoredEntry): void {
    const header: Header = { updatedAt, tags };
    const body = stringify(data);
    const content = `${JSON.stringify(header)}\n${body ?? ''}`;
    const isStored =
      body !== undefined &&
      (this.#trySet(hash, content) ||
        (this.#makeRoom(content.length) && this.#trySet(hash, content)));

    // A failed write leaves the previous value in place, which is outdated now.
    this.#headers.delete(hash);
    if (isStored) this.#headers.set(hash, header);
    else this.delete(hash);

    for (const oldest of this.#headers.keys()) {
      if (this.#headers.size <= this.#config.maxEntries) break;
      this.delete(oldest);
    }
  }

  delete(hash: string): void {
    this.#headers.delete(hash);
    this.#storage.removeItem(this.#name(hash));
  }

  deleteMatching(matches: EntryMatcher): void {
    // Other tabs share the storage, so look again instead of trusting what this one knows.
    this.#headers = this.#scan();
    for (const [hash, { tags }] of [...this.#headers]) {
      if (matches({ hash, key: JSON.parse(hash) as CacheKey, tags })) this.delete(hash);
    }
  }

  clear(): void {
    for (const hash of this.#hashes()) this.#storage.removeItem(this.#name(hash));
    this.#headers = new Map();
  }

  #name(hash: string): string {
    return this.#config.prefix + hash;
  }

  #names(): string[] {
    const names = Array.from({ length: this.#storage.length }, (_, index) =>
      this.#storage.key(index),
    );
    return names.filter((name) => name?.startsWith(this.#config.prefix)) as string[];
  }

  #hashes(): string[] {
    return this.#names()
      .map((name) => name.slice(this.#config.prefix.length))
      .filter((name) => Array.isArray(parseJson(name)?.value));
  }

  /** Reads all headers, and drops the entries that are malformed or too old. */
  #scan(): Map<string, Header> {
    const headers: [string, Header][] = [];
    for (const hash of this.#hashes()) {
      const name = this.#name(hash);
      const [header] = split(this.#storage.getItem(name));
      if (header && this.#isRecent(header)) headers.push([hash, header]);
      else this.#storage.removeItem(name);
    }
    return new Map(headers.sort(([, a], [, b]) => a.updatedAt - b.updatedAt));
  }

  #isRecent({ updatedAt }: Header): boolean {
    return this.#config.now() - updatedAt < this.#config.maxAge;
  }

  #checkVersion(): void {
    const current = `${FORMAT}:${this.#config.version}`;
    const previous = this.#storage.getItem(this.#versionKey);
    if (previous === current) return;
    this.clear();
    if (!previous?.startsWith(`${FORMAT}:`)) this.#removeLegacyEntries();
    this.#storage.setItem(this.#versionKey, current);
  }

  /** Versions before 1.0 could store data that was meant to stay in memory, so do not leave it. */
  #removeLegacyEntries(): void {
    for (const name of this.#names()) {
      const entry = parseJson(this.#storage.getItem(name))?.value as
        { metadata?: { createdAt?: unknown } } | null | undefined;
      if (typeof entry?.metadata?.createdAt === 'number') this.#storage.removeItem(name);
    }
  }

  #trySet(hash: string, content: string): boolean {
    try {
      this.#storage.setItem(this.#name(hash), content);
      return true;
    } catch {
      return false;
    }
  }

  /** Drops the oldest entries to free `size` characters, unless even dropping all would not do. */
  #makeRoom(size: number): boolean {
    const victims: string[] = [];
    let freed = 0;
    for (const hash of this.#headers.keys()) {
      if (freed >= size) break;
      victims.push(hash);
      freed += this.#storage.getItem(this.#name(hash))?.length ?? 0;
    }
    if (freed < size) return false;
    for (const hash of victims) this.delete(hash);
    return true;
  }
}

function split(content: string | null): [header: Header | undefined, data: string] {
  const end = content?.indexOf('\n') ?? -1;
  if (content === null || end < 0) return [undefined, ''];
  const header = parseJson(content.slice(0, end))?.value as Partial<Header> | null | undefined;
  const isValid = typeof header?.updatedAt === 'number' && Array.isArray(header.tags);
  return [isValid ? (header as Header) : undefined, content.slice(end + 1)];
}

/** Wraps the result, to tell a parsed `null` from a failure. */
function parseJson(text: string | null): { value: unknown } | undefined {
  try {
    return text === null ? undefined : { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

function stringify(data: unknown): string | undefined {
  try {
    return JSON.stringify(data);
  } catch {
    return undefined;
  }
}
