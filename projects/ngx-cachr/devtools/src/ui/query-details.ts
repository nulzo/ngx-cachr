import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { QuerySnapshot } from 'ngx-cachr';
import { CacheActions, type Simulation } from '../state/cache-actions';
import { CacheMonitor } from '../state/cache-monitor';
import { formatAge, formatDuration } from '../state/format';
import { freshFor, queryStatus } from '../state/query-status';
import { QueryKey } from './query-key';
import { StatusBadge } from './status-badge';
import { ValueSection } from './value-section';

@Component({
  selector: 'cachr-query-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, QueryKey, StatusBadge, ValueSection],
  templateUrl: './query-details.html',
})
export class QueryDetails {
  readonly query = input.required<QuerySnapshot>();

  protected readonly actions = inject(CacheActions);
  readonly #now = inject(CacheMonitor).now;

  protected readonly simulations: readonly { kind: Simulation; label: string; tone: string }[] = [
    { kind: 'loading', label: 'Simulate loading', tone: 'paused' },
    { kind: 'error', label: 'Simulate error', tone: 'error' },
  ];

  protected readonly state = computed(() => this.query().state);
  protected readonly status = computed(() => queryStatus(this.query()));
  /** Wrapped, because anything can be thrown: also `0`, `''` or `undefined`. */
  protected readonly failure = computed(() => {
    const { status, error, failureCount, failureReason } = this.state();
    if (status === 'error') return { reason: error };
    return failureCount > 0 ? { reason: failureReason } : undefined;
  });
  protected readonly simulation = computed(() => this.actions.simulationOf(this.query()));
  protected readonly canCancel = computed(
    () => this.state().fetchStatus !== 'idle' && !this.simulation(),
  );
  protected readonly freshness = computed(() => {
    const { isStale, policy } = this.query();
    const total = formatDuration(policy.staleTime);
    if (isStale || policy.staleTime === Infinity) return total;
    return `${total}, ${formatDuration(freshFor(this.query(), this.#now()))} left`;
  });

  protected readonly duration = formatDuration;

  protected age(time: number): string {
    return formatAge(time, this.#now());
  }

  protected toggle(kind: Simulation): void {
    if (this.simulation() === kind) this.actions.restore(this.query());
    else this.actions.simulate(this.query(), kind);
  }
}
