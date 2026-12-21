import type { MutationState } from './mutation';
import { MutationCache, type MutationEvent, type MutationSnapshot } from './mutation-cache';

describe('MutationCache', () => {
  let errors: unknown[];
  let cache: MutationCache;

  const state = (status: MutationState['status'], data?: unknown): MutationState => ({
    status,
    data,
    error: null,
    variables: undefined,
    isPaused: false,
    failureCount: 0,
  });
  const call = (id: number, status: MutationState['status'] = 'pending'): MutationSnapshot => ({
    id,
    name: `mutation ${id}`,
    scope: undefined,
    startedAt: 1000 + id,
    state: state(status),
  });
  const record = (): MutationEvent[] => {
    const events: MutationEvent[] = [];
    cache.subscribe((event) => events.push(event));
    return events;
  };

  beforeEach(() => {
    errors = [];
    cache = new MutationCache((error) => errors.push(error));
  });

  describe('ids', () => {
    it('numbers the calls from 1', () => {
      expect([cache.nextId(), cache.nextId(), cache.nextId()]).toEqual([1, 2, 3]);
    });

    it('never gives the same number twice', () => {
      const ids = Array.from({ length: 1000 }, () => cache.nextId());
      expect(new Set(ids).size).toBe(1000);
    });

    it('numbers each cache on its own', () => {
      cache.nextId();
      expect(new MutationCache(() => {}).nextId()).toBe(1);
    });
  });

  describe('snapshot', () => {
    it('is empty at first', () => {
      expect(cache.snapshot()).toEqual([]);
    });

    it('lists the calls that are pending, in the order they started', () => {
      cache.transitioned('start', call(2));
      cache.transitioned('start', call(1));
      expect(cache.snapshot()).toEqual([call(2), call(1)]);
    });

    it('shows the latest state of a call, at its original place', () => {
      cache.transitioned('start', call(1));
      cache.transitioned('start', call(2));
      const paused = { ...call(1), state: { ...state('pending'), isPaused: true } };
      cache.transitioned('pause', paused);
      expect(cache.snapshot()).toEqual([paused, call(2)]);
    });

    it.each(['success', 'error'] as const)('forgets a call that ended in %s', (status) => {
      cache.transitioned('start', call(1));
      cache.transitioned('start', call(2));
      cache.transitioned(status, call(1, status));
      expect(cache.snapshot()).toEqual([call(2)]);
    });

    it('does not keep a call that it only hears of when it is over', () => {
      cache.transitioned('success', call(1, 'success'));
      expect(cache.snapshot()).toEqual([]);
    });

    it('returns a copy, which callers may change', () => {
      cache.transitioned('start', call(1));
      cache.snapshot().pop();
      expect(cache.snapshot()).toHaveLength(1);
    });

    it('does not grow with the number of calls that have finished', () => {
      for (let id = 1; id <= 1000; id++) {
        cache.transitioned('start', call(id));
        cache.transitioned('success', call(id, 'success'));
      }
      expect(cache.snapshot()).toEqual([]);
    });
  });

  describe('events', () => {
    it('describes what happened, and to which call', () => {
      const events = record();
      cache.transitioned('start', call(1));
      cache.transitioned('success', { ...call(1), state: state('success', 'data') });
      expect(events).toEqual([
        { type: 'start', ...call(1) },
        { type: 'success', ...call(1), state: state('success', 'data') },
      ]);
    });

    it.each(['start', 'failure', 'pause', 'resume', 'success', 'error'] as const)(
      'passes on "%s"',
      (type) => {
        const events = record();
        cache.transitioned(type, call(1));
        expect(events.map((event) => event.type)).toEqual([type]);
      },
    );

    it('tells every listener, with the same event', () => {
      const first = record();
      const second = record();
      cache.transitioned('start', call(1));
      expect(first).toHaveLength(1);
      expect(second[0]).toBe(first[0]);
    });

    it('stops telling a listener that left', () => {
      const listener = vi.fn();
      const stop = cache.subscribe(listener);
      cache.transitioned('start', call(1));
      stop();
      cache.transitioned('success', call(1, 'success'));
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('still tracks the calls when nobody listens', () => {
      cache.transitioned('start', call(1));
      expect(cache.snapshot()).toEqual([call(1)]);
    });

    it('reports a listener that throws, and carries on', () => {
      const error = new Error('broken');
      cache.subscribe(() => {
        throw error;
      });
      const events = record();
      cache.transitioned('start', call(1));
      expect(errors).toEqual([error]);
      expect(events).toHaveLength(1);
      expect(cache.snapshot()).toEqual([call(1)]);
    });
  });

  describe('destroy', () => {
    it('tells nobody anymore', () => {
      const events = record();
      cache.destroy();
      cache.transitioned('start', call(1));
      expect(events).toEqual([]);
    });

    it('can be done twice', () => {
      cache.destroy();
      expect(() => {
        cache.destroy();
      }).not.toThrow();
    });

    it('accepts new listeners afterwards', () => {
      cache.destroy();
      const events = record();
      cache.transitioned('start', call(1));
      expect(events).toHaveLength(1);
    });
  });
});
