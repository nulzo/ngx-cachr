import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet, type Routes } from '@angular/router';
import { FakeServer } from './fake-server';

export const routes: Routes = [
  { path: 'hello-world', title: 'Hello world', loadComponent: () => import('./hello-world') },
  { path: 'catalog', title: 'Catalog', loadComponent: () => import('./catalog') },
  { path: 'search', title: 'Search', loadComponent: () => import('./search') },
  { path: 'pages', title: 'Pages', loadComponent: () => import('./pages') },
  { path: 'feed', title: 'Infinite scroll', loadComponent: () => import('./feed') },
  { path: 'todos', title: 'Todos', loadComponent: () => import('./todos') },
  { path: 'export-job', title: 'Polling', loadComponent: () => import('./export-job') },
  { path: 'account', title: 'Account', loadComponent: () => import('./account') },
  { path: 'devtools', title: 'Developer tools', loadComponent: () => import('./devtools') },
  { path: '**', redirectTo: 'hello-world' },
];

@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    @if (!isEmbedded) {
      <nav>
        @for (example of examples; track example.path) {
          <a [routerLink]="example.path" routerLinkActive="active">{{ example.title }}</a>
        }
      </nav>
    }
    <main><router-outlet /></main>
    <label>
      <input
        #failing
        type="checkbox"
        [checked]="server.failing()"
        (change)="server.failing.set(failing.checked)"
      />
      Let the server fail
    </label>
  `,
})
export class App {
  protected readonly server = inject(FakeServer);
  protected readonly examples = routes.filter((route) => route.title);
  /** The docs show single examples in a frame. */
  protected readonly isEmbedded = window.self !== window.top;
}
