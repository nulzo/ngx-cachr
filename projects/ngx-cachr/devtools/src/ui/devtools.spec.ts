import {
  Component,
  PLATFORM_ID,
  ViewEncapsulation,
  type ApplicationRef,
  type createEnvironmentInjector,
} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { bootstrapApplication } from '@angular/platform-browser';
import { CacheClient, injectMutation, injectQuery, provideNgxCachr } from 'ngx-cachr';
import { provideNgxCachrDevtools } from '../provide-devtools';
import { DevtoolsSettings } from '../state/settings';
import { CachrDevtools } from './devtools';
import { CachrDevtoolsPanel } from './devtools-panel';

/** Finds elements inside of a shadow root, the way a user would describe them. */
function screen(root: ParentNode) {
  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(root.querySelectorAll<T>(selector));
  /** Separates elements by a space, as their layout does. */
  const text = (element: Element): string => {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const words: string[] = [];
    while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
    return words.join(' ').replace(/\s+/g, ' ').trim();
  };
  const button = (name: string): HTMLButtonElement => {
    const buttons = all<HTMLButtonElement>('button');
    const found =
      buttons.find((item) => text(item) === name || item.getAttribute('aria-label') === name) ??
      buttons.find((item) => text(item).startsWith(name));
    if (!found) throw new Error(`No button "${name}" in: ${all('button').map(text).join(' | ')}`);
    return found;
  };
  return {
    all,
    button,
    texts: (selector: string) => all(selector).map(text),
    rows: () => all('.row').map(text),
    type: (selector: string, value: string) => {
      const [input] = all<HTMLInputElement>(selector);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      return input;
    },
  };
}

