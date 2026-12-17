# Changelog

## 1.0.0-alpha.0 (unreleased)

The core was rewritten. Each key now has one shared entry that all resources observe, instead of a private copy per resource.

### Breaking changes

| 0.x                                          | 1.0                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------- |
| Everything is written to `localStorage`      | Memory only. Set `storage: 'local'`, per resource or in `defaults`   |
| `provideNgxCachr({ defaultTtl })`            | `provideNgxCachr({ defaults: { staleTime } })`                       |
| `provideNgxCachr({ defaultStrategy })`       | `provideNgxCachr({ defaults: { strategy } })`                        |
| `provideNgxCachr({ memory: { maxEntries }})` | `provideNgxCachr({ maxEntries })`, now counting unused entries only  |
| `storage.excludeSecure` (had no effect)      | Removed. Memory-only data is never persisted                         |
| `inject(NgxCachrService)`                    | `inject(CacheClient)`                                                |
| `service.get(options, callback)`             | `client.fetch(options)`                                              |
| `service.set(key, data, ttl)`                | `client.setData(key, data)`                                          |
| `service.invalidate(key)` deletes one entry  | `client.invalidate(key)` refetches all entries that start with `key` |
| `service.getDebugSnapshot()`                 | `client.snapshot()`                                                  |
| `CACHE_CONFIG`, `CacheDriver`, `CacheEntry`  | Removed from the public API                                          |

Behaviour that changed without a new name:

- Failed loads are retried 3 times before `error` is set. Use `retry: false` for the old behaviour.
- `invalidate()` keeps showing the old data while it refetches, with status `revalidating` instead of `loading`.
- After a key change, `data` is `undefined` until the new key has data.
- Data persisted by 0.x is deleted when the storage is first opened.

### Added

- `CacheClient`, to fetch, read, write, invalidate, cancel, remove and clear entries from anywhere.
- Cancellation through `abortSignal`, retries with backoff, offline pausing and garbage collection.
- Invalidation by key prefix and by tag.
- Structured keys with objects, dates, booleans and `null`.
- `mutate()` accepts a function of the previous data.
- Structural sharing, so that unchanged data does not trigger updates.
- Support for Angular 22.

### Fixed

- `mutate()` wrote data to disk that was marked `storage: 'memory'`.
- A result could be stored under the wrong key when a signal changed at the same time.
- Keys such as `['a', 'b']` and `['a:b']` shared an entry, and a key named `version` broke the cache.
- `error` and `status` could stay on an outdated value after a retry or a key change.
- A late response could overwrite an optimistic update.
- `network-first` did not fall back to cached data, and `storage: 'session'` used `localStorage`.
- `debug` and `tags` had no effect.
- Blocked storage and malformed entries caused errors.
- Persisted data grew without limit.
- Server rendering did not wait for loaders.
