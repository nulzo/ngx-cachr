import type { CacheEvent, MutationSnapshot, MutationState } from 'ngx-cachr';
import { EventLog } from './event-log';
import { History } from './history';
import { MutationHistory } from './mutation-history';

const mutation = (
  id: number,
  status: MutationState['status'],
  name?: string,
): MutationSnapshot => ({
  id,
  name,
  scope: undefined,
  startedAt: 100,
  state: { status } as MutationState,
});

describe('History', () => {
  it('keeps the latest items', () => {
    const history = new History<number>(3);
    for (let i = 1; i <= 100; i++) {
      history.add(i);
      expect(history.items).toEqual([i - 2, i - 1, i].filter((item) => item > 0));
    }
    expect(history.items).toBe(history.items);
    history.clear();
    expect(history.items).toEqual([]);
  });
});

describe('EventLog', () => {
  const event = (type: CacheEvent['type'], hash = 'a'): CacheEvent =>
    ({ type, hash, key: ['users', hash] }) as unknown as CacheEvent;

  it('times fetches', () => {
    const log = new EventLog();
    log.addQueryEvent(event('fetch'), 0);
    log.addQueryEvent(event('fetch', 'b'), 5);
    log.addQueryEvent(event('failure'), 10);
    log.addQueryEvent(event('success'), 30);
    log.addQueryEvent(event('error', 'b'), 35);
    log.addQueryEvent(event('set'), 50);
    expect(log.entries.map(({ type, duration }) => [type, duration])).toEqual([
      ['fetch', undefined],
      ['fetch', undefined],
      ['failure', undefined],
      ['success', 30],
      ['error', 30],
      ['set', undefined],
    ]);
  });

  it('labels queries by their key', () => {
    const log = new EventLog();
    log.addQueryEvent(event('added'), 0);
    expect(log.entries).toMatchObject([{ label: 'users / a', target: 'a' }]);
  });

  it('leaves out consumers that come and go', () => {
    const log = new EventLog();
    log.addQueryEvent(event('observers'), 0);
    expect(log.entries).toEqual([]);
  });

  it('includes mutations', () => {
    const log = new EventLog();
    log.addMutationEvent({ type: 'start', ...mutation(1, 'pending', 'rename') }, 100);
    log.addMutationEvent({ type: 'success', ...mutation(1, 'success', 'rename') }, 140);
    expect(log.entries).toMatchObject([
      { type: 'start', label: 'rename', target: 1, duration: undefined },
      { type: 'success', label: 'rename', target: 1, duration: 40 },
    ]);
  });
});

describe('MutationHistory', () => {
  it('keeps one record per mutation, newest first, up to a limit', () => {
    const history = new MutationHistory(2);
    history.record(mutation(1, 'pending'), 0);
    history.record(mutation(2, 'pending'), 0);
    history.record(mutation(1, 'success'), 50);
    expect(history.records.map(({ id, finishedAt }) => [id, finishedAt])).toEqual([
      [2, undefined],
      [1, 50],
    ]);
    history.record(mutation(3, 'pending'), 60);
    expect(history.records.map(({ id }) => id)).toEqual([3, 2]);
  });

  it('keeps running mutations when cleared', () => {
    const history = new MutationHistory();
    history.record(mutation(1, 'pending'), 0);
    history.record(mutation(2, 'error'), 0);
    history.clear();
    expect(history.records.map(({ id }) => id)).toEqual([1]);
  });
});
