import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { CacheMonitor } from '../state/cache-monitor';
import type { LogEntry } from '../state/event-log';
import { formatDuration, matchesSearch } from '../state/format';
import { ArrowKeys } from './arrow-keys';
import { Icon } from './icon';

const DESCRIPTIONS: Readonly<Record<LogEntry['type'], string>> = {
  added: 'Added',
  removed: 'Removed',
  fetch: 'Fetch started',
  failure: 'Attempt failed',
  pause: 'Waits for network',
  resume: 'Continued',
  success: 'Succeeded',
  error: 'Failed',
  cancel: 'Cancelled',
  set: 'Data written',
  invalidate: 'Marked stale',
  reset: 'Emptied',
  start: 'Mutation started',
};

@Component({
  selector: 'cachr-timeline-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ArrowKeys, DatePipe, Icon],
  template: `
    <div class="toolbar">
      <label class="field search">
        <cachr-icon name="search" />
        <input
          #searchField
          type="search"
          placeholder="Filter by event, key or mutation"
          aria-label="Filter by event, key or mutation"
          (input)="search.set(searchField.value)"
        />
      </label>
      <button
        type="button"
        class="button"
        [disabled]="!monitor.events().length"
        (click)="monitor.clearEvents()"
      >
        <cachr-icon name="clear" /> Clear
      </button>
    </div>

    <ul class="scroll" cachrArrowKeys>
      @for (entry of entries(); track entry.id) {
        <li>
          <button type="button" class="row" (click)="opened.emit(entry.target)">
            <span class="muted numeric">{{ entry.time | date: 'HH:mm:ss.SSS' }}</span>
            <span class="type truncate" [attr.data-type]="entry.type">
              {{ descriptions[entry.type] }}
            </span>
            <span class="mono truncate">{{ entry.label }}</span>
            <span class="muted numeric">
              {{ entry.duration === undefined ? '' : duration(entry.duration) }}
            </span>
          </button>
        </li>
      } @empty {
        <li class="hint">
          {{
            monitor.events().length ? 'No event matches the filter.' : 'Nothing has happened yet.'
          }}
        </li>
      }
    </ul>
  `,
  styleUrl: './timeline-view.css',
})
export class TimelineView {
  /** Emits the query or mutation of an event that was clicked. */
  readonly opened = output<LogEntry['target']>();

  protected readonly monitor = inject(CacheMonitor);
  protected readonly search = signal('');
  /** Newest first. */
  protected readonly entries = computed(() =>
    this.monitor
      .events()
      .filter(({ type, label }) => matchesSearch(`${DESCRIPTIONS[type]} ${label}`, this.search()))
      .reverse(),
  );

  protected readonly descriptions = DESCRIPTIONS;
  protected readonly duration = formatDuration;
}
