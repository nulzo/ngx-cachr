import { DestroyRef, inject, Injectable, NgZone, signal } from '@angular/core';
import { CacheClient, type QuerySnapshot } from 'ngx-cachr';
import { EventLog, type LogEntry } from './event-log';
import { MutationHistory, type MutationRecord } from './mutation-history';

/** Bursts of events are shown together. */
const REFRESH_DELAY = 50;
/** Time passes even if nothing happens: data becomes stale, and ages are displayed. */
const CLOCK_INTERVAL = 1000;

/**
 * Turns what happens in the cache into signals.
 *
 * It always records events, but only updates the signals while somebody watches.
 */
@Injectable({ providedIn: 'root' })
export class CacheMonitor {
  readonly #client = inject(CacheClient);
  readonly #zone = inject(NgZone);
  readonly #log = new EventLog();
  readonly #history = new MutationHistory();

  readonly #now = signal(Date.now());
  readonly #queries = signal<readonly QuerySnapshot[]>([]);
  readonly #mutations = signal<readonly MutationRecord[]>([]);
  readonly #events = signal<readonly LogEntry[]>([]);

  readonly now = this.#now.asReadonly();
  readonly queries = this.#queries.asReadonly();
  /** Newest first. */
  readonly mutations = this.#mutations.asReadonly();
  /** Oldest first. */
  readonly events = this.#events.asReadonly();

  #watchers = 0;
  #clock: ReturnType<typeof setInterval> | undefined;
  #pendingRefresh: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    for (const mutation of this.#client.mutations.snapshot()) {
      this.#history.record(mutation, Date.now());
    }
    const stopListening = [
      this.#client.subscribe((event) => {
        this.#log.addQueryEvent(event, Date.now());
        this.#refreshSoon();
      }),
      this.#client.mutations.subscribe((event) => {
        this.#log.addMutationEvent(event, Date.now());
        this.#history.record(event, Date.now());
        this.#refreshSoon();
      }),
    ];
    inject(DestroyRef).onDestroy(() => {
      for (const stop of stopListening) stop();
      this.#stopTimers();
    });
  }

  /** Keeps the signals up to date until the returned function is called. */
  watch(): () => void {
    if (this.#watchers++ === 0) {
      this.#refresh();
      this.#clock = this.#zone.runOutsideAngular(() =>
        setInterval(() => {
          this.#refresh();
        }, CLOCK_INTERVAL),
      );
    }
    let isWatching = true;
    return () => {
      if (!isWatching) return;
      isWatching = false;
      if (--this.#watchers === 0) this.#stopTimers();
    };
  }

  clearEvents(): void {
    this.#log.clear();
    this.#refresh();
  }

  /** Forgets finished mutations. */
  clearMutations(): void {
    this.#history.clear();
    this.#refresh();
  }

  #refreshSoon(): void {
    if (this.#watchers === 0 || this.#pendingRefresh !== undefined) return;
    this.#pendingRefresh = this.#zone.runOutsideAngular(() =>
      setTimeout(() => {
        this.#pendingRefresh = undefined;
        this.#refresh();
      }, REFRESH_DELAY),
    );
  }

  #refresh(): void {
    this.#now.set(Date.now());
    this.#queries.set(this.#client.snapshot());
    this.#mutations.set(this.#history.records);
    this.#events.set(this.#log.entries);
  }

  #stopTimers(): void {
    clearInterval(this.#clock);
    clearTimeout(this.#pendingRefresh);
    this.#pendingRefresh = undefined;
  }
}
