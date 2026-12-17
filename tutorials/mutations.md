---
title: Mutations and optimistic updates
---

# Mutations and optimistic updates

A query reads data, a mutation changes it. Most mutations only need to invalidate what they changed:

```typescript
readonly rename = injectMutation({
  mutator: (name: string) => this.api.rename(name),
  onSuccess: () => this.client.invalidate('user'),
});
```

`onSuccess` returns the promise of `invalidate`, so `rename.isPending()` stays `true` until the new name is visible.

To continue after a mutation, await it: `const user = await this.rename.mutate('Ada')`. If you do not await it, use the signals. Ignoring the promise is safe.

## Show changes immediately

An optimistic update assumes that the change will succeed, and undoes it if not. Click a few todos quickly, then let the server fail and try again:

<iframe src="../demo/#/todos" title="Live demo" width="100%" height="360"></iframe>

{@includeCode ../examples/gallery/src/app/todos.ts}

Source: [todos.ts](../examples/gallery/src/app/todos.ts)

The three mutations share their callbacks:

- `onMutate` changes the cache and returns what was there before. There is no need to cancel running requests first, as in TanStack Query: `setData` discards them.
- `onError` receives that value, and restores it.
- `onSettled` refetches, so that the cache ends up with what the server has. It waits for the last mutation, because an earlier response would not include the changes that are still on their way. Unlike `onSuccess` above, it does not return the promise: the result is already visible, so neither the error message nor the next change should wait for the refetch.

If one of several waiting changes fails, the others disappear too until that refetch. If that matters to you, undo only the failed change in `onError`, instead of restoring the whole list.

## Good to know

- Mutations are not retried unless you set `retry`, because repeating a change is not always safe.
- Calls run in parallel. Give mutations the same `scope` to run them one after another.
- A mutation completes even if its component is destroyed in the meantime.
