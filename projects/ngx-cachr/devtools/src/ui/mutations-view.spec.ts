import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  injectMutation,
  provideNgxCachr,
  type MutationOptions,
  type MutationResult,
} from 'ngx-cachr';
import { CacheMonitor } from '../state/cache-monitor';
import { MutationsView } from './mutations-view';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

describe('MutationsView', () => {
  let fixture: ComponentFixture<MutationsView>;
  let host: HTMLElement;
  let stopWatching: () => void;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    TestBed.configureTestingModule({ providers: [provideNgxCachr()] });
    // The panel does this for its views.
    stopWatching = TestBed.inject(CacheMonitor).watch();
    fixture = TestBed.createComponent(MutationsView);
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
  const mutation = <T, V = void>(options: MutationOptions<T, V>): MutationResult<T, V> =>
    TestBed.runInInjectionContext(() => injectMutation(options));
  /** Runs a mutation to its end. Failures are left to the view. */
  const run = async <V = void>(
    options: MutationOptions<unknown, V>,
    ...variables: V[]
  ): Promise<void> => {
    const result = mutation(options);
    for (const value of variables.length ? variables : [undefined as V]) {
      void result.mutate(value).catch(() => undefined);
    }
    await wait();
  };
  const slow =
    <T>(result: T, ms = 200) =>
    (): Promise<T> =>
      new Promise((resolve) => setTimeout(resolve, ms, result));
  const fail = (): Promise<never> => Promise.reject(new Error('Refused'));

  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(host.querySelectorAll<T>(selector));
  const texts = (selector: string): string[] => all(selector).map(textOf);
  const rows = (): string[] => texts('.row');
  const select = async (index: number): Promise<void> => {
    all('.row')[index].click();
    await wait(0);
  };
  const clearButton = (): HTMLButtonElement => all<HTMLButtonElement>('.toolbar button')[0];
  const facts = (): Record<string, string> => {
    const descriptions = texts('.facts dd');
    return Object.fromEntries(texts('.facts dt').map((term, index) => [term, descriptions[index]]));
  };
  const section = (heading: string): string =>
    textOf(
      all('cachr-value-section').find((item) => textOf(item.querySelector('h3')!) === heading)!,
    );

  it('has nothing to show or clear at first', () => {
    expect(texts('.hint')).toEqual([
      'No mutations yet. They appear here as soon as the application runs one.',
    ]);
    expect(clearButton().disabled).toBe(true);
    expect(all('.details')).toEqual([]);
    expect(all('.split.open')).toEqual([]);
  });

  describe('list', () => {
    it('names a mutation by its name, its scope, or not at all', async () => {
      await run({ mutator: () => 1 });
      await run({ mutator: () => 1, scope: 'cart' });
      await run({ mutator: () => 1, scope: 'cart', name: 'add' });
      expect(texts('.row .mono')).toEqual(['add', 'cart', 'mutation']);
    });

    it('shows what a mutation was called with', async () => {
      await run(
        { name: 'save', mutator: (input: unknown) => input },
        { id: 7, tags: ['a'] },
        'x',
        0,
      );
      expect(texts('.row .mono')).toEqual(['save 0', 'save "x"', 'save {"id":7,"tags":["a"]}']);
    });

    it('shows only the start of long variables', async () => {
      await run({ name: 'save', mutator: (text: string) => text }, 'x'.repeat(500));
      const [summary] = texts('.row .mono .muted');
      expect(summary).toBe(`"${'x'.repeat(199)}`);
    });

    it.each([
      ['a big integer', 10n],
      ['a function', (): number => 1],
      ['nothing', undefined],
    ])('shows no variables if they are %s', async (_, variables) => {
      await run({ name: 'save', mutator: (input: unknown) => input }, variables);
      expect(texts('.row .mono')).toEqual(['save']);
    });

    it('puts the newest first', async () => {
      await run({ name: 'first', mutator: () => 1 });
      await wait(2000);
      await run({ name: 'second', mutator: () => 1 });
      expect(rows()).toEqual(['success second now 0ms', 'success first 2s ago 0ms']);
    });

    it('follows a mutation from its start to its end', async () => {
      await run({ name: 'save', mutator: slow('saved', 2500) });
      expect(rows()).toEqual(['pending save now 50ms']);
      expect(all('.row')[0].dataset['status']).toBe('pending');
      await wait(1950);
      expect(rows()).toEqual(['pending save 2s ago 2s']);
      await wait(1000);
      expect(rows()).toEqual(['success save 3s ago 2.5s']);
      expect(all('.row')[0].dataset['status']).toBe('success');
      await wait(5000);
      expect(rows()).toEqual(['success save 8s ago 2.5s']);
    });

    it('says that a mutation failed', async () => {
      await run({ name: 'save', mutator: fail });
      expect(rows()).toEqual(['error save now 0ms']);
      expect(all('.row')[0].dataset['status']).toBe('error');
    });

    it('says that a mutation waits for the network', async () => {
      window.dispatchEvent(new Event('offline'));
      await run({ name: 'save', mutator: () => 'saved' });
      expect(rows()).toEqual(['paused save now 50ms']);
      expect(all('.row')[0].dataset['status']).toBe('paused');
      window.dispatchEvent(new Event('online'));
      await wait();
      expect(rows()).toEqual(['success save now 50ms']);
    });

    it('keeps the hundred latest mutations', async () => {
      const save = mutation({ name: 'save', mutator: (index: number) => index });
      for (let index = 1; index <= 120; index++) void save.mutate(index);
      await wait();
      expect(rows()).toHaveLength(100);
      expect(texts('.row .mono').slice(0, 2)).toEqual(['save 120', 'save 119']);
      expect(texts('.row .mono').at(-1)).toBe('save 21');
    });
  });

  describe('details', () => {
    it('open for the mutation that is clicked, and mark its row', async () => {
      await run({ name: 'first', mutator: () => 1 });
      await run({ name: 'second', mutator: () => 2 });
      await select(1);
      expect(texts('.details h2')).toEqual(['first']);
      expect(all('.row').map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true']);
      expect(all('.split.open')).toHaveLength(1);
      await select(0);
      expect(texts('.details h2')).toEqual(['second']);
      expect(all('.row').map((row) => row.getAttribute('aria-current'))).toEqual(['true', null]);
    });

    it('tell which mutation is open, and open the one they are told', async () => {
      await run({ name: 'first', mutator: () => 1 });
      await run({ name: 'second', mutator: () => 2 });
      expect(fixture.componentInstance.selected()).toBeUndefined();
      await select(0);
      const second = fixture.componentInstance.selected()!;
      fixture.componentRef.setInput('selected', second - 1);
      await wait(0);
      expect(texts('.details h2')).toEqual(['first']);
    });

    it('stay closed for a mutation that is not known', async () => {
      await run({ name: 'save', mutator: () => 1 });
      fixture.componentRef.setInput('selected', 999);
      await wait(0);
      expect(all('.details, .split.open, [aria-current]')).toEqual([]);
    });

    it('tell when the mutation started, and how long it took', async () => {
      await run({ name: 'save', mutator: slow('saved', 1500) });
      await select(0);
      expect(facts()).toEqual({ Started: '12:00:00 PM, now', Duration: '50ms' });
      await wait(3000);
      expect(facts()).toEqual({ Started: '12:00:00 PM, 3s ago', Duration: '1.5s' });
    });

    it('tell the scope, if there is one', async () => {
      await run({ name: 'add', scope: 'cart', mutator: () => 1 });
      await select(0);
      expect(facts()['Scope']).toBe('cart');
    });

    it('count the attempts that failed, if there were any', async () => {
      const mutator = vi.fn<() => Promise<string>>().mockResolvedValue('saved');
      mutator.mockRejectedValueOnce(new Error('1')).mockRejectedValueOnce(new Error('2'));
      await run({ name: 'save', mutator, retry: 3, retryDelay: 10 });
      await select(0);
      expect(facts()).toMatchObject({ 'Retried attempts': '2' });
      await run({ name: 'other', mutator: () => 1 });
      await select(0);
      expect(facts()).not.toHaveProperty('Retried attempts');
    });

    it('show the variables while the mutation runs', async () => {
      await run({ name: 'save', mutator: slow('saved') }, { id: 7 });
      await select(0);
      expect(texts('.details cachr-status')).toEqual(['pending']);
      expect(texts('.details h3')).toEqual(['Variables']);
      expect(section('Variables')).toContain('id 7');
    });

    it('add the result once the mutation has succeeded', async () => {
      await run({ name: 'save', mutator: slow({ saved: true }) });
      await select(0);
      await wait(250);
      expect(texts('.details cachr-status')).toEqual(['success']);
      expect(texts('.details h3')).toEqual(['Variables', 'Result']);
      expect(section('Result')).toContain('saved true');
      expect(section('Variables')).toContain('undefined');
    });

    it('show the error of a failed mutation first, with its parts', async () => {
      await run({ name: 'save', mutator: fail }, 'input');
      await select(0);
      expect(texts('.details cachr-status')).toEqual(['error']);
      expect(texts('.details h3')).toEqual(['Error', 'Variables']);
      expect(section('Error')).toContain('message "Refused"');
    });

    it.each([0, '', false, null, undefined])('show a failure with the error %s', async (error) => {
      await run({ name: 'save', mutator: () => Promise.reject(error as unknown as Error) });
      await select(0);
      expect(texts('.details h3')).toEqual(['Error', 'Variables']);
    });

    it.each([undefined, null, 0, ''])('show the result %s', async (result) => {
      await run({ name: 'save', mutator: () => result });
      await select(0);
      expect(texts('.details h3')).toEqual(['Variables', 'Result']);
    });

    it('say that the mutation waits for the network', async () => {
      window.dispatchEvent(new Event('offline'));
      await run({ name: 'save', mutator: () => 'saved' });
      await select(0);
      expect(texts('.details cachr-status')).toEqual(['paused']);
    });

    it('cannot be edited', async () => {
      await run({ name: 'save', mutator: (input: unknown) => input }, { done: false });
      await select(0);
      expect(all('.details li')).not.toEqual([]);
      expect(all('.details button[title=Edit]')).toEqual([]);
    });
  });

  describe('"Clear finished"', () => {
    it('removes what has ended, and keeps what still runs', async () => {
      await run({ name: 'done', mutator: () => 1 });
      await run({ name: 'failed', mutator: fail });
      await run({ name: 'running', mutator: slow(1, 60_000) });
      clearButton().click();
      await wait(0);
      expect(texts('.row .mono')).toEqual(['running']);
      expect(clearButton().disabled).toBe(false);
    });

    it('closes the details of a mutation that it removes', async () => {
      await run({ name: 'done', mutator: () => 1 });
      await select(0);
      clearButton().click();
      await wait(0);
      expect(all('.details, .split.open')).toEqual([]);
      expect(texts('.hint')).toHaveLength(1);
      expect(clearButton().disabled).toBe(true);
    });

    it('keeps the details of a mutation that still runs', async () => {
      await run({ name: 'done', mutator: () => 1 });
      await run({ name: 'running', mutator: slow(1, 60_000) });
      await select(0);
      clearButton().click();
      await wait(0);
      expect(texts('.details h2')).toEqual(['running']);
    });
  });
});
