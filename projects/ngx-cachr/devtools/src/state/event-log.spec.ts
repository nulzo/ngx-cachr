import type { CacheEvent, CacheKey, MutationEvent, MutationState } from 'ngx-cachr';
import { EventLog } from './event-log';

const STATE: CacheEvent['state'] = {
  status: 'pending',
  fetchStatus: 'idle',
  data: undefined,
  dataUpdatedAt: undefined,
  dataUpdateCount: 0,
  error: null,
  failureCount: 0,
  failureReason: null,
  isInvalidated: false,
};

/** As the library does it, for keys that need no sorting. */
const hashOf = (key: CacheKey): string => JSON.stringify(typeof key === 'object' ? key : [key]);

const event = (type: CacheEvent['type'], key: CacheKey = 'a'): CacheEvent => ({
  type,
  key,
  hash: hashOf(key),
  tags: [],
  state: STATE,
});

const mutationEvent = (
  type: MutationEvent['type'],
  status: MutationState['status'] = 'pending',
  rest: Partial<MutationEvent> = {},
): MutationEvent => ({
  type,
  id: 1,
  name: undefined,
  scope: undefined,
  startedAt: 100,
  state: {
    status,
    data: undefined,
    error: null,
    variables: undefined,
    isPaused: false,
    failureCount: 0,
  },
  ...rest,
});

