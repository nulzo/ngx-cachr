import { Emitter } from './emitter';

describe('Emitter', () => {
  it('only creates events while somebody listens', () => {
    const emitter = new Emitter<number>(() => undefined);
    const create = vi.fn(() => 1);
    emitter.emit(create);
    expect(create).not.toHaveBeenCalled();

    const listener = vi.fn();
    const stop = emitter.subscribe(listener);
    emitter.emit(create);
    expect(listener).toHaveBeenCalledWith(1);

    stop();
    emitter.emit(create);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('Emitter: listeners', () => {
  let reportError: ReturnType<typeof vi.fn<(error: unknown) => void>>;
  let emitter: Emitter<string>;

  beforeEach(() => {
    reportError = vi.fn();
    emitter = new Emitter(reportError);
  });

  it('calls listeners in the order they subscribed', () => {
    const calls: string[] = [];
    emitter.subscribe(() => calls.push('first'));
    emitter.subscribe(() => calls.push('second'));
    emitter.subscribe(() => calls.push('third'));
    emitter.emit(() => 'event');
    expect(calls).toEqual(['first', 'second', 'third']);
  });

  it('creates an event once, and gives it to every listener', () => {
    const create = vi.fn(() => ({ id: 1 }));
    const objects = new Emitter<{ id: number }>(reportError);
    const received: object[] = [];
    objects.subscribe((event) => received.push(event));
    objects.subscribe((event) => received.push(event));
    objects.emit(create);
    expect(create).toHaveBeenCalledTimes(1);
    expect(received[0]).toBe(received[1]);
  });

  it('reports a listener that throws, and still calls the others', () => {
    const error = new Error('broken');
    const before = vi.fn();
    const after = vi.fn();
    emitter.subscribe(before);
    emitter.subscribe(() => {
      throw error;
    });
    emitter.subscribe(after);
    expect(() => {
      emitter.emit(() => 'event');
    }).not.toThrow();
    expect(reportError).toHaveBeenCalledExactlyOnceWith(error);
    expect(before).toHaveBeenCalledWith('event');
    expect(after).toHaveBeenCalledWith('event');
  });

  it('reports every failure of a listener that keeps throwing', () => {
    emitter.subscribe(() => {
      throw new Error('again');
    });
    emitter.emit(() => 'one');
    emitter.emit(() => 'two');
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it('reports whatever a listener throws, even if it is not an error', () => {
    emitter.subscribe(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- on purpose
      throw 'text';
    });
    emitter.emit(() => 'event');
    expect(reportError).toHaveBeenCalledWith('text');
  });

  it('only removes the listener whose function is called', () => {
    const kept = vi.fn();
    const removed = vi.fn();
    emitter.subscribe(kept);
    emitter.subscribe(removed)();
    emitter.emit(() => 'event');
    expect(kept).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it('can be unsubscribed from twice', () => {
    const listener = vi.fn();
    const other = vi.fn();
    const stop = emitter.subscribe(listener);
    emitter.subscribe(other);
    stop();
    stop();
    emitter.emit(() => 'event');
    expect(listener).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('lets a listener unsubscribe itself while it is called', () => {
    const calls: string[] = [];
    const stop = emitter.subscribe(() => {
      calls.push('once');
      stop();
    });
    emitter.subscribe(() => calls.push('always'));
    emitter.emit(() => 'one');
    emitter.emit(() => 'two');
    expect(calls).toEqual(['once', 'always', 'always']);
  });

  it('skips a listener that an earlier one removed during the same event', () => {
    const second = vi.fn();
    let stopSecond = (): void => undefined;
    emitter.subscribe(() => {
      stopSecond();
    });
    stopSecond = emitter.subscribe(second);
    emitter.emit(() => 'event');
    expect(second).not.toHaveBeenCalled();
  });

  it('lets a listener emit another event', () => {
    const received: string[] = [];
    emitter.subscribe((event) => {
      received.push(event);
      if (event === 'outer') emitter.emit(() => 'inner');
    });
    emitter.emit(() => 'outer');
    expect(received).toEqual(['outer', 'inner']);
  });

  it('forgets every listener when cleared, and accepts new ones afterwards', () => {
    const old = vi.fn();
    const create = vi.fn(() => 'event');
    emitter.subscribe(old);
    emitter.clear();
    emitter.emit(create);
    expect(create).not.toHaveBeenCalled();

    const fresh = vi.fn();
    emitter.subscribe(fresh);
    emitter.emit(create);
    expect(old).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledWith('event');
  });
});
