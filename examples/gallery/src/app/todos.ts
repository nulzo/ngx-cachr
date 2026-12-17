import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { CacheClient, injectMutation, injectQuery } from 'ngx-cachr';
import { firstValueFrom } from 'rxjs';
import { send } from './send';

export interface Todo {
  id: number;
  title: string;
  done: boolean;
}

@Component({
  selector: 'app-todos',
  template: `
    <form (submit)="$event.preventDefault(); add.mutate(title.value); title.value = ''">
      <input #title required placeholder="What needs to be done?" aria-label="New todo" />
      <button>Add</button>
    </form>

    <ul>
      @for (todo of todos.data(); track todo.id) {
        <li>
          <label>
            <input
              type="checkbox"
              [checked]="todo.done"
              [disabled]="todo.id < 0"
              (change)="toggle.mutate(todo)"
            />
            {{ todo.title }}
          </label>
          <button
            [disabled]="todo.id < 0"
            (click)="remove.mutate(todo)"
            [attr.aria-label]="'Remove ' + todo.title"
          >
            ×
          </button>
        </li>
      } @empty {
        <li>{{ todos.isPending() ? 'Loading...' : 'Nothing to do' }}</li>
      }
    </ul>

    @if (add.error() || toggle.error() || remove.error()) {
      <p role="alert">That did not work, so the change was undone.</p>
    }
  `,
})
export default class Todos {
  private readonly http = inject(HttpClient);
  private readonly client = inject(CacheClient);
  private running = 0;

  protected readonly todos = injectQuery({
    key: 'todos',
    loader: ({ abortSignal }) => send(this.http.get<Todo[]>('/api/todos'), abortSignal),
  });

  protected readonly add = injectMutation({
    name: 'add todo',
    mutator: (title: string) =>
      firstValueFrom(this.http.post('/api/todos', { title, done: false })),
    ...this.optimistic((todos, title: string) => [
      ...todos,
      { id: -Date.now(), title, done: false }, // Negative until the server assigns the real one
    ]),
  });

  protected readonly toggle = injectMutation({
    name: 'toggle todo',
    mutator: ({ id, done }: Todo) =>
      firstValueFrom(this.http.patch(`/api/todos/${id}`, { done: !done })),
    ...this.optimistic((todos, { id, done }: Todo) =>
      todos.map((todo) => (todo.id === id ? { ...todo, done: !done } : todo)),
    ),
  });

  protected readonly remove = injectMutation({
    name: 'remove todo',
    mutator: ({ id }: Todo) => firstValueFrom(this.http.delete(`/api/todos/${id}`)),
    ...this.optimistic((todos, { id }: Todo) => todos.filter((todo) => todo.id !== id)),
  });

  /** Options for a mutation that shows its effect on the list before the server confirms it. */
  private optimistic<V>(update: (todos: Todo[], variables: V) => Todo[]) {
    return {
      scope: 'todos', // One after another, in the order of the clicks
      onMutate: (variables: V) => {
        this.running++;
        const previous = this.client.getData<Todo[]>('todos');
        if (previous) this.client.setData('todos', update(previous, variables));
        return previous;
      },
      onError: (_error: unknown, _variables: V, previous: Todo[] | undefined) => {
        if (previous) this.client.setData('todos', previous);
      },
      onSettled: () => {
        this.running--;
        // Refetching earlier would hide the changes that are still waiting
        if (this.running === 0) void this.client.invalidate('todos');
      },
    };
  }
}
