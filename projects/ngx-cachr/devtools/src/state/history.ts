/** A list that only keeps the latest items. */
export class History<T> {
  readonly #limit: number;
  #items: T[] = [];
  #latest: readonly T[] | undefined;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** The items, oldest first. The same array as long as nothing changes. */
  get items(): readonly T[] {
    return (this.#latest ??= this.#newest());
  }

  add(item: T): void {
    this.#items.push(item);
    this.#latest = undefined;
    // Trimming rarely is cheaper than shifting the array every time.
    if (this.#items.length >= 2 * this.#limit) this.#items = this.#newest();
  }

  clear(): void {
    this.#items = [];
    this.#latest = undefined;
  }

  #newest(): T[] {
    // Not `slice(-limit)`, which returns everything for a limit of 0.
    return this.#items.slice(Math.max(0, this.#items.length - this.#limit));
  }
}
