import { hashKey, matchesKey } from './key';
import type { EntryIdentity, QueryFilter, QueryTarget } from './types';

export type EntryMatcher = (entry: EntryIdentity) => boolean;

/** Compiles a target once, so that it can be tested against many entries. */
export function createMatcher(target: QueryTarget = {}): EntryMatcher {
  const { key, exact, tags } = isFilter(target) ? target : { key: target };
  const matchers: EntryMatcher[] = [];
  if (key !== undefined) {
    if (exact) {
      const hash = hashKey(key);
      matchers.push((entry) => entry.hash === hash);
    } else {
      matchers.push((entry) => matchesKey(entry.key, key));
    }
  }
  if (tags) matchers.push((entry) => tags.some((tag) => entry.tags.includes(tag)));
  return (entry) => matchers.every((matches) => matches(entry));
}

function isFilter(target: QueryTarget): target is QueryFilter {
  return typeof target === 'object' && !Array.isArray(target);
}
