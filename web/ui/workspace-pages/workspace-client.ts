import type { LiveDatabases, LivePages, WorkspaceTransport } from '../data/workspace-http';
import { createWorkspaceSwitcher, type WorkspaceSwitcher } from './workspaces';
import { watchCurrentWorkspace } from '../../current-workspace.mjs';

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
  /** The host keeps pages on this PC and on Plus, and answers each when the request names it (`place`). Absent: one list, as the host gives it. */
  places?: boolean;
  /**
   * The host serves an attachment at an address of its own origin (`attachmentUrl`), and the screen may only show images from its own
   * origin (the Plus-served browser version: CSP `img-src 'self'`, no blob:). Absent: the bytes come with `getAttachment`.
   */
  attachmentUrls?: boolean;
  /** Name of the PC whose pages this client reads and writes (only a remote PC). */
  pageHost?: {
    keep?: import('./keep').PageKeep;
    id: string; name: string; offline?: boolean; blocked?: boolean; saveFailed: () => void;
    recovery?: {
      subscribe: (listener: () => void) => () => void;
      error: (id: string) => string | undefined;
      retry: (id: string) => void;
      replaced: (id: string) => void;
    };
  };
}

const clients = new WeakMap<object, WeakMap<WorkspaceTransport, WorkspaceClient>>();

export function createWorkspaceClient(store: object, transport: WorkspaceTransport, scope?: WorkspaceClient['scope']): WorkspaceClient {
  let byTransport = clients.get(store);
  if (!byTransport) clients.set(store, byTransport = new WeakMap());
  let client = byTransport.get(transport);
  if (!client) {
    // Without a scope of its own, the screen follows the workspace the host reports (see workspaces.ts)
    const workspaces = scope ? undefined : createWorkspaceSwitcher(transport);
    if (workspaces) watchCurrentWorkspace(workspaces);
    const followed = scope ?? workspaces?.scope;
    client = {
      scope: followed,
      workspaces,
      readOnly: transport.readOnly,
      ...(transport.places ? { places: true } : {}),
      ...(transport.attachmentUrls ? { attachmentUrls: true } : {}),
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
