/** Runs tasks with the same name one after another. */
export class SerialQueue {
  readonly #last = new Map<string, Promise<unknown>>();

  /** Whether a task with this name would have to wait. */
  isBusy(name: string): boolean {
    return this.#last.has(name);
  }

  async run<T>(name: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#last.get(name);
    const result = previous ? previous.then(task, task) : task();
    this.#last.set(name, result);
    try {
      return await result;
    } finally {
      if (this.#last.get(name) === result) this.#last.delete(name);
    }
  }
}
