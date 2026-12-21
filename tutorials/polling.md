---
title: Polling
---

# Polling

Some work takes the server a while. This example starts an export, then asks for its progress until it is done.

<iframe src="../demo/#/export-job" title="Live demo" width="100%" height="260"></iframe>

{@includeCode ../examples/gallery/src/app/export-job.ts}

Source: [export-job.ts](../examples/gallery/src/app/export-job.ts)

- The query depends on the mutation: it is enabled once there is an id.
- `refetchInterval` is a function of the query's state, and returns `false` to stop.
- Polling pauses while the page is hidden. Set `refetchInBackground` to continue.
- It continues after an error, so a short interruption does no harm.
