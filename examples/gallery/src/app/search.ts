import { Component, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { injectQuery } from 'ngx-cachr';
import { debounceTime, map } from 'rxjs';
import { ProductQueries } from './product-queries';

@Component({
  selector: 'app-search',
  template: `
    <input
      #input
      type="search"
      placeholder="Try “blue”"
      aria-label="Search products"
      (input)="text.set(input.value)"
    />

    <ul [class.outdated]="results.isPlaceholder()">
      @for (product of results.data()?.items; track product.id) {
        <li>{{ product.name }}</li>
      } @empty {
        @if (results.isFetching()) {
          <li>Searching...</li>
        } @else if (results.error()) {
          <li>The search failed. <button (click)="results.refetch()">Try again</button></li>
        } @else {
          <li>No results</li>
        }
      }
    </ul>
  `,
})
export default class Search {
  private readonly queries = inject(ProductQueries);

  protected readonly text = signal('');

  /** What was typed, once the user pauses. */
  private readonly term = toSignal(
    toObservable(this.text).pipe(
      debounceTime(250),
      map((text) => text.trim()),
    ),
    { initialValue: '' },
  );

  protected readonly results = injectQuery(() => {
    const term = this.term();
    const enabled = term.length > 1;
    return {
      ...this.queries.search(term),
      enabled,
      // Keep the last results while the next ones load, but not after the input is cleared
      placeholder: (previous) => (enabled ? previous : undefined),
    };
  });
}
