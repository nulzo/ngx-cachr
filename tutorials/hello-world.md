---
title: Getting started
---

# Getting started

This example loads a greeting, caches it, and keeps it across page reloads.

<iframe src="../demo/#/hello-world" title="Live demo" width="100%" height="260"></iframe>

{@includeCode ../examples/gallery/src/app/hello-world.ts}

Source: [hello-world.ts](../examples/gallery/src/app/hello-world.ts)

What to expect:

1. **First load**: "Loading..." for one second, then the greeting.
2. **Reload within a minute**: the greeting is there immediately, restored from `localStorage`.
3. **Refresh**: a new greeting is loaded. The old one stays visible until it arrives.

To watch the cache at work, turn on logging with `provideNgxCachr({ debug: true })` in the providers of your application, and open the browser's console.
