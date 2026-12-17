# Pagination and infinite scroll

There are two ways to show a long list: one page at a time, or one growing list.

## One page at a time

Put the page number in the key. Each page then has its own cache entry, and going back is instant.

```typescript
// post-pages.ts
import { Component, signal } from '@angular/core';
import { injectQuery } from 'ngx-cachr';

interface Post {
  id: number;
  title: string;
}

@Component({
  selector: 'app-post-pages',
  template: `
    <ul [style.opacity]="posts.isPlaceholder() ? 0.5 : 1">
      @for (post of posts.data(); track post.id) {
        <li>{{ post.title }}</li>
      }
    </ul>

    <button (click)="page.set(page() - 1)" [disabled]="page() === 1">Previous</button>
    <button (click)="page.set(page() + 1)" [disabled]="posts.isPlaceholder()">Next</button>
  `,
})
export class PostPages {
  protected readonly page = signal(1);

  protected readonly posts = injectQuery(() => ({
    key: ['posts', this.page()],
    loader: async ({ key: [, page], abortSignal }): Promise<Post[]> => {
      const url = `https://jsonplaceholder.typicode.com/posts?_page=${page}&_limit=5`;
      const response = await fetch(url, { signal: abortSignal });
      return response.json();
    },
    // Keep showing the last page while the next one loads
    placeholder: (previous) => previous,
  }));
}
```

The loader takes the page from `key` and not from the signal, which may have changed by the time of a retry. It passes on `abortSignal`, so clicking through pages quickly cancels the requests in between.

## One growing list

`injectInfiniteQuery` collects the pages in one cache entry. `getNextPageParam` tells it how to get from one page to the next, and returns `undefined` at the end:

```typescript
// post-feed.ts
import { Component, computed } from '@angular/core';
import { injectInfiniteQuery } from 'ngx-cachr';

interface Post {
  id: number;
  title: string;
}

const PAGE_SIZE = 5;

@Component({
  selector: 'app-post-feed',
  template: `
    <ul>
      @for (post of items(); track post.id) {
        <li>{{ post.title }}</li>
      }
    </ul>

    @if (posts.hasNextPage()) {
      <button (click)="posts.fetchNextPage()" [disabled]="posts.isFetchingNextPage()">
        {{ posts.isFetchingNextPage() ? 'Loading...' : 'Show more' }}
      </button>
    }
  `,
})
export class PostFeed {
  protected readonly posts = injectInfiniteQuery({
    key: 'post-feed',
    loader: async ({ pageParam, abortSignal }): Promise<Post[]> => {
      const url = `https://jsonplaceholder.typicode.com/posts?_page=${pageParam}&_limit=${PAGE_SIZE}`;
      const response = await fetch(url, { signal: abortSignal });
      return response.json();
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.length === PAGE_SIZE ? lastPageParam + 1 : undefined,
  });

  protected readonly items = computed(() => this.posts.data()?.pages.flat() ?? []);
}
```

When the list is refetched, all of its pages are, one after another. For very long lists, set `maxPages` to limit how many are kept. To let the user scroll back to pages that were dropped, add `getPreviousPageParam` and call `fetchPreviousPage`.
