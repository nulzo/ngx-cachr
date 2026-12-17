---
title: Pagination and infinite scroll
---

# Pagination and infinite scroll

There are two ways to show a long list: one page at a time, or one growing list.

## One page at a time

Put the page number in the key. Each page then has its own cache entry, and going back is instant.

<iframe src="../demo/#/pages" title="Live demo" width="100%" height="400"></iframe>

{@includeCode ../examples/gallery/src/app/pages.ts}

Source: [pages.ts](../examples/gallery/src/app/pages.ts)

## One growing list

`injectInfiniteQuery` collects the pages in one cache entry. `getNextPageParam` finds the way from one page to the next, and returns `undefined` at the end.

<iframe src="../demo/#/feed" title="Live demo" width="100%" height="400"></iframe>

{@includeCode ../examples/gallery/src/app/feed.ts}

Source: [feed.ts](../examples/gallery/src/app/feed.ts)

The next page loads when the end of the list scrolls into view. After an error, the user has to ask for it: loading automatically would repeat the failing request over and over.

When the list is refetched, all of its pages are, one after another. For very long lists, set `maxPages` to limit how many are kept. To let the user scroll back to pages that were dropped, add `getPreviousPageParam` and call `fetchPreviousPage`.
