---
title: Search as you type
---

# Search as you type

A search field should not send a request for every letter, show the results of an earlier search, or flicker while loading.

<iframe src="../demo/#/search" title="Live demo" width="100%" height="400"></iframe>

{@includeCode ../examples/gallery/src/app/search.ts}

Source: [search.ts](../examples/gallery/src/app/search.ts)

- **Fewer requests**: the term only changes after a pause in typing. Searching for the same term again uses the cache.
- **No outdated responses**: each term has its own key, so a slow response for "blu" can never replace the results for "blue". The loader passes on `abortSignal`, so the request for "blu" is also cancelled.
- **No flicker**: `placeholder` keeps the last results visible, and `isPlaceholder` dims them.
- **No pointless requests**: `enabled` waits for at least two letters.
