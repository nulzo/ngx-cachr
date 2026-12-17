import { computed, DOCUMENT, inject, Injectable, signal, type Signal } from '@angular/core';

export interface Settings {
  readonly isOpen: boolean;
  readonly side: 'bottom' | 'right';
  /** Height or width, in pixels. */
  readonly size: number;
  readonly theme: 'system' | 'light' | 'dark';
}

const STORAGE_KEY = 'ngx-cachr-devtools';
const DEFAULTS: Settings = { isOpen: false, side: 'bottom', size: 420, theme: 'system' };

/** How the developer arranged the tools. Survives a reload. */
@Injectable({ providedIn: 'root' })
export class DevtoolsSettings {
  readonly #window = inject(DOCUMENT).defaultView;
  readonly #current = signal(this.#load());
  readonly current: Signal<Settings> = this.#current.asReadonly();
  /** For the CSS property of that name. */
  readonly colorScheme = computed(() => {
    const { theme } = this.current();
    return theme === 'system' ? 'light dark' : theme;
  });

  update(changes: Partial<Settings>): void {
    this.#current.update((settings) => ({ ...settings, ...changes }));
    try {
      this.#window?.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#current()));
    } catch {
      // Without storage, the settings last until the page is reloaded.
    }
  }

  #load(): Settings {
    try {
      const stored = this.#window?.localStorage.getItem(STORAGE_KEY);
      return { ...DEFAULTS, ...(JSON.parse(stored ?? '{}') as Partial<Settings>) };
    } catch {
      return DEFAULTS;
    }
  }
}
