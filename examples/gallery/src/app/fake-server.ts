import {
  HttpErrorResponse,
  HttpResponse,
  type HttpInterceptorFn,
  type HttpRequest,
} from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { of, switchMap, throwError, timer } from 'rxjs';
import type { Job } from './export-job';
import type { Product, ProductPage } from './product-queries';
import type { Todo } from './todos';

export const LATENCY = 400;
const PAGE_SIZE = 8;
const EXPORT_DURATION = 4000;

/** Answers the requests of the examples from memory. */
@Injectable({ providedIn: 'root' })
export class FakeServer {
  readonly failing = signal(false);

  private readonly products = createProducts();
  private todos: Todo[] = [
    { id: 1, title: 'Read the docs', done: true },
    { id: 2, title: 'Try the examples', done: false },
  ];

  handle({ method, url, params, body }: HttpRequest<unknown>): unknown {
    const [resource, id = ''] = url.replace('/api/', '').split('/');
    switch (`${method} ${resource}`) {
      case 'GET products':
        return id ? this.products.find((product) => product.id === id) : this.findProducts(params);
      case 'GET todos':
        return this.todos;
      case 'POST todos':
        this.todos = [...this.todos, { ...(body as Todo), id: Date.now() }];
        return null;
      case 'PATCH todos':
        this.todos = this.todos.map((todo) =>
          todo.id === Number(id) ? { ...todo, ...(body as Partial<Todo>) } : todo,
        );
        return null;
      case 'DELETE todos':
        this.todos = this.todos.filter((todo) => todo.id !== Number(id));
        return null;
      case 'POST exports':
        return { id: String(Date.now()), progress: 0 } satisfies Job;
      case 'GET exports': {
        const progress = ((Date.now() - Number(id)) / EXPORT_DURATION) * 100;
        return { id, progress: Math.min(Math.round(progress), 100) } satisfies Job;
      }
      case 'GET profile':
        return { name: id, loadedAt: Date.now() };
      default:
        throw new Error(`The fake server does not know ${method} ${url}`);
    }
  }

  private findProducts(params: HttpRequest<unknown>['params']): ProductPage {
    const search = params.get('search')?.toLowerCase() ?? '';
    const page = Number(params.get('page') ?? 1);
    const matches = this.products.filter(({ name }) => name.toLowerCase().includes(search));
    return {
      items: matches
        .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
        .map(({ id, name, price }) => ({ id, name, price })),
      nextPage: page * PAGE_SIZE < matches.length ? page + 1 : undefined,
    };
  }
}

export const fakeServerInterceptor: HttpInterceptorFn = (request) => {
  const server = inject(FakeServer);
  return timer(LATENCY).pipe(
    switchMap(() =>
      server.failing()
        ? throwError(() => new HttpErrorResponse({ status: 500, url: request.url }))
        : of(new HttpResponse({ status: 200, body: server.handle(request) })),
    ),
  );
};

function createProducts(): Product[] {
  const colors = ['Red', 'Green', 'Blue', 'Black', 'White'];
  const things = ['Lamp', 'Chair', 'Desk', 'Shelf', 'Clock', 'Rug'];
  return colors.flatMap((color, i) =>
    things.map((thing, j) => ({
      id: `${color}-${thing}`.toLowerCase(),
      name: `${color} ${thing}`,
      price: 20 + i * 7 + j * 13,
      description: `A ${thing.toLowerCase()} in ${color.toLowerCase()}, made to last.`,
    })),
  );
}
