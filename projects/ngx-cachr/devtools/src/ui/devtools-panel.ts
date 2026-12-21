import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
  ViewEncapsulation,
} from '@angular/core';
import { CacheMonitor } from '../state/cache-monitor';
import { DevtoolsSettings, type Settings } from '../state/settings';
import { Icon } from './icon';
import { MutationsView } from './mutations-view';
import { QueriesView } from './queries-view';
import { TimelineView } from './timeline-view';

const NEXT_THEME: Readonly<Record<Settings['theme'], Settings['theme']>> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

/**
 * The developer tools without the floating button, for a place of your choice. They fill their
 * container, so give it a height.
 *
 * Unlike `provideNgxCachrDevtools`, this also works in production builds.
 *
 * @example
 * <ngx-cachr-devtools-panel style="height: 400px" />
 */
@Component({
  selector: 'ngx-cachr-devtools-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Keeps the styles of the application out.
  encapsulation: ViewEncapsulation.ShadowDom,
  imports: [Icon, MutationsView, QueriesView, TimelineView],
  host: { '[style.color-scheme]': 'settings.colorScheme()' },
  template: `
    <header>
      <span class="brand">
        <span class="logo"><cachr-icon name="layers" /></span>
        <span class="wordmark">ngx-cachr</span>
      </span>
      <nav aria-label="Developer tools">
        @for (tab of tabs(); track tab.id) {
          <button
            type="button"
            class="tab"
            [attr.aria-current]="tab.id === activeTab() ? 'page' : null"
            (click)="activeTab.set(tab.id)"
          >
            {{ tab.label }}
            @if (tab.count) {
              <span class="count numeric">{{ tab.count }}</span>
            }
          </button>
        }
      </nav>
      <span class="spacer"></span>
      <button
        type="button"
        class="button plain icon"
        [title]="'Theme: ' + theme()"
        [attr.aria-label]="'Theme: ' + theme()"
        (click)="changeTheme()"
      >
        <cachr-icon [name]="theme()" />
      </button>
      <ng-content />
    </header>

    @switch (activeTab()) {
      @case ('queries') {
        <cachr-queries-view [(selected)]="selectedQuery" />
      }
      @case ('mutations') {
        <cachr-mutations-view [(selected)]="selectedMutation" />
      }
      @case ('timeline') {
        <cachr-timeline-view (opened)="open($event)" />
      }
    }
  `,
  styleUrls: ['./theme.css', './devtools-panel.css'],
})
export class CachrDevtoolsPanel {
  protected readonly settings = inject(DevtoolsSettings);
  readonly #monitor = inject(CacheMonitor);

  protected readonly activeTab = signal<'queries' | 'mutations' | 'timeline'>('queries');
  protected readonly selectedQuery = signal<string | undefined>(undefined);
  protected readonly selectedMutation = signal<number | undefined>(undefined);

  protected readonly tabs = computed(() => [
    { id: 'queries' as const, label: 'Queries', count: this.#monitor.queries().length },
    { id: 'mutations' as const, label: 'Mutations', count: this.#monitor.mutations().length },
    { id: 'timeline' as const, label: 'Timeline', count: 0 },
  ]);
  protected readonly theme = computed(() => this.settings.current().theme);

  constructor() {
    inject(DestroyRef).onDestroy(this.#monitor.watch());
  }

  protected open(target: string | number): void {
    if (typeof target === 'string') {
      this.selectedQuery.set(target);
      this.activeTab.set('queries');
    } else {
      this.selectedMutation.set(target);
      this.activeTab.set('mutations');
    }
  }

  protected changeTheme(): void {
    this.settings.update({ theme: NEXT_THEME[this.theme()] });
  }
}
