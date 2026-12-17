import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, withHashLocation } from '@angular/router';
import { provideNgxCachr } from 'ngx-cachr';
import { provideNgxCachrDevtools } from 'ngx-cachr/devtools';
import { App, routes } from './app/app';
import { fakeServerInterceptor } from './app/fake-server';

void bootstrapApplication(App, {
  providers: [
    provideRouter(routes, withHashLocation()),
    provideHttpClient(withInterceptors([fakeServerInterceptor])),
    provideNgxCachr({
      prefix: 'examples:',
      debug: true,
      defaults: { retry: 1 }, // Show failures sooner
    }),
    provideNgxCachrDevtools(),
  ],
});
