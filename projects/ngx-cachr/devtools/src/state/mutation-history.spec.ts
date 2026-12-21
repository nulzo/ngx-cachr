import type { MutationSnapshot, MutationState } from 'ngx-cachr';
import { MutationHistory, mutationName } from './mutation-history';

const state = (changes: Partial<MutationState> = {}): MutationState => ({
  status: 'pending',
  data: undefined,
  error: null,
  variables: undefined,
  isPaused: false,
  failureCount: 0,
  ...changes,
});

const mutation = (
  id: number,
  status: MutationState['status'] = 'pending',
  rest: Partial<MutationSnapshot> = {},
): MutationSnapshot => ({
  id,
  name: undefined,
  scope: undefined,
  startedAt: id * 10,
  state: state({ status }),
  ...rest,
});

describe('MutationHistory', () => {
  const ids = (history: MutationHistory): number[] => history.records.map(({ id }) => id);

  it('starts empty', () => {
    expect(new MutationHistory().records).toEqual([]);
  });

  it('copies what it is told about a mutation', () => {
    const history = new MutationHistory();
    const running = mutation(1, 'pending', { name: 'save', scope: 'user', startedAt: 5 });
    history.record(running, 7);
    expect(history.records).toEqual([{ ...running, finishedAt: undefined }]);
    expect(history.records[0].state).toBe(running.state);
  });

  it.each(['success', 'error'] as const)('notes when a mutation ended in %s', (status) => {
    const history = new MutationHistory();
    history.record(mutation(1), 0);
    history.record(mutation(1, status), 80);
    expect(history.records).toMatchObject([{ id: 1, finishedAt: 80, state: { status } }]);
  });

  it('follows a mutation while it is paused or retried', () => {
    const history = new MutationHistory();
    history.record(mutation(1), 0);
    history.record({ ...mutation(1), state: state({ isPaused: true, failureCount: 2 }) }, 30);
    expect(history.records).toHaveLength(1);
    expect(history.records[0]).toMatchObject({
      finishedAt: undefined,
      state: { isPaused: true, failureCount: 2 },
    });
  });

  it('orders by start, not by the latest change', () => {
    const history = new MutationHistory();
    for (const id of [1, 2, 3]) history.record(mutation(id), 0);
    history.record(mutation(1, 'success'), 50);
    history.record(mutation(2, 'error'), 60);
    expect(ids(history)).toEqual([3, 2, 1]);
  });

  it('keeps a hundred mutations unless told otherwise', () => {
    const history = new MutationHistory();
    for (let id = 1; id <= 100; id++) history.record(mutation(id, 'success'), 0);
    expect(history.records).toHaveLength(100);
    history.record(mutation(101), 0);
    expect(history.records).toHaveLength(100);
    expect(ids(history).slice(0, 2)).toEqual([101, 100]);
    expect(ids(history).at(-1)).toBe(2);
  });

  it('does not count a change to a known mutation against the limit', () => {
    const history = new MutationHistory(2);
    history.record(mutation(1), 0);
    history.record(mutation(2), 0);
    history.record(mutation(2, 'success'), 10);
    history.record(mutation(1, 'success'), 20);
    expect(ids(history)).toEqual([2, 1]);
  });

  it('returns the same list until something changes', () => {
    const history = new MutationHistory();
    history.record(mutation(1), 0);
    const before = history.records;
    expect(history.records).toBe(before);
    history.record(mutation(1, 'success'), 10);
    expect(history.records).not.toBe(before);
    expect(before).toMatchObject([{ finishedAt: undefined }]);
  });

  it('forgets what is finished, and returns a new list', () => {
    const history = new MutationHistory();
    history.record(mutation(1, 'success'), 0);
    history.record(mutation(2), 0);
    history.record(mutation(3, 'error'), 0);
    history.record(mutation(4), 0);
    const before = history.records;
    history.clear();
    expect(ids(history)).toEqual([4, 2]);
    expect(history.records).not.toBe(before);
  });

  it('still learns how a mutation ended after forgetting the others', () => {
    const history = new MutationHistory();
    history.record(mutation(1), 0);
    history.clear();
    history.record(mutation(1, 'success'), 40);
    expect(history.records).toMatchObject([{ id: 1, finishedAt: 40 }]);
    history.clear();
    expect(history.records).toEqual([]);
  });

  it('has nothing to forget while empty', () => {
    const history = new MutationHistory();
    history.clear();
    expect(history.records).toEqual([]);
  });

  it('does not bring back a dropped mutation when it ends', () => {
    const history = new MutationHistory(2);
    for (const id of [1, 2, 3]) history.record(mutation(id), 0);
    expect(ids(history)).toEqual([3, 2]);
    history.record(mutation(1, 'success'), 90);
    expect(ids(history)).toEqual([3, 2]);
  });

  it('keeps following the mutations that are newer than a dropped one', () => {
    const history = new MutationHistory(2);
    for (const id of [1, 2, 3]) history.record(mutation(id), 0);
    history.record(mutation(1, 'error'), 90);
    history.record(mutation(2, 'success'), 95);
    expect(history.records.map(({ id, finishedAt }) => [id, finishedAt])).toEqual([
      [3, undefined],
      [2, 95],
    ]);
  });

  it('does not bring back a dropped mutation after the finished ones were forgotten', () => {
    const history = new MutationHistory(2);
    for (const id of [1, 2, 3]) history.record(mutation(id), 0);
    for (const id of [2, 3]) history.record(mutation(id, 'success'), 50);
    history.clear();
    history.record(mutation(1, 'success'), 90);
    expect(ids(history)).toEqual([]);
  });

  it('keeps the same list when a dropped mutation reports', () => {
    const history = new MutationHistory(1);
    for (const id of [1, 2]) history.record(mutation(id), 0);
    const { records } = history;
    history.record(mutation(1, 'success'), 10);
    expect(history.records).toBe(records);
  });

  it('still takes new mutations after it dropped some', () => {
    const history = new MutationHistory(2);
    for (const id of [1, 2, 3, 4]) history.record(mutation(id), 0);
    history.record(mutation(2, 'success'), 10);
    history.record(mutation(5), 20);
    expect(ids(history)).toEqual([5, 4]);
  });
});

describe('mutationName', () => {
  it('prefers the name, then the scope', () => {
    expect(mutationName({ name: 'rename', scope: 'user' })).toBe('rename');
    expect(mutationName({ name: undefined, scope: 'user' })).toBe('user');
    expect(mutationName({ name: undefined, scope: undefined })).toBe('mutation');
  });
});
