import { after, createTestClient, flush } from '../../testing/test-environment';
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
