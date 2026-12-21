import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideNgxCachr, type QueryPolicy, type QuerySnapshot, type QueryState } from 'ngx-cachr';
import { CacheActions } from '../state/cache-actions';
import { CacheMonitor } from '../state/cache-monitor';
import { QueryDetails } from './query-details';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

const NOW = new Date('2026-01-01T12:00:00').getTime();

const POLICY: QueryPolicy = {
  staleTime: 10_000,
  gcTime: 300_000,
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
  data: 'Ada',
  dataUpdatedAt: NOW,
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

/** An entry that is fresh and in use, unless told otherwise. */
const snapshot = ({ state, policy, ...rest }: Overrides = {}): QuerySnapshot => ({
  key: 'user',
  hash: '["user"]',
  tags: [],
  observers: 1,
  isActive: true,
  isStale: false,
  ...rest,
  state: { ...STATE, ...state },
  policy: { ...POLICY, ...policy },
});

describe('QueryDetails', () => {
  let fixture: ComponentFixture<QueryDetails>;
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    TestBed.configureTestingModule({ providers: [provideNgxCachr()] });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  const render = (overrides: Overrides = {}): QuerySnapshot => {
    fixture = TestBed.createComponent(QueryDetails);
    host = fixture.nativeElement as HTMLElement;
    return update(overrides);
  };
  const update = (overrides: Overrides = {}): QuerySnapshot => {
    const query = snapshot(overrides);
    fixture.componentRef.setInput('query', query);
    fixture.detectChanges();
    return query;
  };
  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(host.querySelectorAll<T>(selector));
  const texts = (selector: string): string[] => all(selector).map(textOf);
  /** What the list of facts says, by its terms. */
  const facts = (): Record<string, string> => {
    const descriptions = texts('.facts dd');
    return Object.fromEntries(texts('.facts dt').map((term, index) => [term, descriptions[index]]));
  };
  const actions = (): string[] => texts('.actions button');
  const action = (name: string): HTMLButtonElement =>
    all<HTMLButtonElement>('.actions button').find((button) => textOf(button) === name)!;
  /** The headings of the sections below the facts. */
  const sections = (): string[] => texts('h3');
  const section = (heading: string): HTMLElement =>
    all('cachr-value-section').find((item) => textOf(item.querySelector('h3')!) === heading)!;

  describe('heading', () => {
    it('shows the key as a path, and the status', () => {
      render({ key: ['posts', { page: 2 }] });
      expect(texts('h2')).toEqual(['posts / {"page":2}']);
      expect(texts('.heading cachr-status')).toEqual(['fresh']);
    });

    it.each([
      ['stale', { isStale: true }],
      ['unused', { observers: 0 }],
      ['empty', { isStale: true, state: EMPTY }],
      ['fetching', { state: { fetchStatus: 'fetching' } }],
      ['paused', { state: { fetchStatus: 'paused' } }],
      ['error', { state: { status: 'error', error: new Error('x') } }],
    ] as const)('follows the entry when it is %s', (status, overrides) => {
      render();
      update(overrides);
      expect(texts('.heading cachr-status')).toEqual([status]);
    });
  });

  describe('facts', () => {
    it('are these, for an entry that is fresh and in use', () => {
      render();
      expect(facts()).toEqual({
        Updated: '12:00:00 PM, now',
        'Stays fresh': '10s, 10s left',
        'Used by': '1 consumer',
        'Kept when unused': '5m',
        Strategy: 'swr',
        Storage: 'memory',
      });
    });

    it('tell when the data was written, and how long ago', () => {
      render({ isStale: true, state: { dataUpdatedAt: NOW - 90_500 } });
      expect(facts()['Updated']).toBe('11:58:29 AM, 1m ago');
    });

    it('say that an entry without data was never updated', () => {
      render({ isStale: true, state: EMPTY });
      expect(facts()['Updated']).toBe('never');
    });

    it('tell when data from the start of time was written', () => {
      render({ isStale: true, state: { dataUpdatedAt: 0 } });
      expect(sections()).toContain('Data');
      expect(facts()['Updated']).not.toBe('never');
      expect(facts()['Updated']).toMatch(/\dd ago$/);
    });

    it('count down the time for which the data stays fresh', async () => {
      const stop = TestBed.inject(CacheMonitor).watch();
      render();
      await vi.advanceTimersByTimeAsync(3000);
      fixture.detectChanges();
      expect(facts()).toMatchObject({
        Updated: '12:00:00 PM, 3s ago',
        'Stays fresh': '10s, 7s left',
      });
      await vi.advanceTimersByTimeAsync(6000);
      fixture.detectChanges();
      expect(facts()['Stays fresh']).toBe('10s, 1s left');
      stop();
    });

    it('only tell for how long stale data was fresh', () => {
      render({ isStale: true, state: { dataUpdatedAt: NOW - 60_000 } });
      expect(facts()['Stays fresh']).toBe('10s');
      update({ isStale: true, state: { isInvalidated: true } });
      expect(facts()['Stays fresh']).toBe('10s');
    });

    it.each([
      [Infinity, false, 'forever'],
      [0, true, '0ms'],
      [3_600_000, false, '1h, 1h left'],
    ])('describe a stale time of %d ms', (staleTime, isStale, expected) => {
      render({ isStale, policy: { staleTime } });
      expect(facts()['Stays fresh']).toBe(expected);
    });

    it.each([
      [0, true, '0 consumers'],
      [1, true, '1 consumer'],
      [3, true, '3 consumers'],
      [1, false, '1 consumer (disabled)'],
      [2, false, '2 consumers (disabled)'],
      [0, false, '0 consumers'],
    ])('count %d consumers (of which some are enabled: %s)', (observers, isActive, expected) => {
      render({ observers, isActive });
      expect(facts()['Used by']).toBe(expected);
    });

    it('show the policy of the entry', () => {
      render({ policy: { gcTime: Infinity, strategy: 'network-first', storage: 'local' } });
      expect(facts()).toMatchObject({
        'Kept when unused': 'forever',
        Strategy: 'network-first',
        Storage: 'local',
      });
    });

    it('list the tags, if there are any', () => {
      render();
      expect(facts()).not.toHaveProperty('Tags');
      update({ tags: ['team', 'user-1'] });
      expect(facts()['Tags']).toBe('team, user-1');
    });

    it('count the failed attempts, if there are any', () => {
      render();
      expect(facts()).not.toHaveProperty('Failed attempts');
      update({ state: { fetchStatus: 'fetching', failureCount: 2 } });
      expect(facts()['Failed attempts']).toBe('2');
    });
  });

  describe('actions', () => {
    it.each([
      ['in use', {}, ['Refetch', 'Reset', 'Simulate loading', 'Simulate error']],
      [
        'used by disabled consumers only',
        { isActive: false },
        ['Mark stale', 'Reset', 'Simulate loading', 'Simulate error'],
      ],
      ['unused', { observers: 0, isActive: false }, ['Mark stale', 'Remove']],
      [
        'fetching',
        { state: { fetchStatus: 'fetching' } },
        ['Cancel', 'Reset', 'Simulate loading', 'Simulate error'],
      ],
      [
        'waiting for the network',
        { state: { fetchStatus: 'paused' } },
        ['Cancel', 'Reset', 'Simulate loading', 'Simulate error'],
      ],
      [
        'unused, but fetching',
        { observers: 0, isActive: false, state: { fetchStatus: 'fetching' } },
        ['Cancel', 'Remove'],
      ],
    ] as const)('fit an entry that is %s', (_, overrides, expected) => {
      render(overrides);
      expect(actions()).toEqual(expected);
    });

    it('are coloured by what they lead to', () => {
      const tones = (): Record<string, string | undefined> =>
        Object.fromEntries(
          all('.actions button').map((button) => [textOf(button), button.dataset['tone']]),
        );
      render();
      expect(tones()).toEqual({
        Refetch: 'fetching',
        Reset: 'idle',
        'Simulate loading': 'paused',
        'Simulate error': 'error',
      });
      update({ observers: 0, isActive: false, state: { fetchStatus: 'fetching' } });
      expect(tones()).toEqual({ Cancel: 'idle', Remove: 'error' });
      update({ observers: 0, isActive: false });
      expect(tones()).toMatchObject({ 'Mark stale': 'stale' });
    });

    it.each([
      ['Refetch', 'invalidate', {}],
      ['Mark stale', 'invalidate', { observers: 0, isActive: false }],
      ['Cancel', 'cancel', { state: { fetchStatus: 'fetching' } }],
      ['Reset', 'reset', {}],
      ['Remove', 'remove', { observers: 0, isActive: false }],
    ] as const)('"%s" applies to the entry that is shown', (name, method, overrides) => {
      const spy = vi.spyOn(TestBed.inject(CacheActions), method).mockReturnValue();
      const query = render(overrides);
      action(name).click();
      expect(spy).toHaveBeenCalledExactlyOnceWith(query);
    });

    it.each(['loading', 'error'] as const)('simulate %s, and stop when clicked again', (kind) => {
      const cache = TestBed.inject(CacheActions);
      const simulate = vi.spyOn(cache, 'simulate');
      const restore = vi.spyOn(cache, 'restore');
      const query = render();
      const name = `Simulate ${kind}`;
      expect(action(name).getAttribute('aria-pressed')).toBe('false');

      action(name).click();
      fixture.detectChanges();
      expect(simulate).toHaveBeenCalledExactlyOnceWith(query, kind);
      expect(all('[aria-pressed=true]').map(textOf)).toEqual([name]);

      action(name).click();
      fixture.detectChanges();
      expect(restore).toHaveBeenCalledExactlyOnceWith(query);
      expect(simulate).toHaveBeenCalledTimes(1);
    });

    it('do not offer to cancel what is simulated', () => {
      const query = render();
      TestBed.inject(CacheActions).simulate(query, 'loading');
      update({ state: { ...EMPTY, fetchStatus: 'fetching' } });
      expect(actions()).toEqual(['Refetch', 'Reset', 'Simulate loading', 'Simulate error']);
    });

    it('mark the simulation of the entry that is shown, not of another', () => {
      const query = render();
      TestBed.inject(CacheActions).simulate(query, 'error');
      fixture.detectChanges();
      expect(all('[aria-pressed=true]').map(textOf)).toEqual(['Simulate error']);
      update({ key: 'other', hash: '["other"]' });
      expect(all('[aria-pressed=true]')).toEqual([]);
    });
  });

  describe('error', () => {
    it('is not shown while there is none', () => {
      render();
      expect(sections()).toEqual(['Actions', 'Data']);
    });

    it('is shown above the data, with its parts', () => {
      render({ state: { status: 'error', error: new RangeError('Too far') } });
      expect(sections()).toEqual(['Actions', 'Error', 'Data']);
      expect(Array.from(section('Error').querySelectorAll('li'), textOf)).toEqual([
        'name "RangeError"',
        'message "Too far"',
      ]);
    });

    it('is the reason of the latest attempt while more attempts follow', () => {
      const failureReason = new Error('Flaky');
      render({ state: { fetchStatus: 'fetching', failureCount: 1, failureReason } });
      expect(textOf(section('Error'))).toContain('Error: Flaky');
    });

    it('is the final error rather than the reason of an attempt', () => {
      const state = {
        status: 'error',
        error: new Error('Final'),
        failureReason: new Error('Earlier'),
      } as const;
      render({ state });
      expect(textOf(section('Error'))).toContain('Error: Final');
    });

    it.each(['Not found', { status: 404 }, 404])('can be anything, such as %j', (error) => {
      render({ state: { status: 'error', error } });
      expect(sections()).toContain('Error');
    });

    it('cannot be edited', () => {
      render({ state: { status: 'error', error: { status: 404 } } });
      expect(section('Error').querySelectorAll('button[title=Edit]')).toHaveLength(0);
    });

    it.each([0, '', false])('is shown if it is %j', (error) => {
      render({ state: { status: 'error', error } });
      expect(sections()).toContain('Error');
    });

    it.each([null, undefined])('is shown if an entry failed with %s', (error) => {
      render({ state: { status: 'error', error } });
      expect(sections()).toEqual(['Actions', 'Error', 'Data']);
    });

    it.each([0, '', false, null, undefined])(
      'is the reason of an attempt, also if that is %j',
      (failureReason) => {
        render({ state: { fetchStatus: 'fetching', failureCount: 1, failureReason } });
        expect(sections()).toEqual(['Actions', 'Error', 'Data']);
      },
    );

    it('is not shown for a reason that is left without a failed attempt', () => {
      render({ state: { failureCount: 0, failureReason: new Error('Old') } });
      expect(sections()).toEqual(['Actions', 'Data']);
    });

    it('goes away when the entry recovers', () => {
      render({ state: { status: 'error', error: 0 } });
      update();
      expect(sections()).toEqual(['Actions', 'Data']);
    });
  });

  describe('data', () => {
    it('is not shown for an entry that has none', () => {
      render({ isStale: true, state: EMPTY });
      expect(sections()).toEqual(['Actions']);
    });

    it.each([undefined, null, 0, '', false])('is shown if it is %s', (data) => {
      render({ state: { data } });
      expect(sections()).toEqual(['Actions', 'Data']);
      expect(textOf(section('Data').querySelector('cachr-value-tree')!)).toBe(
        data === '' ? '""' : String(data),
      );
    });

    it('is open at the first level', () => {
      render({ state: { data: { name: 'Ada', tags: ['a'] } } });
      expect(Array.from(section('Data').querySelectorAll('li'), textOf)).toEqual([
        'name "Ada"',
        'tags 1 item',
      ]);
    });

    it('can be edited, which writes the new data to the entry', () => {
      const setData = vi.spyOn(TestBed.inject(CacheActions), 'setData').mockReturnValue();
      const query = render({ state: { data: { done: false, title: 'Test' } } });
      section('Data').querySelector<HTMLButtonElement>('button.boolean')!.click();
      expect(setData).toHaveBeenCalledExactlyOnceWith(query, { done: true, title: 'Test' });
    });

    it('follows the entry', () => {
      render({ state: { data: { count: 1 } } });
      update({ state: { data: { count: 2 }, dataUpdateCount: 2 } });
      expect(textOf(section('Data'))).toContain('count 2');
    });
  });
});
