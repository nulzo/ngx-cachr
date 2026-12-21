import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  ViewEncapsulation,
} from '@angular/core';
import { DevtoolsSettings } from '../state/settings';
import { CachrDevtoolsPanel } from './devtools-panel';
import { Icon } from './icon';

/** A corner of the page. */
export type ButtonPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

const MIN_SIZE = 200;
const KEYBOARD_STEP = 24;

/** The floating button, and the panel that it opens. */
@Component({
  selector: 'ngx-cachr-devtools',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.ShadowDom,
  imports: [CachrDevtoolsPanel, Icon],
  host: { '[style.color-scheme]': 'settings.colorScheme()' },
  templateUrl: './devtools.html',
  styleUrls: ['./theme.css', './devtools.css'],
})
export class CachrDevtools {
  readonly buttonPosition = input<ButtonPosition>('bottom-right');

  protected readonly settings = inject(DevtoolsSettings);
  protected readonly state = this.settings.current;
  protected readonly isBottom = computed(() => this.state().side === 'bottom');
  protected readonly moveLabel = computed(() =>
    this.isBottom() ? 'Move to the right' : 'Move to the bottom',
  );

  protected toggle(): void {
    this.settings.update({ isOpen: !this.state().isOpen });
  }

  protected move(): void {
    this.settings.update({ side: this.isBottom() ? 'right' : 'bottom' });
  }

  protected drag(handle: HTMLElement, { pointerId, clientX, clientY, view }: PointerEvent): void {
    if (!view || !handle.hasPointerCapture(pointerId)) return;
    this.#resize(this.isBottom() ? view.innerHeight - clientY : view.innerWidth - clientX);
  }

  protected resizeWithKeyboard(event: KeyboardEvent): void {
    const [grow, shrink] = this.isBottom() ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    this.#resize(this.state().size + (event.key === grow ? KEYBOARD_STEP : -KEYBOARD_STEP));
  }

  #resize(size: number): void {
    this.settings.update({ size: Math.max(MIN_SIZE, Math.round(size)) });
  }
}
