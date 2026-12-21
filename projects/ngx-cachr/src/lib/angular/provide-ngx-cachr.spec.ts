import {
  createEnvironmentInjector,
  EnvironmentInjector,
  type EnvironmentProviders,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CacheClient } from './cache-client';
import { CACHR_CONFIG, type CachrConfig } from './config';
import { provideNgxCachr } from './provide-ngx-cachr';

describe('provideNgxCachr', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('provides the configuration as it was given', () => {
    const config: CachrConfig = Object.freeze({ prefix: 'app:', defaults: { staleTime: 1000 } });
    TestBed.configureTestingModule({ providers: [provideNgxCachr(config)] });
    expect(TestBed.inject(CACHR_CONFIG)).toBe(config);
    expect(TestBed.inject(CacheClient).snapshot()).toEqual([]);
  });

  it('provides an empty configuration when called without one', () => {
    TestBed.configureTestingModule({ providers: [provideNgxCachr()] });
    expect(TestBed.inject(CACHR_CONFIG)).toEqual({});
  });

  it('is optional: the configuration is empty without it', () => {
    expect(TestBed.inject(CACHR_CONFIG)).toEqual({});
    expect(TestBed.inject(CacheClient)).toBeInstanceOf(CacheClient);
  });

  it('is for the providers of an application or a route, not of a component', () => {
    expectTypeOf(provideNgxCachr).returns.toEqualTypeOf<EnvironmentProviders>();
    expectTypeOf(provideNgxCachr).toBeCallableWith();
    expectTypeOf(provideNgxCachr).toBeCallableWith({});
    expectTypeOf(provideNgxCachr).parameter(0).toEqualTypeOf<CachrConfig | undefined>();
  });

  it('lets the last configuration win when given twice', () => {
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ prefix: 'first:' }), provideNgxCachr({ prefix: 'second:' })],
    });
    expect(TestBed.inject(CACHR_CONFIG)).toEqual({ prefix: 'second:' });
  });

  it('does not create a second client when given again further down', () => {
    TestBed.configureTestingModule({ providers: [provideNgxCachr({ prefix: 'root:' })] });
    const child = createEnvironmentInjector(
      [provideNgxCachr({ prefix: 'child:' })],
      TestBed.inject(EnvironmentInjector),
    );
    expect(child.get(CACHR_CONFIG)).toEqual({ prefix: 'child:' });
    expect(child.get(CacheClient)).toBe(TestBed.inject(CacheClient));
  });

  it('rejects options that do not exist', () => {
    // @ts-expect-error -- `ttl` belongs to cachedResource, the default is called `staleTime`
    const providers = provideNgxCachr({ defaults: { ttl: 1000 } });
    expect(providers).toBeDefined();
  });
});
