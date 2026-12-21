---
title: Developer tools
---

# Developer tools

The developer tools show what is in the cache and what happens to it, while the application runs. Here they sit below the todo list from the [mutations guide](./mutations.md). Tick a todo, then look at the three tabs:

<iframe src="../demo/#/devtools" title="Live demo" width="100%" height="720"></iframe>

## Setup

The tools come with the library, as a second entry point:

```typescript
import { provideNgxCachr } from 'ngx-cachr';
import { provideNgxCachrDevtools } from 'ngx-cachr/devtools';

bootstrapApplication(App, {
  providers: [provideNgxCachr(), provideNgxCachrDevtools()],
});
```

A round button appears in a corner of the page. It opens the tools, which you can dock at the bottom or on the right, resize by dragging their edge, and close with <kbd>Esc</kbd>. They remember all of this, and the theme, in `localStorage`.

Production builds leave the tools out, so the line can stay where it is. To move the button, pass `{ buttonPosition: 'bottom-left' }`.

## Queries

Every entry of the cache is a row. The block in front counts the components that use the entry, and its colour is the status. Then come the key, a meter that empties until the data is stale, and the age of the data.

| Status     | Meaning                                                              |
| ---------- | -------------------------------------------------------------------- |
| `error`    | The last load failed.                                                |
| `fetching` | A request is running.                                                |
| `paused`   | A request waits for the connection to return.                        |
| `stale`    | In use, and older than its `staleTime`. Focus and reconnect refetch. |
| `fresh`    | In use, and up to date.                                              |
| `empty`    | In use, but never loaded. Usually `enabled` is `false`.              |
| `unused`   | No component uses it. It is removed when its `gcTime` is over.       |

Filter by key, tag or status. Select a row to see when the data was updated, how long it stays fresh, its strategy, storage and tags, and the data itself. Then try what is hard to try otherwise:

- **Refetch** loads the data again, and **Reset** starts over without any.
- **Simulate loading** and **Simulate error** show how the page deals with a slow or broken server. Click again to bring back the data from before.
- Click a value in the data to change it. The page updates as if the server had sent it.

## Mutations

The second tab lists the latest mutations, with their variables, duration and result or error. Give yours a `name` to tell them apart:

```typescript
readonly rename = injectMutation({
  name: 'rename user',
  mutator: (name: string) => this.api.rename(name),
});
```

## Timeline

The third tab is a log of what happened, newest first: requests with their duration, failed attempts, written data, invalidations and mutations. Select an event to jump to its query or mutation.

## A place of your own

The button is optional. The same tools are available as a component, for a debug page or a corner of an admin area. This is the complete source of the demo above:

{@includeCode ../examples/gallery/src/app/devtools.ts}

Source: [devtools.ts](../examples/gallery/src/app/devtools.ts)

- The panel fills its element, so give it a height.
- Unlike the button, the component also works in production builds. Only add it where users may see and change the cache.
- Styles of the page do not reach into the panel, with one exception: those of components with `ViewEncapsulation.None`.

## Build your own

The tools only use the public API, which is there for you as well: `client.snapshot()` returns the entries, `client.subscribe()` reports what happens to them, and `client.mutations` does the same for mutations.
