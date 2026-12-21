import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { QUERY_STATUSES } from '../state/query-status';
import { StatusBadge } from './status-badge';

describe('StatusBadge', () => {
  let fixture: ComponentFixture<StatusBadge>;

  const render = (status: string): HTMLElement => {
    fixture = TestBed.createComponent(StatusBadge);
    fixture.componentRef.setInput('status', status);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  it.each([...QUERY_STATUSES, 'idle', 'pending', 'success'])(
    'names the status "%s", and marks it for the theme',
    (status) => {
      const host = render(status);
      expect(host.textContent).toBe(status);
      expect(host.dataset['status']).toBe(status);
    },
  );

  it('follows its status', () => {
    const host = render('fetching');
    fixture.componentRef.setInput('status', 'fresh');
    fixture.detectChanges();
    expect(host.textContent).toBe('fresh');
    expect(host.dataset['status']).toBe('fresh');
  });
});
