import type { QueryPolicy, QuerySnapshot, QueryState } from 'ngx-cachr';
import { freshFor, QUERY_STATUSES, queryStatus } from './query-status';

const POLICY: QueryPolicy = {
  staleTime: 1000,
  gcTime: 5000,
  strategy: 'swr',
  retry: false,
  retryDelay: 0,
  networkMode: 'online',
  refetchOnFocus: true,
  refetchOnReconnect: true,
  storage: 'memory',
  structuralSharing: true,
};

const STATE: QueryState = {
  status: 'success',
  fetchStatus: 'idle',
  data: 'data',
  dataUpdatedAt: 10_000,
  dataUpdateCount: 1,
  error: null,
  failureCount: 0,
  failureReason: null,
  isInvalidated: false,
};

const EMPTY: Partial<QueryState> = { status: 'pending', data: undefined, dataUpdatedAt: undefined };

interface Overrides extends Partial<Omit<QuerySnapshot, 'state' | 'policy'>> {
  state?: Partial<QueryState>;
  policy?: Partial<QueryPolicy>;
}

const snapshot = ({ state, policy, ...rest }: Overrides = {}): QuerySnapshot => ({
  key: 'k',
  hash: '["k"]',
  tags: [],
  observers: 1,
  isActive: true,
  isStale: false,
  ...rest,
  state: { ...STATE, ...state },
  policy: { ...POLICY, ...policy },
});

describe('queryStatus', () => {
  it('goes from what needs attention to what does not', () => {
    expect(QUERY_STATUSES).toEqual([
      'error',
      'fetching',
      'paused',
      'stale',
      'fresh',
      'empty',
      'unused',
    ]);
  });

  it.each([
    ['fresh', {}],
    ['stale', { isStale: true }],
    ['empty', { isStale: true, state: EMPTY }],
    ['unused', { observers: 0 }],
    ['error', { state: { status: 'error', error: new Error('x') } }],
    ['fetching', { state: { fetchStatus: 'fetching' } }],
    ['paused', { state: { fetchStatus: 'paused' } }],
  ] as const)('is %s', (expected, overrides) => {
    expect(queryStatus(snapshot(overrides))).toBe(expected);
  });

  it('puts a request before everything else', () => {
    const failed = { status: 'error', error: new Error('x') } as const;
    expect(queryStatus(snapshot({ state: { ...failed, fetchStatus: 'fetching' } }))).toBe(
      'fetching',
    );
    expect(queryStatus(snapshot({ observers: 0, state: { fetchStatus: 'fetching' } }))).toBe(
      'fetching',
    );
    expect(queryStatus(snapshot({ state: { ...EMPTY, fetchStatus: 'paused' } }))).toBe('paused');
    expect(queryStatus(snapshot({ isStale: true, state: { fetchStatus: 'paused' } }))).toBe(
      'paused',
    );
  });

  it('puts an error before being unused, stale or empty', () => {
    const failed = { status: 'error', error: new Error('x') } as const;
    expect(queryStatus(snapshot({ observers: 0, state: failed }))).toBe('error');
    expect(queryStatus(snapshot({ isStale: true, state: failed }))).toBe('error');
    expect(queryStatus(snapshot({ state: { ...EMPTY, ...failed } }))).toBe('error');
  });

  it('calls an entry without consumers unused, whatever its data', () => {
    expect(queryStatus(snapshot({ observers: 0, isStale: true }))).toBe('unused');
    expect(queryStatus(snapshot({ observers: 0, isStale: true, state: EMPTY }))).toBe('unused');
  });

  it('counts disabled consumers as consumers', () => {
    expect(queryStatus(snapshot({ observers: 2, isActive: false }))).toBe('fresh');
    expect(queryStatus(snapshot({ isActive: false, isStale: true, state: EMPTY }))).toBe('empty');
  });

  it('calls cached undefined data fresh, not empty', () => {
    expect(queryStatus(snapshot({ state: { data: undefined } }))).toBe('fresh');
  });
});

describe('freshFor', () => {
  it('counts down to the moment the data is stale', () => {
    const query = snapshot();
    expect(freshFor(query, 10_000)).toBe(1000);
    expect(freshFor(query, 10_400)).toBe(600);
    expect(freshFor(query, 10_999)).toBe(1);
    expect(freshFor(query, 11_000)).toBe(0);
  });

  it('is never negative', () => {
    expect(freshFor(snapshot(), 99_000)).toBe(0);
  });

  it('is zero for data that was marked stale', () => {
    const query = snapshot({ isStale: true, state: { isInvalidated: true } });
    expect(freshFor(query, 10_000)).toBe(0);
  });

  it('is zero without data', () => {
    expect(freshFor(snapshot({ state: EMPTY }), 10_000)).toBe(0);
    expect(freshFor(snapshot({ isStale: true, state: EMPTY }), 10_000)).toBe(0);
  });

  it('is endless for data that never becomes stale', () => {
    expect(freshFor(snapshot({ policy: { staleTime: Infinity } }), 99_000)).toBe(Infinity);
  });

  it('is zero if there is no time to be fresh', () => {
    expect(freshFor(snapshot({ policy: { staleTime: 0 } }), 10_000)).toBe(0);
  });

  it('counts data that is ahead of the clock as fresh', () => {
    const query = snapshot({ state: { dataUpdatedAt: 12_000 } });
    expect(freshFor(query, 10_000)).toBeGreaterThanOrEqual(1000);
  });

  it('counts from data that was written at the start of time', () => {
    expect(freshFor(snapshot({ state: { dataUpdatedAt: 0 } }), 400)).toBe(600);
  });
});
