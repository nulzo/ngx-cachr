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
    return (this.#latest ??= this.#items.slice(-this.#limit));
  }

  add(item: T): void {
    this.#items.push(item);
    this.#latest = undefined;
    // Trimming rarely is cheaper than shifting the array every time.
    if (this.#items.length >= 2 * this.#limit) this.#items = this.#items.slice(-this.#limit);
  }

  clear(): void {
    this.#items = [];
    this.#latest = undefined;
  }
}
