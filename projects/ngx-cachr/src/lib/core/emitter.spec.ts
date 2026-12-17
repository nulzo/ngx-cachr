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