describe('Devtools UI', () => {
  let client: CacheClient;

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
    vi.unstubAllGlobals();
  });

  const use = (key: string, loader: () => unknown): void => {
    TestBed.runInInjectionContext(() => injectQuery({ key, loader }));
  };

  describe('panel', () => {
    let fixture: ComponentFixture<CachrDevtoolsPanel>;
    let ui: ReturnType<typeof screen>;

    const open = async (): Promise<void> => {
      fixture = TestBed.createComponent(CachrDevtoolsPanel);
      ui = screen((fixture.nativeElement as HTMLElement).shadowRoot!);
      await wait();
    };
    /** Long enough for a burst of events to be shown. */
    const wait = async (ms = 50): Promise<void> => {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(ms);
      fixture.detectChanges();
    };
    const click = async (name: string): Promise<void> => {
      ui.button(name).click();
      await wait();
    };

    it('explains an empty cache', async () => {
      await open();
      expect(ui.texts('.hint')[0]).toContain('The cache is empty');
      await click('Mutations');
      expect(ui.texts('.hint')[0]).toContain('No mutations yet');
      await click('Timeline');
      expect(ui.texts('.hint')[0]).toContain('Nothing has happened yet');
    });

    it('lists queries with their status, age and consumers', async () => {
      use('user', () => 'Ada');
      client.setData(['posts', { page: 1 }], []);
      await open();
      expect(ui.rows()).toEqual(['unused posts / {"page":1} now 0', 'fresh user now 1']);
      await wait(3000);
      expect(ui.rows()[1]).toBe('fresh user 3s ago 1');
      await wait(8000);
      expect(ui.rows()[1]).toBe('stale user 11s ago 1');
    });

    it('shows how much longer data is fresh', async () => {
      use('user', () => 'Ada');
      TestBed.runInInjectionContext(() =>
        injectQuery({ key: 'version', loader: () => 1, staleTime: Infinity }),
      );
      await open();
      const scales = (): string[] => ui.all('.freshness span').map(({ style }) => style.scale);
      const left = (): number => parseFloat(scales()[0]);
      expect(scales()[1]).toBe('1 1');
      expect(left()).toBeGreaterThan(0.95);
      await wait(5000);
      expect(left()).toBeCloseTo(0.5, 1);
      await wait(6000);
      expect(left()).toBe(0);
    });

    it('filters by key, tag and status, and sorts', async () => {
      client.setData('a', 1, { tags: ['team'] });
      await vi.advanceTimersByTimeAsync(1000);
      client.setData('b', 1);
      use('c', () => 1);
      await open();
      const keys = (): string[] => ui.texts('.row cachr-query-key');
      ui.type('input', 'TEAM');
      await wait();
      expect(keys()).toEqual(['a']);
      ui.type('input', 'nothing');
      await wait();
      expect(ui.texts('.hint')).toEqual(['No query matches the filter.']);
      ui.type('input', '');
      await wait();

      await click('unused');
      expect(keys()).toEqual(['a', 'b']);
      await click('fresh');
      expect(keys()).toEqual(['a', 'b', 'c']);
      await click('unused');
      expect(keys()).toEqual(['c']);
      await click('fresh');

      const order = async (value: string): Promise<string[]> => {
        const [select] = ui.all<HTMLSelectElement>('select');
        select.value = value;
        select.dispatchEvent(new Event('change'));
        await wait();
        return keys();
      };
      expect(await order('updated')).toEqual(['b', 'c', 'a']);
      expect(await order('status')).toEqual(['c', 'a', 'b']);
    });

    it('moves through the list with the arrow keys', async () => {
      client.setData('a', 1);
      client.setData('b', 1);
      await open();
      document.body.append(fixture.nativeElement as HTMLElement);
      const [first, second] = ui.all('.row');
      const press = (key: string): void => {
        const { activeElement } = (fixture.nativeElement as HTMLElement).shadowRoot!;
        activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      };
      const focused = (): Element | null =>
        (fixture.nativeElement as HTMLElement).shadowRoot!.activeElement;
      first.focus();
      press('ArrowUp');
      expect(focused()).toBe(first);
      press('ArrowDown');
      press('ArrowDown');
      expect(focused()).toBe(second);
      press('ArrowUp');
      expect(focused()).toBe(first);
    });

    it('refetches and resets a query in use', async () => {
      let count = 0;
      use('counter', () => ++count);
      await open();
      await click('fresh counter');
      expect(ui.texts('h2')).toEqual(['counter']);
      await click('Refetch');
      expect(client.getData('counter')).toBe(2);
      await click('Reset');
      expect(client.getData('counter')).toBe(3);
      await click('Refetch all');
      expect(client.getData('counter')).toBe(4);
    });

    it('simulates loading and errors', async () => {
      use('user', () => 'Ada');
      await open();
      await click('fresh user');
      await click('Simulate loading');
      expect(client.getState('user')).toMatchObject({ status: 'pending', fetchStatus: 'fetching' });
      expect(ui.button('Simulate loading').getAttribute('aria-pressed')).toBe('true');
      expect(() => ui.button('Cancel')).toThrow(); // Refetching ends it
      await click('Simulate error');
      expect(client.getState('user')?.status).toBe('error');
      expect(ui.texts('h3')).toEqual(['Actions', 'Error']);
      await click('Simulate error');
      expect(client.getState('user')).toMatchObject({ status: 'success', data: 'Ada' });
      expect(ui.button('Simulate error').getAttribute('aria-pressed')).toBe('false');
    });

    it('cancels a running fetch', async () => {
      use('slow', () => new Promise(() => {}));
      await open();
      await click('fetching slow');
      await click('Cancel');
      expect(client.getState('slow')?.fetchStatus).toBe('idle');
    });

    it('removes unused queries, and closes their details', async () => {
      client.setData('a', 1);
      await open();
      await click('unused a');
      await click('Mark stale');
      expect(client.getState('a')?.isInvalidated).toBe(true);
      await click('Remove');
      expect(client.snapshot()).toEqual([]);
      expect(ui.all('.details')).toEqual([]);
    });

    it('can clear the cache', async () => {
      client.setData('a', 1);
      await open();
      await click('Clear cache');
      expect(client.snapshot()).toEqual([]);
      expect(ui.button('Clear cache').disabled).toBe(true);
    });

    describe('data', () => {
      const data = { name: 'Ada', age: 36, admin: false, born: new Date(0), tags: ['a', 'b'] };

      beforeEach(async () => {
        client.setData('user', data);
        await open();
        await click('unused user');
      });

      const edit = async (from: string, to: string, key = 'Enter'): Promise<void> => {
        await click(from);
        const [input] = ui.all<HTMLInputElement>('.details input');
        input.value = to;
        input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        input.dispatchEvent(new Event('blur')); // Browsers take the focus from a field that goes away
        await wait();
      };

      it('can be edited in place, without touching the rest', async () => {
        await edit('"Ada"', 'Grace');
        await edit('36', '37.5');
        await click('false');
        await click('tags');
        await edit('"b"', 'c');
        expect(client.getData('user')).toEqual({
          ...data,
          name: 'Grace',
          age: 37.5,
          admin: true,
          tags: ['a', 'c'],
        });
        expect(data.name).toBe('Ada');
      });

      it('is not changed by a cancelled or invalid edit', async () => {
        const setData = vi.spyOn(client, 'setData');
        await edit('"Ada"', 'Grace', 'Escape');
        await edit('36', 'x');
        await edit('"Ada"', 'Ada');
        expect(setData).not.toHaveBeenCalled();
        expect(ui.all('.details input')).toEqual([]);
      });

      it('can be copied', async () => {
        expect(() => ui.button('Copy')).toThrow(); // Without a clipboard
        fixture.destroy();
        const writeText = vi.fn<(text: string) => Promise<void>>().mockRejectedValueOnce('denied');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        await open();
        await click('unused user');
        await click('Copy');
        expect(() => ui.button('Copied')).toThrow();
        await click('Copy');
        Reflect.deleteProperty(navigator, 'clipboard');
        expect(writeText).toHaveBeenCalledWith(JSON.stringify(data, null, 2));
        expect(ui.button('Copied')).toBeDefined();
      });

      it('is shown in portions', async () => {
        client.setData(
          'user',
          Array.from({ length: 250 }, (_, i) => i),
        );
        await wait();
        expect(ui.all('.details li')).toHaveLength(100);
        await click('Show more (100 of 250)');
        await click('Show more (200 of 250)');
        expect(ui.all('.details li')).toHaveLength(250);
        expect(ui.all('.more')).toEqual([]);
      });
    });

    it('shows mutations with their variables and outcome', async () => {
      const rename = TestBed.runInInjectionContext(() =>
        injectMutation({
          name: 'rename',
          scope: 'user',
          mutator: async (name: string) => {
            await new Promise((resolve) => setTimeout(resolve, 200));
            if (!name) throw new Error('Name is missing');
            return { name };
          },
        }),
      );
      await open();
      void rename.mutate('Ada');
      void rename.mutate('');
      await click('Mutations');
      expect(ui.rows()).toEqual(['pending rename "" now 50ms', 'pending rename "Ada" now 50ms']);
      await wait(1500);
      await wait(500);
      expect(ui.rows()).toEqual([
        'error rename "" 1s ago 400ms',
        'success rename "Ada" 1s ago 200ms',
      ]);
      await click('error rename');
      expect(ui.texts('h3')).toEqual(['Error', 'Variables']);
      await click('success rename');
      expect(ui.texts('h3')).toEqual(['Variables', 'Result']);
      await click('Clear finished');
      expect(ui.rows()).toEqual([]);
    });

    it('leads from an event to its query or mutation', async () => {
      use('user', () => 'Ada');
      const save = TestBed.runInInjectionContext(() =>
        injectMutation({ name: 'save', mutator: () => 1 }),
      );
      void save.mutate();
      await vi.advanceTimersByTimeAsync(0);
      await open();
      await click('Timeline');
      // Nothing is recorded before the tools are first used, unless they are provided.
      expect(ui.rows()).toEqual([]);

      void client.invalidate('user');
      void save.mutate();
      await wait();
      const time = /^\d\d:\d\d:\d\d\.\d{3} /;
      expect(ui.rows().map((row) => row.replace(time, ''))).toEqual([
        'Succeeded save 0ms',
        'Succeeded user 0ms',
        'Mutation started save',
        'Fetch started user',
        'Marked stale user',
      ]);
      ui.type('input', 'started user');
      await wait();
      expect(ui.rows()).toHaveLength(1);
      ui.all('.row')[0].click();
      await wait();
      expect(ui.texts('h2')).toEqual(['user']);

      await click('Timeline');
      ui.all('.row')[0].click();
      await wait();
      expect(ui.texts('h2')).toEqual(['save']);
      await click('Timeline');
      await click('Clear');
      expect(ui.rows()).toEqual([]);
    });

    it('cycles through the themes', async () => {
      await open();
      const host = fixture.nativeElement as HTMLElement;
      expect(host.style.colorScheme).toBe('light dark');
      await click('Theme: system');
      expect(host.style.colorScheme).toBe('light');
      await click('Theme: light');
      expect(host.style.colorScheme).toBe('dark');
      await click('Theme: dark');
      expect(host.style.colorScheme).toBe('light dark');
    });

    it('stops all timers when closed', async () => {
      await vi.advanceTimersByTimeAsync(0);
      const timers = vi.getTimerCount();
      await open();
      expect(vi.getTimerCount()).toBeGreaterThan(timers);
      fixture.destroy();
      expect(vi.getTimerCount()).toBe(timers);
    });
  });

  describe('floating tools', () => {
    let fixture: ComponentFixture<CachrDevtools>;
    let ui: ReturnType<typeof screen>;

    const open = (): void => {
      fixture = TestBed.createComponent(CachrDevtools);
      fixture.detectChanges();
      ui = screen((fixture.nativeElement as HTMLElement).shadowRoot!);
    };
    /** The buttons next to those of the panel. */
    const click = (name: string): void => {
      const [panel] = ui.all('ngx-cachr-devtools-panel');
      screen(panel.shadowRoot!).button(name).click();
      fixture.detectChanges();
    };

    it('opens, moves and closes', () => {
      open();
      ui.button('Open the ngx-cachr developer tools').click();
      fixture.detectChanges();
      expect(ui.all('aside')[0].className).toBe('bottom');
      click('Move to the right');
      expect(ui.all('aside')[0].className).toBe('right');
      click('Move to the bottom');
      expect(ui.all('aside')[0].className).toBe('bottom');
      click('Move to the right');
      click('Close');
      expect(ui.all('aside')).toEqual([]);
      expect(TestBed.inject(DevtoolsSettings).current()).toMatchObject({
        isOpen: false,
        side: 'right',
      });
    });

    it('closes with Escape, unless that cancels an edit', async () => {
      client.setData('user', 'Ada');
      TestBed.inject(DevtoolsSettings).update({ isOpen: true });
      open();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      click('unused user');
      click('"Ada"');
      const panel = screen(ui.all('ngx-cachr-devtools-panel')[0].shadowRoot!);
      const escape = (from: HTMLElement): void => {
        // Like a real key press, it crosses the borders of shadow roots.
        from.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }),
        );
        fixture.detectChanges();
      };
      escape(panel.all('.details input')[0]);
      expect(panel.all('.details input')).toEqual([]);
      expect(ui.all('aside')).toHaveLength(1);
      escape(panel.all('.row')[0]);
      expect(ui.all('aside')).toEqual([]);
    });

    it('can be resized by dragging its edge', () => {
      const settings = TestBed.inject(DevtoolsSettings);
      settings.update({ isOpen: true });
      open();
      const [handle] = ui.all('.handle');
      let isCaptured = false;
      handle.setPointerCapture = () => (isCaptured = true);
      handle.hasPointerCapture = () => isCaptured;
      const moveTo = (clientX: number, clientY: number): void => {
        const event = new MouseEvent('pointermove', { clientX, clientY });
        Object.defineProperty(event, 'view', { value: window });
        handle.dispatchEvent(event);
      };
      moveTo(0, window.innerHeight - 300);
      expect(settings.current().size).toBe(420); // Only hovering
      handle.dispatchEvent(new MouseEvent('pointerdown'));
      moveTo(0, window.innerHeight - 300);
      expect(settings.current().size).toBe(300);
      settings.update({ side: 'right' });
      moveTo(window.innerWidth - 500, 0);
      expect(settings.current().size).toBe(500);
    });

    it('can be resized with the keyboard, within limits', () => {
      const settings = TestBed.inject(DevtoolsSettings);
      settings.update({ isOpen: true, size: 220 });
      open();
      const press = (key: string): void => {
        ui.all('.handle')[0].dispatchEvent(new KeyboardEvent('keydown', { key }));
      };
      press('ArrowUp');
      expect(settings.current().size).toBe(244);
      press('ArrowDown');
      press('ArrowDown');
      press('ArrowDown');
      press('Tab');
      expect(settings.current().size).toBe(200);
      settings.update({ side: 'right' });
      press('ArrowLeft');
      press('ArrowLeft');
      press('ArrowRight');
      expect(settings.current().size).toBe(224);
    });
  });
});

