import { Component, type ApplicationRef, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { bootstrapApplication, createApplication } from '@angular/platform-browser';
import { CacheClient, provideNgxCachr } from 'ngx-cachr';
import { provideNgxCachrDevtools, type CachrDevtoolsOptions } from './provide-devtools';
import { CacheMonitor } from './state/cache-monitor';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

describe('provideNgxCachrDevtools', () => {
  @Component({ selector: 'lib-root', template: '' })
  class Root {}

  let apps: ApplicationRef[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
    apps = [];
  });

  afterEach(() => {
    for (const app of apps) if (!app.destroyed) app.destroy();
    for (const root of document.querySelectorAll('lib-root')) root.remove();
    localStorage.clear();
  });

  const tools = (): HTMLElement[] => Array.from(document.querySelectorAll('ngx-cachr-devtools'));
  const addRoot = (): HTMLElement => {
    const root = document.createElement('lib-root');
    document.body.append(root);
    return root;
  };
  const providers = (options?: CachrDevtoolsOptions, ...more: Provider[]) => [
    provideNgxCachr(),
    provideNgxCachrDevtools(options),
    ...more,
  ];
  /** Starts an application, and waits for its tools. */
  const bootstrap = async (options?: CachrDevtoolsOptions): Promise<ApplicationRef> => {
    const before = tools().length;
    addRoot();
    const app = await bootstrapApplication(Root, { providers: providers(options) });
    apps.push(app);
    await vi.waitFor(() => {
      expect(tools()).toHaveLength(before + 1);
    });
    return app;
  };
  const launcher = (element = tools()[0]): HTMLButtonElement =>
    element.shadowRoot!.querySelector<HTMLButtonElement>('button.launcher')!;
  /** Where the button is: its classes other than `launcher`, whose order means nothing. */
  const corner = (): string[] => [...launcher().classList].filter((name) => name !== 'launcher');
  /** The shadow root of the panel, once it is open. */
  const panel = (element = tools()[0]): Promise<ShadowRoot> =>
    vi.waitFor(() => {
      const root = element.shadowRoot!.querySelector('ngx-cachr-devtools-panel')?.shadowRoot;
      if (!root) throw new Error('The panel is not open');
      return root;
    });
  const rows = (root: ShadowRoot): string[] => Array.from(root.querySelectorAll('.row'), textOf);

  it('puts the button in the bottom right corner', async () => {
    await bootstrap();
    expect(corner()).toEqual(['bottom-right']);
  });

  it.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const)(
    'puts the button in the %s corner if asked to',
    async (buttonPosition) => {
      await bootstrap({ buttonPosition });
      expect(corner()).toEqual([buttonPosition]);
    },
  );

  it('adds the tools to the end of the page, outside of the application', async () => {
    await bootstrap();
    expect(document.body.lastElementChild).toBe(tools()[0]);
    expect(document.querySelector('lib-root')!.contains(tools()[0])).toBe(false);
  });

  it('opens the panel with a click on the button', async () => {
    await bootstrap();
    launcher().click();
    const root = await panel();
    expect(root.querySelector('.wordmark')!.textContent).toBe('ngx-cachr');
    expect(JSON.parse(localStorage.getItem('ngx-cachr-devtools')!)).toMatchObject({ isOpen: true });
  });

  it('has recorded what happened before the panel was first opened', async () => {
    const app = await bootstrap();
    app.injector.get(CacheClient).setData('early', 1);
    launcher().click();
    const root = await panel();
    const timeline = Array.from(root.querySelectorAll<HTMLButtonElement>('.tab')).find(
      (tab) => textOf(tab) === 'Timeline',
    )!;
    timeline.click();
    await vi.waitFor(() => {
      expect(rows(root).map((row) => row.replace(/^[\d:.]+ /, ''))).toEqual([
        'Data written early',
        'Added early',
      ]);
    });
  });

  it('follows the cache of the application while the panel is open', async () => {
    const app = await bootstrap();
    launcher().click();
    const root = await panel();
    app.injector.get(CacheClient).setData('user', 'Ada');
    await vi.waitFor(() => {
      expect(rows(root)).toEqual(['unused user now 0']);
    });
    expect(app.injector.get(CacheMonitor).queries()).toHaveLength(1);
  });

  it('waits for the application to show something', async () => {
    const app = await createApplication({ providers: providers() });
    apps.push(app);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tools()).toEqual([]);
    app.bootstrap(Root, addRoot());
    await vi.waitFor(() => {
      expect(tools()).toHaveLength(1);
    });
  });

  it('gives every application its own tools, with its own cache', async () => {
    const first = await bootstrap();
    const second = await bootstrap({ buttonPosition: 'top-left' });
    expect(tools()).toHaveLength(2);
    first.injector.get(CacheClient).setData('first', 1);
    second.injector.get(CacheClient).setData('second', 2);
    for (const element of tools()) launcher(element).click();
    const [one, two] = await Promise.all(tools().map((element) => panel(element)));
    await vi.waitFor(() => {
      expect(rows(one)).toEqual(['unused first now 0']);
      expect(rows(two)).toEqual(['unused second now 0']);
    });
    first.destroy();
    expect(tools()).toHaveLength(1);
    expect(rows(two)).toEqual(['unused second now 0']);
  });

  it('stops recording when the application is destroyed', async () => {
    const app = await bootstrap();
    const client = app.injector.get(CacheClient);
    const monitor = app.injector.get(CacheMonitor);
    const stop = monitor.watch();
    client.setData('before', 1);
    app.destroy();
    client.setData('after', 1);
    stop();
    monitor.watch()();
    expect(monitor.events().map(({ label }) => label)).toEqual(['before', 'before']);
  });
});
