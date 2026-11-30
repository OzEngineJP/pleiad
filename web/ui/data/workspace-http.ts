import { createWorkspaceHttpTransport } from '../../transport.mjs';

export { createWorkspaceHttpTransport };
export type WorkspaceTransport = ReturnType<typeof createWorkspaceHttpTransport> & { readOnly?: boolean };
