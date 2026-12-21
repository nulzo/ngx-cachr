/** Passes events on to listeners. */
export class Emitter<T> {
  readonly #listeners = new Set<(event: T) => void>();
  readonly #reportError: (error: unknown) => void;

  constructor(reportError: (error: unknown) => void) {
    this.#reportError = reportError;
  }

  /** Returns a function that removes the listener. */
  subscribe(listener: (event: T) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The event is only created if somebody listens. */
  emit(create: () => T): void {
    if (this.#listeners.size === 0) return;
    const event = create();
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken listener must not interrupt whoever emits the event.
        this.#reportError(error);
      }
    }
  }

  clear(): void {
    this.#listeners.clear();
  }
}
