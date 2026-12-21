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
const SIDES: readonly Settings['side'][] = ['bottom', 'right'];
const THEMES: readonly Settings['theme'][] = ['system', 'light', 'dark'];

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
      return validate(JSON.parse(stored ?? '{}'));
    } catch {
      return DEFAULTS;
    }
  }
}

/** Takes what is usable from a stored value. Another version, or a person, may have written it. */
function validate(stored: unknown): Settings {
  if (typeof stored !== 'object' || stored === null) return DEFAULTS;
  const { isOpen, side, size, theme } = stored as Partial<Record<keyof Settings, unknown>>;
  return {
    isOpen: typeof isOpen === 'boolean' ? isOpen : DEFAULTS.isOpen,
    side: isOneOf(SIDES, side) ? side : DEFAULTS.side,
    size: typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : DEFAULTS.size,
    theme: isOneOf(THEMES, theme) ? theme : DEFAULTS.theme,
  };
}

function isOneOf<T>(options: readonly T[], value: unknown): value is T {
  return options.includes(value as T);
}
