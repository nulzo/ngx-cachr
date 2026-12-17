import { isPlainObject } from './plain-object';
import type { CacheKey } from './types';

/**
 * Serializes a key to canonical JSON: equal keys give equal strings, whatever their property order.
 * `JSON.parse` turns the hash back into an equivalent key.
 *
 * @throws if a part cannot be represented, because different keys would then share an entry.
 */
export function hashKey(key: CacheKey): string {
  return JSON.stringify(toParts(key).map(canonicalize));
}

/** Whether `key` starts with `prefix`. Objects match if they contain the prefix's properties. */
export function matchesKey(key: CacheKey, prefix: CacheKey): boolean {
  return contains(toParts(key), toParts(prefix));
}

function toParts(key: CacheKey): readonly unknown[] {
  return typeof key === 'object' ? key : [key];
}

function canonicalize(part: unknown): unknown {
  if (part === null || part === undefined) return null;
  if (typeof part === 'string' || typeof part === 'number' || typeof part === 'boolean')
    return part;
  if (part instanceof Date) return part.toJSON();
  if (Array.isArray(part)) return part.map(canonicalize);
  if (isPlainObject(part)) {
    const sorted: Record<string, unknown> = {};
    for (const name of Object.keys(part).sort()) {
      if (part[name] !== undefined) sorted[name] = canonicalize(part[name]);
    }
    return sorted;
  }
  throw new TypeError(
    `Unsupported value in a cache key: ${Object.prototype.toString.call(part)}. ` +
      'Use strings, numbers, booleans, null, dates, arrays and plain objects.',
  );
}

function contains(whole: unknown, part: unknown): boolean {
  if (Object.is(whole, part)) return true;
  if (Array.isArray(whole) && Array.isArray(part)) {
    return part.length <= whole.length && part.every((item, index) => contains(whole[index], item));
  }
  if (isPlainObject(whole) && isPlainObject(part)) {
    return Object.keys(part).every((name) => contains(whole[name], part[name]));
  }
  return isLeaf(whole) && isLeaf(part) && canonicalize(whole) === canonicalize(part);
}

function isLeaf(part: unknown): boolean {
  return !Array.isArray(part) && !isPlainObject(part);
}
