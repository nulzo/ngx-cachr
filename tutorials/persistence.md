---
title: Persistence and signing out
---

# Persistence and signing out

With `storage: 'local'` or `'session'`, data survives a page reload. Sign in, then reload this page: the profile is there at once, with the time of the first load.

<iframe src="../demo/#/account" title="Live demo" width="100%" height="220"></iframe>

{@includeCode ../examples/gallery/src/app/account.ts}

Source: [account.ts](../examples/gallery/src/app/account.ts)

Whatever is persisted can be read by every script on your site, and by the next user of the browser. So:

- **Never persist secrets** such as tokens.
- **Put the user in the key** of personal data, so that nobody sees the data of somebody else.
- **Call `clear()` when the user signs out.** It empties the memory and the disk.

Persisted data expires after 24 hours. Change `version` in `provideNgxCachr` when the format of your data changes, to discard what was persisted before.
