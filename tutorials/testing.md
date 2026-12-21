---
title: Testing
---

# Testing

Components with queries need no special setup. Every test has its own cache, because `TestBed` creates a new `CacheClient` each time.

{@includeCode ../examples/gallery/src/app/catalog.spec.ts}

Source: [catalog.spec.ts](../examples/gallery/src/app/catalog.spec.ts)

- Turn off `retry`, or else a failing request is repeated for several seconds before the error shows.
- `fixture.whenStable()` waits for running requests. Answer them first.
- Use `setData` to start with a filled cache.
- If you use `storage: 'local'`, call `localStorage.clear()` before each test.
