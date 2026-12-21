import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  CacheClient,
  injectMutation,
  injectQuery,
  provideNgxCachr,
  type CacheKey,
  type ObserverOptions,
} from 'ngx-cachr';
import { CacheMonitor } from '../state/cache-monitor';
import { TimelineView } from './timeline-view';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

describe('TimelineView', () => {
  let client: CacheClient;
  let fixture: ComponentFixture<TimelineView>;
  let host: HTMLElement;
  let stopWatching: () => void;
  let opened: (string | number)[];

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false } })],
    });
    client = TestBed.inject(CacheClient);
    // The panel does this for its views.
    stopWatching = TestBed.inject(CacheMonitor).watch();
    fixture = TestBed.createComponent(TimelineView);
    host = fixture.nativeElement as HTMLElement;
    opened = [];
    fixture.componentInstance.opened.subscribe((target) => opened.push(target));
    fixture.detectChanges();
  });

  afterEach(() => {
    window.dispatchEvent(new Event('online'));
    stopWatching();
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  /** Long enough for a burst of events to be shown. */
  const wait = async (ms = 50): Promise<void> => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const use = <T>(
    key: CacheKey,
    loader: () => T | Promise<T>,
    options: Partial<ObserverOptions<T>> = {},
  ): void => {
    TestBed.runInInjectionContext(() => injectQuery({ key, loader, ...options }));
  };
  const mutate = (name: string, mutator: () => unknown): void => {
    const mutation = TestBed.runInInjectionContext(() => injectMutation({ name, mutator }));
    void mutation.mutate().catch(() => undefined);
  };

  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(host.querySelectorAll<T>(selector));
  const texts = (selector: string): string[] => all(selector).map(textOf);
  /** What happened to what, newest first, without the times. */
  const events = (): string[] =>
    all('.row').map((row) => `${textOf(row.children[1])}: ${textOf(row.children[2])}`);
  const search = async (value: string): Promise<void> => {
    const [input] = all<HTMLInputElement>('input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await wait(0);
  };
  const clearButton = (): HTMLButtonElement => all<HTMLButtonElement>('.toolbar button')[0];

  it('has nothing to show or clear at first', () => {
    expect(texts('.hint')).toEqual(['Nothing has happened yet.']);
    expect(clearButton().disabled).toBe(true);
  });

  it('puts the newest event first', async () => {
    client.setData('a', 1);
    await wait();
    client.setData('b', 1);
    await wait();
    expect(events()).toEqual(['Data written: b', 'Added: b', 'Data written: a', 'Added: a']);
  });

  it('describes everything that can happen', async () => {
    const flaky = vi.fn<() => Promise<string>>().mockResolvedValue('loaded');
    flaky.mockRejectedValueOnce(new Error('Flaky'));
    use('flaky', flaky, { retry: 1, retryDelay: 10 });
    use('broken', () => Promise.reject(new Error('Broken')));
    use('slow', () => new Promise(() => undefined));
    await wait();
    client.cancel('slow');
    void client.invalidate('flaky');
    client.remove('flaky');
    client.setData('unused', 1);
    client.remove('unused');
    window.dispatchEvent(new Event('offline'));
    use('offline', () => 1);
    mutate('save', () => 1);
    await wait();
    window.dispatchEvent(new Event('online'));
    mutate('fail', () => Promise.reject(new Error('Refused')));
    await wait();

    const descriptions = Object.fromEntries(
      all('.row .type').map((type) => [type.dataset['type'] ?? '', textOf(type)]),
    );
    expect(descriptions).toEqual({
      added: 'Added',
      removed: 'Removed',
      fetch: 'Fetch started',
      failure: 'Attempt failed',
      pause: 'Waits for network',
      resume: 'Continued',
      success: 'Succeeded',
      error: 'Failed',
      cancel: 'Cancelled',
      set: 'Data written',
      invalidate: 'Marked stale',
      reset: 'Emptied',
      start: 'Mutation started',
    });
    expect(events()).toEqual(
      expect.arrayContaining([
        'Attempt failed: flaky',
        'Failed: broken',
        'Cancelled: slow',
        'Emptied: flaky',
        'Removed: unused',
        'Waits for network: offline',
        'Continued: offline',
        'Waits for network: save',
        'Continued: save',
        'Succeeded: save',
        'Failed: fail',
      ]),
    );
  });

  it('tells the time of an event to the millisecond', async () => {
    client.setData('a', 1);
    await vi.advanceTimersByTimeAsync(1234);
    client.setData('a', 2);
    await wait();
    expect(all('.row').map((row) => textOf(row.children[0]))).toEqual([
      '12:00:01.234',
      '12:00:00.000',
      '12:00:00.000',
    ]);
  });

  it('tells how long a fetch or a mutation took, where it ends', async () => {
    use('user', () => new Promise((resolve) => setTimeout(resolve, 250, 'Ada')));
    mutate('save', () => new Promise((resolve) => setTimeout(resolve, 1500)));
    await wait(2000);
    const durations = Object.fromEntries(
      all('.row').map((row) => [
        `${textOf(row.children[1])}: ${textOf(row.children[2])}`,
        textOf(row.children[3]),
      ]),
    );
    expect(durations).toEqual({
      'Added: user': '',
      'Fetch started: user': '',
      'Succeeded: user': '250ms',
      'Mutation started: save': '',
      'Succeeded: save': '1.5s',
    });
  });

  it('labels a key like the list of queries does', async () => {
    client.setData(['posts', { page: 2 }, 7], []);
    await wait();
    expect(texts('.row .mono')).toEqual(['posts / {"page":2} / 7', 'posts / {"page":2} / 7']);
  });

  describe('filter', () => {
    beforeEach(async () => {
      client.setData(['user', 1], 'Ada');
      client.setData('posts', []);
      mutate('rename user', () => 1);
      await wait();
    });

    it.each([
      [
        'user',
        [
          'Succeeded: rename user',
          'Mutation started: rename user',
          'Data written: user / 1',
          'Added: user / 1',
        ],
      ],
      ['WRITTEN', ['Data written: posts', 'Data written: user / 1']],
      ['data posts', ['Data written: posts']],
      ['  added   user ', ['Added: user / 1']],
      ['mutation', ['Mutation started: rename user']],
      ['/ 1', ['Data written: user / 1', 'Added: user / 1']],
    ])('finds what matches "%s" in the description or the label', async (words, expected) => {
      await search(words);
      expect(events()).toEqual(expected);
    });

    it('says if nothing matches', async () => {
      await search('nothing');
      expect(events()).toEqual([]);
      expect(texts('.hint')).toEqual(['No event matches the filter.']);
      expect(clearButton().disabled).toBe(false);
    });

    it('applies to the events that follow', async () => {
      await search('posts');
      client.setData('posts', [1]);
      client.setData(['user', 1], 'Grace');
      await wait();
      expect(events()).toEqual(['Data written: posts', 'Data written: posts', 'Added: posts']);
    });

    it('shows everything again once it is emptied', async () => {
      await search('posts');
      await search('');
      expect(events()).toHaveLength(6);
    });
  });

  describe('"Clear"', () => {
    it('forgets what happened, but not what is in the cache', async () => {
      client.setData('a', 1);
      await wait();
      clearButton().click();
      await wait(0);
      expect(events()).toEqual([]);
      expect(texts('.hint')).toEqual(['Nothing has happened yet.']);
      expect(clearButton().disabled).toBe(true);
      expect(client.getData('a')).toBe(1);
    });

    it('also forgets what the filter hides', async () => {
      client.setData('a', 1);
      client.setData('b', 1);
      await wait();
      await search('a');
      clearButton().click();
      await search('');
      expect(texts('.hint')).toEqual(['Nothing has happened yet.']);
    });

    it('does not stop the timeline', async () => {
      client.setData('a', 1);
      await wait();
      clearButton().click();
      client.setData('a', 2);
      await wait();
      expect(events()).toEqual(['Data written: a']);
    });
  });

  describe('a click', () => {
    it('on an event of a query opens that query', async () => {
      client.setData(['user', { id: 1 }], 'Ada');
      await wait();
      all('.row')[0].click();
      expect(opened).toEqual(['["user",{"id":1}]']);
    });

    it('on an event of a mutation opens that mutation', async () => {
      mutate('first', () => 1);
      mutate('second', () => 1);
      await wait();
      for (const row of all('.row')) row.click();
      const [second, first] = [...new Set(opened)];
      expect(opened).toEqual([second, first, second, first]);
      expect(typeof first).toBe('number');
      expect(second).toBe((first as number) + 1);
    });

    it('still works for an entry that is gone', async () => {
      client.setData('gone', 1);
      client.remove('gone');
      await wait();
      all('.row')[0].click();
      expect(opened).toEqual(['["gone"]']);
    });
  });

  it('shows the five hundred latest events', async () => {
    for (let index = 1; index <= 300; index++) client.setData(['k', index], index);
    await wait();
    expect(all('.row')).toHaveLength(500);
    expect(events()[0]).toBe('Data written: k / 300');
    expect(events().at(-1)).toBe('Added: k / 51');
  });
});
