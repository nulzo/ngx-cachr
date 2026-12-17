import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, model } from '@angular/core';
import { CacheMonitor } from '../state/cache-monitor';
import { formatAge, formatDuration } from '../state/format';
import { toJson } from '../state/inspect';
import { mutationName, type MutationRecord } from '../state/mutation-history';
import { ArrowKeys } from './arrow-keys';
import { Icon } from './icon';
import { StatusBadge } from './status-badge';
import { ValueSection } from './value-section';

/** More does not fit into a row anyway. */
const MAX_SUMMARY_LENGTH = 200;

@Component({
  selector: 'cachr-mutations-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ArrowKeys, DatePipe, Icon, StatusBadge, ValueSection],
  templateUrl: './mutations-view.html',
  styles: `
    .row {
      grid-template-columns: 78px minmax(0, 1fr) auto 48px;
    }

    cachr-status {
      justify-self: start;
    }

    .duration {
      text-align: end;
    }
  `,
})
export class MutationsView {
  /** The id of the mutation whose details are shown. */
  readonly selected = model<number>();

  protected readonly monitor = inject(CacheMonitor);
  protected readonly mutations = this.monitor.mutations;
  protected readonly rows = computed(() =>
    this.mutations().map((mutation) => ({
      mutation,
      variables: toJson(mutation.state.variables)?.slice(0, MAX_SUMMARY_LENGTH),
    })),
  );
  protected readonly selectedMutation = computed(() =>
    this.mutations().find(({ id }) => id === this.selected()),
  );

  protected readonly name = mutationName;

  protected status({ state }: MutationRecord): 'paused' | MutationRecord['state']['status'] {
    return state.status === 'pending' && state.isPaused ? 'paused' : state.status;
  }

  protected age({ startedAt }: MutationRecord): string {
    return formatAge(startedAt, this.monitor.now());
  }

  protected duration({ startedAt, finishedAt }: MutationRecord): string {
    return formatDuration((finishedAt ?? this.monitor.now()) - startedAt);
  }
}
