import { DatePipe } from '@angular/common';
import { Component } from '@angular/core';
import { injectQuery } from 'ngx-cachr';

@Component({
  selector: 'app-hello-world',
  imports: [DatePipe],
  template: `
    @if (greeting.data(); as data) {
      <h1>{{ data.message }}</h1>
      <p>Generated at {{ data.createdAt | date: 'mediumTime' }}</p>
      <button (click)="greeting.refetch()" [disabled]="greeting.isFetching()">Refresh</button>
    } @else if (greeting.error()) {
      <p role="alert">Could not load the greeting.</p>
    } @else {
      <p>Loading...</p>
    }
  `,
})
export default class HelloWorld {
  protected readonly greeting = injectQuery({
    key: 'greeting',
    loader: async () => {
      // Stands in for a slow server
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { message: 'Hello from the server!', createdAt: Date.now() };
    },
    staleTime: 60_000, // Fresh for one minute
    storage: 'local', // Survives a page reload
  });
}
