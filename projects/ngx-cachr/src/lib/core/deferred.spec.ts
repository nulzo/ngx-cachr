import { createDeferred } from './deferred';

describe('createDeferred', () => {
  it('stays pending until it is settled', async () => {
    const deferred = createDeferred<number>();
    const settled = vi.fn();
    void deferred.promise.then(settled, settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
  });

  it('resolves from the outside', async () => {
    const deferred = createDeferred<number>();
    deferred.resolve(1);
    await expect(deferred.promise).resolves.toBe(1);
  });

  it('rejects from the outside', async () => {
    const deferred = createDeferred<number>();
    const error = new Error('x');
    deferred.reject(error);
    await expect(deferred.promise).rejects.toBe(error);
  });

  it.each([undefined, null, 0, '', false])('resolves with the falsy value %j', async (value) => {
    const deferred = createDeferred<unknown>();
    deferred.resolve(value);
    await expect(deferred.promise).resolves.toBe(value);
  });

  it('settles only once', async () => {
    const deferred = createDeferred<number>();
    deferred.resolve(1);
    deferred.resolve(2);
    deferred.reject(new Error('late'));
    await expect(deferred.promise).resolves.toBe(1);
  });

  it('ignores a resolve after a reject', async () => {
    const deferred = createDeferred<number>();
    const error = new Error('first');
    deferred.reject(error);
    deferred.resolve(1);
    await expect(deferred.promise).rejects.toBe(error);
  });

  it('can be settled without its methods being bound', async () => {
    const { promise, resolve } = createDeferred<string>();
    resolve('detached');
    await expect(promise).resolves.toBe('detached');
  });

  it('gives every call a promise of its own', () => {
    expect(createDeferred().promise).not.toBe(createDeferred().promise);
  });
});
