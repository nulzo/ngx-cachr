---
title: Queries in services
---

# Queries in services

In a larger application, describe each query once, in a service. Components, route resolvers and mutations then agree on its key, its loader and its options.

## Describe the queries

`queryOptions` returns what you give it. Its purpose is to preserve the exact types.

{@includeCode ../examples/gallery/src/app/product-queries.ts}

Source: [product-queries.ts](../examples/gallery/src/app/product-queries.ts)

All keys start with `'products'`, so `client.invalidate(['products'])` covers every one of them.

`HttpClient` returns observables and a loader returns a promise. This helper connects the two, and cancels the request when the query no longer needs it:

{@includeCode ../examples/gallery/src/app/send.ts}

Source: [send.ts](../examples/gallery/src/app/send.ts)

## Use them in components

Hover over a product to load its details in advance. Click quickly, and the name and price are there before the description, because the list already had them.

<iframe src="../demo/#/catalog" title="Live demo" width="100%" height="460"></iframe>

{@includeCode ../examples/gallery/src/app/catalog.ts}

Source: [catalog.ts](../examples/gallery/src/app/catalog.ts)

To transform or combine the data of queries, use `computed`. Any number of components can use the same query: they share one request and one copy of the data.
