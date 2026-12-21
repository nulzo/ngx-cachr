/** Options can often be given as a value, or as a function that computes it. */
export function resolveValue<T, A>(value: T | ((argument: A) => T), argument: A): T {
  return typeof value === 'function' ? (value as (argument: A) => T)(argument) : value;
}
