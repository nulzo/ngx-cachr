import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  ErrorHandler,
  runInInjectionContext,
  type Provider,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { after } from '../../testing/test-environment';
import type { MutationEvent } from '../core/mutation-cache';
import { CacheClient } from './cache-client';
import type { CachrConfig } from './config';
import { injectMutation } from './inject-mutation';
import { injectQuery } from './inject-query';
import { provideNgxCachr } from './provide-ngx-cachr';

interface User {
  name: string;
}

describe('injectMutation', () => {
  let client: CacheClient;

  const boot = (config: CachrConfig = {}, providers: Provider[] = []): CacheClient => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideNgxCachr({ ...config, defaults: { retry: false, ...config.defaults } }),
        ...providers,
      ],
    });
    client = TestBed.inject(CacheClient);
    return client;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    boot();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const run = <T>(callback: () => T): T => TestBed.runInInjectionContext(callback);
  const tick = async (ms = 0): Promise<void> => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  const goOffline = (): void => void window.dispatchEvent(new Event('offline'));
  const goOnline = (): void => void window.dispatchEvent(new Event('online'));
  /** Says whether the application is stable by now. */
  const watchStability = (): (() => boolean) => {
    let isStable = false;
    void TestBed.inject(ApplicationRef)
      .whenStable()
      .then(() => (isStable = true));
    return () => isStable;
  };

  it('must be called in an injection context', () => {
    expect(() => injectMutation({ mutator: () => 1 })).toThrow(/NG0203/);
  });

  it('is idle until it is called', async () => {
    const mutator = vi.fn(() => 1);
    const save = run(() => injectMutation({ mutator }));
    await tick(100);
    expect(mutator).not.toHaveBeenCalled();
    expect(save.state()).toEqual({
      status: 'idle',
      data: undefined,
      error: null,
      variables: undefined,
      isPaused: false,
      failureCount: 0,
    });
    expect(save.status()).toBe('idle');
    expect(save.isPending()).toBe(false);
    expect(save.data()).toBeUndefined();
    expect(save.error()).toBeNull();
    expect(save.variables()).toBeUndefined();
    expect(client.mutations.snapshot()).toEqual([]);
  });

  describe('a successful call', () => {
    it('resolves with the result, and shows it', async () => {
      const mutator = vi.fn((name: string) => after(10, { name }));
      const save = run(() => injectMutation({ mutator }));
      const result = save.mutate('Ada');
      expect(save.state()).toEqual({
        status: 'pending',
        data: undefined,
        error: null,
        variables: 'Ada',
        isPaused: false,
        failureCount: 0,
      });
      expect(save.isPending()).toBe(true);

      await tick(10);
      await expect(result).resolves.toEqual({ name: 'Ada' });
      expect(mutator).toHaveBeenCalledExactlyOnceWith('Ada');
      expect(save.status()).toBe('success');
      expect(save.isPending()).toBe(false);
      expect(save.data()).toEqual({ name: 'Ada' });
      expect(save.error()).toBeNull();
      expect(save.variables()).toBe('Ada');
    });

    it('needs no variables for a mutator without any', async () => {
      const ping = run(() => injectMutation({ mutator: () => 'pong' }));
      await expect(ping.mutate()).resolves.toBe('pong');
      expect(ping.variables()).toBeUndefined();
      expect(ping.data()).toBe('pong');
    });

    it('accepts a mutator that returns a plain value', async () => {
      const double = run(() => injectMutation({ mutator: (n: number) => n * 2 }));
      await expect(double.mutate(2)).resolves.toBe(4);
      expect(double.status()).toBe('success');
    });

    it('passes its variables on by reference', async () => {
      const variables = { name: 'Ada' };
      const mutator = vi.fn((user: User) => user);
      const save = run(() => injectMutation({ mutator }));
      await expect(save.mutate(variables)).resolves.toBe(variables);
      expect(save.variables()).toBe(variables);
      expect(save.data()).toBe(variables);
    });
  });

  describe('a failed call', () => {
    it('rejects for callers who wait, and shows the error', async () => {
      const error = new Error('x');
      const save = run(() =>
        injectMutation({
          mutator: async (name: string): Promise<User> => {
            await after(10, name);
            throw error;
          },
        }),
      );
      const expectation = expect(save.mutate('Ada')).rejects.toBe(error);
      expect(save.isPending()).toBe(true);
      await tick(10);
      await expectation;
      expect(save.status()).toBe('error');
      expect(save.error()).toBe(error);
      expect(save.data()).toBeUndefined();
      expect(save.isPending()).toBe(false);
      expect(save.variables()).toBe('Ada');
    });

    it('does not need its promise to be handled', async () => {
      const error = new Error('x');
      const save = run(() => injectMutation({ mutator: () => Promise.reject(error) }));
      void save.mutate();
      await tick();
      expect(save.status()).toBe('error');
      expect(save.error()).toBe(error);
    });

    it('keeps an error that the mutator throws synchronously', async () => {
      const error = new Error('sync');
      const save = run(() =>
        injectMutation<number>({
          mutator: () => {
            throw error;
          },
        }),
      );
      await expect(save.mutate()).rejects.toBe(error);
      expect(save.status()).toBe('error');
      expect(save.error()).toBe(error);
    });

    it('is forgotten when the next call starts', async () => {
      const mutator = vi.fn<(name: string) => Promise<string>>();
      mutator.mockRejectedValueOnce(new Error('x')).mockImplementation((name) => after(10, name));
      const save = run(() => injectMutation({ mutator }));
      void save.mutate('Ada');
      await tick();
      expect(save.status()).toBe('error');

      void save.mutate('Grace');
      expect(save.state()).toMatchObject({ status: 'pending', error: null, variables: 'Grace' });
      await tick(10);
      expect(save.state()).toMatchObject({ status: 'success', error: null, data: 'Grace' });
    });

    it('replaces the result of an earlier success', async () => {
      const mutator = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1);
      mutator.mockRejectedValue(new Error('x'));
      const save = run(() => injectMutation({ mutator }));
      await save.mutate();
      expect(save.data()).toBe(1);
      void save.mutate();
      await tick();
      expect(save.state()).toMatchObject({ status: 'error', data: undefined });
    });
  });

  describe('retries', () => {
    it('are off by default, whatever the queries do', async () => {
      boot({ defaults: { retry: 3, retryDelay: 10 } });
      const mutator = vi.fn(() => Promise.reject(new Error('x')));
      const save = run(() => injectMutation({ mutator }));
      void save.mutate();
      await tick(1000);
      expect(mutator).toHaveBeenCalledTimes(1);
      expect(save.status()).toBe('error');
    });

    it('happen when asked for, and are counted', async () => {
      const mutator = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('x'));
      mutator.mockRejectedValueOnce(new Error('y')).mockResolvedValue('done');
      const save = run(() => injectMutation({ mutator, retry: 2, retryDelay: 100 }));
      void save.mutate();
      await tick();
      expect(save.state()).toMatchObject({ status: 'pending', failureCount: 1, error: null });
      await tick(100);
      expect(save.state()).toMatchObject({ status: 'pending', failureCount: 2 });
      await tick(100);
      expect(save.status()).toBe('success');
      expect(save.data()).toBe('done');
      expect(mutator).toHaveBeenCalledTimes(3);
    });

    it('use the delay that the application is configured with', async () => {
      boot({ defaults: { retryDelay: 500 } });
      const mutator = vi.fn(() => Promise.reject(new Error('x')));
      run(() => injectMutation({ mutator, retry: 1 }))
        .mutate()
        .catch(() => undefined);
      await tick(499);
      expect(mutator).toHaveBeenCalledTimes(1);
      await tick(1);
      expect(mutator).toHaveBeenCalledTimes(2);
    });
  });

  describe('several calls', () => {
    it('each resolve with their own result, and the signals show the latest', async () => {
      const save = run(() => injectMutation({ mutator: (ms: number) => after(ms, `${ms} ms`) }));
      const slow = save.mutate(20);
      const fast = save.mutate(10);
      expect(save.variables()).toBe(10);

      await tick(10);
      await expect(fast).resolves.toBe('10 ms');
      expect(save.state()).toMatchObject({ status: 'success', data: '10 ms', variables: 10 });
      await tick(10);
      await expect(slow).resolves.toBe('20 ms');
      expect(save.state()).toMatchObject({ status: 'success', data: '10 ms', variables: 10 });
    });

    it('run in parallel without a scope', async () => {
      const mutator = vi.fn((ms: number) => after(ms, ms));
      const save = run(() => injectMutation({ mutator }));
      void save.mutate(10);
      void save.mutate(10);
      await tick();
      expect(mutator).toHaveBeenCalledTimes(2);
      expect(client.mutations.snapshot()).toHaveLength(2);
    });

    it('with the same scope run one after another, across mutations', async () => {
      const log: string[] = [];
      const create = (name: string, ms: number, scope?: string) =>
        injectMutation({
          scope,
          mutator: async () => {
            log.push(`${name} starts`);
            await after(ms, undefined);
            log.push(`${name} ends`);
            if (name === 'a') throw new Error(name);
          },
        });
      const [a, b, c] = run(() => [
        create('a', 10, 'list'),
        create('b', 10, 'list'),
        create('c', 5),
      ]);
      void a.mutate();
      void b.mutate();
      void c.mutate();
      await tick();
      expect(log).toEqual(['a starts', 'c starts']);
      expect(b.isPending()).toBe(true);

      await tick(10);
      expect(log).toEqual(['a starts', 'c starts', 'c ends', 'a ends', 'b starts']);
      expect(a.status()).toBe('error');
      await tick(10);
      expect(log.at(-1)).toBe('b ends');
      expect(b.status()).toBe('success');
    });
  });

  describe('reset', () => {
    it('goes back to idle after a call', async () => {
      const save = run(() => injectMutation({ mutator: () => Promise.reject(new Error('x')) }));
      void save.mutate();
      await tick();
      save.reset();
      expect(save.state()).toMatchObject({ status: 'idle', error: null, variables: undefined });
    });

    it('forgets a running call, which still completes', async () => {
      const onSuccess = vi.fn();
      const save = run(() => injectMutation({ mutator: () => after(10, 1), onSuccess }));
      const result = save.mutate();
      save.reset();
      expect(save.status()).toBe('idle');
      expect(save.isPending()).toBe(false);

      await tick(10);
      await expect(result).resolves.toBe(1);
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(save.status()).toBe('idle');
      expect(save.data()).toBeUndefined();
    });

    it('does not stand in the way of the next call', async () => {
      const save = run(() => injectMutation({ mutator: (n: number) => after(10, n) }));
      void save.mutate(1);
      save.reset();
      void save.mutate(2);
      await tick(10);
      expect(save.state()).toMatchObject({ status: 'success', data: 2, variables: 2 });
    });
  });

  describe('callbacks', () => {
    it('run in order around the mutator, with what onMutate returned', async () => {
      const log: unknown[][] = [];
      const save = run(() =>
        injectMutation({
          mutator: (name: string) => {
            log.push(['mutator', name]);
            return name.length;
          },
          onMutate: (name) => {
            log.push(['onMutate', name]);
            return 'context';
          },
          onSuccess: (...args) => log.push(['onSuccess', ...args]),
          onError: (...args) => log.push(['onError', ...args]),
          onSettled: (...args) => log.push(['onSettled', ...args]),
        }),
      );
      await save.mutate('Ada');
      expect(log).toEqual([
        ['onMutate', 'Ada'],
        ['mutator', 'Ada'],
        ['onSuccess', 3, 'Ada', 'context'],
        ['onSettled', 3, null, 'Ada', 'context'],
      ]);
    });

    it('run onError and onSettled after a failure', async () => {
      const error = new Error('x');
      const onSuccess = vi.fn();
      const onError = vi.fn();
      const onSettled = vi.fn();
      const save = run(() =>
        injectMutation<User, string, string>({
          mutator: () => Promise.reject(error),
          onMutate: () => 'context',
          onSuccess,
          onError,
          onSettled,
        }),
      );
      void save.mutate('Ada');
      await tick();
      expect(onSuccess).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledExactlyOnceWith(error, 'Ada', 'context');
      expect(onSettled).toHaveBeenCalledExactlyOnceWith(undefined, error, 'Ada', 'context');
    });

    it('keep the mutation pending until they are done', async () => {
      const save = run(() =>
        injectMutation({ mutator: () => after(10, 1), onSuccess: () => after(10, undefined) }),
      );
      void save.mutate();
      await tick(10);
      expect(save.isPending()).toBe(true);
      expect(save.data()).toBeUndefined();
      await tick(10);
      expect(save.status()).toBe('success');
    });

    it('report their own errors to the ErrorHandler, without changing the outcome', async () => {
      const handleError = vi.fn();
      boot({}, [{ provide: ErrorHandler, useValue: { handleError } }]);
      const failure = new Error('onSettled');
      const save = run(() =>
        injectMutation({
          mutator: () => 1,
          onSettled: () => {
            throw failure;
          },
        }),
      );
      await expect(save.mutate()).resolves.toBe(1);
      expect(save.status()).toBe('success');
      expect(handleError).toHaveBeenCalledExactlyOnceWith(failure);
    });

    it('fail the mutation if onSuccess throws', async () => {
      const failure = new Error('onSuccess');
      const onError = vi.fn();
      const save = run(() =>
        injectMutation({
          mutator: () => 1,
          onSuccess: () => {
            throw failure;
          },
          onError,
        }),
      );
      await expect(save.mutate()).rejects.toBe(failure);
      expect(save.state()).toMatchObject({ status: 'error', error: failure, data: undefined });
      expect(onError).toHaveBeenCalledExactlyOnceWith(failure, undefined, undefined);
    });
  });

  describe('with the cache', () => {
    it('refetches a mounted query that onSuccess invalidates, and waits for it', async () => {
      let name = 'Ada';
      const { user, rename } = run(() => ({
        user: injectQuery({ key: 'user', loader: () => after(10, name) }),
        rename: injectMutation({
          mutator: async (next: string) => {
            await after(10, undefined);
            name = next;
          },
          onSuccess: () => client.invalidate('user'),
        }),
      }));
      await tick(10);
      expect(user.data()).toBe('Ada');

      void rename.mutate('Grace');
      await tick(10);
      expect(rename.isPending()).toBe(true);
      expect(user.isFetching()).toBe(true);
      expect(user.data()).toBe('Ada');
      await tick(10);
      expect(user.data()).toBe('Grace');
      expect(rename.status()).toBe('success');
    });

    it('shows an optimistic update at once, and rolls it back after a failure', async () => {
      client.setData<User>('user', { name: 'Ada' });
      const { user, rename } = run(() => ({
        user: injectQuery({ key: 'user', loader: (): User => ({ name: 'server' }) }),
        rename: injectMutation({
          mutator: async (name: string): Promise<User> => {
            await after(10, name);
            throw new Error('x');
          },
          onMutate: (name) => {
            const previous = client.getData<User>('user');
            client.setData<User>('user', { name });
            return previous;
          },
          onError: (_error, _name, previous) => {
            if (previous) client.setData<User>('user', previous);
          },
        }),
      }));
      expect(user.data()).toEqual({ name: 'Ada' });

      void rename.mutate('Grace');
      expect(user.data()).toEqual({ name: 'Grace' });
      expect(rename.isPending()).toBe(true);
      await tick(10);
      expect(user.data()).toEqual({ name: 'Ada' });
      expect(rename.status()).toBe('error');
    });

    it('keeps an optimistic update that the server confirms', async () => {
      client.setData<User>('user', { name: 'Ada' });
      let stored = 'Ada';
      const { user, rename } = run(() => ({
        user: injectQuery({ key: 'user', loader: (): User => ({ name: stored }) }),
        rename: injectMutation({
          mutator: async (name: string) => {
            await after(10, undefined);
            stored = name;
          },
          onMutate: (name) => {
            client.setData<User>('user', { name });
          },
          onSettled: () => client.invalidate('user'),
        }),
      }));
      void rename.mutate('Grace');
      expect(user.data()).toEqual({ name: 'Grace' });
      await tick(10);
      expect(user.data()).toEqual({ name: 'Grace' });
      expect(user.state()).toMatchObject({ isInvalidated: false, fetchStatus: 'idle' });
      expect(rename.status()).toBe('success');
    });

    it('announces each call with its name and scope', async () => {
      const events: MutationEvent[] = [];
      client.mutations.subscribe((event) => events.push(event));
      const save = run(() =>
        injectMutation({
          name: 'rename',
          scope: 'user',
          mutator: (name: string) => after(10, name),
        }),
      );
      void save.mutate('Ada');
      expect(client.mutations.snapshot()).toMatchObject([
        { name: 'rename', scope: 'user', state: { status: 'pending', variables: 'Ada' } },
      ]);
      await tick(10);
      expect(client.mutations.snapshot()).toEqual([]);
      expect(events.map(({ type, name }) => `${name} ${type}`)).toEqual([
        'rename start',
        'rename success',
      ]);
      expect(events[1].state).toMatchObject({ status: 'success', data: 'Ada' });
    });
  });

  describe('offline', () => {
    it('waits for the connection', async () => {
      goOffline();
      const mutator = vi.fn(() => 1);
      const save = run(() => injectMutation({ mutator }));
      void save.mutate();
      await tick(100);
      expect(mutator).not.toHaveBeenCalled();
      expect(save.state()).toMatchObject({ status: 'pending', isPaused: true });

      goOnline();
      await tick();
      expect(mutator).toHaveBeenCalledTimes(1);
      expect(save.state()).toMatchObject({ status: 'success', isPaused: false, data: 1 });
    });

    it('still runs onMutate, so that an optimistic update shows', async () => {
      goOffline();
      const onMutate = vi.fn();
      run(() => injectMutation({ mutator: () => 1, onMutate }))
        .mutate()
        .catch(() => undefined);
      await tick();
      expect(onMutate).toHaveBeenCalledTimes(1);
    });

    it('ignores the connection when told that the mutator does not need it', async () => {
      goOffline();
      const save = run(() => injectMutation({ mutator: () => 1, networkMode: 'always' }));
      await expect(save.mutate()).resolves.toBe(1);
    });

    it('does not keep the application from becoming stable while it waits', async () => {
      goOffline();
      const save = run(() => injectMutation({ mutator: () => 1 }));
      void save.mutate();
      const isStable = watchStability();
      await tick(100);
      await tick();
      expect(save.state().isPaused).toBe(true);
      expect(isStable()).toBe(true);
    });

    it('keeps the application unstable again while the mutator runs after the wait', async () => {
      goOffline();
      const save = run(() => injectMutation({ mutator: () => after(50, 1) }));
      void save.mutate();
      await tick(100);
      goOnline();
      await tick();
      const isStable = watchStability();
      await tick(40);
      expect(isStable()).toBe(false);
      await tick(10);
      await tick();
      expect(isStable()).toBe(true);
      expect(save.data()).toBe(1);
    });

    it('does not keep the application from becoming stable while it waits for its turn behind one that waits', async () => {
      goOffline();
      const [first, second] = run(() => [
        injectMutation({ scope: 'save', mutator: () => 1 }),
        injectMutation({ scope: 'save', mutator: () => 2 }),
      ]);
      void first.mutate();
      void second.mutate();
      const isStable = watchStability();
      await tick(100);
      await tick();
      expect(isStable()).toBe(true);
      goOnline();
      await tick();
      await tick();
      expect([first.data(), second.data()]).toEqual([1, 2]);
    });
  });

  describe('in a component', () => {
    @Component({
      selector: 'lib-rename',
      changeDetection: ChangeDetectionStrategy.OnPush,
      template: `
        <button type="button" [disabled]="rename.isPending()" (click)="rename.mutate('Grace')">
          Rename
        </button>
        <output>{{ rename.status() }}:{{ rename.data() ?? rename.error() }}</output>
      `,
    })
    class RenameComponent {
      static mutator = (name: string): Promise<string> => after(10, name);
      readonly rename = injectMutation({
        mutator: (name: string) => RenameComponent.mutator(name),
      });
    }

    const render = () => {
      const fixture = TestBed.createComponent(RenameComponent);
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      return {
        fixture,
        button: element.querySelector('button')!,
        output: element.querySelector('output')!,
      };
    };

    afterEach(() => {
      RenameComponent.mutator = (name) => after(10, name);
    });

    it('runs on a click, and the view follows its signals', async () => {
      const { fixture, button, output } = render();
      expect(output.textContent).toBe('idle:');
      expect(button.disabled).toBe(false);

      button.click();
      await tick();
      expect(button.disabled).toBe(true);
      expect(output.textContent).toBe('pending:');

      await tick(10);
      expect(button.disabled).toBe(false);
      expect(output.textContent).toBe('success:Grace');
      fixture.destroy();
    });

    it('shows a failure without anyone handling the promise', async () => {
      RenameComponent.mutator = () => Promise.reject(new Error('taken'));
      const { button, output } = render();
      button.click();
      await tick();
      expect(output.textContent).toBe('error:Error: taken');
      expect(button.disabled).toBe(false);
    });

    it('finishes a call that outlives the component', async () => {
      const { fixture, button } = render();
      const done = vi.fn();
      RenameComponent.mutator = (name) => after(10, name).finally(done);
      button.click();
      fixture.destroy();
      await tick(10);
      expect(done).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.rename.data()).toBe('Grace');
    });
  });

  describe('lifetime', () => {
    const createOwner = (): EnvironmentInjector =>
      createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const runIn = <T>(owner: EnvironmentInjector, callback: () => T): T =>
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
      runInInjectionContext(owner, callback);

    it('keeps the application from becoming stable while it runs', async () => {
      const save = run(() => injectMutation({ mutator: () => after(10, 1) }));
      await tick();
      void save.mutate();
      const isStable = watchStability();
      await tick(9);
      expect(isStable()).toBe(false);
      await tick(1);
      await tick();
      expect(isStable()).toBe(true);
    });

    it('lets the application become stable after a failure too', async () => {
      const save = run(() => injectMutation({ mutator: () => Promise.reject(new Error('x')) }));
      void save.mutate();
      const isStable = watchStability();
      await tick();
      await tick();
      expect(isStable()).toBe(true);
    });

    it('runs to completion after its owner is destroyed', async () => {
      const owner = createOwner();
      const onSuccess = vi.fn();
      const save = runIn(owner, () =>
        injectMutation({
          mutator: (name: string) => after(10, name),
          onSuccess: (name) => {
            onSuccess(name);
            client.setData('user', name);
          },
        }),
      );
      const result = save.mutate('Ada');
      owner.destroy();

      await tick(10);
      await expect(result).resolves.toBe('Ada');
      expect(onSuccess).toHaveBeenCalledExactlyOnceWith('Ada');
      expect(client.getData('user')).toBe('Ada');
      expect(save.status()).toBe('success');
    });

    it('can still be called after its owner is destroyed', async () => {
      const owner = createOwner();
      const save = runIn(owner, () => injectMutation({ mutator: () => 1 }));
      owner.destroy();
      await expect(save.mutate()).resolves.toBe(1);
    });

    it('runs to completion after the application is destroyed', async () => {
      const onSettled = vi.fn();
      const save = run(() => injectMutation({ mutator: () => after(10, 1), onSettled }));
      const result = save.mutate();
      TestBed.resetTestingModule();

      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe(1);
      expect(onSettled).toHaveBeenCalledExactlyOnceWith(1, null, undefined, undefined);
      expect(save.status()).toBe('success');
    });
  });
});
