import {
  afterRenderEffect,
  Component,
  computed,
  inject,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { injectInfiniteQuery } from 'ngx-cachr';
import { ProductQueries } from './product-queries';

@Component({
  selector: 'app-feed',
  template: `
    <ul>
      @for (product of items(); track product.id) {
        <li class="tall">{{ product.name }}</li>
      }
    </ul>

    @if (products.isFetching()) {
      <p>Loading...</p>
    } @else if (products.error()) {
      <button (click)="products.fetchNextPage()">Try again</button>
    } @else if (products.hasNextPage()) {
      <div #end class="end"></div>
    } @else {
      <p>That is all.</p>
    }
  `,
})
export default class Feed {
  private readonly queries = inject(ProductQueries);

  protected readonly products = injectInfiniteQuery({
    key: ['products', 'feed'],
    loader: ({ pageParam, abortSignal }) => this.queries.load({ page: pageParam }, abortSignal),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => lastPage.nextPage,
  });

  protected readonly items = computed(
    () => this.products.data()?.pages.flatMap((page) => page.items) ?? [],
  );

  /** Marks the end of the list. Absent while loading, so each page is followed by a new one. */
  private readonly end = viewChild<ElementRef<HTMLElement>>('end');

  constructor() {
    afterRenderEffect((onCleanup) => {
      const end = this.end()?.nativeElement;
      if (!end) return;
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void this.products.fetchNextPage();
      });
      observer.observe(end);
      onCleanup(() => {
        observer.disconnect();
      });
    });
  }
}
