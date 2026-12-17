import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { childrenOf, isEditable, preview, withChild } from '../state/inspect';

const CHUNK_SIZE = 100;

/** Shows a value of any kind. Its parts are only rendered once it is expanded. */
@Component({
  selector: 'cachr-value-tree',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mono' },
  templateUrl: './value-tree.html',
  styleUrl: './value-tree.css',
})
export class ValueTree {
  readonly label = input<string>();
  readonly value = input.required<unknown>();
  readonly editable = input(false);
  readonly expanded = input(false);
  /** The new value, after this one or a part of it was edited. */
  readonly edited = output<unknown>();

  protected readonly isExpanded = linkedSignal(() => this.expanded());
  protected readonly isEditing = signal(false);
  protected readonly limit = signal(CHUNK_SIZE);

  protected readonly type = computed(() => typeof this.value());
  protected readonly children = computed(() => childrenOf(this.value()));
  protected readonly visible = computed(() => this.children()?.slice(0, this.limit()) ?? []);
  protected readonly canEditChildren = computed(() => this.editable() && isEditable(this.value()));
  protected readonly canEdit = computed(
    () => this.editable() && ['string', 'number', 'boolean'].includes(this.type()),
  );
  /** Other than in a preview, strings are shown in full. */
  protected readonly text = computed(() => {
    const value = this.value();
    return typeof value === 'string' ? JSON.stringify(value) : preview(value);
  });

  private readonly editor = viewChild<ElementRef<HTMLInputElement>>('editor');

  constructor() {
    afterRenderEffect(() => {
      const editor = this.editor()?.nativeElement;
      editor?.focus();
      editor?.select();
    });
  }

  protected showMore(): void {
    this.limit.update((limit) => limit + CHUNK_SIZE);
  }

  protected edit(): void {
    const value = this.value();
    if (typeof value === 'boolean') this.edited.emit(!value);
    else this.isEditing.set(true);
  }

  protected commit(editor: HTMLInputElement): void {
    // Closing the editor makes it lose the focus, which calls this again.
    if (!this.isEditing()) return;
    this.isEditing.set(false);
    const next = this.type() === 'number' ? editor.valueAsNumber : editor.value;
    if (next !== this.value() && !Number.isNaN(next)) this.edited.emit(next);
  }

  protected cancel(event: Event): void {
    event.stopPropagation(); // Escape also closes the panel
    this.isEditing.set(false);
  }

  protected replaceChild(key: string | number, child: unknown): void {
    const value = this.value();
    if (isEditable(value)) this.edited.emit(withChild(value, key, child));
  }
}
