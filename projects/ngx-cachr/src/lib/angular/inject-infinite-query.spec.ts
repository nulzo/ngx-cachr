import {
  ChangeDetectionStrategy,
  Component,
  computed,
  createEnvironmentInjector,
  EnvironmentInjector,
  input,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { after } from '../../testing/test-environment';
import type { InfiniteData, PageLoaderContext } from '../core/infinite';
import { CacheClient } from './cache-client';
import { injectInfiniteQuery, type InfiniteQueryResult } from './inject-infinite-query';
import { provideNgxCachr } from './provide-ngx-cachr';

interface Page {
  cursor: number;
  items: string[];
}

type Feed = InfiniteQueryResult<Page, number>;

describe('injectInfiniteQuery', () => {
  let client: CacheClient;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false } })],
    });
    client = TestBed.inject(CacheClient);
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
  const createOwner = (): EnvironmentInjector =>
    createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
  const runIn = <T>(owner: EnvironmentInjector, callback: () => T): T =>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- it is an Injector
    runInInjectionContext(owner, callback);

  /** Describes a list whose pages are numbered `first` to `last`. Each takes 10 ms to load. */
  const feed = (list = 'home', bounds: { first?: number; last?: number } = {}) => {
    const range = { first: 0, last: 2, ...bounds };
    return {
      range,
      key: ['feed', list],
      loader: vi.fn(({ pageParam }: PageLoaderContext<number>): Promise<Page> =>
        after(10, { cursor: pageParam, items: [`${list} ${pageParam}`] }),
      ),
      initialPageParam: 0,
      getNextPageParam: ({ cursor }: Page) => (cursor < range.last ? cursor + 1 : undefined),
      getPreviousPageParam: ({ cursor }: Page) => (cursor > range.first ? cursor - 1 : undefined),
    };
  };
  const cursors = (query: Feed): number[] | undefined =>
    query.data()?.pages.map((page) => page.cursor);
  const requested = (options: ReturnType<typeof feed>): number[] =>
    options.loader.mock.calls.map(([{ pageParam }]) => pageParam);
  const addNext = async (query: Feed): Promise<void> => {
    void query.fetchNextPage();
    await tick(10);
  };

  it('must be called in an injection context', () => {
    expect(() => injectInfiniteQuery(feed())).toThrow(/NG0203/);
    expect(client.snapshot()).toEqual([]);
  });

  describe('the first page', () => {
    it('is loaded with the initial parameter', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      expect(query.isPending()).toBe(true);
      expect(query.isFetching()).toBe(true);
      expect(query.data()).toBeUndefined();
      expect(query.hasNextPage()).toBe(false);
      expect(query.hasPreviousPage()).toBe(false);
      expect(query.isFetchingNextPage()).toBe(false);
      expect(query.isFetchingPreviousPage()).toBe(false);

      await tick(10);
      expect(query.data()).toEqual({
        pages: [{ cursor: 0, items: ['home 0'] }],
        pageParams: [0],
      });
      expect(query.status()).toBe('success');
      expect(query.isFetching()).toBe(false);
      expect(query.hasNextPage()).toBe(true);
      expect(query.hasPreviousPage()).toBe(false);
      expect(options.loader).toHaveBeenCalledTimes(1);
      expect(options.loader.mock.calls[0][0].key).toEqual(['feed', 'home']);
    });

    it('can be in the middle of the list', async () => {
      const query = run(() => injectInfiniteQuery({ ...feed(), initialPageParam: 1 }));
      await tick(10);
      expect(cursors(query)).toEqual([1]);
      expect(query.hasNextPage()).toBe(true);
      expect(query.hasPreviousPage()).toBe(true);
    });

    it('is the only one if nothing follows', async () => {
      const options = feed('home', { last: 0 });
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      expect(query.hasNextPage()).toBe(false);
      await query.fetchNextPage();
      await query.fetchPreviousPage();
      expect(requested(options)).toEqual([0]);
      expect(query.isFetchingNextPage()).toBe(false);
    });

    it('has no previous page unless told how to find one', async () => {
      const options = { ...feed(), initialPageParam: 1, getPreviousPageParam: undefined };
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      expect(query.hasPreviousPage()).toBe(false);
      await query.fetchPreviousPage();
      expect(cursors(query)).toEqual([1]);
    });

    it('waits for its signal when the options are a function', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(() => options));
      expect(options.loader).not.toHaveBeenCalled();
      await tick(10);
      expect(cursors(query)).toEqual([0]);
    });

    it('is not loaded while disabled', async () => {
      const enabled = signal(false);
      const options = feed();
      const query = run(() => injectInfiniteQuery(() => ({ ...options, enabled: enabled() })));
      await tick(10);
      expect(options.loader).not.toHaveBeenCalled();
      expect(query.hasNextPage()).toBe(false);

      enabled.set(true);
      await tick(10);
      expect(cursors(query)).toEqual([0]);
    });

    it('is not counted while a placeholder stands in for it', async () => {
      const placeholder: InfiniteData<Page, number> = {
        pages: [{ cursor: 0, items: ['…'] }],
        pageParams: [0],
      };
      const query = run(() => injectInfiniteQuery({ ...feed(), placeholder }));
      expect(query.data()).toBe(placeholder);
      expect(query.isPlaceholder()).toBe(true);
      expect(query.hasNextPage()).toBe(false);
      await tick(10);
      expect(query.isPlaceholder()).toBe(false);
      expect(query.hasNextPage()).toBe(true);
    });
  });

  describe('more pages', () => {
    it('are added at the end, one request at a time', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);

      void query.fetchNextPage();
      void query.fetchNextPage();
      expect(query.isFetchingNextPage()).toBe(true);
      expect(query.isFetchingPreviousPage()).toBe(false);
      expect(query.isFetching()).toBe(true);
      expect(query.isPending()).toBe(false);
      expect(cursors(query)).toEqual([0]);

      await tick(10);
      expect(query.data()).toEqual({
        pages: [
          { cursor: 0, items: ['home 0'] },
          { cursor: 1, items: ['home 1'] },
        ],
        pageParams: [0, 1],
      });
      expect(query.isFetchingNextPage()).toBe(false);
      expect(query.isFetching()).toBe(false);
      expect(requested(options)).toEqual([0, 1]);
    });

    it('are added at the start', async () => {
      const options = { ...feed(), initialPageParam: 1 };
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);

      void query.fetchPreviousPage();
      expect(query.isFetchingPreviousPage()).toBe(true);
      expect(query.isFetchingNextPage()).toBe(false);
      await tick(10);
      expect(cursors(query)).toEqual([0, 1]);
      expect(query.data()?.pageParams).toEqual([0, 1]);
      expect(query.isFetchingPreviousPage()).toBe(false);
      expect(query.hasPreviousPage()).toBe(false);
      expect(query.hasNextPage()).toBe(true);
    });

    it('stop at the end of the list', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      await addNext(query);
      expect(query.hasNextPage()).toBe(false);
      await addNext(query);
      expect(cursors(query)).toEqual([0, 1, 2]);
      expect(requested(options)).toEqual([0, 1, 2]);
    });

    it('come one direction at a time', async () => {
      const options = { ...feed(), initialPageParam: 1 };
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);

      void query.fetchNextPage();
      void query.fetchPreviousPage();
      expect(query.isFetchingNextPage()).toBe(true);
      expect(query.isFetchingPreviousPage()).toBe(false);
      await tick(10);
      expect(cursors(query)).toEqual([1, 2]);

      void query.fetchPreviousPage();
      await tick(10);
      expect(cursors(query)).toEqual([0, 1, 2]);
    });

    it('wait for the first page if asked for too early', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      void query.fetchNextPage();
      expect(query.isFetchingNextPage()).toBe(true);
      await tick(10);
      expect(cursors(query)).toEqual([0]);
      expect(query.isFetchingNextPage()).toBe(true);
      await tick(10);
      expect(cursors(query)).toEqual([0, 1]);
      expect(query.isFetchingNextPage()).toBe(false);
      expect(requested(options)).toEqual([0, 1]);
    });

    it('may have a falsy parameter: only null and undefined end the list', async () => {
      const loader = vi.fn(({ pageParam }: PageLoaderContext<number>) => `page ${pageParam}`);
      const query = run(() =>
        injectInfiniteQuery({
          key: 'countdown',
          loader,
          initialPageParam: 1,
          getNextPageParam: (_page, _pages, pageParam) => (pageParam > 0 ? pageParam - 1 : null),
        }),
      );
      await tick();
      expect(query.hasNextPage()).toBe(true);
      await query.fetchNextPage();
      expect(query.data()).toEqual({ pages: ['page 1', 'page 0'], pageParams: [1, 0] });
      expect(query.hasNextPage()).toBe(false);
      await query.fetchNextPage();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('are found with all pages and parameters at hand', async () => {
      const getNextPageParam = vi.fn(() => undefined);
      const query = run(() => injectInfiniteQuery({ ...feed(), getNextPageParam }));
      await tick(10);
      expect(query.hasNextPage()).toBe(false);
      expect(getNextPageParam).toHaveBeenLastCalledWith(
        { cursor: 0, items: ['home 0'] },
        [{ cursor: 0, items: ['home 0'] }],
        0,
        [0],
      );
    });

    it('reach every consumer, but only the one who asked says it is adding a page', async () => {
      const options = feed();
      const [asking, watching] = run(() => [
        injectInfiniteQuery(options),
        injectInfiniteQuery(options),
      ]);
      await tick(10);
      expect(requested(options)).toEqual([0]);

      void asking.fetchNextPage();
      expect(asking.isFetchingNextPage()).toBe(true);
      expect(watching.isFetchingNextPage()).toBe(false);
      expect(watching.isFetching()).toBe(true);
      await tick(10);
      expect(cursors(watching)).toEqual([0, 1]);
      expect(watching.data()).toBe(asking.data());
    });

    it('update what is derived from the pages', async () => {
      const query = run(() => injectInfiniteQuery(feed()));
      const items = computed(() => query.data()?.pages.flatMap((page) => page.items) ?? []);
      expect(items()).toEqual([]);
      await tick(10);
      expect(items()).toEqual(['home 0']);
      await addNext(query);
      expect(items()).toEqual(['home 0', 'home 1']);
    });
  });

  describe('maxPages', () => {
    it('drops pages from the other end, and can load them again', async () => {
      const options = { ...feed('home', { last: 5 }), maxPages: 2 };
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      await addNext(query);
      expect(cursors(query)).toEqual([1, 2]);
      expect(query.data()?.pageParams).toEqual([1, 2]);
      expect(query.hasPreviousPage()).toBe(true);
      expect(query.hasNextPage()).toBe(true);

      void query.fetchPreviousPage();
      await tick(10);
      expect(cursors(query)).toEqual([0, 1]);
      expect(query.hasPreviousPage()).toBe(false);
    });

    it('refetches the pages that were kept', async () => {
      const options = { ...feed('home', { last: 5 }), maxPages: 2 };
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      await addNext(query);
      options.loader.mockClear();

      void query.refetch();
      await tick(20);
      expect(requested(options)).toEqual([1, 2]);
      expect(cursors(query)).toEqual([1, 2]);
    });

    it('keeps a single page when set to 1', async () => {
      const query = run(() => injectInfiniteQuery({ ...feed(), maxPages: 1 }));
      await tick(10);
      await addNext(query);
      expect(cursors(query)).toEqual([1]);
      expect(query.hasPreviousPage()).toBe(true);
      expect(query.hasNextPage()).toBe(true);
    });
  });

  describe('refetching', () => {
    it('loads all pages again, one after another', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      await addNext(query);
      const before = query.data();
      options.loader.mockClear();

      void query.refetch();
      expect(query.isFetching()).toBe(true);
      expect(query.isFetchingNextPage()).toBe(false);
      await tick(10);
      expect(requested(options)).toEqual([0, 1]);
      await tick(20);
      expect(requested(options)).toEqual([0, 1, 2]);
      expect(query.isFetching()).toBe(false);
      expect(query.data()).toBe(before);
      expect(query.state().dataUpdateCount).toBe(4);
    });

    it('happens when the list is invalidated', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      options.loader.mockClear();

      void client.invalidate('feed');
      await tick(20);
      expect(requested(options)).toEqual([0, 1]);
      expect(cursors(query)).toEqual([0, 1]);
    });

    it('ends with fewer pages if the list became shorter', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      await addNext(query);

      options.range.last = 1;
      void query.refetch();
      await tick(30);
      expect(cursors(query)).toEqual([0, 1]);
      expect(query.hasNextPage()).toBe(false);
    });

    it('lets a running refetch finish before adding a page', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      options.loader.mockClear();

      void query.refetch();
      void query.fetchNextPage();
      expect(query.isFetchingNextPage()).toBe(true);
      await tick(30);
      expect(requested(options)).toEqual([0, 1, 2]);
      expect(cursors(query)).toEqual([0, 1, 2]);
      expect(query.isFetchingNextPage()).toBe(false);
    });

    it('shows what the client writes', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      client.setData<InfiniteData<Page, number>>(options.key, {
        pages: [{ cursor: 2, items: ['written'] }],
        pageParams: [2],
      });
      expect(cursors(query)).toEqual([2]);
      expect(query.hasNextPage()).toBe(false);
      expect(query.hasPreviousPage()).toBe(true);
    });
  });

  describe('failures', () => {
    it('of a later page keep the earlier ones, and never reject', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      const error = new Error('page 1');
      options.loader.mockRejectedValueOnce(error);

      await expect(query.fetchNextPage()).resolves.toBeUndefined();
      expect(query.status()).toBe('error');
      expect(query.error()).toBe(error);
      expect(cursors(query)).toEqual([0]);
      expect(query.isFetchingNextPage()).toBe(false);
      expect(query.isFetching()).toBe(false);
      expect(query.hasNextPage()).toBe(true);

      await addNext(query);
      expect(cursors(query)).toEqual([0, 1]);
      expect(query.status()).toBe('success');
      expect(query.error()).toBeNull();
    });

    it('of an earlier page never reject either', async () => {
      const options = { ...feed(), initialPageParam: 1 };
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      options.loader.mockRejectedValueOnce(new Error('page 0'));

      await expect(query.fetchPreviousPage()).resolves.toBeUndefined();
      expect(query.status()).toBe('error');
      expect(cursors(query)).toEqual([1]);
      expect(query.isFetchingPreviousPage()).toBe(false);
      expect(query.hasPreviousPage()).toBe(true);
    });

    it('of the first page leave nothing to add to, until a refetch succeeds', async () => {
      const options = feed();
      const error = new Error('page 0');
      options.loader.mockRejectedValueOnce(error);
      const query = run(() => injectInfiniteQuery(options));
      await tick();
      expect(query.status()).toBe('error');
      expect(query.error()).toBe(error);
      expect(query.data()).toBeUndefined();
      expect(query.hasNextPage()).toBe(false);
      expect(query.hasPreviousPage()).toBe(false);
      await expect(query.fetchNextPage()).resolves.toBeUndefined();

      void query.refetch();
      await tick(10);
      expect(cursors(query)).toEqual([0]);
      expect(query.hasNextPage()).toBe(true);
    });

    it('in the middle of a refetch keep all pages as they were', async () => {
      const options = feed();
      const query = run(() => injectInfiniteQuery(options));
      await tick(10);
      await addNext(query);
      const before = query.data();

      options.loader
        .mockImplementationOnce(({ pageParam }) => after(10, { cursor: pageParam, items: ['new'] }))
        .mockRejectedValueOnce(new Error('page 1'));
      void query.refetch();
      await tick(20);
      expect(query.status()).toBe('error');
      expect(query.isFetching()).toBe(false);
      expect(query.data()).toBe(before);
    });

    it('are retried as configured', async () => {
      const options = { ...feed(), retry: 1, retryDelay: 100 };
      options.loader.mockRejectedValueOnce(new Error('page 0'));
      const query = run(() => injectInfiniteQuery(options));
      await tick();
      expect(query.state()).toMatchObject({ status: 'pending', failureCount: 1 });
      await tick(110);
      expect(cursors(query)).toEqual([0]);
      expect(requested(options)).toEqual([0, 0]);
    });
  });

  describe('a changed key', () => {
    it('starts a new list, and finds the old one as it was', async () => {
      const list = signal<'home' | 'news'>('home');
      const lists = {
        home: { ...feed('home'), staleTime: 60_000 },
        news: { ...feed('news'), staleTime: 60_000 },
      };
      const query = run(() => injectInfiniteQuery(() => lists[list()]));
      await tick(10);
      await addNext(query);
      expect(query.data()?.pages.flatMap((page) => page.items)).toEqual(['home 0', 'home 1']);

      list.set('news');
      TestBed.tick();
      expect(query.data()).toBeUndefined();
      expect(query.isPending()).toBe(true);
      expect(query.hasNextPage()).toBe(false);
      await tick(10);
      expect(query.data()?.pages.flatMap((page) => page.items)).toEqual(['news 0']);
      expect(query.hasNextPage()).toBe(true);

      list.set('home');
      TestBed.tick();
      expect(query.data()?.pages.flatMap((page) => page.items)).toEqual(['home 0', 'home 1']);
      expect(query.isFetching()).toBe(false);
      await tick(100);
      expect(requested(lists.home)).toEqual([0, 1]);
      expect(requested(lists.news)).toEqual([0]);
    });

    it('refetches all pages of a stale list that it returns to', async () => {
      const list = signal<'home' | 'news'>('home');
      const lists = {
        home: { ...feed('home'), staleTime: 0 },
        news: { ...feed('news'), staleTime: 0 },
      };
      const query = run(() => injectInfiniteQuery(() => lists[list()]));
      await tick(10);
      await addNext(query);
      list.set('news');
      await tick(10);
      lists.home.loader.mockClear();

      list.set('home');
      TestBed.tick();
      expect(cursors(query)).toEqual([0, 1]);
      expect(query.isFetching()).toBe(true);
      await tick(20);
      expect(requested(lists.home)).toEqual([0, 1]);
    });

    it('does not put a page that was on its way into the new list', async () => {
      const list = signal<'home' | 'news'>('home');
      const lists = { home: feed('home'), news: feed('news') };
      const query = run(() => injectInfiniteQuery(() => lists[list()]));
      await tick(10);

      void query.fetchNextPage();
      list.set('news');
      await tick(10);
      expect(query.data()?.pages.flatMap((page) => page.items)).toEqual(['news 0']);
      expect(query.isFetchingNextPage()).toBe(false);
      expect(
        client
          .getData<InfiniteData<Page, number>>(lists.home.key)
          ?.pages.map((page) => page.cursor),
      ).toEqual([0, 1]);
    });
  });

  describe('in a component', () => {
    @Component({
      selector: 'lib-feed',
      changeDetection: ChangeDetectionStrategy.OnPush,
      template: `
        <ul>
          @for (item of items(); track item) {
            <li>{{ item }}</li>
          }
        </ul>
        @if (feed.hasNextPage()) {
          <button
            type="button"
            [disabled]="feed.isFetchingNextPage()"
            (click)="feed.fetchNextPage()"
          >
            More
          </button>
        }
      `,
    })
    class FeedComponent {
      readonly list = input.required<string>();
      readonly feed = injectInfiniteQuery(() => ({
        key: ['feed', this.list()],
        loader: ({ key: [, list], pageParam }): Promise<Page> =>
          after(10, { cursor: pageParam, items: [`${list} ${pageParam}`] }),
        initialPageParam: 0,
        getNextPageParam: ({ cursor }) => (cursor < 1 ? cursor + 1 : undefined),
      }));
      readonly items = computed(() => this.feed.data()?.pages.flatMap((page) => page.items) ?? []);
    }

    it('renders the pages, loads more on a click and follows its input', async () => {
      const fixture = TestBed.createComponent(FeedComponent);
      fixture.componentRef.setInput('list', 'home');
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      const items = (): (string | null)[] =>
        [...element.querySelectorAll('li')].map((item) => item.textContent);
      const button = (): HTMLButtonElement | null => element.querySelector('button');
      expect(items()).toEqual([]);
      expect(button()).toBeNull();

      await tick(10);
      expect(items()).toEqual(['home 0']);
      expect(button()?.disabled).toBe(false);

      button()?.click();
      await tick();
      expect(button()?.disabled).toBe(true);
      await tick(10);
      expect(items()).toEqual(['home 0', 'home 1']);
      expect(button()).toBeNull();

      fixture.componentRef.setInput('list', 'news');
      await tick();
      expect(items()).toEqual([]);
      await tick(10);
      expect(items()).toEqual(['news 0']);

      fixture.destroy();
      expect(client.snapshot().map(({ observers }) => observers)).toEqual([0, 0]);
    });
  });

  describe('cleanup', () => {
    it('aborts a page that is on its way when its owner is destroyed', async () => {
      const owner = createOwner();
      const signals: AbortSignal[] = [];
      const options = feed();
      options.loader.mockImplementation(({ pageParam, abortSignal }) => {
        signals.push(abortSignal);
        return after(10, { cursor: pageParam, items: [] });
      });
      const query = runIn(owner, () => injectInfiniteQuery(options));
      await tick(10);

      const pending = query.fetchNextPage();
      owner.destroy();
      expect(signals.map((signal) => signal.aborted)).toEqual([false, true]);
      await expect(pending).resolves.toBeUndefined();
      await tick(10);
      expect(query.isFetchingNextPage()).toBe(false);
      expect(client.getData<InfiniteData<Page, number>>(options.key)?.pageParams).toEqual([0]);
      expect(client.snapshot()).toMatchObject([
        { observers: 0, state: { status: 'success', fetchStatus: 'idle' } },
      ]);
    });

    it('lets the page finish into the cache if the loader ignores the signal', async () => {
      const owner = createOwner();
      const options = feed();
      const query = runIn(owner, () => injectInfiniteQuery(options));
      await tick(10);

      void query.fetchNextPage();
      owner.destroy();
      await tick(10);
      expect(client.getData<InfiniteData<Page, number>>(options.key)?.pageParams).toEqual([0, 1]);
    });

    it('aborts the first page as well', async () => {
      const owner = createOwner();
      const signals: AbortSignal[] = [];
      const options = feed();
      options.loader.mockImplementation(({ pageParam, abortSignal }) => {
        signals.push(abortSignal);
        return after(10, { cursor: pageParam, items: [] });
      });
      runIn(owner, () => injectInfiniteQuery(options));
      owner.destroy();
      expect(signals[0].aborted).toBe(true);
      await tick(10);
      expect(client.getData(options.key)).toBeUndefined();
    });

    it('adds nothing afterwards', async () => {
      const owner = createOwner();
      const options = feed();
      const query = runIn(owner, () => injectInfiniteQuery(options));
      await tick(10);
      owner.destroy();

      await expect(query.fetchNextPage()).resolves.toBeUndefined();
      await expect(query.fetchPreviousPage()).resolves.toBeUndefined();
      await tick(10);
      expect(requested(options)).toEqual([0]);
      expect(query.isFetchingNextPage()).toBe(false);
    });
  });
});
