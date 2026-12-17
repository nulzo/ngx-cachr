import type { CacheKey, ObserverOptions } from '../core/types';

/**
 * Returns `options` unchanged, but with precise types. Use it to define a query once and share it
 * between components, route resolvers and `CacheClient`.
 *
 * @example
 * const userQuery = (id: number) =>
 *   queryOptions({ key: ['user', id], loader: () => fetchUser(id) });
 *
 * injectQuery(() => userQuery(this.userId()));
 * inject(CacheClient).prefetch(userQuery(1));
 */
export function queryOptions<T, const K extends CacheKey = CacheKey>(
  options: ObserverOptions<T, K>,
): ObserverOptions<T, K> {
  return options;
}
