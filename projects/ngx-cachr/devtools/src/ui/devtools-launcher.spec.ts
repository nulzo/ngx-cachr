import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CacheClient, provideNgxCachr } from 'ngx-cachr';
import { DevtoolsSettings } from '../state/settings';
import { CachrDevtools, type ButtonPosition } from './devtools';

const STORAGE_KEY = 'ngx-cachr-devtools';

describe('CachrDevtools', () => {
  let fixture: ComponentFixture<CachrDevtools>;
  let host: HTMLElement;
  let root: ShadowRoot;
  let settings: DevtoolsSettings;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00') });
    localStorage.clear();
    configure();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    localStorage.clear();
  });

  const configure = (): void => {
    TestBed.configureTestingModule({ providers: [provideNgxCachr()] });
    settings = TestBed.inject(DevtoolsSettings);
  };
  /** Like a page load: everything is created anew, and only the storage remains. */
  const reload = (): void => {
    TestBed.resetTestingModule();
    configure();
    render();
  };
  const render = (stored?: Partial<ReturnType<DevtoolsSettings['current']>>): void => {
    if (stored) settings.update(stored);
    fixture = TestBed.createComponent(CachrDevtools);
    host = fixture.nativeElement as HTMLElement;
    root = host.shadowRoot!;
    fixture.detectChanges();
  };
  const one = (selector: string): HTMLElement | null => root.querySelector<HTMLElement>(selector);
  const launcher = (): HTMLElement | null => one('button.launcher');
  /** Where the button is: its classes other than `launcher`, whose order means nothing. */
  const corner = (): string[] => [...launcher()!.classList].filter((name) => name !== 'launcher');
  const aside = (): HTMLElement | null => one('aside');
  const handle = (): HTMLElement => one('.handle')!;
  /** A button that the tools add to the header of the panel. */
  const panelButton = (label: string): HTMLButtonElement =>
    one('ngx-cachr-devtools-panel')!.shadowRoot!.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    )!;
  const click = (button: HTMLElement): void => {
    button.click();
    fixture.detectChanges();
  };
  const press = (key: string, target: HTMLElement = handle()): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const stored = (): unknown => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');

  describe('button', () => {
    it('is all there is at first, in the bottom right corner', () => {
      render();
      expect(corner()).toEqual(['bottom-right']);
      expect(launcher()!.getAttribute('aria-label')).toBe('Open the ngx-cachr developer tools');
      expect(launcher()!.title).toBe('ngx-cachr developer tools');
      expect(aside()).toBeNull();
      expect(one('ngx-cachr-devtools-panel')).toBeNull();
    });

    it.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const)(
      'can be put in the %s corner',
      (position: ButtonPosition) => {
        render();
        fixture.componentRef.setInput('buttonPosition', position);
        fixture.detectChanges();
        expect(corner()).toEqual([position]);
      },
    );

    it('gives way to the panel, and returns to its corner when that is closed', () => {
      render();
      fixture.componentRef.setInput('buttonPosition', 'top-left');
      click(launcher()!);
      expect(launcher()).toBeNull();
      expect(aside()).not.toBeNull();
      click(panelButton('Close'));
      expect(aside()).toBeNull();
      expect(corner()).toEqual(['top-left']);
    });

    it('costs nothing while the panel is closed', async () => {
      const client = TestBed.inject(CacheClient);
      client.setData('a', 1);
      await vi.advanceTimersByTimeAsync(0);
      const timers = vi.getTimerCount();
      const snapshot = vi.spyOn(client, 'snapshot');
      render();
      client.setData('a', 2);
      await vi.advanceTimersByTimeAsync(5000);
      expect(snapshot).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(timers);

      click(launcher()!);
      expect(snapshot).toHaveBeenCalled();
      click(panelButton('Close'));
      snapshot.mockClear();
      await vi.advanceTimersByTimeAsync(5000);
      expect(snapshot).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(timers);
    });
  });

  describe('panel', () => {
    it('opens at the bottom, 420 pixels high', () => {
      render();
      click(launcher()!);
      expect(aside()!.className).toBe('bottom');
      expect(aside()!.getAttribute('aria-label')).toBe('ngx-cachr developer tools');
      expect(aside()!.style.getPropertyValue('--size')).toBe('420px');
    });

    it('is open after a reload if it was open before', () => {
      render();
      click(launcher()!);
      expect(stored()).toMatchObject({ isOpen: true });
      reload();
      expect(aside()).not.toBeNull();
      expect(launcher()).toBeNull();
    });

    it('keeps its side and its size across a reload', () => {
      render({ isOpen: true });
      click(panelButton('Move to the right'));
      press('ArrowLeft');
      expect(stored()).toEqual({ isOpen: true, side: 'right', size: 444, theme: 'system' });
      reload();
      expect(aside()!.className).toBe('right');
      expect(aside()!.style.getPropertyValue('--size')).toBe('444px');
    });

    it('offers to move to the other side', () => {
      render({ isOpen: true });
      expect(panelButton('Move to the right').title).toBe('Move to the right');
      click(panelButton('Move to the right'));
      expect(panelButton('Move to the bottom').title).toBe('Move to the bottom');
    });

    it('keeps its size when it changes sides', () => {
      render({ isOpen: true, size: 333 });
      click(panelButton('Move to the right'));
      expect(aside()!.style.getPropertyValue('--size')).toBe('333px');
    });

    it('follows the theme, together with what it contains', () => {
      render({ isOpen: true });
      const panel = one('ngx-cachr-devtools-panel')!;
      expect(host.style.colorScheme).toBe('light dark');
      click(panelButton('Theme: system'));
      expect(host.style.colorScheme).toBe('light');
      expect(panel.style.colorScheme).toBe('light');
      settings.update({ theme: 'dark' });
      fixture.detectChanges();
      expect(host.style.colorScheme).toBe('dark');
      expect(panel.style.colorScheme).toBe('dark');
    });

    it('closes with Escape from anywhere inside', () => {
      render({ isOpen: true });
      press('Escape');
      expect(aside()).toBeNull();
      expect(settings.current().isOpen).toBe(false);
    });
  });

  describe('edge', () => {
    it('is a separator that can be focused and tells the size', () => {
      render({ isOpen: true });
      const attributes = (): Record<string, string | null> =>
        Object.fromEntries(
          ['role', 'tabindex', 'aria-label', 'aria-orientation', 'aria-valuenow'].map((name) => [
            name,
            handle().getAttribute(name),
          ]),
        );
      expect(attributes()).toEqual({
        role: 'separator',
        tabindex: '0',
        'aria-label': 'Resize',
        'aria-orientation': 'horizontal',
        'aria-valuenow': '420',
      });
      click(panelButton('Move to the right'));
      press('ArrowLeft');
      expect(attributes()).toMatchObject({
        'aria-orientation': 'vertical',
        'aria-valuenow': '444',
      });
    });

    describe('when dragged', () => {
      let captured: number[];

      beforeEach(() => {
        render({ isOpen: true });
        captured = [];
        handle().setPointerCapture = (pointerId) => captured.push(pointerId);
        handle().hasPointerCapture = (pointerId) => captured.includes(pointerId);
      });

      const pointer = (
        type: string,
        position: { clientX?: number; clientY?: number } = {},
        pointerId = 1,
        view: Window | null = window,
      ): void => {
        const event = new MouseEvent(type);
        const properties = { clientX: 0, clientY: 0, ...position, pointerId, view };
        for (const [name, value] of Object.entries(properties)) {
          Object.defineProperty(event, name, { value });
        }
        handle().dispatchEvent(event);
        fixture.detectChanges();
      };

      it('captures the pointer that pressed it, so that it can leave the edge', () => {
        pointer('pointerdown', {}, 7);
        expect(captured).toEqual([7]);
      });

      it('follows that pointer only', () => {
        pointer('pointerdown', {}, 7);
        pointer('pointermove', { clientY: window.innerHeight - 250 }, 8);
        expect(settings.current().size).toBe(420);
        pointer('pointermove', { clientY: window.innerHeight - 250 }, 7);
        expect(settings.current().size).toBe(250);
        expect(aside()!.style.getPropertyValue('--size')).toBe('250px');
        expect(handle().getAttribute('aria-valuenow')).toBe('250');
      });

      it('measures from the bottom or from the right, depending on the side', () => {
        pointer('pointerdown');
        pointer('pointermove', { clientX: 100, clientY: window.innerHeight - 300 });
        expect(settings.current().size).toBe(300);
        settings.update({ side: 'right' });
        pointer('pointermove', { clientX: window.innerWidth - 350, clientY: 100 });
        expect(settings.current().size).toBe(350);
      });

      it.each([
        [199, 200],
        [0, 200],
        [-50, 200],
        [200, 200],
        [201, 201],
      ])('does not let %d pixels become less than 200', (wanted, size) => {
        pointer('pointerdown');
        pointer('pointermove', { clientY: window.innerHeight - wanted });
        expect(settings.current().size).toBe(size);
      });

      it('keeps the size a whole number', () => {
        pointer('pointerdown');
        pointer('pointermove', { clientY: window.innerHeight - 300.4 });
        expect(settings.current().size).toBe(300);
        pointer('pointermove', { clientY: window.innerHeight - 300.5 });
        expect(settings.current().size).toBe(301);
      });

      it('ignores a pointer that belongs to no window', () => {
        pointer('pointerdown');
        pointer('pointermove', { clientY: 100 }, 1, null);
        expect(settings.current().size).toBe(420);
      });

      it('stores the size, so that it survives a reload', () => {
        pointer('pointerdown');
        pointer('pointermove', { clientY: window.innerHeight - 512 });
        expect(stored()).toMatchObject({ size: 512 });
      });
    });

    describe('with the keyboard', () => {
      it.each([
        ['bottom', 'ArrowUp', 444],
        ['bottom', 'ArrowDown', 396],
        ['right', 'ArrowLeft', 444],
        ['right', 'ArrowRight', 396],
      ] as const)('at the %s, %s changes the size to %d', (side, key, size) => {
        render({ isOpen: true, side });
        expect(press(key).defaultPrevented).toBe(true);
        expect(settings.current().size).toBe(size);
      });

      it.each([
        ['bottom', 'ArrowLeft'],
        ['bottom', 'ArrowRight'],
        ['right', 'ArrowUp'],
        ['right', 'ArrowDown'],
        ['bottom', 'Enter'],
        ['bottom', 'PageUp'],
        ['right', 'Home'],
      ] as const)('at the %s, %s is left alone', (side, key) => {
        render({ isOpen: true, side });
        expect(press(key).defaultPrevented).toBe(false);
        expect(settings.current().size).toBe(420);
      });

      it('grows without an upper limit, in steps of 24 pixels', () => {
        render({ isOpen: true });
        for (let step = 0; step < 100; step++) press('ArrowUp');
        expect(settings.current().size).toBe(420 + 100 * 24);
      });

      it('does not shrink below 200 pixels, and grows from there', () => {
        render({ isOpen: true, size: 210 });
        press('ArrowDown');
        press('ArrowDown');
        expect(settings.current().size).toBe(200);
        press('ArrowUp');
        expect(settings.current().size).toBe(224);
      });

      it('only listens to its own keys', () => {
        render({ isOpen: true });
        press('ArrowUp', panelButton('Close'));
        expect(settings.current().size).toBe(420);
      });
    });
  });
});
