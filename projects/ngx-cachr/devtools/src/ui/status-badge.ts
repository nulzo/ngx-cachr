import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { MutationState } from 'ngx-cachr';
import type { QueryStatus } from '../state/query-status';

/** Shows a status as a word with a colour. The colours come from the theme. */
@Component({
  selector: 'cachr-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-status]': 'status()' },
  template: `{{ status() }}`,
  styles: `
    :host {
      align-items: center;
      color: var(--tone);
      display: inline-flex;
      gap: 6px;
      white-space: nowrap;
    }

    :host::before {
      background: var(--tone-solid);
      border-radius: 50%;
      content: '';
      flex: none;
      height: 8px;
      width: 8px;
    }

    :host([data-status='empty'])::before,
    :host([data-status='unused'])::before {
      background: none;
      border: 1.5px solid var(--tone-solid);
    }

    :host(.pill) {
      background: var(--tone-bg);
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      padding: 1px 8px 1px 7px;
    }

    @media (prefers-reduced-motion: no-preference) {
      :host([data-status='fetching'])::before,
      :host([data-status='pending'])::before {
        animation: pulse 0.7s ease-in-out infinite alternate;
      }
    }

    @keyframes pulse {
      to {
        opacity: 0.25;
      }
    }
  `,
})
export class StatusBadge {
  readonly status = input.required<QueryStatus | MutationState['status']>();
}
