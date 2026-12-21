import { firstValueFrom, fromEvent, takeUntil, type Observable } from 'rxjs';

/** Sends a request of `HttpClient`, and cancels it when `abortSignal` is aborted. */
export function send<T>(request: Observable<T>, abortSignal: AbortSignal): Promise<T> {
  return firstValueFrom(request.pipe(takeUntil(fromEvent(abortSignal, 'abort'))));
}
