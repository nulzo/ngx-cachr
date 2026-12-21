import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ValueTree } from './value-tree';

/** The text of an element, with its parts separated by a space, as their layout does. */
function textOf(element: Element): string {
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (nodes.nextNode()) words.push(nodes.currentNode.nodeValue ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

interface Inputs {
  label?: string;
  editable?: boolean;
  expanded?: boolean;
}

describe('ValueTree', () => {
  let fixture: ComponentFixture<ValueTree>;
  let host: HTMLElement;
  let edits: unknown[];

  const render = (value: unknown, inputs: Inputs = {}): void => {
    fixture = TestBed.createComponent(ValueTree);
    host = fixture.nativeElement as HTMLElement;
    edits = [];
    fixture.componentInstance.edited.subscribe((edit) => edits.push(edit));
    update(value, inputs);
  };
  const update = (value: unknown, inputs: Inputs = {}): void => {
    fixture.componentRef.setInput('value', value);
    for (const [name, input] of Object.entries(inputs)) fixture.componentRef.setInput(name, input);
    fixture.detectChanges();
  };

  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(host.querySelectorAll<T>(selector));
  const texts = (selector: string): string[] => all(selector).map(textOf);
  /** A part that can be opened, or a leaf that can be edited. */
  const button = (name: string): HTMLButtonElement => {
    const found = all<HTMLButtonElement>('button').find((item) => textOf(item) === name);
    if (!found) throw new Error(`No button "${name}" in: ${texts('button').join(' | ')}`);
    return found;
  };
  const click = (name: string): void => {
    button(name).click();
    fixture.detectChanges();
  };
  const field = (): HTMLInputElement => all<HTMLInputElement>('input')[0];
  const enter = (value: string, key = 'Enter'): void => {
    const input = field();
    input.value = value;
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    fixture.detectChanges();
  };
  /** Opens the field of a leaf, replaces its content and presses a key. */
  const edit = (leaf: string, value: string, key = 'Enter'): void => {
    click(leaf);
    enter(value, key);
  };

  describe('a leaf', () => {
    it.each([
      ['text', '"text"', 'string'],
      ['', '""', 'string'],
      [42, '42', 'number'],
      [NaN, 'NaN', 'number'],
      [true, 'true', 'boolean'],
      [null, 'null', 'object'],
      [undefined, 'undefined', 'undefined'],
      [10n, '10n', 'bigint'],
      [Symbol('id'), 'Symbol(id)', 'symbol'],
      [new Date(0), '1970-01-01T00:00:00.000Z', 'object'],
      [new Date(NaN), 'Invalid Date', 'object'],
      [function load() {}, 'ƒ load()', 'function'],
    ])('shows %s by its text and type', (value, text, type) => {
      render(value);
      const [leaf] = all('.leaf > span');
      expect(leaf.textContent).toBe(text);
      expect(leaf.className).toBe(type);
      expect(all('button')).toEqual([]);
    });

    it('shows text in full, unlike the summary of a part', () => {
      const long = 'x'.repeat(500);
      render(long);
      expect(textOf(host)).toBe(`"${long}"`);
      render({ long });
      expect(textOf(host)).toBe('1 key');
    });

    it('escapes text, so that line breaks and quotes can be told apart', () => {
      render('a\n"b"');
      expect(textOf(host)).toBe('"a\\n\\"b\\""');
    });

    it('has a label only if it was given one', () => {
      render(1);
      expect(all('.label')).toEqual([]);
      update(1, { label: 'count' });
      expect(texts('.label')).toEqual(['count']);
      expect(textOf(host)).toBe('count 1');
    });

    it('follows its value', () => {
      render(1);
      update('one');
      expect(textOf(host)).toBe('"one"');
      expect(all('.leaf > span')[0].className).toBe('string');
    });
  });

  describe('a value with parts', () => {
    it('is closed at first, and summarized', () => {
      render({ name: 'Ada', tags: ['a', 'b'] }, { label: 'user' });
      expect(texts('button')).toEqual(['user 2 keys']);
      expect(button('user 2 keys').getAttribute('aria-expanded')).toBe('false');
      expect(all('ul, cachr-value-tree')).toEqual([]);
    });

    it('opens and closes with a click', () => {
      render(['a', 'b']);
      click('2 items');
      expect(button('2 items').getAttribute('aria-expanded')).toBe('true');
      expect(texts('li')).toEqual(['0 "a"', '1 "b"']);
      click('2 items');
      expect(button('2 items').getAttribute('aria-expanded')).toBe('false');
      expect(all('ul, li')).toEqual([]);
    });

    it('can start open, with its parts closed', () => {
      render({ user: { name: 'Ada' }, tags: ['a'] }, { expanded: true });
      expect(texts('li')).toEqual(['user 1 key', 'tags 1 item']);
      expect(all('li li')).toEqual([]);
    });

    it('opens and closes when told to, whatever was clicked before', () => {
      render([1], { expanded: true });
      click('1 item');
      expect(all('li')).toEqual([]);
      update([1], { expanded: false });
      update([1], { expanded: true });
      expect(all('li')).toHaveLength(1);
      update([1], { expanded: false });
      expect(all('li')).toEqual([]);
    });

    it('opens level by level', () => {
      render({ a: { b: { c: 'deep' } } });
      click('1 key');
      click('a 1 key');
      click('b 1 key');
      expect(texts('li li li')).toEqual(['c "deep"']);
    });

    it.each([
      ['a list', ['x', 'y'], '2 items', ['0 "x"', '1 "y"']],
      ['an object', { a: 1, b: null }, '2 keys', ['a 1', 'b null']],
      ['a set', new Set(['x']), 'Set of 1 item', ['0 "x"']],
      [
        'a map',
        new Map<unknown, unknown>([
          ['a', 1],
          [{ id: 1 }, 2],
        ]),
        'Map of 2 items',
        ['"a" 1', '1 key 2'],
      ],
      [
        'an error',
        new TypeError('broken'),
        'TypeError: broken',
        ['name "TypeError"', 'message "broken"'],
      ],
      [
        'an object without a prototype',
        Object.assign(Object.create(null), { a: 1 }),
        '1 key',
        ['a 1'],
      ],
    ])('shows the parts of %s', (_, value, summary, parts) => {
      render(value);
      click(summary);
      expect(texts('li')).toEqual(parts);
    });

    it('can be empty', () => {
      render([], { expanded: true });
      expect(texts('button')).toEqual(['0 items']);
      expect(all('ul')).toHaveLength(1);
      expect(all('li')).toEqual([]);
    });

    it('stays open when its value is replaced, and so do its parts', () => {
      render({ user: { name: 'Ada' }, tags: ['a'] }, { expanded: true });
      click('user 1 key');
      update({ user: { name: 'Grace', age: 36 }, tags: ['a'] });
      expect(texts('li li')).toEqual(['name "Grace"', 'age 36']);
    });

    it('turns into a leaf, and back', () => {
      render([1], { expanded: true });
      update(null);
      expect(textOf(host)).toBe('null');
      expect(all('button')).toEqual([]);
      update([2]);
      expect(texts('li')).toEqual(['0 2']);
    });

    it('can contain itself', () => {
      const node: { name: string; self?: unknown } = { name: 'loop' };
      node.self = node;
      render(node);
      click('2 keys');
      for (let depth = 0; depth < 2; depth++) {
        all('button').at(-1)!.click(); // The innermost "self"
        fixture.detectChanges();
      }
      expect(texts('li li li')).toEqual(['name "loop"', 'self 2 keys']);
    });
  });

  describe('a long list', () => {
    const list = (length: number): number[] => Array.from({ length }, (_, index) => index);

    it('renders nothing while it is closed', () => {
      render(list(100_000));
      expect(texts('button')).toEqual(['100000 items']);
      expect(all('li, cachr-value-tree')).toEqual([]);
    });

    it('renders a hundred items at first, however long it is', () => {
      render(list(100_000), { expanded: true });
      expect(all('li')).toHaveLength(100);
      expect(texts('.more')).toEqual(['Show more (100 of 100000)']);
    });

    it('does not offer more than there is', () => {
      render(list(100), { expanded: true });
      expect(all('li')).toHaveLength(100);
      expect(all('.more')).toEqual([]);
      update(list(101));
      click('Show more (100 of 101)');
      expect(all('li')).toHaveLength(101);
      expect(all('.more')).toEqual([]);
    });

    it('hides the offer together with the items', () => {
      render(list(150), { expanded: true });
      click('150 items');
      expect(all('.more')).toEqual([]);
    });

    it('keeps what was shown when the list changes', () => {
      render(list(250), { expanded: true });
      click('Show more (100 of 250)');
      update(list(300));
      expect(all('li')).toHaveLength(200);
      expect(texts('.more')).toEqual(['Show more (200 of 300)']);
    });

    it('counts the parts of each level on their own', () => {
      render({ numbers: list(120), more: list(120) }, { expanded: true });
      click('numbers 120 items');
      click('more 120 items');
      click('Show more (100 of 120)');
      expect(all('li li')).toHaveLength(220);
      expect(texts('.more')).toEqual(['Show more (100 of 120)']);
    });
  });

  describe('editing', () => {
    it('is off unless asked for', () => {
      render({ name: 'Ada', age: 36, admin: true }, { expanded: true });
      expect(all('button[title=Edit]')).toEqual([]);
    });

    it('is offered for text, numbers and booleans only', () => {
      const value = {
        text: 'a',
        number: 1,
        boolean: true,
        nothing: null,
        missing: undefined,
        big: 1n,
        date: new Date(0),
        run: () => 1,
      };
      render(value, { editable: true, expanded: true });
      expect(texts('button[title=Edit]')).toEqual(['"a"', '1', 'true']);
      expect(all('button[title=Edit]').map(({ className }) => className)).toEqual([
        'string',
        'number',
        'boolean',
      ]);
    });

    it('flips a boolean right away', () => {
      render(true, { editable: true });
      click('true');
      expect(edits).toEqual([false]);
      expect(all('input')).toEqual([]);
      update(false);
      click('false');
      expect(edits).toEqual([false, true]);
    });

    it('opens a field with the text, selected and without quotes', () => {
      render('Ada', { editable: true, label: 'name' });
      click('"Ada"');
      const input = field();
      expect(input.type).toBe('text');
      expect(input.value).toBe('Ada');
      expect(input.getAttribute('aria-label')).toBe('New value of name');
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
      expect(all('button')).toEqual([]);
    });

    it('opens a field for numbers that accepts fractions', () => {
      render(36, { editable: true });
      click('36');
      const input = field();
      expect(input.type).toBe('number');
      expect(input.step).toBe('any');
      expect(input.value).toBe('36');
      expect(input.getAttribute('aria-label')).toBe('New value of the data');
    });

    it('takes the new text with Enter', () => {
      render('Ada', { editable: true });
      edit('"Ada"', 'Grace');
      expect(edits).toEqual(['Grace']);
      expect(all('input')).toEqual([]);
    });

    it('takes the new text when the field loses the focus', () => {
      render('Ada', { editable: true });
      click('"Ada"');
      field().value = 'Grace';
      field().dispatchEvent(new Event('blur'));
      fixture.detectChanges();
      expect(edits).toEqual(['Grace']);
      expect(all('input')).toEqual([]);
    });

    it('takes the new text once, though closing the field takes its focus', () => {
      render('Ada', { editable: true });
      click('"Ada"');
      const input = field();
      enter('Grace');
      input.dispatchEvent(new Event('blur'));
      expect(edits).toEqual(['Grace']);
    });

    it('shows the old value until it is given the new one', () => {
      render('Ada', { editable: true });
      edit('"Ada"', 'Grace');
      expect(texts('button')).toEqual(['"Ada"']);
      update('Grace');
      expect(texts('button')).toEqual(['"Grace"']);
    });

    it('drops the new text with Escape, and keeps the key to itself', () => {
      render('Ada', { editable: true });
      const escaped = vi.fn();
      host.addEventListener('keydown', escaped);
      edit('"Ada"', 'Grace', 'Escape');
      expect(edits).toEqual([]);
      expect(all('input')).toEqual([]);
      expect(escaped).not.toHaveBeenCalled();
      click('"Ada"');
      expect(field().value).toBe('Ada');
    });

    it('lets other keys through', () => {
      render('Ada', { editable: true });
      const pressed = vi.fn();
      host.addEventListener('keydown', pressed);
      edit('"Ada"', 'Grace', 'a');
      expect(pressed).toHaveBeenCalledTimes(1);
      expect(all('input')).toHaveLength(1);
      expect(edits).toEqual([]);
    });

    it('reports nothing if nothing changed', () => {
      render('Ada', { editable: true });
      edit('"Ada"', 'Ada');
      update(36);
      edit('36', '36.0');
      expect(edits).toEqual([]);
      expect(all('input')).toEqual([]);
    });

    it.each([
      ['37.5', 37.5],
      ['-2', -2],
      ['0', 0],
      ['1e3', 1000],
    ])('reads "%s" as a number', (typed, expected) => {
      render(36, { editable: true });
      edit('36', typed);
      expect(edits).toEqual([expected]);
    });

    it.each(['', 'abc', '1,5', '--1'])('ignores "%s" for a number', (typed) => {
      render(36, { editable: true });
      edit('36', typed);
      expect(edits).toEqual([]);
      expect(texts('button')).toEqual(['36']);
    });

    it('keeps text that looks like a number as text', () => {
      render('5', { editable: true });
      edit('"5"', '6');
      expect(edits).toEqual(['6']);
    });

    it('can empty a text, or fill an empty one', () => {
      render('Ada', { editable: true });
      edit('"Ada"', '');
      update('');
      edit('""', ' ');
      expect(edits).toEqual(['', ' ']);
    });

    it('replaces a part of a list', () => {
      const list = ['a', 'b', 'c'];
      render(list, { editable: true, expanded: true });
      edit('"b"', 'B');
      expect(edits).toEqual([['a', 'B', 'c']]);
      expect(list).toEqual(['a', 'b', 'c']);
    });

    it('replaces a part deep inside, and copies only what leads to it', () => {
      const value = { user: { name: 'Ada', tags: ['a', 'b'] }, settings: { dark: true } };
      render(value, { editable: true, expanded: true });
      click('user 2 keys');
      click('tags 2 items');
      edit('"b"', 'c');
      expect(edits).toEqual([
        { user: { name: 'Ada', tags: ['a', 'c'] }, settings: { dark: true } },
      ]);
      const [edited] = edits as (typeof value)[];
      expect(edited.settings).toBe(value.settings);
      expect(edited.user).not.toBe(value.user);
      expect(value.user.tags).toEqual(['a', 'b']);
    });

    it('flips a boolean inside of a list of objects', () => {
      render([{ done: false }, { done: false }], { editable: true, expanded: true });
      click('1 1 key');
      click('false');
      expect(edits).toEqual([[{ done: false }, { done: true }]]);
    });

    it.each<[string, unknown]>([
      ['a map', new Map([['a', 1]])],
      ['a set', new Set(['a'])],
      ['an error', new Error('broken')],
      [
        'an instance of a class',
        new (class User {
          name = 'Ada';
        })(),
      ],
    ])('is not offered for the parts of %s, which a copy would not preserve', (_, value) => {
      render(value, { editable: true, expanded: true });
      expect(all('li')).not.toEqual([]);
      expect(all('button[title=Edit]')).toEqual([]);
    });

    it('is not offered below a part that cannot be copied either', () => {
      render(
        { lookup: new Map([['a', { deep: 1 }]]), plain: { deep: 1 } },
        {
          editable: true,
          expanded: true,
        },
      );
      click('lookup Map of 1 item');
      click('"a" 1 key');
      expect(all('button[title=Edit]')).toEqual([]);
      click('plain 1 key');
      expect(texts('button[title=Edit]')).toEqual(['1']);
    });

    it('can be turned off again', () => {
      render({ a: 1 }, { editable: true, expanded: true });
      update({ a: 1 }, { editable: false });
      expect(all('button[title=Edit]')).toEqual([]);
      expect(texts('li')).toEqual(['a 1']);
    });
  });
});
