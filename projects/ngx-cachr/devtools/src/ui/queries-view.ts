import { ChangeDetectionStrategy, Component, computed, inject, model, signal } from '@angular/core';
import type { QuerySnapshot } from 'ngx-cachr';
import { CacheActions } from '../state/cache-actions';
import { CacheMonitor } from '../state/cache-monitor';
import { formatAge, matchesSearch } from '../state/format';
import { freshFor, QUERY_STATUSES, queryStatus, type QueryStatus } from '../state/query-status';
import { ArrowKeys } from './arrow-keys';
import { Icon } from './icon';
import { QueryDetails } from './query-details';
import { QueryKey } from './query-key';
import { StatusBadge } from './status-badge';

interface Row {
  readonly query: QuerySnapshot;
  readonly status: QueryStatus;
  readonly age: string;
  /** How much of the time until the data is stale is left, from 1 to 0. */
  readonly freshness: number;
}

const SORT_ORDERS = {
  key: (a: Row, b: Row) => (a.query.hash < b.query.hash ? -1 : 1),
  status: (a: Row, b: Row) => QUERY_STATUSES.indexOf(a.status) - QUERY_STATUSES.indexOf(b.status),
  updated: (a: Row, b: Row) =>
    (b.query.state.dataUpdatedAt ?? 0) - (a.query.state.dataUpdatedAt ?? 0),
};

@Component({
  selector: 'cachr-queries-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ArrowKeys, Icon, QueryDetails, QueryKey, StatusBadge],
  templateUrl: './queries-view.html',
  styleUrl: './queries-view.css',
})
export class QueriesView {
  /** The hash of the query whose details are shown. */
  readonly selected = model<string>();

  protected readonly actions = inject(CacheActions);
  readonly #monitor = inject(CacheMonitor);

  protected readonly search = signal('');
  protected readonly sortBy = signal<keyof typeof SORT_ORDERS>('key');
  /** If empty, every status is shown. */
  protected readonly statusFilter = signal<readonly QueryStatus[]>([]);

  readonly #all = computed(() => {
    const now = this.#monitor.now();
    return this.#monitor.queries().map((query) => toRow(query, now));
  });
  readonly #found = computed(() =>
    this.#all().filter(({ query: { hash, tags } }) =>
      matchesSearch([hash, ...tags].join(' '), this.search()),
    ),
  );
  protected readonly rows = computed(() => {
    const filter = this.statusFilter();
    return this.#found()
      .filter(({ status }) => filter.length === 0 || filter.includes(status))
      .sort(SORT_ORDERS[this.sortBy()]);
  });

  protected readonly isEmpty = computed(() => this.#all().length === 0);
  protected readonly statuses = computed(() =>
    QUERY_STATUSES.map((status) => ({
      status,
      count: this.#found().filter((row) => row.status === status).length,
    })),
  );
  protected readonly selectedQuery = computed(() =>
    this.#monitor.queries().find(({ hash }) => hash === this.selected()),
  );

  protected toggleStatus(status: QueryStatus): void {
    this.statusFilter.update((statuses) =>
      statuses.includes(status) ? statuses.filter((s) => s !== status) : [...statuses, status],
    );
  }

  protected sort(order: string): void {
    this.sortBy.set(order as keyof typeof SORT_ORDERS);
  }
}

function toRow(query: QuerySnapshot, now: number): Row {
  const { dataUpdatedAt } = query.state;
  const { staleTime } = query.policy;
  const timeLeft = freshFor(query, now);
  return {
    query,
    status: queryStatus(query),
    age: dataUpdatedAt === undefined ? '' : formatAge(dataUpdatedAt, now),
    freshness: timeLeft === Infinity ? 1 : timeLeft && timeLeft / staleTime,
  };
}
