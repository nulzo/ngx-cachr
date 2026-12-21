import {
  after,
  createTestClient,
  flush,
  type TestEnvironment,
} from '../../testing/test-environment';
import { InfiniteObserver, type InfiniteQueryOptions } from './infinite';
import type { QueryClient } from './query-client';

interface Page {
  items: string[];
  next?: number;
  previous?: number;
}

/** Five pages, numbered 0 to 4. `revision` shows which request an item came from. */
const createServer = () => {
  const server = {
    revision: 'a',
    load: vi.fn((page: number): Promise<Page> =>
      after(10, {
        items: [`${page}${server.revision}`],
        next: page < 4 ? page + 1 : undefined,
        previous: page > 0 ? page - 1 : undefined,
      }),
    ),
  };
  return server;
};

describe('InfiniteObserver', () => {
  let client: QueryClient;
  let server: ReturnType<typeof createServer>;

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client } = createTestClient());
    server = createServer();
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  const observe = (
    options: Partial<InfiniteQueryOptions<Page, number>> = {},
  ): InfiniteObserver<Page, number> => {
    const observer = new InfiniteObserver<Page, number>(client, () => ({
      key: 'list',
      loader: ({ pageParam }) => server.load(pageParam),
      initialPageParam: 0,
      getNextPageParam: (page) => page.next,
      getPreviousPageParam: (page) => page.previous,
      ...options,
    }));
    observer.sync();
    return observer;
  };
  const items = (observer: InfiniteObserver<Page, number>): string[] | undefined =>
    observer.result().data?.pages.flatMap((page) => page.items);
  const tick = (ms = 10): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

  it('loads the first page, then adds pages at either end', async () => {
    const observer = observe({ initialPageParam: 2 });
    expect(observer.hasNextPage()).toBe(false);
    await tick();
    expect(items(observer)).toEqual(['2a']);
    expect(observer.hasNextPage()).toBe(true);

    const next = observer.fetchNextPage();
    expect(observer.loadingPage()).toBe('next');
    await tick();
    await next;
    expect(observer.loadingPage()).toBeUndefined();

    void observer.fetchPreviousPage();
    expect(observer.loadingPage()).toBe('previous');
    await tick();
    expect(observer.result().data).toMatchObject({ pageParams: [1, 2, 3] });
    expect(items(observer)).toEqual(['1a', '2a', '3a']);
  });

  it('stops at the last page', async () => {
    const observer = observe({ initialPageParam: 4 });
    await tick();
    expect(observer.hasNextPage()).toBe(false);
    await observer.fetchNextPage();
    expect(server.load).toHaveBeenCalledTimes(1);
  });

  it('has no previous page unless told how to find it', async () => {
    const observer = observe({ initialPageParam: 2, getPreviousPageParam: undefined });
    await tick();
    expect(observer.hasPreviousPage()).toBe(false);
  });

  it('loads one page when asked twice', async () => {
    const observer = observe();
    await tick();
    void observer.fetchNextPage();
    void observer.fetchNextPage();
    await tick(50);
    expect(items(observer)).toEqual(['0a', '1a']);
  });

  it('refetches all loaded pages', async () => {
    const observer = observe();
    await tick();
    void observer.fetchNextPage();
    await tick();
    server.revision = 'b';
    void client.invalidate('list');
    await tick(20);
    expect(items(observer)).toEqual(['0b', '1b']);
  });

  it('adds the next page after a running refetch instead of dropping that', async () => {
    const observer = observe();
    await tick();
    server.revision = 'b';
    void observer.refetch();
    void observer.fetchNextPage();
    await tick(20);
    expect(items(observer)).toEqual(['0b', '1b']);
  });

  it('refetches everything if invalidated while the next page is loading', async () => {
    const observer = observe();
    await tick();
    void observer.fetchNextPage();
    server.revision = 'b';
    void client.invalidate('list');
    await tick(20);
    expect(items(observer)).toEqual(['0b']);
  });

  it('drops pages from the other end beyond maxPages', async () => {
    const observer = observe({ maxPages: 2 });
    await tick();
    for (let page = 1; page < 4; page++) {
      void observer.fetchNextPage();
      await tick();
    }
    expect(observer.result().data?.pageParams).toEqual([2, 3]);
    void observer.fetchPreviousPage();
    await tick();
    expect(observer.result().data?.pageParams).toEqual([1, 2]);
  });

  it('refetches the pages it kept, not the ones it dropped', async () => {
    let maxPages = 2;
    const observer = new InfiniteObserver<Page, number>(client, () => ({
      key: 'list',
      loader: ({ pageParam }) => server.load(pageParam),
      initialPageParam: 0,
      getNextPageParam: (page) => page.next,
      maxPages,
    }));
    observer.sync();
    await tick();
    for (let page = 1; page < 4; page++) {
      void observer.fetchNextPage();
      await tick();
    }
    void observer.refetch();
    await tick(20);
    expect(observer.result().data?.pageParams).toEqual([2, 3]);

    maxPages = 1;
    void observer.refetch();
    await tick(50);
    expect(observer.result().data?.pageParams).toEqual([3]);
  });

  it('has no next page while showing a placeholder', () => {
    const observer = observe({
      placeholder: { pages: [{ items: ['old'], next: 1 }], pageParams: [0] },
    });
    expect(items(observer)).toEqual(['old']);
    expect(observer.hasNextPage()).toBe(false);
  });

  it('keeps the loaded pages when the next one fails', async () => {
    const observer = observe();
    await tick();
    server.load.mockRejectedValueOnce(new Error('x'));
    await observer.fetchNextPage();
    expect(observer.result().status).toBe('error');
    expect(items(observer)).toEqual(['0a']);
  });

  it('does not add a page to another list after a key change', async () => {
    let key = 'one';
    const observer = new InfiniteObserver<Page, number>(client, () => ({
      key,
      loader: ({ pageParam }) => server.load(pageParam),
      initialPageParam: 0,
      getNextPageParam: (page) => page.next,
    }));
    observer.sync();
    await tick();
    void observer.refetch();
    void observer.fetchNextPage();
    key = 'two';
    observer.sync();
    await tick(50);
    expect(items(observer)).toEqual(['0a']);
    expect(client.getData('one')).toMatchObject({ pageParams: [0] });
  });

  it('stops refetching between pages once nobody needs them', async () => {
    const observer = observe();
    await tick();
    for (let page = 1; page < 4; page++) {
      void observer.fetchNextPage();
      await tick();
    }
    server.load.mockClear();
    void client.invalidate('list');
    await tick(15);
    observer.destroy();
    await tick(50);
    expect(server.load).toHaveBeenCalledTimes(2);
    expect(client.getState('list')).toMatchObject({ isInvalidated: true, fetchStatus: 'idle' });
  });

  it('can be prefetched', async () => {
    await Promise.all([
      client.prefetchInfinite<Page, number>({
        key: 'list',
        loader: ({ pageParam }) => server.load(pageParam),
        initialPageParam: 0,
        getNextPageParam: (page) => page.next,
      }),
      tick(),
    ]);
    expect(items(observe())).toEqual(['0a']);
    await flush();
    expect(server.load).toHaveBeenCalledTimes(1);
  });

  it('cancels the first page only if the loader reads the signal', async () => {
    observe().destroy();
    await tick();
    expect(client.getData('list')).toMatchObject({ pageParams: [0] });

    const signals: AbortSignal[] = [];
    observe({
      key: 'other',
      loader: ({ abortSignal, pageParam }) => {
        signals.push(abortSignal);
        return server.load(pageParam);
      },
    }).destroy();
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe('InfiniteObserver: edge cases', () => {
  let client: QueryClient;
  let environment: TestEnvironment;
  let server: ReturnType<typeof createServer>;

  beforeEach(() => {
    vi.useFakeTimers();
    ({ client, environment } = createTestClient());
    server = createServer();
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  const observe = (
    options: Partial<InfiniteQueryOptions<Page, number>> = {},
  ): InfiniteObserver<Page, number> => {
    const observer = new InfiniteObserver<Page, number>(client, () => ({
      key: 'list',
      loader: ({ pageParam }) => server.load(pageParam),
      initialPageParam: 0,
      getNextPageParam: (page) => page.next,
      getPreviousPageParam: (page) => page.previous,
      ...options,
    }));
    observer.sync();
    return observer;
  };
  const items = (observer: InfiniteObserver<Page, number>): string[] | undefined =>
    observer.result().data?.pages.flatMap((page) => page.items);
  const params = (observer: InfiniteObserver<Page, number>): readonly number[] | undefined =>
    observer.result().data?.pageParams;
  const tick = (ms = 10): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  /** Loads `count` more pages, one after another. */
  const more = async (observer: InfiniteObserver<Page, number>, count: number): Promise<void> => {
    for (let i = 0; i < count; i++) {
      void observer.fetchNextPage();
      await tick();
    }
  };

  describe('before there is data', () => {
    it('has no pages in either direction, and loads none', async () => {
      const observer = observe({ enabled: false });
      expect(observer.hasNextPage()).toBe(false);
      expect(observer.hasPreviousPage()).toBe(false);
      expect(observer.loadingPage()).toBeUndefined();
      await observer.fetchNextPage();
      await observer.fetchPreviousPage();
      expect(server.load).not.toHaveBeenCalled();
      expect(observer.loadingPage()).toBeUndefined();
    });

    it('waits for the first page when asked for the next one right away', async () => {
      const observer = observe();
      const next = observer.fetchNextPage();
      await tick();
      expect(items(observer)).toEqual(['0a']);
      await tick();
      await next;
      expect(items(observer)).toEqual(['0a', '1a']);
      expect(server.load).toHaveBeenCalledTimes(2);
    });

    it('adds nothing if the first page fails while the next one is asked for', async () => {
      server.load.mockRejectedValueOnce(new Error('x'));
      const observer = observe();
      await expect(observer.fetchNextPage()).resolves.toBeUndefined();
      expect(observer.result()).toMatchObject({ status: 'error', data: undefined });
      expect(observer.loadingPage()).toBeUndefined();
      expect(server.load).toHaveBeenCalledTimes(1);
    });

    it('loads the first page when refetched by hand while disabled', async () => {
      const observer = observe({ enabled: false });
      void observer.refetch();
      await tick();
      expect(items(observer)).toEqual(['0a']);
    });

    it('syncs when a page is requested before the first sync', async () => {
      client.setData('list', { pages: [{ items: ['seed'], next: 1 }], pageParams: [0] });
      const observer = new InfiniteObserver<Page, number>(client, () => ({
        key: 'list',
        loader: ({ pageParam }) => server.load(pageParam),
        initialPageParam: 0,
        getNextPageParam: (page) => page.next,
      }));
      void observer.fetchNextPage();
      await tick();
      expect(items(observer)).toEqual(['seed', '1a']);
    });
  });

  describe('page parameters', () => {
    it('gives the loader the key, the page parameter and a signal', async () => {
      const contexts: { key: unknown; pageParam: number; signal: boolean }[] = [];
      observe({
        key: ['list', 'x'],
        initialPageParam: 3,
        loader: (context) => {
          contexts.push({
            key: context.key,
            pageParam: context.pageParam,
            signal: context.abortSignal instanceof AbortSignal,
          });
          return server.load(context.pageParam);
        },
      });
      await tick();
      expect(contexts).toEqual([{ key: ['list', 'x'], pageParam: 3, signal: true }]);
    });

    it('asks for the next page with the last page, and for the previous with the first', async () => {
      const getNextPageParam = vi.fn((page: Page) => page.next);
      const getPreviousPageParam = vi.fn((page: Page) => page.previous);
      const observer = observe({ initialPageParam: 2, getNextPageParam, getPreviousPageParam });
      await tick();
      await more(observer, 1);
      getNextPageParam.mockClear();
      getPreviousPageParam.mockClear();
      observer.hasNextPage();
      observer.hasPreviousPage();

      const pages = observer.result().data?.pages ?? [];
      expect(getNextPageParam).toHaveBeenLastCalledWith(pages[1], pages, 3, [2, 3]);
      expect(getPreviousPageParam).toHaveBeenLastCalledWith(pages[0], pages, 2, [2, 3]);
    });

    it('accepts 0 as a page parameter', async () => {
      const observer = observe({ initialPageParam: 1 });
      await tick();
      expect(observer.hasPreviousPage()).toBe(true);
      void observer.fetchPreviousPage();
      await tick();
      expect(params(observer)).toEqual([0, 1]);
      expect(observer.hasPreviousPage()).toBe(false);
    });

    it.each([null, undefined])('ends the list when the next parameter is %s', async (end) => {
      const observer = observe({ getNextPageParam: () => end });
      await tick();
      expect(observer.hasNextPage()).toBe(false);
      await observer.fetchNextPage();
      expect(server.load).toHaveBeenCalledTimes(1);
    });

    it('accepts parameters that are not numbers', async () => {
      const load = vi.fn((cursor: string) => after(10, { items: [cursor], next: `${cursor}+` }));
      const observer = new InfiniteObserver<{ items: string[]; next: string }, string>(
        client,
        () => ({
          key: 'cursors',
          loader: ({ pageParam }) => load(pageParam),
          initialPageParam: '',
          getNextPageParam: (page) => page.next,
        }),
      );
      observer.sync();
      await tick();
      void observer.fetchNextPage();
      await tick();
      expect(observer.result().data).toEqual({
        pages: [
          { items: [''], next: '+' },
          { items: ['+'], next: '++' },
        ],
        pageParams: ['', '+'],
      });
    });
  });

  describe('adding pages', () => {
    it('says which page is loading, and stops saying so when it is done', async () => {
      const observer = observe({ initialPageParam: 2 });
      await tick();
      const next = observer.fetchNextPage();
      expect(observer.loadingPage()).toBe('next');
      expect(observer.result().fetchStatus).toBe('fetching');
      await tick();
      await next;
      expect(observer.loadingPage()).toBeUndefined();
      expect(observer.result().fetchStatus).toBe('idle');
    });

    it('stops saying that a page is loading when that fails', async () => {
      const observer = observe();
      await tick();
      server.load.mockRejectedValueOnce(new Error('x'));
      await observer.fetchNextPage();
      expect(observer.loadingPage()).toBeUndefined();
    });

    it('can try the same page again after a failure', async () => {
      const observer = observe();
      await tick();
      server.load.mockRejectedValueOnce(new Error('x'));
      await observer.fetchNextPage();
      void observer.fetchNextPage();
      await tick();
      expect(observer.result().status).toBe('success');
      expect(items(observer)).toEqual(['0a', '1a']);
    });

    it('gives every caller of the same request the same promise', async () => {
      const observer = observe();
      await tick();
      const first = observer.fetchNextPage();
      expect(observer.fetchNextPage()).toBe(first);
      await tick();
      await first;
      expect(observer.fetchNextPage()).not.toBe(first);
      await tick();
    });

    it('only loads the new page, not the ones it has', async () => {
      const observer = observe();
      await tick();
      await more(observer, 3);
      expect(server.load.mock.calls.map(([page]) => page)).toEqual([0, 1, 2, 3]);
    });

    it('keeps the pages it has by reference', async () => {
      const observer = observe();
      await tick();
      const first = observer.result().data?.pages[0];
      await more(observer, 1);
      expect(observer.result().data?.pages[0]).toBe(first);
    });

    it('shows the new page to everyone who uses the list', async () => {
      const first = observe();
      const second = observe();
      await tick();
      await more(first, 1);
      expect(items(second)).toEqual(['0a', '1a']);
      expect(second.hasNextPage()).toBe(true);
    });

    it('resolves without loading once the observer is destroyed', async () => {
      const observer = observe();
      await tick();
      observer.destroy();
      await observer.fetchNextPage();
      expect(server.load).toHaveBeenCalledTimes(1);
    });

    it('adds the page when the connection returns', async () => {
      const observer = observe();
      await tick();
      environment.goOffline();
      void observer.fetchNextPage();
      await tick();
      expect(observer.result().fetchStatus).toBe('paused');
      expect(items(observer)).toEqual(['0a']);
      environment.goOnline();
      await tick();
      expect(items(observer)).toEqual(['0a', '1a']);
    });
  });

  describe('maxPages', () => {
    it('keeps one page when told to keep one', async () => {
      const observer = observe({ initialPageParam: 2, maxPages: 1 });
      await tick();
      await more(observer, 1);
      expect(params(observer)).toEqual([3]);
      void observer.fetchPreviousPage();
      await tick();
      expect(params(observer)).toEqual([2]);
    });

    it('keeps everything by default', async () => {
      const observer = observe();
      await tick();
      await more(observer, 4);
      expect(params(observer)).toEqual([0, 1, 2, 3, 4]);
    });

    it('can go back to a page that was dropped', async () => {
      const observer = observe({ maxPages: 2 });
      await tick();
      await more(observer, 2);
      expect(params(observer)).toEqual([1, 2]);
      expect(observer.hasPreviousPage()).toBe(true);
      void observer.fetchPreviousPage();
      await tick();
      expect(params(observer)).toEqual([0, 1]);
      expect(observer.hasPreviousPage()).toBe(false);
    });

    it.each([0, -1, 0.5, NaN, Infinity])(
      'keeps everything with a limit of %d, at either end',
      async (maxPages) => {
        const observer = observe({ initialPageParam: 2, maxPages });
        await tick();
        expect(params(observer)).toEqual([2]);
        await more(observer, 2);
        expect(params(observer)).toEqual([2, 3, 4]);
        void observer.fetchPreviousPage();
        await tick();
        expect(params(observer)).toEqual([1, 2, 3, 4]);
        expect(items(observer)).toEqual(['1a', '2a', '3a', '4a']);
      },
    );

    it('reloads every page with a limit of 0', async () => {
      const observer = observe({ maxPages: 0 });
      await tick();
      await more(observer, 2);
      server.revision = 'b';
      void observer.refetch();
      await tick(30);
      expect(items(observer)).toEqual(['0b', '1b', '2b']);
    });

    it('keeps the page it loaded with a limit of 1, at either end', async () => {
      const observer = observe({ initialPageParam: 2, maxPages: 1 });
      await tick();
      void observer.fetchPreviousPage();
      await tick();
      expect(params(observer)).toEqual([1]);
      await more(observer, 1);
      expect(params(observer)).toEqual([2]);
    });
  });

  describe('refetching', () => {
    it('loads the pages one after another, each from what the one before says', async () => {
      const observer = observe();
      await tick();
      await more(observer, 2);
      server.load.mockClear();
      server.revision = 'b';
      void observer.refetch();
      await tick(5);
      expect(server.load).toHaveBeenCalledTimes(1);
      await tick(10);
      expect(server.load).toHaveBeenCalledTimes(2);
      expect(items(observer)).toEqual(['0a', '1a', '2a']);
      await tick(20);
      expect(server.load.mock.calls.map(([page]) => page)).toEqual([0, 1, 2]);
      expect(items(observer)).toEqual(['0b', '1b', '2b']);
    });

    it('starts from the first page it has, not from the initial one', async () => {
      const observer = observe({ initialPageParam: 2 });
      await tick();
      void observer.fetchPreviousPage();
      await tick();
      server.load.mockClear();
      void observer.refetch();
      await tick(20);
      expect(server.load.mock.calls.map(([page]) => page)).toEqual([1, 2]);
      expect(params(observer)).toEqual([1, 2]);
    });

    it('ends up with fewer pages if the list has become shorter', async () => {
      const observer = observe();
      await tick();
      await more(observer, 2);
      server.load.mockImplementation((page: number) =>
        after(10, { items: [`${page}short`], next: page < 1 ? page + 1 : undefined }),
      );
      void observer.refetch();
      await tick(50);
      expect(items(observer)).toEqual(['0short', '1short']);
      expect(observer.hasNextPage()).toBe(false);
    });

    it('keeps all the pages it had when one of them fails', async () => {
      const observer = observe();
      await tick();
      await more(observer, 2);
      server.revision = 'b';
      server.load.mockResolvedValueOnce({ items: ['0b'], next: 1 });
      server.load.mockRejectedValueOnce(new Error('x'));
      await observer.refetch();
      expect(observer.result().status).toBe('error');
      expect(items(observer)).toEqual(['0a', '1a', '2a']);
    });

    it('keeps the references of pages that did not change', async () => {
      const observer = observe();
      await tick();
      await more(observer, 1);
      const before = observer.result().data;
      void observer.refetch();
      await tick(20);
      expect(observer.result().data).toBe(before);
      expect(observer.result().dataUpdateCount).toBeGreaterThan(2);
    });

    it('refetches the whole list on focus when it is stale', async () => {
      const observer = observe({ staleTime: 0 });
      await tick();
      await more(observer, 1);
      server.revision = 'b';
      environment.hide();
      environment.show();
      await tick(20);
      expect(items(observer)).toEqual(['0b', '1b']);
    });

    it('prefetches all the pages again once they are stale', async () => {
      const options: InfiniteQueryOptions<Page, number> = {
        key: 'list',
        loader: ({ pageParam }) => server.load(pageParam),
        initialPageParam: 0,
        getNextPageParam: (page) => page.next,
        staleTime: 0,
        strategy: 'cache-first',
      };
      const observer = observe();
      await tick();
      await more(observer, 1);
      observer.destroy();
      server.revision = 'b';
      void client.prefetchInfinite(options);
      await tick(20);
      expect(client.getData('list')).toMatchObject({
        pages: [{ items: ['0b'] }, { items: ['1b'] }],
      });
    });
  });

  describe('data that was written by hand', () => {
    it('is shown, and decides whether there are more pages', () => {
      const observer = observe({ enabled: false });
      client.setData('list', { pages: [{ items: ['seed'], next: 7 }], pageParams: [6] });
      expect(items(observer)).toEqual(['seed']);
      expect(observer.hasNextPage()).toBe(true);
      expect(observer.hasPreviousPage()).toBe(false);
    });

    it('is continued from where it ends', async () => {
      const observer = observe({ enabled: false });
      client.setData('list', { pages: [{ items: ['seed'], next: 3 }], pageParams: [2] });
      void observer.fetchNextPage();
      await tick();
      expect(params(observer)).toEqual([2, 3]);
      expect(items(observer)).toEqual(['seed', '3a']);
    });

    it('has no pages in either direction when it is empty', async () => {
      const observer = observe({ enabled: false });
      client.setData('list', { pages: [], pageParams: [] });
      expect(observer.hasNextPage()).toBe(false);
      await observer.fetchNextPage();
      expect(server.load).not.toHaveBeenCalled();
    });
  });
});
