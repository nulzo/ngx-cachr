import {
  createEnvironmentInjector,
  EnvironmentInjector,
  PLATFORM_ID,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueryObserver } from '../core/query-observer';
import { CacheClient } from './cache-client';
import { injectObserver } from './inject-observer';
import { provideNgxCachr } from './provide-ngx-cachr';

interface Options {
  key: string;
}

describe('injectObserver', () => {
  /** Records what happens to an observer, instead of following a query. */
  const createObserver = () => {
    const stops: (() => void)[] = [];
    return {
      stops,
      refetchInterval: signal<number | false>(false),
      sync: vi.fn(),
      destroy: vi.fn(),
      poll: vi.fn<(interval: number) => () => void>(() => {
        const stop = vi.fn();
        stops.push(stop);
        return stop;
      }),
    };
  };
  type FakeObserver = ReturnType<typeof createObserver>;

  let owner: EnvironmentInjector;
  let source: (() => Options) | undefined;

  /** Calls `injectObserver` in an injector that the test can destroy. */
  const inject = (options: Options | (() => Options)): FakeObserver =>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
    runInInjectionContext(owner, () =>
      injectObserver(options, (_client, optionsSource) => {
        source = optionsSource;
        return createObserver();
      }),
    );

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideNgxCachr()] });
    owner = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    source = undefined;
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('must be called in an injection context', () => {
    const create = vi.fn(createObserver);
    expect(() => injectObserver({ key: 'k' }, create)).toThrow(/NG0203/);
    expect(create).not.toHaveBeenCalled();
  });

  it('creates the observer once, with the client and a source of the options', () => {
    const create = vi.fn<(client: CacheClient, source: () => Options) => FakeObserver>(() =>
      createObserver(),
    );
    const options = { key: 'k' };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
    const observer = runInInjectionContext(owner, () => injectObserver(options, create));
    TestBed.tick();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toBe(TestBed.inject(CacheClient));
    expect(create.mock.calls[0][1]()).toBe(options);
    expect(create.mock.results[0].value).toBe(observer);
  });

  describe('options given as a value', () => {
    it('are applied at once, and only once', () => {
      const observer = inject({ key: 'k' });
      expect(observer.sync).toHaveBeenCalledTimes(1);
      TestBed.tick();
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(1);
    });
  });

  describe('options given as a function', () => {
    it('are applied when effects run, and again whenever they change', () => {
      const key = signal('a');
      const unrelated = signal(0);
      const observer = inject(() => ({ key: key() }));
      expect(observer.sync).not.toHaveBeenCalled();

      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(1);
      expect(source?.()).toEqual({ key: 'a' });

      key.set('b');
      expect(observer.sync).toHaveBeenCalledTimes(1);
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(2);
      expect(source?.()).toEqual({ key: 'b' });

      unrelated.set(1);
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(2);
    });

    it('are computed once per change, however often they are read', () => {
      const key = signal('a');
      const compute = vi.fn(() => ({ key: key() }));
      inject(compute);
      TestBed.tick();
      expect(source?.()).toBe(source?.());
      expect(compute).toHaveBeenCalledTimes(1);
      key.set('b');
      TestBed.tick();
      expect(compute).toHaveBeenCalledTimes(2);
    });

    it('are applied once for several changes between two rounds of effects', () => {
      const key = signal('a');
      const observer = inject(() => ({ key: key() }));
      TestBed.tick();
      key.set('b');
      key.set('c');
      key.set('d');
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(2);
    });

    it('do not depend on what the observer reads while it applies them', () => {
      const read = signal(0);
      const observer = inject(() => ({ key: 'k' }));
      observer.sync.mockImplementation(() => void read());
      TestBed.tick();
      read.set(1);
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(1);
    });
  });

  describe('on the server', () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideNgxCachr(), { provide: PLATFORM_ID, useValue: 'server' }],
      });
      owner = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    });

    it('never polls, because it renders only once', () => {
      const observer = inject({ key: 'k' });
      observer.refetchInterval.set(100);
      TestBed.tick();
      observer.refetchInterval.set(200);
      TestBed.tick();
      expect(observer.poll).not.toHaveBeenCalled();
    });

    it('still follows the options', () => {
      const key = signal('a');
      const observer = inject(() => ({ key: key() }));
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(1);
      key.set('b');
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(2);
      expect(source?.()).toEqual({ key: 'b' });
    });

    it('still destroys the observer with its owner', () => {
      const observer = inject({ key: 'k' });
      owner.destroy();
      expect(observer.destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('polling', () => {
    it('does not start without an interval', () => {
      const observer = inject({ key: 'k' });
      TestBed.tick();
      observer.refetchInterval.set(0);
      TestBed.tick();
      expect(observer.poll).not.toHaveBeenCalled();
    });

    it('starts with the interval, and restarts when that changes', () => {
      const observer = inject({ key: 'k' });
      observer.refetchInterval.set(100);
      TestBed.tick();
      expect(observer.poll.mock.calls).toEqual([[100]]);
      expect(observer.stops[0]).not.toHaveBeenCalled();

      observer.refetchInterval.set(200);
      TestBed.tick();
      expect(observer.poll.mock.calls).toEqual([[100], [200]]);
      expect(observer.stops[0]).toHaveBeenCalledTimes(1);
      expect(observer.stops[1]).not.toHaveBeenCalled();
    });

    it('stops when the interval is taken away', () => {
      const observer = inject({ key: 'k' });
      observer.refetchInterval.set(100);
      TestBed.tick();
      observer.refetchInterval.set(false);
      TestBed.tick();
      expect(observer.poll).toHaveBeenCalledTimes(1);
      expect(observer.stops[0]).toHaveBeenCalledTimes(1);
    });

    it('is not restarted by a change of the options that keeps the interval', () => {
      const key = signal('a');
      const observer = inject(() => ({ key: key() }));
      observer.refetchInterval.set(100);
      TestBed.tick();
      key.set('b');
      TestBed.tick();
      expect(observer.poll).toHaveBeenCalledTimes(1);
      expect(observer.stops[0]).not.toHaveBeenCalled();
    });

    it('stops when the owner is destroyed', () => {
      const observer = inject({ key: 'k' });
      observer.refetchInterval.set(100);
      TestBed.tick();
      owner.destroy();
      expect(observer.stops[0]).toHaveBeenCalledTimes(1);

      observer.refetchInterval.set(200);
      TestBed.tick();
      expect(observer.poll).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the owner is destroyed', () => {
    it('destroys the observer, once', () => {
      const observer = inject(() => ({ key: 'k' }));
      TestBed.tick();
      expect(observer.destroy).not.toHaveBeenCalled();
      owner.destroy();
      expect(observer.destroy).toHaveBeenCalledTimes(1);
    });

    it('no longer applies options', () => {
      const key = signal('a');
      const observer = inject(() => ({ key: key() }));
      TestBed.tick();
      owner.destroy();
      key.set('b');
      TestBed.tick();
      expect(observer.sync).toHaveBeenCalledTimes(1);
    });

    it('destroys an observer whose options were never applied', () => {
      const observer = inject(() => ({ key: 'k' }));
      owner.destroy();
      TestBed.tick();
      expect(observer.sync).not.toHaveBeenCalled();
      expect(observer.destroy).toHaveBeenCalledTimes(1);
    });

    it('leaves the observers of other owners alone', () => {
      const first = inject({ key: 'a' });
      const other = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
      const second = runInInjectionContext(other, () =>
        injectObserver({ key: 'b' }, () => createObserver()),
      );
      owner.destroy();
      expect(first.destroy).toHaveBeenCalledTimes(1);
      expect(second.destroy).not.toHaveBeenCalled();
    });
  });

  it('drives a real observer the same way', async () => {
    vi.useFakeTimers();
    const key = signal('a');
    const loader = vi.fn(
      ({ key: current }: { key: string | number | readonly unknown[] }) => current,
    );
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
    const observer = runInInjectionContext(owner, () =>
      injectObserver(
        () => ({ key: key(), loader, retry: false }),
        (client, optionsSource) => new QueryObserver(client, optionsSource),
      ),
    );
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.result().data).toBe('a');

    key.set('b');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.result().data).toBe('b');

    owner.destroy();
    expect(observer.query).toBeUndefined();
    expect(
      TestBed.inject(CacheClient)
        .snapshot()
        .map(({ observers }) => observers),
    ).toEqual([0, 0]);
  });
});
