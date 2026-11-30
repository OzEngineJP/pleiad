import { QueryClient } from '@tanstack/query-core';

/**
 * One query client per host view. Reconnect clears its old host scope.
 * @param {QueryClient} [client]
 */
export function createCandidateQueries(client = new QueryClient()) {
  return (kind, read, { accept = () => true, staleTime = Infinity, gcTime = Infinity } = {}) => ({
    peek: key => client.getQueryData([kind, key]),
    entries: () => client.getQueriesData({ queryKey: [kind] }).filter(([, value]) => accept(value)).map(([[, key], value]) => [key, value]),
    async get(key, { refresh = false } = {}) {
      const queryKey = [kind, key];
      const filters = { queryKey, exact: true };
      const previous = client.getQueryData(queryKey);
      const value = await client.fetchQuery({ queryKey, async queryFn() {
        const result = await read(key);
        return !accept(result) && previous !== undefined ? previous : result;
      }, staleTime: refresh ? 0 : staleTime, gcTime, retry: false });
      if (!accept(value) && client.getQueryData(queryKey) === value) client.removeQueries(filters);
      return value;
    },
    invalidate(matches = () => true) {
      client.removeQueries({ queryKey: [kind], predicate: query => matches(query.queryKey[1], query.state.data) });
    },
  });
}
