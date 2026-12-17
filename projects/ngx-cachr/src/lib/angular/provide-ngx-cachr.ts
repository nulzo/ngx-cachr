import { makeEnvironmentProviders, type EnvironmentProviders } from '@angular/core';
import { CACHR_CONFIG, type CachrConfig } from './config';

/**
 * Configures ngx-cachr for the application. Optional: without it, the defaults apply.
 *
 * @example
 * bootstrapApplication(App, {
 *   providers: [
 *     provideNgxCachr({ prefix: 'shop:', defaults: { staleTime: 60_000 } }),
 *   ],
 * });
 */
export function provideNgxCachr(config: CachrConfig = {}): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: CACHR_CONFIG, useValue: config }]);
}
