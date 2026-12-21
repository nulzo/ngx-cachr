import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { queryOptions } from 'ngx-cachr';
import { send } from './send';

export interface Product {
  id: string;
  name: string;
  price: number;
  /** Only included when a single product is loaded. */
  description?: string;
}

export interface ProductPage {
  items: Product[];
  nextPage: number | undefined;
}

@Injectable({ providedIn: 'root' })
export class ProductQueries {
  private readonly http = inject(HttpClient);

  page(page: number) {
    return queryOptions({
      key: ['products', 'page', page],
      loader: ({ abortSignal }) => this.load({ page }, abortSignal),
    });
  }

  search(search: string) {
    return queryOptions({
      key: ['products', 'search', search],
      loader: ({ abortSignal }) => this.load({ search }, abortSignal),
    });
  }

  detail(id: string | undefined) {
    return queryOptions({
      key: ['products', 'detail', id],
      loader: ({ abortSignal }) => send(this.http.get<Product>(`/api/products/${id}`), abortSignal),
      enabled: id !== undefined, // Nothing to load until there is an id
    });
  }

  load(params: { page?: number; search?: string }, abortSignal: AbortSignal): Promise<ProductPage> {
    return send(this.http.get<ProductPage>('/api/products', { params }), abortSignal);
  }
}
