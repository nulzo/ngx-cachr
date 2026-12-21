import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  CacheClient,
  injectQuery,
  provideNgxCachr,
  type CacheKey,
  type ObserverOptions,
} from 'ngx-cachr';
import { CacheMonitor } from '../state/cache-monitor';
import { QueriesView } from './queries-view';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

/** For tests at scale, which take seconds instead of milliseconds on a shared CI runner. */
const SCALE_TIMEOUT = 30_000;

describe('QueriesView', () => {
  let client: CacheClient;
  let fixture: ComponentFixture<QueriesView>;
  let host: HTMLElement;
  let stopWatching: () => void;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false, staleTime: 10_000 } })],
    });
    client = TestBed.inject(CacheClient);
    // The panel does this for its views.
    stopWatching = TestBed.inject(CacheMonitor).watch();
    fixture = TestBed.createComponent(QueriesView);
    host = fixture.nativeElement as HTMLElement;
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
  /** An entry of every status, in the order in which they were added. */
  const addOneOfEach = async (): Promise<void> => {
    client.setData('unused', 1);
    use('empty', () => 1, { enabled: false });
    use('fresh', () => 1);
    use('stale', () => 1, { staleTime: 0 });
    use('fetching', () => new Promise(() => undefined));
    use('error', () => Promise.reject(new Error('Broken')));
    await wait();
    window.dispatchEvent(new Event('offline'));
    use('paused', () => 1);
    await wait();
  };

  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(host.querySelectorAll<T>(selector));
  const texts = (selector: string): string[] => all(selector).map(textOf);
  const keys = (): string[] => texts('.row cachr-query-key');
  const pills = (): string[] => texts('.statuses button');
  const pill = (status: string): HTMLButtonElement =>
    all<HTMLButtonElement>('.statuses button').find((item) => item.dataset['status'] === status)!;
  const toggle = async (status: string): Promise<void> => {
    pill(status).click();
    await wait(0);
  };
  const search = async (value: string): Promise<void> => {
    const [input] = all<HTMLInputElement>('input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await wait(0);
  };
  const sortBy = async (order: 'key' | 'status' | 'updated'): Promise<void> => {
    const [select] = all<HTMLSelectElement>('select');
    select.value = order;
    select.dispatchEvent(new Event('change'));
    await wait(0);
  };
  const toolbarButton = (name: string): HTMLButtonElement =>
    all<HTMLButtonElement>('.toolbar button').find((item) => textOf(item) === name)!;
  const row = (key: string): HTMLElement =>
    all('.row').find((item) => textOf(item.querySelector('cachr-query-key')!) === key)!;

  describe('while the cache is empty', () => {
    it('says so, and has nothing to refetch or clear', () => {
      expect(texts('.hint')).toEqual([
        'The cache is empty. Queries appear here as soon as the application uses them.',
      ]);
      expect(toolbarButton('Refetch all').disabled).toBe(true);
      expect(toolbarButton('Clear cache').disabled).toBe(true);
    });

    it('counts nothing of any status', () => {
      expect(pills()).toEqual([
        'error 0',
        'fetching 0',
        'paused 0',
        'stale 0',
        'fresh 0',
        'empty 0',
        'unused 0',
      ]);
      expect(all('.statuses .none')).toHaveLength(7);
      expect(all('.statuses [aria-pressed=true]')).toEqual([]);
    });
  });

  describe('statuses', () => {
    beforeEach(addOneOfEach);

    it('are counted', async () => {
      expect(pills()).toEqual([
        'error 1',
        'fetching 1',
        'paused 1',
        'stale 1',
        'fresh 1',
        'empty 1',
        'unused 1',
      ]);
      expect(all('.statuses .none')).toEqual([]);
      client.setData('another', 1);
      await wait();
      expect(pills().at(-1)).toBe('unused 2');
    });

    it('are shown for every row, also to screen readers', () => {
      const statuses = Object.fromEntries(
        all('.row').map((item) => [
          textOf(item.querySelector('cachr-query-key')!),
          [item.dataset['status'], textOf(item.querySelector('cachr-status.sr-only')!)],
        ]),
      );
      const names = ['error', 'fetching', 'paused', 'stale', 'fresh', 'empty', 'unused'];
      expect(statuses).toEqual(Object.fromEntries(names.map((name) => [name, [name, name]])));
    });

    it('order the list from what needs attention to what does not', async () => {
      await sortBy('status');
      expect(keys()).toEqual(['error', 'fetching', 'paused', 'stale', 'fresh', 'empty', 'unused']);
    });

    it('filter the list, one or several at a time', async () => {
      await toggle('error');
      expect(keys()).toEqual(['error']);
      expect(pill('error').getAttribute('aria-pressed')).toBe('true');
      expect(pill('fresh').getAttribute('aria-pressed')).toBe('false');
      await toggle('paused');
      expect(keys()).toEqual(['error', 'paused']);
      await toggle('error');
      await toggle('paused');
      expect(keys()).toHaveLength(7);
      expect(all('.statuses [aria-pressed=true]')).toEqual([]);
    });

    it('are counted the same, whatever the filter by status', async () => {
      const before = pills();
      await toggle('error');
      await toggle('fresh');
      expect(pills()).toEqual(before);
    });

    it('are counted among what the search finds', async () => {
      await search('e');
      expect(pills()).toEqual([
        'error 1',
        'fetching 1',
        'paused 1',
        'stale 1',
        'fresh 1',
        'empty 1',
        'unused 1',
      ]);
      await search('fe');
      expect(pills()).toEqual([
        'error 0',
        'fetching 1',
        'paused 0',
        'stale 0',
        'fresh 0',
        'empty 0',
        'unused 0',
      ]);
      expect(all('.statuses .none')).toHaveLength(6);
    });

    it('can filter everything away, which is said', async () => {
      await toggle('error');
      await search('fresh');
      expect(keys()).toEqual([]);
      expect(texts('.hint')).toEqual(['No query matches the filter.']);
      expect(toolbarButton('Refetch all').disabled).toBe(false);
      expect(toolbarButton('Clear cache').disabled).toBe(false);
    });

    it('follow the entries, and the filter with them', async () => {
      await toggle('paused');
      window.dispatchEvent(new Event('online'));
      await wait();
      expect(keys()).toEqual([]);
      expect(pills()).toContain('paused 0');
      expect(pills()).toContain('fresh 2');
    });
  });

  describe('rows', () => {
    it('show the age of the data and the number of consumers', async () => {
      use('shared', () => 1);
      use('shared', () => 1);
      use('empty', () => 1, { enabled: false });
      client.setData('unused', 1);
      await wait(2000);
      const columns = (key: string): string[] => [
        textOf(row(key).querySelector('.age')!),
        textOf(row(key).querySelector('.users')!),
      ];
      expect(columns('shared')).toEqual(['2s ago', '2']);
      expect(columns('empty')).toEqual(['', '1']);
      expect(columns('unused')).toEqual(['2s ago', '0']);
    });

    it('show no time left for data that is stale or missing', async () => {
      use('stale', () => 1, { staleTime: 0 });
      use('empty', () => 1, { enabled: false });
      use('fresh', () => 1);
      await wait();
      const scale = (key: string): string =>
        row(key).querySelector<HTMLElement>('.freshness span')!.style.scale;
      expect(scale('stale')).toBe('0 1');
      expect(scale('empty')).toBe('0 1');
      expect(parseFloat(scale('fresh'))).toBeGreaterThan(0.9);
    });

    it('are ordered by key at first, and again when asked to', async () => {
      for (const key of ['c', 'a', 'b']) client.setData(key, 1);
      await wait();
      expect(keys()).toEqual(['a', 'b', 'c']);
      await sortBy('updated');
      await sortBy('key');
      expect(keys()).toEqual(['a', 'b', 'c']);
    });

    it('can be ordered by their latest update, with missing data last', async () => {
      use('empty', () => 1, { enabled: false });
      client.setData('old', 1);
      use('none', () => 1, { enabled: false });
      await wait(1000);
      client.setData('new', 1);
      await wait();
      await sortBy('updated');
      expect(keys().slice(0, 2)).toEqual(['new', 'old']);
      expect(keys().slice(2).sort()).toEqual(['empty', 'none']);
      client.setData('old', 2);
      await wait();
      expect(keys().slice(0, 2)).toEqual(['old', 'new']);
    });

    it('are found by any part of their key or their tags, in any order', async () => {
      client.setData(['posts', { page: 2, sort: 'date' }], [], { tags: ['feed'] });
      client.setData(['posts', { page: 3, sort: 'name' }], []);
      client.setData(['user', 2], 'Ada', { tags: ['team', 'feed'] });
      await wait();
      const found = async (words: string): Promise<number> => {
        await search(words);
        return keys().length;
      };
      expect(await found('posts')).toBe(2);
      expect(await found('"page":2')).toBe(1);
      expect(await found('date POSTS')).toBe(1);
      expect(await found('feed')).toBe(2);
      expect(await found('feed team')).toBe(1);
      expect(await found('2')).toBe(2);
      expect(await found('team posts')).toBe(0);
      expect(await found('   ')).toBe(3);
    });

    it('appear and disappear with their entries', async () => {
      client.setData('a', 1);
      await wait();
      client.setData('b', 1);
      client.remove('a');
      await wait();
      expect(keys()).toEqual(['b']);
    });

    it(
      'stay responsive with a thousand entries',
      async () => {
        for (let index = 0; index < 1000; index++) client.setData(['item', index], index);
        await wait();
        expect(all('.row')).toHaveLength(1000);
        expect(pills().at(-1)).toBe('unused 1000');
        await search('item 999');
        expect(keys()).toEqual(['item / 999']);
      },
      SCALE_TIMEOUT,
    );
  });

  describe('details', () => {
    beforeEach(async () => {
      client.setData('a', 1);
      client.setData('b', 2);
      await wait();
    });

    it('are closed at first', () => {
      expect(fixture.componentInstance.selected()).toBeUndefined();
      expect(all('cachr-query-details, .split.open, [aria-current]')).toEqual([]);
    });

    it('open for the row that is clicked, and mark it', async () => {
      row('b').click();
      await wait(0);
      expect(fixture.componentInstance.selected()).toBe('["b"]');
      expect(texts('cachr-query-details h2')).toEqual(['b']);
      expect(all('[aria-current]')).toEqual([row('b')]);
      expect(all('.split.open')).toHaveLength(1);
      row('a').click();
      await wait(0);
      expect(texts('cachr-query-details h2')).toEqual(['a']);
      expect(all('[aria-current]')).toEqual([row('a')]);
    });

    it('open for the entry that they are told', async () => {
      fixture.componentRef.setInput('selected', '["a"]');
      await wait(0);
      expect(texts('cachr-query-details h2')).toEqual(['a']);
      expect(row('a').getAttribute('aria-current')).toBe('true');
    });

    it('stay closed for an entry that is not in the cache', async () => {
      fixture.componentRef.setInput('selected', '["gone"]');
      await wait(0);
      expect(all('cachr-query-details, .split.open, [aria-current]')).toEqual([]);
    });

    it('follow the entry', async () => {
      row('a').click();
      client.setData('a', { changed: true });
      await wait();
      expect(textOf(host.querySelector('cachr-query-details cachr-value-section')!)).toContain(
        'changed true',
      );
    });

    it('stay open while a filter hides the row', async () => {
      row('a').click();
      await search('b');
      expect(keys()).toEqual(['b']);
      expect(texts('cachr-query-details h2')).toEqual(['a']);
    });

    it('close when the entry is removed', async () => {
      row('a').click();
      client.remove('a');
      await wait();
      expect(all('cachr-query-details, .split.open')).toEqual([]);
    });
  });

  describe('toolbar', () => {
    it('refetches what is in use, and marks the rest stale', async () => {
      const loader = vi.fn(() => 1);
      use('used', loader);
      client.setData('unused', 1);
      await wait();
      toolbarButton('Refetch all').click();
      await wait();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(client.getState('unused')?.isInvalidated).toBe(true);
    });

    it('refetches and clears everything, not just what the filter shows', async () => {
      const loader = vi.fn(() => 1);
      use('used', loader);
      client.setData('unused', 1);
      await wait();
      await search('unused');
      toolbarButton('Refetch all').click();
      await wait();
      expect(loader).toHaveBeenCalledTimes(2);
      toolbarButton('Clear cache').click();
      await wait();
      await search('');
      expect(keys()).toEqual(['used']);
      expect(client.getData('used')).toBeUndefined();
    });
  });
});
