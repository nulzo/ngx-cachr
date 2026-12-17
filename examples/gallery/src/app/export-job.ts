import { HttpClient } from '@angular/common/http';
import { Component, computed, inject } from '@angular/core';
import { injectMutation, injectQuery } from 'ngx-cachr';
import { firstValueFrom } from 'rxjs';
import { send } from './send';

export interface Job {
  id: string;
  progress: number;
}

@Component({
  selector: 'app-export-job',
  template: `
    <button (click)="start.mutate()" [disabled]="isRunning()">Export</button>

    @if (job.data(); as data) {
      <progress max="100" [value]="data.progress" aria-label="Export"></progress>
      <p>{{ data.progress < 100 ? data.progress + '%' : 'Your export is ready.' }}</p>
    }
    @if (start.error() || job.error()) {
      <p role="alert">The server does not respond.</p>
    }
  `,
})
export default class ExportJob {
  private readonly http = inject(HttpClient);

  protected readonly start = injectMutation({
    name: 'start export',
    mutator: () => firstValueFrom(this.http.post<Job>('/api/exports', null)),
  });

  protected readonly job = injectQuery(() => {
    const id = this.start.data()?.id;
    return {
      key: ['export', id],
      loader: ({ abortSignal }) => send(this.http.get<Job>(`/api/exports/${id}`), abortSignal),
      enabled: id !== undefined,
      staleTime: 0,
      refetchInterval: ({ data }) => (data?.progress === 100 ? false : 500),
    };
  });

  protected readonly isRunning = computed(
    () =>
      this.start.isPending() ||
      (this.start.data() !== undefined && this.job.data()?.progress !== 100),
  );
}
