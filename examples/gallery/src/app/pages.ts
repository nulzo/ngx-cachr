import { Component, inject, signal } from '@angular/core';
import { injectQuery } from 'ngx-cachr';
import { ProductQueries } from './product-queries';

@Component({
  selector: 'app-pages',
  template: `
    <ul [class.outdated]="products.isPlaceholder()">
      @for (product of products.data()?.items; track product.id) {
        <li>{{ product.name }}</li>
      }
    </ul>

    <button (click)="page.set(page() - 1)" [disabled]="page() === 1">Previous</button>
    Page {{ page() }}
    <button
      (click)="page.set(page() + 1)"
      [disabled]="products.isPlaceholder() || !products.data()?.nextPage"
    >
      Next
    </button>
  `,
})
export default class Pages {
  private readonly queries = inject(ProductQueries);

  protected readonly page = signal(1);
  protected readonly products = injectQuery(() => ({
    ...this.queries.page(this.page()),
    // Keep showing the last page while the next one loads
    placeholder: (previous) => previous,
  }));
}
