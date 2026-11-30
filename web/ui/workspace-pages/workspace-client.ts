import type { WorkspaceTransport } from '../data/workspace-http';

export interface WorkspaceClient {
  readOnly?: boolean;
  request<T = any>(operation: string, input?: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<T>;
  scope?: { getSnapshot: () => string | number; subscribe: (notify: () => void) => () => void };
}

const clients = new WeakMap<object, WeakMap<WorkspaceTransport, WorkspaceClient>>();

export function createWorkspaceClient(store: object, transport: WorkspaceTransport, scope?: WorkspaceClient['scope']): WorkspaceClient {
  let byTransport = clients.get(store);
  if (!byTransport) clients.set(store, byTransport = new WeakMap());
  let client = byTransport.get(transport);
  if (!client) {
    client = {
      scope,
      readOnly: transport.readOnly,
      async request(operation, input = {}, options) {
        const snapshot = scope?.getSnapshot();
        const result = await transport.requestWorkspace(operation, input, options);
        if (!Object.is(snapshot, scope?.getSnapshot())) throw new DOMException('Workspace scope changed', 'AbortError');
        return result;
      },
    };
    byTransport.set(transport, client);
  }
  return client;
}
