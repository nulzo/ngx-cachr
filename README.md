<div align="center">
  <a href="https://github.com/nulzo/ngx-cachr">
    <img src="https://raw.githubusercontent.com/nulzo/ngx-cachr/main/docs/images/ngx-cachr-finished-png.png" width="300" alt="ngx-cachr logo">
  </a>
</div>

<p align="center">
  <strong>Signal-native data fetching and caching for Angular.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ngx-cachr"><img src="https://img.shields.io/npm/v/ngx-cachr.svg" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/ngx-cachr"><img src="https://img.shields.io/npm/dm/ngx-cachr.svg" alt="npm downloads"></a>
  <a href="https://github.com/nulzo/ngx-cachr/blob/main/LICENSE.md"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

---

- **One source of truth per key.** Components that use the same key share their data and their requests.
- **Three strategies**: `swr`, `cache-first` and `network-first`.
- **Robust by default**: retries with backoff, cancellation, offline pausing and garbage collection.
- **Opt-in persistence** in `localStorage` or `sessionStorage`, with limits on size and age.
- **Ready for SSR and zoneless.** No dependencies besides Angular and `tslib`.

## Installation

```bash
npm install ngx-cachr
```

Requires Angular 21 or 22.

> **Version 1.0 is in development.** Coming from 0.x? See the [changelog](https://github.com/nulzo/ngx-cachr/blob/main/CHANGELOG.md) for what changed.

## Usage

### Load data

```typescript
import { Component, inject, input } from '@angular/core';
import { cachedResource } from 'ngx-cachr';
import { UserApi } from './user-api';

@Component({
  selector: 'app-user',
  template: `
    @if (user.data(); as data) {
      <h1>{{ data.name }}</h1>
      <button (click)="user.invalidate()">Refresh</button>
    } @else if (user.error()) {
      <p>Could not load the user.</p>
    } @else {
      <p>Loading...</p>
    }
  `,
})
export class UserComponent {
  private readonly api = inject(UserApi);
  readonly userId = input.required<number>();

  readonly user = cachedResource(() => ({
    key: ['user', this.userId()],
    loader: ({ key: [, id], abortSignal }) => this.api.getUser(id, abortSignal),
  }));
}
```

When `userId` changes, the resource switches to the entry of the new key. If nothing depends on signals, pass the options directly instead of a function.

Two habits make loaders safe:

- **Take the id from `key`**, not from the signal. The signal may have changed by the time a loader runs again, for example for a retry.
- **Pass on `abortSignal`** if you can. Requests that nobody needs anymore are then cancelled. Without it, they finish in the background and are cached.

### Change data

```typescript
// Show the change immediately, everywhere the key is used.
this.user.mutate((previous) => ({ ...previous!, name: 'Ada' }));

// Fetch again, everywhere the key is used.
await this.user.invalidate();
```

A request that is running when you call `mutate` is discarded, so an old response cannot undo your change.

### Work with the cache from anywhere

```typescript
import { CacheClient } from 'ngx-cachr';

const client = inject(CacheClient);

await client.fetch({ key: ['user', 1], loader }); // e.g. in a route resolver
client.getData(['user', 1]);
client.setData(['user', 1], user);

await client.invalidate(['user']); // everything whose key starts with 'user'
await client.invalidate({ tags: ['team'] }); // everything tagged 'team'
await client.invalidate({ key: ['user', 1], exact: true });

client.cancel(['user']);
client.remove(['user']);
client.clear(); // memory and disk: call this on logout
```

## Strategies

| Strategy        | Fresh data in the cache                     | Stale data in the cache                     | If the request fails |
| --------------- | ------------------------------------------- | ------------------------------------------- | -------------------- |
| `swr` (default) | Shown, no request                           | Shown, and refetched in the background      | Cached data stays    |
| `cache-first`   | Shown, no request                           | Not shown, waits for the request            | Error, without data  |
| `network-first` | Not shown yet, always waits for the request | Not shown yet, always waits for the request | Cached data is shown |

## Resource options

| Option              | Default             | Description                                                                    |
| ------------------- | ------------------- | ------------------------------------------------------------------------------ |
| `key`               | required            | Identifies the entry. Compared by value; may contain arrays and plain objects. |
| `loader`            | required            | Loads the data. Receives `{ key, abortSignal }`.                               |
| `ttl`               | 5 minutes           | How long data counts as fresh, in ms.                                          |
| `gcTime`            | 5 minutes           | How long unused data stays in memory, in ms.                                   |
| `strategy`          | `'swr'`             | See above.                                                                     |
| `storage`           | `'memory'`          | `'local'` or `'session'` to survive reloads. Do not persist secrets.           |
| `tags`              | `[]`                | Labels for invalidating related entries together.                              |
| `retry`             | `3` (server: never) | A number, a boolean, or `(failureCount, error) => boolean`.                    |
| `retryDelay`        | 1s, 2s, 4s, ... 30s | Milliseconds, or `(failureCount, error) => number`.                            |
| `networkMode`       | `'online'`          | `'offlineFirst'` or `'always'` to load without a connection.                   |
| `structuralSharing` | `true`              | Keep the references of unchanged parts when new data arrives.                  |

## Configuration

Optional. Everything except `key`, `loader` and `tags` can be set globally. The global name of `ttl` is `staleTime`.

```typescript
import { provideNgxCachr } from 'ngx-cachr';

bootstrapApplication(App, {
  providers: [
    provideNgxCachr({
      prefix: 'shop:',
      defaults: { staleTime: 60_000, storage: 'local' },
    }),
  ],
});
```

| Option                   | Default        | Description                                                   |
| ------------------------ | -------------- | ------------------------------------------------------------- |
| `prefix`                 | `'ngx-cachr:'` | Separates persisted data from other apps on the same origin.  |
| `version`                | `1`            | Change it to discard persisted data, e.g. after a new format. |
| `defaults`               |                | Policy for resources that do not set their own.               |
| `maxEntries`             | `1000`         | Unused entries kept in memory, least recently used first out. |
| `persistence.maxEntries` | `100`          | Entries persisted per storage, oldest first out.              |
| `persistence.maxAge`     | 24 hours       | How long persisted entries are kept, in ms.                   |
| `debug`                  | `false`        | Log every cache change with `console.debug`.                  |

## License

[MIT](https://github.com/nulzo/ngx-cachr/blob/main/LICENSE.md)
