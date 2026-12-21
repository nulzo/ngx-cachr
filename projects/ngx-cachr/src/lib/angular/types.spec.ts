import type { Signal } from '@angular/core';
import type { InfiniteData } from '../core/infinite';
import type { MutationState } from '../core/mutation';
import type { QueryClient } from '../core/query-client';
import type {
  CacheKey,
  LoaderContext,
  ObserverOptions,
  ObserverState,
  QueryState,
} from '../core/types';
import type { CacheClient } from './cache-client';
import type {
  CachedResource,
  CachedResourceOptions,
  CachedResourceStatus,
} from './cached-resource';
import { injectInfiniteQuery, type InfiniteQueryResult } from './inject-infinite-query';
import { injectMutation, type MutationResult } from './inject-mutation';
import type { MaybeReactive } from './inject-observer';
import { injectQuery, type QueryResult } from './inject-query';
import { queryOptions } from './query-options';

interface User {
  id: number;
  name: string;
}

interface Page {
  items: string[];
  next: number | null;
}

/**
 * The compiler checks these, so a wrong expectation fails the build. The functions that call the API
 * are never run: only their types matter.
 */
describe('types', () => {
  describe('injectQuery', () => {
    it('infers the data from the loader, and the key as a tuple', () => {
      const user = (id: number) =>
        injectQuery({
          key: ['user', id],
          loader: ({ key, abortSignal }) => {
            expectTypeOf(key).toEqualTypeOf<readonly ['user', number]>();
            expectTypeOf(abortSignal).toEqualTypeOf<AbortSignal>();
            const [, userId] = key;
            expectTypeOf(userId).toEqualTypeOf<number>();
            return { id: userId, name: 'Ada' };
          },
        });
      expectTypeOf(user).returns.toEqualTypeOf<QueryResult<User>>();
    });

    it('unwraps a promise that the loader returns', () => {
      const user = () => injectQuery({ key: 'user', loader: async (): Promise<User> => load() });
      expectTypeOf(user).returns.toEqualTypeOf<QueryResult<User>>();
    });

    it('accepts options or a function that returns them', () => {
      const options = { key: 'k', loader: () => 1 };
      const fromValue = () => injectQuery(options);
      const fromFunction = () => injectQuery(() => options);
      expectTypeOf(fromValue).returns.toEqualTypeOf<QueryResult<number>>();
      expectTypeOf(fromFunction).returns.toEqualTypeOf<QueryResult<number>>();
      expectTypeOf<MaybeReactive<string>>().toEqualTypeOf<string | (() => string)>();
    });

    it('exposes its state as read-only signals', () => {
      expectTypeOf<QueryResult<User>['data']>().toEqualTypeOf<Signal<User | undefined>>();
      expectTypeOf<QueryResult<User>['error']>().toEqualTypeOf<Signal<unknown>>();
      expectTypeOf<QueryResult<User>['status']>().toEqualTypeOf<
        Signal<'pending' | 'success' | 'error'>
      >();
      expectTypeOf<QueryResult<User>['isPending']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<QueryResult<User>['isFetching']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<QueryResult<User>['isPlaceholder']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<QueryResult<User>['state']>().toEqualTypeOf<Signal<ObserverState<User>>>();
      expectTypeOf<QueryResult<User>['refetch']>().toEqualTypeOf<() => Promise<void>>();
      expectTypeOf<QueryResult<User>['data']>().not.toHaveProperty('set');
    });

    it('takes the placeholder from the data type, not the other way around', () => {
      expectTypeOf<ObserverOptions<User>['placeholder']>().toEqualTypeOf<
        User | ((previous: User | undefined) => User | undefined) | undefined
      >();
      const withValue = () =>
        injectQuery({ key: 'n', loader: (): number | null => 1, placeholder: null });
      const withFunction = () =>
        injectQuery({ key: 'n', loader: () => 1, placeholder: (previous) => previous });
      expectTypeOf(withValue).returns.toEqualTypeOf<QueryResult<number | null>>();
      expectTypeOf(withFunction).returns.toEqualTypeOf<QueryResult<number>>();
      // @ts-expect-error -- a placeholder of another type than the data is a mistake
      const wrong = () => injectQuery({ key: 'n', loader: () => 1, placeholder: 'one' });
      expectTypeOf(wrong).toBeFunction();
    });

    it('gives refetchInterval the state as its consumer sees it', () => {
      const job = () =>
        injectQuery({
          key: 'job',
          loader: () => ({ done: false }),
          refetchInterval: (state) => {
            expectTypeOf(state).toEqualTypeOf<ObserverState<{ done: boolean }>>();
            return state.data?.done ? false : 1000;
          },
        });
      expectTypeOf(job).returns.toEqualTypeOf<QueryResult<{ done: boolean }>>();
    });

    it('requires a key and a loader', () => {
      // @ts-expect-error -- there is nothing to load without a loader
      const withoutLoader = () => injectQuery({ key: 'k' });
      // @ts-expect-error -- there is nowhere to cache it without a key
      const withoutKey = () => injectQuery({ loader: () => 1 });
      // @ts-expect-error -- a key is a string, a number or an array
      const withObjectKey = () => injectQuery({ key: { id: 1 }, loader: () => 1 });
      expectTypeOf([withoutLoader, withoutKey, withObjectKey]).toBeArray();
    });
  });

  describe('queryOptions', () => {
    const userQuery = (id: number) =>
      queryOptions({ key: ['user', id], loader: (): Promise<User> => load() });

    it('keeps the types of the key and the data', () => {
      expectTypeOf(userQuery).returns.toEqualTypeOf<
        ObserverOptions<User, readonly ['user', number]>
      >();
    });

    it('gives the client and injectQuery the type of the data', () => {
      const fetch = (client: CacheClient) => client.fetch(userQuery(1));
      const prefetch = (client: CacheClient) => client.prefetch(userQuery(1));
      const inject = () => injectQuery(() => userQuery(1));
      expectTypeOf(fetch).returns.toEqualTypeOf<Promise<User>>();
      expectTypeOf(prefetch).returns.toEqualTypeOf<Promise<void>>();
      expectTypeOf(inject).returns.toEqualTypeOf<QueryResult<User>>();
    });
  });

  describe('CacheClient', () => {
    it('is the core client', () => {
      expectTypeOf<CacheClient>().toExtend<QueryClient>();
    });

    it('lets the caller name the type of what it reads and writes', () => {
      const read = (client: CacheClient) => client.getData<User>('user');
      const state = (client: CacheClient) => client.getState<User>('user');
      expectTypeOf(read).returns.toEqualTypeOf<User | undefined>();
      expectTypeOf(state).returns.toEqualTypeOf<QueryState<User> | undefined>();
      const write = (client: CacheClient): void => {
        client.setData<User>('user', (previous) => {
          expectTypeOf(previous).toEqualTypeOf<User | undefined>();
          return { id: 1, name: 'Ada' };
        });
      };
      expectTypeOf(write).toBeFunction();
    });

    it('accepts keys of every documented shape', () => {
      expectTypeOf<'settings'>().toExtend<CacheKey>();
      expectTypeOf<1>().toExtend<CacheKey>();
      expectTypeOf<readonly ['products', { page: number }, null, Date]>().toExtend<CacheKey>();
      expectTypeOf<{ id: number }>().not.toExtend<CacheKey>();
      expectTypeOf<LoaderContext<readonly ['user', number]>['key']>().toEqualTypeOf<
        readonly ['user', number]
      >();
    });
  });

  describe('injectMutation', () => {
    it('infers variables, result and context', () => {
      const rename = () =>
        injectMutation({
          mutator: (name: string) => ({ id: 1, name }),
          onMutate: (name) => {
            expectTypeOf(name).toEqualTypeOf<string>();
            return { previous: 'Ada' };
          },
          onSuccess: (data, name, context) => {
            expectTypeOf(data).toEqualTypeOf<User>();
            expectTypeOf(name).toEqualTypeOf<string>();
            expectTypeOf(context).toEqualTypeOf<{ previous: string }>();
          },
          onError: (error, name, context) => {
            expectTypeOf(error).toBeUnknown();
            expectTypeOf(name).toEqualTypeOf<string>();
            expectTypeOf(context).toEqualTypeOf<{ previous: string } | undefined>();
          },
          onSettled: (data, error, name, context) => {
            expectTypeOf(data).toEqualTypeOf<User | undefined>();
            expectTypeOf(error).toBeUnknown();
            expectTypeOf(name).toEqualTypeOf<string>();
            expectTypeOf(context).toEqualTypeOf<{ previous: string } | undefined>();
          },
        });
      expectTypeOf(rename).returns.toEqualTypeOf<MutationResult<User, string>>();
    });

    it('needs no argument for a mutator without one', () => {
      const ping = () => injectMutation({ mutator: () => Promise.resolve(204) });
      expectTypeOf(ping).returns.toEqualTypeOf<MutationResult<number>>();
      expectTypeOf<MutationResult<number>['mutate']>().toBeCallableWith();
      expectTypeOf<MutationResult<number>['mutate']>().returns.toEqualTypeOf<Promise<number>>();
    });

    it('exposes its state as read-only signals', () => {
      type Rename = MutationResult<User, string>;
      expectTypeOf<Rename['data']>().toEqualTypeOf<Signal<User | undefined>>();
      expectTypeOf<Rename['error']>().toEqualTypeOf<Signal<unknown>>();
      expectTypeOf<Rename['status']>().toEqualTypeOf<
        Signal<'idle' | 'pending' | 'success' | 'error'>
      >();
      expectTypeOf<Rename['isPending']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<Rename['variables']>().toEqualTypeOf<Signal<string | undefined>>();
      expectTypeOf<Rename['state']>().toEqualTypeOf<Signal<MutationState<User, string>>>();
      expectTypeOf<Rename['mutate']>().toEqualTypeOf<(variables: string) => Promise<User>>();
      expectTypeOf<Rename['reset']>().toEqualTypeOf<() => void>();
    });
  });

  describe('injectInfiniteQuery', () => {
    it('infers the page from the loader and the parameter from the first one', () => {
      const feed = () =>
        injectInfiniteQuery({
          key: ['feed', 'home'],
          loader: ({ key, pageParam, abortSignal }): Promise<Page> => {
            expectTypeOf(key).toEqualTypeOf<readonly ['feed', 'home']>();
            expectTypeOf(pageParam).toEqualTypeOf<number>();
            expectTypeOf(abortSignal).toEqualTypeOf<AbortSignal>();
            return load();
          },
          initialPageParam: 0,
          getNextPageParam: (page, pages, pageParam, pageParams) => {
            expectTypeOf(page).toEqualTypeOf<Page>();
            expectTypeOf(pages).toEqualTypeOf<readonly Page[]>();
            expectTypeOf(pageParam).toEqualTypeOf<number>();
            expectTypeOf(pageParams).toEqualTypeOf<readonly number[]>();
            return page.next;
          },
        });
      expectTypeOf(feed).returns.toEqualTypeOf<InfiniteQueryResult<Page, number>>();
    });

    it('is a query of pages, with the means to add more', () => {
      type Feed = InfiniteQueryResult<Page, number>;
      expectTypeOf<Feed>().toExtend<QueryResult<InfiniteData<Page, number>>>();
      expectTypeOf<Feed['data']>().toEqualTypeOf<Signal<InfiniteData<Page, number> | undefined>>();
      expectTypeOf<InfiniteData<Page, number>['pages']>().toEqualTypeOf<readonly Page[]>();
      expectTypeOf<InfiniteData<Page, number>['pageParams']>().toEqualTypeOf<readonly number[]>();
      expectTypeOf<Feed['hasNextPage']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<Feed['hasPreviousPage']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<Feed['isFetchingNextPage']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<Feed['isFetchingPreviousPage']>().toEqualTypeOf<Signal<boolean>>();
      expectTypeOf<Feed['fetchNextPage']>().toEqualTypeOf<() => Promise<void>>();
      expectTypeOf<Feed['fetchPreviousPage']>().toEqualTypeOf<() => Promise<void>>();
    });
  });

  describe('cachedResource', () => {
    it('calls the time that data stays fresh ttl, not staleTime', () => {
      expectTypeOf<CachedResourceOptions<User>>().toHaveProperty('ttl');
      expectTypeOf<CachedResourceOptions<User>['ttl']>().toEqualTypeOf<number | undefined>();
      expectTypeOf<CachedResourceOptions<User>>().not.toHaveProperty('staleTime');
      expectTypeOf<ObserverOptions<User>>().toHaveProperty('staleTime');
    });

    it('exposes signals, and functions that change the entry', () => {
      expectTypeOf<CachedResource<User>['data']>().toEqualTypeOf<Signal<User | undefined>>();
      expectTypeOf<CachedResource<User>['error']>().toEqualTypeOf<Signal<unknown>>();
      expectTypeOf<CachedResource<User>['status']>().toEqualTypeOf<Signal<CachedResourceStatus>>();
      expectTypeOf<CachedResourceStatus>().toEqualTypeOf<
        'idle' | 'loading' | 'revalidating' | 'success' | 'error'
      >();
      expectTypeOf<CachedResource<User>['invalidate']>().toEqualTypeOf<() => Promise<void>>();
      expectTypeOf<CachedResource<User>['mutate']>().toBeCallableWith({ id: 1, name: 'Ada' });
      expectTypeOf<CachedResource<User>['mutate']>().toBeCallableWith((previous) => {
        expectTypeOf(previous).toEqualTypeOf<User | undefined>();
        return { id: 1, name: 'Ada' };
      });
    });
  });
});

/** Stands in for a request. It is only ever type-checked. */
declare function load<T>(): Promise<T>;
