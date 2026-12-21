import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Icon } from './icon';

const NAMES = [
  'bottom',
  'clear',
  'close',
  'copy',
  'dark',
  'layers',
  'light',
  'refresh',
  'right',
  'search',
  'system',
] as const;

describe('Icon', () => {
  const render = (name: (typeof NAMES)[number]): ComponentFixture<Icon> => {
    const fixture = TestBed.createComponent(Icon);
    fixture.componentRef.setInput('name', name);
    fixture.detectChanges();
    return fixture;
  };
  const element = (fixture: ComponentFixture<Icon>): HTMLElement =>
    fixture.nativeElement as HTMLElement;
  const pathOf = (fixture: ComponentFixture<Icon>): string | null =>
    element(fixture).querySelector('path')!.getAttribute('d');

  it.each(NAMES)('draws "%s"', (name) => {
    expect(pathOf(render(name))).toMatch(/^M[\d .a-zA-Z-]+$/);
  });

  it('draws every icon differently', () => {
    const paths = NAMES.map((name) => pathOf(render(name)));
    expect(new Set(paths).size).toBe(NAMES.length);
  });

  it('is a single path on a grid of 16 pixels', () => {
    const svg = element(render('copy')).querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 16 16');
    expect(svg.getAttribute('width')).toBe('16');
    expect(svg.getAttribute('height')).toBe('16');
    expect(svg.querySelectorAll('*')).toHaveLength(1);
  });

  it('is hidden from screen readers, because its button has a label', () => {
    expect(element(render('close')).getAttribute('aria-hidden')).toBe('true');
  });

  it('follows its name', () => {
    const fixture = render('light');
    const before = pathOf(fixture);
    fixture.componentRef.setInput('name', 'dark');
    fixture.detectChanges();
    expect(pathOf(fixture)).not.toBe(before);
    expect(pathOf(fixture)).toBe(pathOf(render('dark')));
  });
});