describe('EventLog', () => {
  let log: EventLog;

  beforeEach(() => {
    log = new EventLog();
  });

  const durations = (): (number | undefined)[] => log.entries.map(({ duration }) => duration);

  describe('queries', () => {
    it('notes what happened, when, and to which entry', () => {
      log.addQueryEvent(event('invalidate', ['user', 1]), 1234);
      expect(log.entries).toEqual([
        {
          id: 1,
          type: 'invalidate',
          time: 1234,
          target: '["user",1]',
          label: 'user / 1',
          duration: undefined,
        },
      ]);
    });

    it.each([
      ['user', 'user'],
      [7, '7'],
      ['', '""'],
      [['posts', { page: 1 }], 'posts / {"page":1}'],
      [['a', ['b', 'c'], null], 'a / ["b","c"] / null'],
      [[], ''],
    ] as const)('labels the key %j', (key, label) => {
      log.addQueryEvent(event('added', key), 0);
      expect(log.entries[0].label).toBe(label);
    });

    it.each(['success', 'error', 'cancel', 'set', 'reset', 'removed'] as const)(
      'times a fetch that ends with "%s"',
      (end) => {
        log.addQueryEvent(event('fetch'), 100);
        log.addQueryEvent(event(end), 130);
        expect(durations()).toEqual([undefined, 30]);
      },
    );

    it.each(['added', 'failure', 'pause', 'resume', 'invalidate'] as const)(
      'keeps timing a fetch through "%s"',
      (step) => {
        log.addQueryEvent(event('fetch'), 100);
        log.addQueryEvent(event(step), 110);
        log.addQueryEvent(event('success'), 150);
        expect(durations()).toEqual([undefined, undefined, 50]);
      },
    );

    it('times a fetch only once', () => {
      log.addQueryEvent(event('fetch'), 0);
      log.addQueryEvent(event('success'), 20);
      log.addQueryEvent(event('set'), 30);
      log.addQueryEvent(event('removed'), 40);
      expect(durations()).toEqual([undefined, 20, undefined, undefined]);
    });

    it('times from the latest fetch, if one replaced another', () => {
      log.addQueryEvent(event('fetch'), 0);
      log.addQueryEvent(event('fetch'), 20);
      log.addQueryEvent(event('success'), 50);
      expect(durations()).toEqual([undefined, undefined, 30]);
    });

    it('has no duration for what ends without a fetch', () => {
      for (const type of ['success', 'error', 'cancel', 'set', 'reset', 'removed'] as const) {
        log.addQueryEvent(event(type), 10);
      }
      expect(durations()).toEqual(Array(6).fill(undefined));
    });

    it('times entries independently', () => {
      log.addQueryEvent(event('fetch', 'a'), 0);
      log.addQueryEvent(event('fetch', 'b'), 10);
      log.addQueryEvent(event('success', 'b'), 15);
      log.addQueryEvent(event('error', 'a'), 40);
      expect(durations()).toEqual([undefined, undefined, 5, 40]);
    });

    it('reports a fetch that took no time as 0, not as nothing', () => {
      log.addQueryEvent(event('fetch'), 5);
      log.addQueryEvent(event('success'), 5);
      expect(durations()).toEqual([undefined, 0]);
    });

    it('leaves out consumers, without losing track of a fetch', () => {
      log.addQueryEvent(event('fetch'), 0);
      log.addQueryEvent(event('observers'), 10);
      log.addQueryEvent(event('success'), 20);
      expect(log.entries.map(({ id, type }) => [id, type])).toEqual([
        [1, 'fetch'],
        [2, 'success'],
      ]);
      expect(durations()).toEqual([undefined, 20]);
    });
  });

  describe('mutations', () => {
    it('notes what happened, when, and to which mutation', () => {
      log.addMutationEvent(mutationEvent('start', 'pending', { id: 7, name: 'rename' }), 100);
      expect(log.entries).toEqual([
        { id: 1, type: 'start', time: 100, target: 7, label: 'rename', duration: undefined },
      ]);
    });

    it('labels a mutation by its name, its scope, or as a mutation', () => {
      log.addMutationEvent(mutationEvent('start', 'pending', { name: 'rename', scope: 'user' }), 0);
      log.addMutationEvent(mutationEvent('start', 'pending', { scope: 'user' }), 0);
      log.addMutationEvent(mutationEvent('start'), 0);
      expect(log.entries.map(({ label }) => label)).toEqual(['rename', 'user', 'mutation']);
    });

    it.each(['failure', 'pause', 'resume'] as const)(
      'has no duration for "%s", because the mutation goes on',
      (type) => {
        log.addMutationEvent(mutationEvent(type), 500);
        expect(durations()).toEqual([undefined]);
      },
    );

    it.each(['success', 'error'] as const)('times a mutation that ends in %s', (status) => {
      log.addMutationEvent(mutationEvent(status, status), 340);
      expect(durations()).toEqual([240]);
    });
  });

  it('numbers queries and mutations together, in the order they happened', () => {
    log.addQueryEvent(event('fetch'), 0);
    log.addMutationEvent(mutationEvent('start'), 1);
    log.addQueryEvent(event('success'), 2);
    expect(log.entries.map(({ id, target }) => [id, target])).toEqual([
      [1, '["a"]'],
      [2, 1],
      [3, '["a"]'],
    ]);
  });

  it('returns the same list until something happens', () => {
    log.addQueryEvent(event('added'), 0);
    const before = log.entries;
    expect(log.entries).toBe(before);
    log.addQueryEvent(event('observers'), 1);
    expect(log.entries).toBe(before);
    log.addQueryEvent(event('set'), 2);
    expect(log.entries).not.toBe(before);
    expect(before).toHaveLength(1);
  });

  it('keeps the latest five hundred events unless told otherwise', () => {
    for (let i = 0; i < 1203; i++) log.addQueryEvent(event('set', ['k', i]), i);
    expect(log.entries).toHaveLength(500);
    expect(log.entries[0]).toMatchObject({ id: 704, label: 'k / 703' });
    expect(log.entries.at(-1)).toMatchObject({ id: 1203, label: 'k / 1202' });
  });

  it('can keep fewer', () => {
    log = new EventLog(2);
    for (const key of ['a', 'b', 'c']) log.addQueryEvent(event('added', key), 0);
    expect(log.entries.map(({ id, label }) => [id, label])).toEqual([
      [2, 'b'],
      [3, 'c'],
    ]);
  });

  it('forgets events, but neither their numbers nor a running fetch', () => {
    log.addQueryEvent(event('fetch'), 0);
    log.clear();
    expect(log.entries).toEqual([]);
    log.addQueryEvent(event('success'), 25);
    expect(log.entries).toMatchObject([{ id: 2, type: 'success', duration: 25 }]);
  });

  it('does not hold on to the data of an event', () => {
    const data = { secret: 'token' };
    log.addQueryEvent({ ...event('set'), state: { ...STATE, data } }, 0);
    log.addMutationEvent(
      { ...mutationEvent('success', 'success'), state: { ...mutationEvent('start').state, data } },
      200,
    );
    expect(JSON.stringify(log.entries)).not.toContain('token');
  });
});
