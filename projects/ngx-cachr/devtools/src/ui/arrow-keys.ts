import { Directive, ElementRef, inject } from '@angular/core';

/** Moves between the buttons of a list with the arrow keys. */
@Directive({
  selector: '[cachrArrowKeys]',
  host: {
    '(keydown.arrowdown)': 'move($event, 1)',
    '(keydown.arrowup)': 'move($event, -1)',
  },
})
export class ArrowKeys {
  readonly #host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected move(event: Event, step: 1 | -1): void {
    event.preventDefault(); // Focusing a button scrolls to it already
    const buttons = [...this.#host.querySelectorAll('button')];
    const index = buttons.indexOf(event.target as HTMLButtonElement) + step;
    if (index >= 0 && index < buttons.length) buttons[index].focus();
  }
}
