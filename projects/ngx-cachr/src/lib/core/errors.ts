/** Rejects a fetch that was cancelled before there was any data to fall back to. */
export class CancelledError extends Error {
  /** Always `CancelledError`. */
  override readonly name = 'CancelledError';

  constructor() {
    super('The fetch was cancelled.');
  }
}
