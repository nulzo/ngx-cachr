import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { CacheKey } from 'ngx-cachr';
import { keyParts } from '../state/format';

/** Shows a key as a path, because keys are hierarchical. */
@Component({
  selector: 'cachr-query-key',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mono' },
  template: `
    @for (part of parts(); track $index) {
      @if (!$first) {
        <span class="separator"> / </span>
      }
      <span>{{ part }}</span>
    }
  `,
  styles: `
    .separator {
      color: var(--muted);
    }
  `,
})
export class QueryKey {
  readonly key = input.required<CacheKey>();
  protected readonly parts = computed(() => keyParts(this.key()));
}
