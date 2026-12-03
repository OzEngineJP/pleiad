import type { LiveDatabases, LivePages, WorkspaceTransport } from '../data/workspace-http';
import { createWorkspaceSwitcher, type WorkspaceSwitcher } from './workspaces';

export interface WorkspaceClient {
  readOnly?: boolean;
  request<T = any>(operation: string, input?: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<T>;
  scope?: { getSnapshot: () => string | number; subscribe: (notify: () => void) => () => void };
  /** Which workspace the screen shows, and how to change it. Absent when the client has its own scope. */
  workspaces?: WorkspaceSwitcher;
  /** Real-time co-editing of a page's body (Plus pages). Absent: the screen writes each edit as an operation. */
  live?: LivePages;
  /** Changes other screens save to an open database (Plus). Absent: the screen reloads only after its own writes. */
  liveDatabases?: LiveDatabases;
}

const clients = new WeakMap<object, WeakMap<WorkspaceTransport, WorkspaceClient>>();

export function createWorkspaceClient(store: object, transport: WorkspaceTransport, scope?: WorkspaceClient['scope']): WorkspaceClient {
  let byTransport = clients.get(store);
  if (!byTransport) clients.set(store, byTransport = new WeakMap());
  let client = byTransport.get(transport);
  if (!client) {
    // Without a scope of its own, the screen follows the workspace the host reports (see workspaces.ts)
    const workspaces = scope ? undefined : createWorkspaceSwitcher(transport);
    const followed = scope ?? workspaces?.scope;
    client = {
      scope: followed,
      workspaces,
      readOnly: transport.readOnly,
      ...(transport.live ? { live: transport.live } : {}),
      ...(transport.liveDatabases ? { liveDatabases: transport.liveDatabases } : {}),
      async request(operation, input = {}, options) {
        // The first request of a page load waits for the host to say which workspace it is in: a host that lost the chosen
        // organization falls back to the personal one when asked, and the list must not be read from the old one meanwhile.
        await workspaces?.ready();
        const snapshot = followed?.getSnapshot();
        const result = await transport.requestWorkspace(operation, input, options);
        if (!Object.is(snapshot, followed?.getSnapshot())) throw new DOMException('Workspace scope changed', 'AbortError');
        return result;
      },
    };
    byTransport.set(transport, client);
  }
  return client;
}
