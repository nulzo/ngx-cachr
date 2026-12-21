import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CacheClient, injectMutation, provideNgxCachr } from 'ngx-cachr';
import { CachrDevtoolsPanel } from './devtools-panel';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

@Component({
  imports: [CachrDevtoolsPanel],
  template: `
    <ngx-cachr-devtools-panel>
      <button type="button" class="extra">Extra</button>
    </ngx-cachr-devtools-panel>
  `,
})
class Host {}

describe('CachrDevtoolsPanel', () => {
  let client: CacheClient;
  let fixture: ComponentFixture<unknown>;
  let root: ShadowRoot;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideNgxCachr({ defaults: { retry: false, staleTime: 10_000 } })],
    });
    client = TestBed.inject(CacheClient);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    localStorage.clear();
  });

  const open = async (): Promise<void> => {
    fixture = TestBed.createComponent(CachrDevtoolsPanel);
    root = (fixture.nativeElement as HTMLElement).shadowRoot!;
    await wait();
  };
  /** Long enough for a burst of events to be shown. */
  const wait = async (ms = 50): Promise<void> => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const all = <T extends HTMLElement = HTMLElement>(selector: string, from = root): T[] =>
    Array.from(from.querySelectorAll<T>(selector));
  const texts = (selector: string, from = root): string[] => all(selector, from).map(textOf);
  const tab = (name: string, from = root): HTMLButtonElement =>
    all<HTMLButtonElement>('.tab', from).find((item) => textOf(item).startsWith(name))!;
  const go = async (name: string): Promise<void> => {
    tab(name).click();
    await wait();
  };
  /** The elements of the views, of which one is shown at a time. */
  const views = (): string[] =>
    all('cachr-queries-view, cachr-mutations-view, cachr-timeline-view').map((view) =>
      view.tagName.toLowerCase(),
    );
  const save = (): void => {
    const mutation = TestBed.runInInjectionContext(() =>
      injectMutation({ name: 'save', mutator: () => 1 }),
    );
    void mutation.mutate();
  };

  it('starts with the queries', async () => {
    await open();
    expect(texts('.tab')).toEqual(['Queries', 'Mutations', 'Timeline']);
    expect(all('.tab').map((item) => item.getAttribute('aria-current'))).toEqual([
      'page',
      null,
      null,
    ]);
    expect(views()).toEqual(['cachr-queries-view']);
    expect(texts('.wordmark')).toEqual(['ngx-cachr']);
    expect(root.querySelector('nav')!.getAttribute('aria-label')).toBe('Developer tools');
  });

  it('shows one view at a time', async () => {
    await open();
    await go('Mutations');
    expect(views()).toEqual(['cachr-mutations-view']);
    expect(tab('Mutations').getAttribute('aria-current')).toBe('page');
    expect(tab('Queries').getAttribute('aria-current')).toBeNull();
    await go('Timeline');
    expect(views()).toEqual(['cachr-timeline-view']);
    await go('Queries');
    expect(views()).toEqual(['cachr-queries-view']);
  });

  it('shows what is in the cache already when it opens', async () => {
    client.setData('early', 1);
    await vi.advanceTimersByTimeAsync(5000);
    fixture = TestBed.createComponent(CachrDevtoolsPanel);
    root = (fixture.nativeElement as HTMLElement).shadowRoot!;
    fixture.detectChanges();
    expect(texts('.row cachr-query-key')).toEqual(['early']);
  });

  it('counts the queries and the mutations on their tabs, whichever is open', async () => {
    await open();
    expect(all('.tab .count')).toEqual([]);
    client.setData('a', 1);
    client.setData('b', 1);
    save();
    await wait();
    expect(texts('.tab')).toEqual(['Queries 2', 'Mutations 1', 'Timeline']);
    await go('Timeline');
    client.remove('a');
    save();
    await wait();
    expect(texts('.tab')).toEqual(['Queries 1', 'Mutations 2', 'Timeline']);
  });

  it('remembers the open query while another tab is shown', async () => {
    client.setData('user', 'Ada');
    await open();
    all('.row')[0].click();
    await wait();
    await go('Timeline');
    await go('Queries');
    expect(texts('cachr-query-details h2')).toEqual(['user']);
    expect(all('.row')[0].getAttribute('aria-current')).toBe('true');
  });

  it('remembers the open mutation while another tab is shown', async () => {
    await open();
    save();
    await go('Mutations');
    all('.row')[0].click();
    await wait();
    await go('Queries');
    await go('Mutations');
    expect(texts('.details h2')).toEqual(['save']);
  });

  it('leads from an event to the queries, also if the entry is gone', async () => {
    await open();
    client.setData('gone', 1);
    client.remove('gone');
    await go('Timeline');
    all('.row')[0].click();
    await wait();
    expect(views()).toEqual(['cachr-queries-view']);
    expect(all('cachr-query-details')).toEqual([]);
    client.setData('gone', 2);
    await wait();
    expect(texts('cachr-query-details h2')).toEqual(['gone']);
  });

  describe('theme', () => {
    const themeButton = (): HTMLButtonElement =>
      all<HTMLButtonElement>('header > button').find((item) =>
        item.getAttribute('aria-label')?.startsWith('Theme'),
      )!;

    it('is named on its button, for mouse and screen reader alike', async () => {
      await open();
      expect(themeButton().title).toBe('Theme: system');
      expect(themeButton().getAttribute('aria-label')).toBe('Theme: system');
      themeButton().click();
      await wait();
      expect(themeButton().title).toBe('Theme: light');
      expect(themeButton().getAttribute('aria-label')).toBe('Theme: light');
    });

    it('has an icon of its own', async () => {
      await open();
      const icons = new Set<string | null>();
      for (let index = 0; index < 3; index++) {
        icons.add(themeButton().querySelector('path')!.getAttribute('d'));
        themeButton().click();
        await wait();
      }
      expect(icons.size).toBe(3);
    });

    it('survives a reload', async () => {
      await open();
      themeButton().click();
      themeButton().click();
      await wait();
      expect(JSON.parse(localStorage.getItem('ngx-cachr-devtools')!)).toMatchObject({
        theme: 'dark',
      });
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideNgxCachr()] });
      await open();
      expect(themeButton().title).toBe('Theme: dark');
      expect((fixture.nativeElement as HTMLElement).style.colorScheme).toBe('dark');
    });
  });

  it('puts what it is given at the end of its header', async () => {
    fixture = TestBed.createComponent(Host);
    const panel = (fixture.nativeElement as HTMLElement).querySelector('ngx-cachr-devtools-panel')!;
    root = panel.shadowRoot!;
    await wait();
    const header = root.querySelector('header')!;
    expect(header.lastElementChild!.className).toBe('extra');
    expect(textOf(header.lastElementChild!)).toBe('Extra');
  });

  describe('next to another one', () => {
    let other: ComponentFixture<CachrDevtoolsPanel>;

    beforeEach(async () => {
      await open();
      other = TestBed.createComponent(CachrDevtoolsPanel);
      other.detectChanges();
    });

    const keysOf = (panel: ComponentFixture<unknown>): string[] => {
      panel.detectChanges();
      return texts('.row cachr-query-key', (panel.nativeElement as HTMLElement).shadowRoot!);
    };

    it('shows the same cache', async () => {
      client.setData('shared', 1);
      await wait();
      expect(keysOf(fixture)).toEqual(['shared']);
      expect(keysOf(other)).toEqual(['shared']);
    });

    it('keeps its own tab and selection', async () => {
      await go('Timeline');
      expect(views()).toEqual(['cachr-timeline-view']);
      expect(
        all('cachr-queries-view', (other.nativeElement as HTMLElement).shadowRoot!),
      ).toHaveLength(1);
    });

    it('shares the theme', async () => {
      all<HTMLButtonElement>('header > button')[0].click();
      await wait();
      other.detectChanges();
      expect((other.nativeElement as HTMLElement).style.colorScheme).toBe('light');
    });

    it('goes on when the other one is closed', async () => {
      other.destroy();
      client.setData('later', 1);
      await wait();
      expect(keysOf(fixture)).toEqual(['later']);
      expect(texts('.row .age')).toEqual(['now']);
      await wait(3000);
      expect(texts('.row .age')[0]).toMatch(/^\ds ago$/);
    });

    it('stops the timers only when both are closed', async () => {
      await vi.advanceTimersByTimeAsync(0);
      other.destroy();
      const timers = vi.getTimerCount();
      expect(timers).toBeGreaterThan(0);
      fixture.destroy();
      expect(vi.getTimerCount()).toBeLessThan(timers);
    });
  });
});
