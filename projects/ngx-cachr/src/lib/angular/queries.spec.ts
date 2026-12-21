import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  effect,
  EnvironmentInjector,
  input,
  PLATFORM_ID,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { after } from '../../testing/test-environment';
import { CacheClient } from './cache-client';
import { injectInfiniteQuery } from './inject-infinite-query';
import { injectMutation } from './inject-mutation';
import { injectQuery } from './inject-query';
import { provideNgxCachr } from './provide-ngx-cachr';
import { queryOptions } from './query-options';

describe('Angular API', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false } })],
    });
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
  const setVisibility = (state: DocumentVisibilityState): void => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  };

  describe('injectQuery', () => {
    it('follows its signals', async () => {
      const id = signal(1);
      const query = run(() =>
        injectQuery(() => ({
          key: ['user', id()],
          loader: ({ key: [, userId] }) => after(10, `user ${userId}`),
        })),
      );
      TestBed.tick();
      expect(query.isPending()).toBe(true);
      expect(query.isFetching()).toBe(true);
      await tick(10);
      expect(query.data()).toBe('user 1');
      expect(query.status()).toBe('success');
      expect(query.isPlaceholder()).toBe(false);
      expect(query.isPending()).toBe(false);

      id.set(2);
      TestBed.tick();
      expect(query.data()).toBeUndefined();
      await tick(10);
      expect(query.data()).toBe('user 2');
    });

    it('exposes errors and recovers with refetch', async () => {
      const error = new Error('x');
      const loader = vi.fn<() => Promise<number>>();
      loader.mockRejectedValueOnce(error).mockResolvedValue(1);
      const query = run(() => injectQuery({ key: 'k', loader }));
      await tick();
      expect(query.error()).toBe(error);
      await query.refetch();
      expect(query.error()).toBeNull();
      expect(query.data()).toBe(1);
      expect(query.state().failureCount).toBe(0);
    });

    it('refetches the current key, even before the effect has run', async () => {
      const id = signal(1);
      const query = run(() =>
        injectQuery(() => ({ key: ['k', id()], loader: ({ key: [, value] }) => value })),
      );
      await tick();
      id.set(2);
      await query.refetch();
      expect(query.data()).toBe(2);
    });

    it('works with required inputs in a template', async () => {
      @Component({
        selector: 'lib-user',
        changeDetection: ChangeDetectionStrategy.OnPush,
        template: `{{ user.data() ?? 'loading' }}`,
      })
      class UserComponent {
        readonly id = input.required<number>();
        readonly user = injectQuery(() => ({ key: ['user', this.id()], loader: () => 'Ada' }));
      }
      const fixture = TestBed.createComponent(UserComponent);
      fixture.componentRef.setInput('id', 1);
      await tick();
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).toBe('Ada');
    });

    it('refetches when the page becomes visible again', async () => {
      const loader = vi.fn(() => 1);
      run(() => injectQuery({ key: 'k', loader, staleTime: 0 }));
      await tick();
      setVisibility('hidden');
      expect(loader).toHaveBeenCalledTimes(1);
      setVisibility('visible');
      expect(loader).toHaveBeenCalledTimes(2);
    });
  });

  describe('refetchInterval', () => {
    it('refetches on a timer until the injector is destroyed', async () => {
      const loader = vi.fn(() => 1);
      const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
      runInInjectionContext(injector, () =>
        injectQuery({ key: 'k', loader, refetchInterval: 100 }),
      );
      await tick(350);
      expect(loader).toHaveBeenCalledTimes(4);
      injector.destroy();
      await tick(350);
      expect(loader).toHaveBeenCalledTimes(4);
    });

    it('can depend on the data, to poll until something is done', async () => {
      let progress = 0;
      const query = run(() =>
        injectQuery({
          key: 'job',
          loader: () => ++progress,
          refetchInterval: ({ data = 0 }) => (data < 3 ? 100 : false),
        }),
      );
      for (let i = 0; i < 10; i++) await tick(100);
      expect(query.data()).toBe(3);
    });

    it('pauses while disabled', async () => {
      const enabled = signal(true);
      const loader = vi.fn(() => 1);
      run(() =>
        injectQuery(() => ({ key: 'k', loader, refetchInterval: 100, enabled: enabled() })),
      );
      await tick();
      enabled.set(false);
      await tick(500);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it.each([
      { refetchInBackground: false, calls: 1 },
      { refetchInBackground: true, calls: 4 },
    ])('in a hidden page: %o', async ({ refetchInBackground, calls }) => {
      const loader = vi.fn(() => 1);
      run(() => injectQuery({ key: 'k', loader, refetchInterval: 100, refetchInBackground }));
      await tick();
      setVisibility('hidden');
      await tick(350);
      expect(loader).toHaveBeenCalledTimes(calls);
    });

    it('does not run on the server', async () => {
      TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });
      const loader = vi.fn(() => 1);
      run(() => injectQuery({ key: 'k', loader, refetchInterval: 100 }));
      await tick(350);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('does not keep the application from becoming stable', async () => {
      run(() => injectQuery({ key: 'k', loader: () => 1, refetchInterval: 60_000 }));
      await tick(100);
      await expect(TestBed.inject(ApplicationRef).whenStable()).resolves.toBeUndefined();
    });
  });

  it('injectInfiniteQuery loads page by page', async () => {
    const query = run(() =>
      injectInfiniteQuery({
        key: 'numbers',
        loader: ({ pageParam }) => after(10, [pageParam, pageParam + 1]),
        initialPageParam: 0,
        getNextPageParam: (page, _pages, param) => (param < 2 ? param + page.length : undefined),
      }),
    );
    await tick(10);
    expect(query.hasNextPage()).toBe(true);
    void query.fetchNextPage();
    expect(query.isFetchingNextPage()).toBe(true);
    expect(query.isFetchingPreviousPage()).toBe(false);
    await tick(10);
    expect(query.data()?.pages).toEqual([
      [0, 1],
      [2, 3],
    ]);
    expect(query.hasNextPage()).toBe(false);
    expect(query.hasPreviousPage()).toBe(false);
    await query.fetchPreviousPage();
    expect(query.data()?.pages).toHaveLength(2);
  });

  describe('injectMutation', () => {
    it('exposes its state as signals', async () => {
      const save = run(() => injectMutation({ mutator: (name: string) => after(10, name.length) }));
      expect(save.status()).toBe('idle');
      void save.mutate('Ada');
      expect(save.isPending()).toBe(true);
      expect(save.variables()).toBe('Ada');
      await tick(10);
      expect(save.data()).toBe(3);
      expect(save.error()).toBeNull();
      expect(save.state().failureCount).toBe(0);
      save.reset();
      expect(save.status()).toBe('idle');
    });

    it('does not make a calling effect depend on what the callbacks read', async () => {
      const read = signal(0);
      const save = run(() => injectMutation({ mutator: () => 1, onMutate: () => read() }));
      const body = vi.fn(() => void save.mutate());
      run(() => effect(body));
      await tick();
      read.set(1);
      await tick();
      expect(body).toHaveBeenCalledTimes(1);
    });
  });

  it('queryOptions can be shared between components and the client', async () => {
    const userQuery = (id: number) =>
      queryOptions({ key: ['user', id], loader: ({ key: [, userId] }) => userId * 2 });
    const doubled: number = await TestBed.inject(CacheClient).fetch(userQuery(2));
    expect(doubled).toBe(4);
    const query = run(() => injectQuery(() => userQuery(2)));
    await tick();
    expect(query.data()?.toFixed()).toBe('4');
  });
});
