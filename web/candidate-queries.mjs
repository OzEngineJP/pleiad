import { QueryClient } from '@tanstack/query-core';

/**
 * One query client per host view. Reconnect clears its old host scope.
 * @param {QueryClient} [client]
 */
export function createCandidateQueries(client = new QueryClient()) {
  return (kind, read, { accept = () => true, staleTime = Infinity, gcTime = Infinity } = {}) => ({
    async get(key, { refresh = false } = {}) {
      const queryKey = [kind, key];
      const filters = { queryKey, exact: true };
      if (refresh && client.getQueryState(queryKey)?.fetchStatus !== 'fetching') client.removeQueries(filters);
      const value = await client.fetchQuery({ queryKey, queryFn: () => read(key), staleTime, gcTime, retry: false });
      if (!accept(value) && client.getQueryData(queryKey) === value) client.removeQueries(filters);
      return value;
    },
    invalidate(matches = () => true) {
      client.removeQueries({ queryKey: [kind], predicate: query => matches(query.queryKey[1], query.state.data) });
    },
  });
}