describe('provideNgxCachrDevtools', () => {
  @Component({
    selector: 'lib-root',
    template: '',
    // Angular adds such styles to every shadow root of the application.
    encapsulation: ViewEncapsulation.None,
    styles: 'button { color: hotpink }',
  })
  class Root {}

  const tools = (): NodeListOf<Element> => document.querySelectorAll('ngx-cachr-devtools');

  beforeEach(() => {
    TestBed.resetTestingModule();
    document.body.append(document.createElement('lib-root'));
  });

  afterEach(() => {
    document.querySelector('lib-root')?.remove();
    vi.unstubAllGlobals();
  });

  const bootstrap = async (
    ...providers: Parameters<typeof createEnvironmentInjector>[0]
  ): Promise<ApplicationRef> => {
    const app = await bootstrapApplication(Root, {
      providers: [provideNgxCachrDevtools(), ...providers],
    });
    await launch();
    return app;
  };
  const launch = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 20));

  it('adds the tools once, and removes them with the application', async () => {
    const app = await bootstrap();
    expect(tools()).toHaveLength(1);
    document.body.append(document.createElement('lib-root'));
    app.bootstrap(Root, document.querySelectorAll('lib-root')[1]);
    await launch();
    expect(tools()).toHaveLength(1);
    app.destroy();
    expect(tools()).toHaveLength(0);
  });

  it('shows the cache of the application, without its styles', async () => {
    localStorage.setItem('ngx-cachr-devtools', '{"isOpen":true}');
    const app = await bootstrap();
    app.injector.get(CacheClient).setData('user', 'Ada');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { shadowRoot } = tools()[0].shadowRoot!.querySelector('ngx-cachr-devtools-panel')!;
    expect(screen(shadowRoot!).rows()).toEqual(['unused user now 0']);
    const styles = Array.from(shadowRoot!.querySelectorAll('style'), (style) => style.textContent);
    expect(styles.length).toBeGreaterThan(0);
    expect(styles.filter((style) => style.includes('hotpink'))).toEqual([]);
    app.destroy();
    localStorage.clear();
  });

  it('gives up if the application is destroyed right away', async () => {
    const app = await bootstrapApplication(Root, { providers: [provideNgxCachrDevtools()] });
    app.destroy();
    await launch();
    expect(tools()).toHaveLength(0);
  });

  it('does nothing on the server', async () => {
    const subscribe = vi.spyOn(CacheClient.prototype, 'subscribe');
    const app = await bootstrap({ provide: PLATFORM_ID, useValue: 'server' });
    expect(tools()).toHaveLength(0);
    expect(subscribe).not.toHaveBeenCalled();
    subscribe.mockRestore();
    app.destroy();
  });

  it('does nothing in production', async () => {
    vi.stubGlobal('ngDevMode', false);
    const app = await bootstrap();
    expect(tools()).toHaveLength(0);
    app.destroy();
  });
});
