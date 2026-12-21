import type { EnvironmentProviders } from '@angular/core';
import * as api from './public-api';
import type { ButtonPosition, CachrDevtoolsOptions } from './public-api';

describe('ngx-cachr/devtools', () => {
  it('exports the provider and the panel, and nothing internal', () => {
    expect(Object.keys(api).sort()).toEqual(['CachrDevtoolsPanel', 'provideNgxCachrDevtools']);
  });

  it('provides for an application, with or without options', () => {
    expectTypeOf(api.provideNgxCachrDevtools).toEqualTypeOf<
      (options?: CachrDevtoolsOptions) => EnvironmentProviders
    >();
    expect(api.provideNgxCachrDevtools()).toBeDefined();
    expect(api.provideNgxCachrDevtools({})).toBeDefined();
    expect(api.provideNgxCachrDevtools({ buttonPosition: 'top-left' })).toBeDefined();
  });

  it('knows the four corners of the page', () => {
    expectTypeOf<ButtonPosition>().toEqualTypeOf<
      'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
    >();
    expectTypeOf<CachrDevtoolsOptions>().toEqualTypeOf<{
      readonly buttonPosition?: ButtonPosition;
    }>();
  });

  it('rejects options that it does not know', () => {
    // @ts-expect-error -- not a corner
    api.provideNgxCachrDevtools({ buttonPosition: 'center' });
    // @ts-expect-error -- not an option
    api.provideNgxCachrDevtools({ position: 'top-left' });
  });

  it('offers the panel as a component for a place of your choice', () => {
    expect(api.CachrDevtoolsPanel).toBeTypeOf('function');
  });
});
