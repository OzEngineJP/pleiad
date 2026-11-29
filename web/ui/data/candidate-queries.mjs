import { QueryClient, isCancelledError } from '@tanstack/query-core';

/** One query client per host view. Settings changes evict only matching candidates. */
export function createCandidateQueries(client = new QueryClient()) {
  return (kind, read, accept = () => true) => ({
    async get(key, { refresh = false } = {}) {
      const queryKey = [kind, key];
      const filters = { queryKey, exact: true };
      if (refresh && client.getQueryState(queryKey)?.fetchStatus !== 'fetching') client.removeQueries(filters);
      try {
        const value = await client.fetchQuery({
          queryKey, queryFn: () => read(key), staleTime: Infinity, gcTime: Infinity, retry: false,
        });
        if (!accept(value) && client.getQueryData(queryKey) === value) client.removeQueries(filters);
        return value;
      } catch (error) {
        if (!isCancelledError(error)) throw error;
      }
    },
    invalidate(matches = () => true) {
      client.removeQueries({ queryKey: [kind], predicate: query => matches(query.queryKey[1], query.state.data) });
    },
  });
}
