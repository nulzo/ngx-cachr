import { isPlatformBrowser } from '@angular/common';
import {
  APP_BOOTSTRAP_LISTENER,
  APP_ID,
  createComponent,
  DestroyRef,
  DOCUMENT,
  inject,
  inputBinding,
  makeEnvironmentProviders,
  NgZone,
  PLATFORM_ID,
  provideEnvironmentInitializer,
  type ApplicationRef,
  type EnvironmentProviders,
} from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { CacheClient } from 'ngx-cachr';
import { CacheMonitor } from './state/cache-monitor';
import { CachrDevtools, type ButtonPosition } from './ui/devtools';

/** Angular replaces this with `false` in production builds. */
declare const ngDevMode: unknown;

/** Options for `provideNgxCachrDevtools`. */
export interface CachrDevtoolsOptions {
  /** Where to put the button that opens the tools. Default: `bottom-right`. */
  readonly buttonPosition?: ButtonPosition;
}

/**
 * Adds the developer tools to the application: a button that opens a panel, which shows what is in
 * the cache and what happens to it.
 *
 * Production builds do not include them.
 *
 * @example
 * bootstrapApplication(App, {
 *   providers: [provideNgxCachr(), provideNgxCachrDevtools()],
 * });
 */
export function provideNgxCachrDevtools(options: CachrDevtoolsOptions = {}): EnvironmentProviders {
  return makeEnvironmentProviders(
    typeof ngDevMode === 'undefined' || ngDevMode
      ? [
          // Starts recording before the first component loads anything.
          provideEnvironmentInitializer(() => {
            if (isPlatformBrowser(inject(PLATFORM_ID))) inject(CacheMonitor);
          }),
          {
            provide: APP_BOOTSTRAP_LISTENER,
            multi: true,
            useFactory: () => createLauncher(options),
          },
        ]
      : [],
  );
}

function createLauncher(options: CachrDevtoolsOptions): () => void {
  if (!isPlatformBrowser(inject(PLATFORM_ID))) return () => undefined;

  const { body } = inject(DOCUMENT);
  const zone = inject(NgZone);
  const destroyRef = inject(DestroyRef);
  const shared = [CacheClient, CacheMonitor].map((token) => ({
    provide: token,
    useValue: inject<unknown>(token),
  }));
  let launch: Promise<void> | undefined;

  // This runs for every component that the application bootstraps.
  return () => {
    launch ??= zone.runOutsideAngular(async () => {
      // An application of their own keeps the tools apart from the styles and the change detection
      // of the one they inspect.
      const tools = await createApplication({
        providers: [{ provide: APP_ID, useValue: 'ngx-cachr-devtools' }, shared],
      });
      if (destroyRef.destroyed) {
        tools.destroy();
        return;
      }
      render(tools, body, options);
      destroyRef.onDestroy(() => {
        tools.destroy();
      });
    });
  };
}

function render(
  tools: ApplicationRef,
  body: HTMLElement,
  { buttonPosition = 'bottom-right' }: CachrDevtoolsOptions,
): void {
  const hostElement = body.ownerDocument.createElement('ngx-cachr-devtools');
  body.append(hostElement);
  const component = createComponent(CachrDevtools, {
    environmentInjector: tools.injector,
    hostElement,
    bindings: [inputBinding('buttonPosition', () => buttonPosition)],
  });
  tools.attachView(component.hostView);
  tools.onDestroy(() => {
    hostElement.remove();
  });
}
