# Queries in services

In a larger application, describe each query once, in a service. Components, route resolvers and mutations then agree on its key, its loader and its options.

## 1. Describe the queries

`queryOptions` returns what you give it. Its purpose is to preserve the exact types.

```typescript
// product-queries.ts
import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { queryOptions } from 'ngx-cachr';
import { firstValueFrom } from 'rxjs';

export interface Product {
  id: string;
  name: string;
}

@Injectable({ providedIn: 'root' })
export class ProductQueries {
  private readonly http = inject(HttpClient);

  list(category: string) {
    return queryOptions({
      key: ['products', 'list', category],
      loader: () =>
        firstValueFrom(this.http.get<Product[]>('/api/products', { params: { category } })),
    });
  }

  detail(id: string | undefined) {
    return queryOptions({
      key: ['products', 'detail', id],
      loader: () => firstValueFrom(this.http.get<Product>(`/api/products/${id}`)),
      enabled: id !== undefined, // Nothing to load until there is an id
      staleTime: 60_000,
    });
  }
}
```

Both keys start with `'products'`, so `client.invalidate(['products'])` covers every list and every detail.

## 2. Use them in components

```typescript
// product-list.ts
import { Component, inject, signal } from '@angular/core';
import { CacheClient, injectQuery } from 'ngx-cachr';
import { ProductQueries } from './product-queries';

@Component({
  selector: 'app-product-list',
  template: `
    <select #category (change)="selected.set(category.value)">
      <option value="books">Books</option>
      <option value="games">Games</option>
    </select>

    @if (products.isPending()) {
      <p>Loading...</p>
    }
    @for (product of products.data(); track product.id) {
      <a [href]="'/products/' + product.id" (mouseenter)="prefetch(product.id)">
        {{ product.name }}
      </a>
    }
  `,
})
export class ProductList {
  private readonly client = inject(CacheClient);
  private readonly queries = inject(ProductQueries);

  protected readonly selected = signal('books');
  protected readonly products = injectQuery(() => this.queries.list(this.selected()));

  /** Loads the details before the user clicks. */
  protected prefetch(id: string): void {
    void this.client.prefetch(this.queries.detail(id));
  }
}
```

## 3. Derive what you need

Queries expose signals, so use `computed` to transform or combine their data:

```typescript
// product-count.ts
import { Component, computed, inject } from '@angular/core';
import { injectQuery } from 'ngx-cachr';
import { ProductQueries } from './product-queries';

@Component({
  selector: 'app-product-count',
  template: `{{ count() }} books`,
})
export class ProductCount {
  private readonly queries = inject(ProductQueries);
  private readonly books = injectQuery(this.queries.list('books'));

  protected readonly count = computed(() => this.books.data()?.length ?? 0);
}
```

This component and the list above share one request and one copy of the data.
