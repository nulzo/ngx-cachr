import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { CacheKey } from 'ngx-cachr';
import { QueryKey } from './query-key';

describe('QueryKey', () => {
  let fixture: ComponentFixture<QueryKey>;

  const render = (key: CacheKey): HTMLElement => {
    fixture = TestBed.createComponent(QueryKey);
    fixture.componentRef.setInput('key', key);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };
  const parts = (host: HTMLElement): string[] =>
    Array.from(host.querySelectorAll('span:not(.separator)'), (part) => part.textContent);
  const separators = (host: HTMLElement): Element[] =>
    Array.from(host.querySelectorAll('.separator'));

  it('shows a key of one part without a separator', () => {
    const host = render('user');
    expect(parts(host)).toEqual(['user']);
    expect(separators(host)).toEqual([]);
  });

  it('shows a key of several parts as a path', () => {
    const host = render(['posts', 7, { page: 1 }]);
    expect(parts(host)).toEqual(['posts', '7', '{"page":1}']);
    expect(separators(host)).toHaveLength(2);
    expect(host.textContent.replace(/\s+/g, ' ').trim()).toBe('posts / 7 / {"page":1}');
  });

  it('puts the separators between the parts', () => {
    const host = render(['a', 'b']);
    expect(Array.from(host.children, ({ className }) => className)).toEqual(['', 'separator', '']);
  });

  it('shows nothing for a key without parts', () => {
    expect(render([]).children).toHaveLength(0);
  });

  it('keeps equal parts apart', () => {
    expect(parts(render(['a', 'a', 'a']))).toEqual(['a', 'a', 'a']);
  });

  it('follows its key', () => {
    const host = render(['user', 1]);
    fixture.componentRef.setInput('key', ['user', 2, 'posts']);
    fixture.detectChanges();
    expect(parts(host)).toEqual(['user', '2', 'posts']);
    fixture.componentRef.setInput('key', 'version');
    fixture.detectChanges();
    expect(parts(host)).toEqual(['version']);
    expect(separators(host)).toEqual([]);
  });

  it('uses the font for code', () => {
    expect(render('user').classList.contains('mono')).toBe(true);
  });
});
