# Hello World

This tutorial loads a greeting, caches it, and keeps it across page reloads.

## 1. Setup

This step is optional. It turns on logging, so that you can see the cache at work:

```typescript
// app.config.ts
import { ApplicationConfig } from '@angular/core';
import { provideNgxCachr } from 'ngx-cachr';

export const appConfig: ApplicationConfig = {
  providers: [provideNgxCachr({ debug: true })],
};
```

## 2. The component

```typescript
// hello-world.ts
import { DatePipe } from '@angular/common';
import { Component } from '@angular/core';
import { injectQuery } from 'ngx-cachr';

@Component({
  selector: 'app-hello-world',
  imports: [DatePipe],
  template: `
    @if (greeting.data(); as data) {
      <h1>{{ data.message }}</h1>
      <p>Generated at {{ data.timestamp | date: 'medium' }}</p>
      <button (click)="greeting.refetch()" [disabled]="greeting.isFetching()">Refresh</button>
    } @else if (greeting.error()) {
      <p>Could not load the greeting.</p>
    } @else {
      <p>Loading...</p>
    }
  `,
})
export class HelloWorld {
  protected readonly greeting = injectQuery({
    key: 'greeting',
    loader: async () => {
      // Stands in for a slow server
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { message: 'Hello from the server!', timestamp: Date.now() };
    },
    staleTime: 60_000, // Fresh for one minute
    storage: 'local', // Survives a page reload
  });
}
```

## 3. What to expect

1. **First load**: "Loading..." for one second, then the greeting.
2. **Reload within a minute**: the greeting is there immediately, restored from `localStorage`.
3. **Refresh**: a new greeting is loaded. The old one stays visible until it arrives.
