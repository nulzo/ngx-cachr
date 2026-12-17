import { provideHttpClient, withInterceptors } from '@angular/common/http';
import type { Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CacheClient, provideNgxCachr } from 'ngx-cachr';
import Account from './account';
import Catalog from './catalog';
import Devtools from './devtools';
import ExportJob from './export-job';
import { FakeServer, fakeServerInterceptor, LATENCY } from './fake-server';
import Feed from './feed';
import HelloWorld from './hello-world';
import Pages from './pages';
import Search from './search';
import Todos from './todos';

describe('Examples', () => {
  let fixture: ComponentFixture<unknown>;
  let requests: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    requests = [];
    boot();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Starts the application, also again: storage survives, memory does not. */
  function boot(): void {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideNgxCachr({ defaults: { retry: false } }),
        provideHttpClient(
          withInterceptors([
            (request, next) => {
              requests.push(`${request.method} ${request.urlWithParams}`);
              return next(request);
            },
            fakeServerInterceptor,
          ]),
        ),
      ],
    });
  }

  const wait = async (ms = LATENCY): Promise<void> => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const render = (component: Type<unknown>): void => {
    fixture = TestBed.createComponent(component);
    fixture.detectChanges();
  };
  const all = <T extends HTMLElement>(selector: string): T[] =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<T>(selector));
  const texts = (selector = 'li'): string[] =>
    all(selector).map((element) => element.textContent.trim());
  const button = (label: string): HTMLButtonElement => {
    const found = all<HTMLButtonElement>('button').find((b) => b.textContent.trim() === label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };
  const type = (text: string): void => {
    const [input] = all<HTMLInputElement>('input');
    input.value = text;
    input.dispatchEvent(new Event('input'));
  };

  it('hello world survives a reload', async () => {
    render(HelloWorld);
    expect(texts('p')).toEqual(['Loading...']);
    await wait(1000);
    expect(texts('h1')).toEqual(['Hello from the server!']);
    boot();
    render(HelloWorld);
    expect(texts('h1')).toEqual(['Hello from the server!']);
  });

  it('catalog shows what the list knows, then the description', async () => {
    render(Catalog);
    await wait();
    button('Red Lamp').click();
    fixture.detectChanges();
    expect(texts('h2')).toEqual(['Red Lamp, $20.00']);
    expect(texts('p')).toEqual(['Loading the description...']);
    await wait();
    expect(texts('p')).toEqual(['A lamp in red, made to last.']);
  });

  it('catalog prefetches on hover', async () => {
    render(Catalog);
    await wait();
    button('Red Chair').dispatchEvent(new Event('mouseenter'));
    await wait();
    button('Red Chair').click();
    fixture.detectChanges();
    expect(texts('p')).toEqual(['A chair in red, made to last.']);
    expect(requests).toHaveLength(2);
  });

  it('search waits for a pause, and keeps the last results meanwhile', async () => {
    render(Search);
    for (const text of ['b', 'bl', 'blu', 'blue']) {
      type(text);
      await wait(50);
    }
    expect(requests).toEqual([]);
    await wait(250);
    expect(texts()).toEqual(['Searching...']);
    await wait();
    expect(texts()).toContain('Blue Lamp');
    expect(requests).toEqual(['GET /api/products?search=blue']);

    type('red');
    await wait(250);
    expect(texts()).toContain('Blue Lamp');
    await wait();
    expect(texts()).toContain('Red Lamp');

    type('');
    await wait(250);
    expect(texts()).toEqual(['No results']);
  });

  it('search can be repeated after an error', async () => {
    const server = TestBed.inject(FakeServer);
    server.failing.set(true);
    render(Search);
    type('blue');
    await wait(250);
    await wait();
    expect(texts()).toEqual(['The search failed. Try again']);
    server.failing.set(false);
    button('Try again').click();
    fixture.detectChanges();
    expect(texts()).toEqual(['Searching...']);
    await wait();
    expect(texts()).toContain('Blue Lamp');
  });

  it('pages go back without a request', async () => {
    render(Pages);
    await wait();
    const first = texts();
    button('Next').click();
    fixture.detectChanges();
    expect(texts()).toEqual(first);
    expect(button('Next').disabled).toBe(true);
    await wait();
    expect(texts()).not.toEqual(first);
    button('Previous').click();
    fixture.detectChanges();
    expect(texts()).toEqual(first);
    expect(requests).toHaveLength(2);
  });

  describe('feed', () => {
    beforeEach(() => {
      // Reports every element as visible, as on a very tall screen
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          readonly #callback: (entries: { isIntersecting: boolean }[]) => void;
          constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
            this.#callback = callback;
          }
          observe(): void {
            setTimeout(() => {
              this.#callback([{ isIntersecting: true }]);
            });
          }
          disconnect = vi.fn();
        },
      );
    });

    it('loads until the screen is full or the list ends', async () => {
      render(Feed);
      for (let i = 0; i < 8; i++) await wait();
      expect(texts()).toHaveLength(30);
      expect(texts('p')).toEqual(['That is all.']);
      expect(requests).toHaveLength(4);
    });

    it('stops after an error, until the user tries again', async () => {
      render(Feed);
      await wait();
      const server = TestBed.inject(FakeServer);
      server.failing.set(true);
      for (let i = 0; i < 5; i++) await wait();
      expect(requests).toHaveLength(2);
      expect(texts()).toHaveLength(8);
      server.failing.set(false);
      button('Try again').click();
      await wait();
      expect(texts()).toHaveLength(16);
    });
  });

  describe('todos', () => {
    const checked = (): boolean[] =>
      all<HTMLInputElement>('input[type=checkbox]').map((checkbox) => checkbox.checked);
    const toggle = (index: number): void => {
      all<HTMLInputElement>('input[type=checkbox]')[index].click();
      fixture.detectChanges();
    };

    beforeEach(async () => {
      render(Todos);
      await wait();
    });

    it('shows changes at once and keeps them in order', async () => {
      toggle(0);
      toggle(1);
      expect(checked()).toEqual([false, true]);
      // Neither of the responses in between may undo a change that is still waiting
      for (let i = 0; i < 30; i++) {
        await wait(50);
        expect(checked()).toEqual([false, true]);
      }
      expect(requests.slice(1)).toEqual([
        'PATCH /api/todos/1',
        'PATCH /api/todos/2',
        'GET /api/todos',
      ]);
    });

    it('adds and removes', async () => {
      all<HTMLInputElement>('form input')[0].value = 'Write tests';
      button('Add').click();
      fixture.detectChanges();
      expect(texts('label')).toContain('Write tests');
      const isLocked = (): boolean => all<HTMLInputElement>('li input')[2].disabled;
      expect(isLocked()).toBe(true);
      await wait(3 * LATENCY);
      expect(texts('label')).toContain('Write tests');
      expect(isLocked()).toBe(false);
      all('li button')[0].click();
      await wait(3 * LATENCY);
      expect(texts('label')).toEqual(['Try the examples', 'Write tests']);
    });

    it('undoes a change that failed', async () => {
      TestBed.inject(FakeServer).failing.set(true);
      toggle(1);
      expect(checked()).toEqual([true, true]);
      await wait(); // Only for the change itself, not for the refetch that follows
      expect(checked()).toEqual([true, false]);
      expect(texts('[role=alert]')).toHaveLength(1);
    });
  });

  it('developer tools show what the todos do', async () => {
    render(Devtools);
    await wait();
    await wait(100); // The tools collect changes for a moment
    const panel = all('ngx-cachr-devtools-panel')[0].shadowRoot!;
    const rows = (): string[] =>
      Array.from(panel.querySelectorAll('.row'), (row) => row.textContent);
    expect(rows()).toEqual([expect.stringMatching(/^\s*fresh\s*todos/)]);
    all<HTMLInputElement>('input[type=checkbox]')[0].click();
    Array.from(panel.querySelectorAll('button'))
      .find((tab) => tab.textContent.includes('Mutations'))!
      .click();
    await wait(100);
    expect(rows()).toEqual([expect.stringMatching(/^\s*pending\s*toggle todo/)]);
  });

  it('export job polls until it is done', async () => {
    render(ExportJob);
    button('Export').click();
    for (let i = 0; i < 20; i++) {
      await wait(100);
      expect(button('Export').disabled).toBe(true);
    }
    await wait(5000);
    expect(texts('p')).toEqual(['Your export is ready.']);
    const { length } = requests;
    await wait(5000);
    expect(requests).toHaveLength(length);
    expect(button('Export').disabled).toBe(false);
  });

  it('account is restored after a reload, and gone after signing out', async () => {
    render(Account);
    button('Sign in as Ada').click();
    await wait();
    boot();
    render(Account);
    expect(texts('p')[0]).toContain('Hello Ada!');
    expect(requests).toHaveLength(1);

    button('Sign out').click();
    fixture.detectChanges();
    expect(JSON.stringify(localStorage)).not.toContain('Ada');
    expect(TestBed.inject(CacheClient).getData(['profile', 'Ada'])).toBeUndefined();
  });
});
