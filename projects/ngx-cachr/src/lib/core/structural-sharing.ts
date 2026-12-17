import { isPlainObject, type PlainObject } from './plain-object';

/** Deep enough for real data, and shallow enough to end cyclic data before the stack does. */
const MAX_DEPTH = 500;

/**
 * Returns a value equal to `next` that reuses every part of `previous` that did not change. If nothing
 * changed, that is `previous` itself, so signals that depend on it do not notify.
 *
 * Only arrays and plain objects are compared. Anything else is taken from `next`.
 */
export function shareStructure<T>(previous: unknown, next: T): T {
  return share(previous, next, 0) as T;
}

function share(previous: unknown, next: unknown, depth: number): unknown {
  if (Object.is(previous, next) || depth > MAX_DEPTH) return next;
  if (Array.isArray(previous) && Array.isArray(next)) return shareArray(previous, next, depth + 1);
  if (isPlainObject(previous) && isPlainObject(next)) return shareObject(previous, next, depth + 1);
  return next;
}

function shareArray(previous: unknown[], next: unknown[], depth: number): unknown[] {
  let unchanged = previous.length === next.length;
  const result = next.map((item, index) => {
    const shared = share(previous[index], item, depth);
    unchanged &&= Object.is(shared, previous[index]);
    return shared;
  });
  return unchanged ? previous : result;
}

function shareObject(previous: PlainObject, next: PlainObject, depth: number): PlainObject {
  const names = Object.keys(next);
  let unchanged = names.length === Object.keys(previous).length;
  const result: PlainObject = {};
  for (const name of names) {
    result[name] = share(previous[name], next[name], depth);
    unchanged &&= Object.hasOwn(previous, name) && Object.is(result[name], previous[name]);
  }
  return unchanged ? previous : result;
}
