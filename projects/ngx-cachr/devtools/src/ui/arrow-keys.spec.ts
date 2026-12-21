import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ArrowKeys } from './arrow-keys';

@Component({
  imports: [ArrowKeys],
  template: `
    <button type="button">before</button>
    <ul cachrArrowKeys>
      <li><input aria-label="field" /></li>
      @for (name of names(); track name) {
        <li>
          <span
            ><button type="button">{{ name }}</button></span
          >
        </li>
      }
    </ul>
    <button type="button">after</button>
  `,
})
class Host {
  readonly names = signal(['a', 'b', 'c']);
}

describe('ArrowKeys', () => {
  let fixture: ComponentFixture<Host>;
  let host: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    host = fixture.nativeElement as HTMLElement;
  });

  const button = (name: string): HTMLButtonElement =>
    Array.from(host.querySelectorAll('button')).find((item) => item.textContent === name)!;
  const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    document.activeElement!.dispatchEvent(event);
    return event;
  };
  const focused = (): string | null | undefined => document.activeElement?.textContent;

  it('moves down and up through the buttons of the list', () => {
    button('a').focus();
    press('ArrowDown');
    expect(focused()).toBe('b');
    press('ArrowDown');
    expect(focused()).toBe('c');
    press('ArrowUp');
    press('ArrowUp');
    expect(focused()).toBe('a');
  });

  it('stops at both ends, and never leaves the list', () => {
    button('a').focus();
    press('ArrowUp');
    expect(focused()).toBe('a');
    button('c').focus();
    press('ArrowDown');
    expect(focused()).toBe('c');
  });

  it('keeps the page from scrolling, also at the ends', () => {
    button('a').focus();
    expect(press('ArrowUp').defaultPrevented).toBe(true);
    expect(press('ArrowDown').defaultPrevented).toBe(true);
  });

  it.each(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' ', 'Tab'])(
    'leaves the key "%s" alone',
    (key) => {
      button('b').focus();
      expect(press(key).defaultPrevented).toBe(false);
      expect(focused()).toBe('b');
    },
  );

  it('ignores the buttons around the list', () => {
    button('before').focus();
    expect(press('ArrowDown').defaultPrevented).toBe(false);
    expect(focused()).toBe('before');
    button('after').focus();
    press('ArrowUp');
    expect(focused()).toBe('after');
  });

  it('enters the list from something else in it', () => {
    const field = host.querySelector('input')!;
    field.focus();
    press('ArrowUp');
    expect(document.activeElement).toBe(field);
    press('ArrowDown');
    expect(focused()).toBe('a');
  });

  it('knows the buttons that were added or removed in the meantime', () => {
    button('a').focus();
    fixture.componentInstance.names.set(['a', 'b', 'c', 'd']);
    fixture.detectChanges();
    for (let i = 0; i < 5; i++) press('ArrowDown');
    expect(focused()).toBe('d');
    button('a').focus();
    fixture.componentInstance.names.set(['a', 'b']);
    fixture.detectChanges();
    for (let i = 0; i < 5; i++) press('ArrowDown');
    expect(focused()).toBe('b');
  });

  it('has nothing to do in an empty list', () => {
    fixture.componentInstance.names.set([]);
    fixture.detectChanges();
    host.querySelector('input')!.focus();
    expect(() => press('ArrowDown')).not.toThrow();
    expect(document.activeElement).toBe(host.querySelector('input'));
  });
});
