import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ValueSection } from './value-section';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

describe('ValueSection', () => {
  let fixture: ComponentFixture<ValueSection>;
  let host: HTMLElement;

  const render = (value: unknown, editable = false): void => {
    fixture = TestBed.createComponent(ValueSection);
    host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('heading', 'Data');
    fixture.componentRef.setInput('editable', editable);
    update(value);
  };
  const update = (value: unknown): void => {
    fixture.componentRef.setInput('value', value);
    fixture.detectChanges();
  };
  const texts = (selector: string): string[] => Array.from(host.querySelectorAll(selector), textOf);
  const buttons = (): string[] => texts('.heading button');

  it('shows the value below its heading, with the first level open', () => {
    render({ user: { name: 'Ada' }, count: 2 });
    expect(texts('h3')).toEqual(['Data']);
    expect(texts('li')).toEqual(['user 1 key', 'count 2']);
    expect(host.classList.contains('section')).toBe(true);
  });

  it('follows its heading and its value', () => {
    render(1);
    fixture.componentRef.setInput('heading', 'Result');
    update('done');
    expect(texts('h3')).toEqual(['Result']);
    expect(textOf(host.querySelector('cachr-value-tree')!)).toBe('"done"');
  });

  it('does not let the value be edited unless told to', () => {
    render({ count: 2 });
    expect(texts('button[title=Edit]')).toEqual([]);
    fixture.componentRef.setInput('editable', true);
    fixture.detectChanges();
    expect(texts('button[title=Edit]')).toEqual(['2']);
  });

  it('passes on the whole value after a part of it was edited', () => {
    render({ done: false, other: 1 }, true);
    const edits: unknown[] = [];
    fixture.componentInstance.edited.subscribe((edit) => edits.push(edit));
    host.querySelector<HTMLButtonElement>('button[title=Edit]')!.click();
    expect(edits).toEqual([{ done: true, other: 1 }]);
  });

  it('cannot copy where the browser has no clipboard, such as on plain HTTP', () => {
    render({ a: 1 });
    expect(buttons()).toEqual([]);
  });

  describe('with a clipboard', () => {
    let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

    beforeEach(() => {
      writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    });

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'clipboard');
    });

    const copy = async (): Promise<void> => {
      host.querySelector<HTMLButtonElement>('.heading button')!.click();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
    };

    it('copies the value as indented JSON, and says so', async () => {
      render({ user: { name: 'Ada' }, tags: ['a'] });
      expect(buttons()).toEqual(['Copy']);
      await copy();
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        '{\n  "user": {\n    "name": "Ada"\n  },\n  "tags": [\n    "a"\n  ]\n}',
      );
      expect(buttons()).toEqual(['Copied']);
    });

    it.each([
      [null, 'null'],
      [0, '0'],
      ['', '""'],
      [false, 'false'],
      [[], '[]'],
    ])('can copy %j', async (value, json) => {
      render(value);
      await copy();
      expect(writeText).toHaveBeenCalledExactlyOnceWith(json);
      expect(buttons()).toEqual(['Copied']);
    });

    it('offers to copy again once the value has changed', async () => {
      render({ count: 1 });
      await copy();
      update({ count: 2 });
      expect(buttons()).toEqual(['Copy']);
      await copy();
      expect(writeText).toHaveBeenLastCalledWith('{\n  "count": 2\n}');
      expect(buttons()).toEqual(['Copied']);
    });

    it('still says that it was copied when an equal value arrives', async () => {
      render({ count: 1 });
      await copy();
      update({ count: 1 });
      expect(buttons()).toEqual(['Copied']);
    });

    it('keeps offering to copy if the browser refuses', async () => {
      writeText.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
      render({ count: 1 });
      await copy();
      expect(buttons()).toEqual(['Copy']);
      await copy();
      expect(buttons()).toEqual(['Copied']);
    });

    it.each([
      ['nothing', undefined],
      ['a function', (): number => 1],
      ['a symbol', Symbol('s')],
      ['a big integer', { big: 1n }],
    ])('does not offer to copy %s, which JSON cannot express', (_, value) => {
      render(value);
      expect(buttons()).toEqual([]);
    });

    it('does not offer to copy a value that contains itself', () => {
      const node: { self?: unknown } = {};
      node.self = node;
      render(node);
      expect(buttons()).toEqual([]);
      expect(texts('li')).toEqual(['self 1 key']);
    });
  });
});
