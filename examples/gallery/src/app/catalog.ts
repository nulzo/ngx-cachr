import { CurrencyPipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { CacheClient, injectQuery } from 'ngx-cachr';
import { ProductQueries } from './product-queries';

@Component({
  selector: 'app-catalog',
  imports: [CurrencyPipe],
  template: `
    <ul>
      @for (item of products.data()?.items; track item.id) {
        <li>
          <button (mouseenter)="prefetch(item.id)" (click)="selectedId.set(item.id)">
            {{ item.name }}
          </button>
        </li>
      } @empty {
        <li>{{ products.error() ? 'Could not load the products.' : 'Loading...' }}</li>
      }
    </ul>

    @if (product.data(); as data) {
      <h2>{{ data.name }}, {{ data.price | currency }}</h2>
      <p>{{ data.description ?? 'Loading the description...' }}</p>
    }
  `,
})
export default class Catalog {
  private readonly client = inject(CacheClient);
  private readonly queries = inject(ProductQueries);

  protected readonly products = injectQuery(this.queries.page(1));

  protected readonly selectedId = signal<string | undefined>(undefined);
  protected readonly product = injectQuery(() => ({
    ...this.queries.detail(this.selectedId()),
    // The list already knows the name and the price
    placeholder: () => this.products.data()?.items.find(({ id }) => id === this.selectedId()),
  }));

  protected prefetch(id: string): void {
    void this.client.prefetch(this.queries.detail(id));
  }
}
