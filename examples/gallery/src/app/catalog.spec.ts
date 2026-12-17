import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { CacheClient, provideNgxCachr } from 'ngx-cachr';
import Catalog from './catalog';

describe('Catalog', () => {
  const page = { items: [{ id: 'lamp', name: 'Lamp', price: 20 }] };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNgxCachr({ defaults: { retry: false } }), // Let failures show immediately
      ],
    });
  });

  it('shows the products', async () => {
    const fixture = TestBed.createComponent(Catalog);
    TestBed.inject(HttpTestingController).expectOne('/api/products?page=1').flush(page);
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Lamp');
  });

  it('shows an error', async () => {
    const fixture = TestBed.createComponent(Catalog);
    TestBed.inject(HttpTestingController)
      .expectOne('/api/products?page=1')
      .flush(null, { status: 500, statusText: 'Server error' });
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Could not load');
  });

  it('shows cached products without a request', async () => {
    TestBed.inject(CacheClient).setData(['products', 'page', 1], page);
    const fixture = TestBed.createComponent(Catalog);
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Lamp');
    TestBed.inject(HttpTestingController).verify();
  });
});
