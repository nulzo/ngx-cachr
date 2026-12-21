import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { toJson } from '../state/inspect';
import { Icon } from './icon';
import { ValueTree } from './value-tree';

/** A value with a title and a button to copy it. */
@Component({
  selector: 'cachr-value-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ValueTree],
  host: { class: 'section' },
  template: `
    <div class="heading">
      <h3>{{ heading() }}</h3>
      @if (json(); as json) {
        <button type="button" class="button plain" (click)="copy(json)">
          <cachr-icon name="copy" /> {{ copied() === json ? 'Copied' : 'Copy' }}
        </button>
      }
    </div>
    <cachr-value-tree
      [value]="value()"
      [editable]="editable()"
      [expanded]="true"
      (edited)="edited.emit($event)"
    />
  `,
})
export class ValueSection {
  readonly heading = input.required<string>();
  readonly value = input.required<unknown>();
  readonly editable = input(false);
  readonly edited = output<unknown>();

  /** Browsers only provide this on HTTPS and localhost. */
  readonly #clipboard = inject(DOCUMENT).defaultView?.navigator.clipboard;
  protected readonly json = computed(() => this.#clipboard && toJson(this.value(), 2));
  protected readonly copied = signal<string | undefined>(undefined);

  protected async copy(json: string): Promise<void> {
    try {
      await this.#clipboard?.writeText(json);
      this.copied.set(json);
    } catch {
      // The browser refused. The button keeps saying "Copy", so try again.
    }
  }
}
