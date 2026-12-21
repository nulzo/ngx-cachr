import type { CacheKey } from 'ngx-cachr';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Such as `12ms`, `1.5s`, `3m` or `2d`. */
export function formatDuration(ms: number): string {
  if (ms === Infinity) return 'forever';
  if (Math.round(ms) < SECOND) return `${Math.round(ms)}ms`;
  // What rounds to a thousand milliseconds is a second.
  if (ms < SECOND) return '1s';
  if (ms < 10 * SECOND) return `${Math.floor(ms / 100) / 10}s`;
  if (ms < MINUTE) return `${Math.floor(ms / SECOND)}s`;
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  return `${Math.floor(ms / DAY)}d`;
}

/** Such as `now` or `3m ago`. */
export function formatAge(time: number, now: number): string {
  const age = now - time;
  if (age < SECOND) return 'now';
  return `${formatDuration(age < MINUTE ? Math.floor(age / SECOND) * SECOND : age)} ago`;
}

/** The parts of a key, for display. */
export function keyParts(key: CacheKey): string[] {
  const parts: readonly unknown[] = typeof key === 'object' ? key : [key];
  return parts.map((part) => {
    if (part === undefined) return 'undefined';
    return typeof part === 'string' && part !== '' ? part : JSON.stringify(part);
  });
}

/** Whether `text` contains every word of `search`, in any order. */
export function matchesSearch(text: string, search: string): boolean {
  const lowerCase = text.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => lowerCase.includes(word));
}
