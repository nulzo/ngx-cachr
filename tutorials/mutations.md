# Mutations and optimistic updates

A query reads data, a mutation changes it. This tutorial renames a user, first the simple way and then optimistically.

## Change, then refetch

```typescript
// user-name.ts
import { Component, inject } from '@angular/core';
import { CacheClient, injectMutation, injectQuery } from 'ngx-cachr';
import { UserApi } from './user-api';

@Component({
  selector: 'app-user-name',
  template: `
    <p>{{ user.data()?.name }}</p>

    <input #name [value]="user.data()?.name ?? ''" />
    <button (click)="rename.mutate(name.value)" [disabled]="rename.isPending()">Save</button>

    @if (rename.error()) {
      <p>Could not save the name.</p>
    }
  `,
})
export class UserName {
  private readonly api = inject(UserApi);
  private readonly client = inject(CacheClient);

  protected readonly user = injectQuery({
    key: 'user',
    loader: () => this.api.getUser(),
  });

  protected readonly rename = injectMutation({
    mutator: (name: string) => this.api.rename(name),
    onSuccess: () => this.client.invalidate('user'),
  });
}
```

`onSuccess` returns the promise of `invalidate`, so the button stays disabled until the new name is visible.

To continue after a mutation, await it: `const user = await this.rename.mutate('Ada')`. If you do not await it, use the signals. Ignoring the promise is safe.

## Show the change immediately

An optimistic update assumes that the change will succeed, and undoes it if not. What `onMutate` returns is passed to the other callbacks:

```typescript
// optimistic-user-name.ts
import { Component, inject } from '@angular/core';
import { CacheClient, injectMutation } from 'ngx-cachr';
import { User, UserApi } from './user-api';

@Component({
  selector: 'app-optimistic-user-name',
  template: `<button (click)="rename.mutate('Ada')">Call me Ada</button>`,
})
export class OptimisticUserName {
  private readonly api = inject(UserApi);
  private readonly client = inject(CacheClient);

  protected readonly rename = injectMutation({
    mutator: (name: string) => this.api.rename(name),
    onMutate: (name) => {
      const previous = this.client.getData<User>('user');
      if (previous) this.client.setData<User>('user', { ...previous, name });
      return previous;
    },
    onError: (_error, _name, previous) => {
      if (previous) this.client.setData<User>('user', previous);
    },
    onSettled: () => this.client.invalidate('user'),
  });
}
```

There is no need to cancel running requests first, as in TanStack Query: `setData` discards them, so an old response cannot undo the change.

## The API used above

```typescript
// user-api.ts
import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface User {
  id: number;
  name: string;
}

@Injectable({ providedIn: 'root' })
export class UserApi {
  private readonly http = inject(HttpClient);

  getUser(): Promise<User> {
    return firstValueFrom(this.http.get<User>('/api/user'));
  }

  rename(name: string): Promise<User> {
    return firstValueFrom(this.http.patch<User>('/api/user', { name }));
  }
}
```

## Good to know

- Mutations are not retried unless you set `retry`, because repeating a change is not always safe.
- Calls run in parallel. Give mutations the same `scope` to run them one after another.
- A mutation completes even if its component is destroyed in the meantime.
