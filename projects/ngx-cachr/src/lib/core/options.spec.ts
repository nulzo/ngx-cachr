import { DEFAULT_POLICY, resolveOptions, resolvePolicy } from './options';
import type { QueryPolicy } from './types';

const POLICY_NAMES = [
  'staleTime',
  'gcTime',
  'strategy',
  'retry',
  'retryDelay',
  'networkMode',
  'refetchOnFocus',
  'refetchOnReconnect',
  'storage',
  'structuralSharing',
] as const satisfies readonly (keyof QueryPolicy)[];

const CUSTOM: QueryPolicy = {
  staleTime: 1,
  gcTime: 2,
  strategy: 'network-first',
  retry: 7,
  retryDelay: 9,
  networkMode: 'always',
  refetchOnFocus: 'always',
  refetchOnReconnect: 'always',
  storage: 'session',
  structuralSharing: false,
};

describe('DEFAULT_POLICY', () => {
  it('matches the documented defaults', () => {
    expect(DEFAULT_POLICY).toMatchObject({
      staleTime: 5 * 60_000,
      gcTime: 5 * 60_000,
      strategy: 'swr',
      retry: 3,
      networkMode: 'online',
      refetchOnFocus: true,
      refetchOnReconnect: true,
      storage: 'memory',
      structuralSharing: true,
    });
  });

  it('covers every part of the policy', () => {
    expect(Object.keys(DEFAULT_POLICY).sort()).toEqual([...POLICY_NAMES].sort());
  });

  it('waits 1s, 2s, 4s and so on between retries, up to 30s', () => {
    const { retryDelay } = DEFAULT_POLICY;
    const delays = [0, 1, 2, 3, 4, 5, 6, 50].map((failureCount) =>
      typeof retryDelay === 'function' ? retryDelay(failureCount, new Error('x')) : retryDelay,
    );
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });
});

describe('resolvePolicy', () => {
  it('uses the defaults for everything that is not set', () => {
    expect(resolvePolicy({}, CUSTOM)).toEqual(CUSTOM);
  });

  it('prefers what is set', () => {
    expect(resolvePolicy(CUSTOM, DEFAULT_POLICY)).toEqual(CUSTOM);
  });

  it.each(POLICY_NAMES)('fills only the gap when %s is missing', (name) => {
    const rest: Partial<QueryPolicy> = Object.fromEntries(
      Object.entries(CUSTOM).filter(([key]) => key !== name),
    );
    expect(resolvePolicy(rest, DEFAULT_POLICY)).toEqual({
      ...CUSTOM,
      [name]: DEFAULT_POLICY[name],
    });
  });

  it.each(POLICY_NAMES)('treats an explicit undefined for %s as a gap', (name) => {
    expect(resolvePolicy({ [name]: undefined }, CUSTOM)[name]).toBe(CUSTOM[name]);
  });

  it('keeps falsy values that were set on purpose', () => {
    const falsy = {
      staleTime: 0,
      gcTime: 0,
      retry: false,
      retryDelay: 0,
      refetchOnFocus: false,
      refetchOnReconnect: false,
      structuralSharing: false,
    } as const;
    expect(resolvePolicy(falsy, DEFAULT_POLICY)).toMatchObject(falsy);
    expect(resolvePolicy({ retry: 0 }, DEFAULT_POLICY).retry).toBe(0);
  });

  it('leaves out everything that is not part of the policy', () => {
    const options = { ...CUSTOM, key: 'k', loader: () => 1, tags: ['t'], enabled: false };
    expect(Object.keys(resolvePolicy(options, DEFAULT_POLICY)).sort()).toEqual(
      [...POLICY_NAMES].sort(),
    );
  });

  it('does not change what it is given', () => {
    const policy = Object.freeze({ staleTime: 1 });
    const defaults = Object.freeze({ ...DEFAULT_POLICY });
    expect(() => resolvePolicy(policy, defaults)).not.toThrow();
    expect(policy).toEqual({ staleTime: 1 });
  });

  it('keeps retry and retryDelay functions by reference', () => {
    const retry = (): boolean => true;
    const retryDelay = (): number => 1;
    expect(resolvePolicy({ retry, retryDelay }, DEFAULT_POLICY)).toMatchObject({
      retry,
      retryDelay,
    });
  });
});

describe('resolveOptions', () => {
  it('adds the identity of the entry to its policy', () => {
    const loader = (): number => 1;
    const options = resolveOptions({ key: ['user', 1], loader, tags: ['people'] }, CUSTOM);
    expect(options).toEqual({
      ...CUSTOM,
      key: ['user', 1],
      hash: '["user",1]',
      tags: ['people'],
      loader,
    });
  });

  it('keeps the key as it was given, and hashes it by value', () => {
    const key = ['list', { sort: 'asc', page: 1 }];
    const options = resolveOptions({ key }, DEFAULT_POLICY);
    expect(options.key).toBe(key);
    expect(options.hash).toBe('["list",{"page":1,"sort":"asc"}]');
  });

  it('has no tags and no loader unless they are given', () => {
    const options = resolveOptions({ key: 'k' }, DEFAULT_POLICY);
    expect(options.tags).toEqual([]);
    expect(options.loader).toBeUndefined();
  });

  it('lets the options override the defaults', () => {
    const options = resolveOptions({ key: 'k', staleTime: 0, retry: false }, DEFAULT_POLICY);
    expect(options).toMatchObject({ staleTime: 0, retry: false, gcTime: DEFAULT_POLICY.gcTime });
  });

  it('rejects a key that cannot be hashed', () => {
    expect(() => resolveOptions({ key: ['k', new Set()] }, DEFAULT_POLICY)).toThrow(/cache key/i);
  });
});
