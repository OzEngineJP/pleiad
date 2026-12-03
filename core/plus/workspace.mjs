import { createHash } from 'node:crypto';
import { OpError, stableStringify } from '../ops/registry.mjs';
import { PlusError } from './client.mjs';
import { createPlusWorkspacePages, listWorkspaceTenants, relayErrorOf } from './workspace-pages.mjs';
import { workspaceItem } from './workspace-operations.mjs';

const agentError = error => {
  const relay = relayErrorOf(error);
  const code = { FORBIDDEN: 'WORKSPACE_FORBIDDEN', UNAUTHORIZED: 'WORKSPACE_SIGN_IN_REQUIRED',
    CONFLICT: 'WORKSPACE_CONFLICT', UNAVAILABLE: 'WORKSPACE_UNAVAILABLE' }[relay.code] ?? relay.code;
  return code ? new OpError(code, relay.detail ?? relay.message) : error;
};

export function createWorkspaceOperations({ session, workspaceOf }) {
  const relays = new Map();
  async function request(path, body, expectedUid, headers) {
    try {
      return await session.client.request('POST', path, { body, headers, expectedUid });
    } catch (error) {
      if (!(error instanceof PlusError)) throw error;
      const code = {
        unauthenticated: 'WORKSPACE_SIGN_IN_REQUIRED',
        no_personal_workspace: 'NO_PERSONAL_WORKSPACE',
      }[error.code] ?? ({
        400: 'INVALID',
        403: 'WORKSPACE_FORBIDDEN',
        404: 'NOT_FOUND',
        409: error.message === 'request_id_reused' ? 'REQUEST_ID_REUSED' : 'WORKSPACE_CONFLICT',
      })[error.status] ?? 'WORKSPACE_UNAVAILABLE';
      throw new OpError(code, error.status === 409 && code === 'WORKSPACE_CONFLICT'
        ? 'The page or block changed. Run workspace.readPage before editing again.'
        : error.message);
    }
  }

  async function scope(sessionId, selectedWorkspace) {
    const { signedIn, uid } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to use workspace operations.');
    const conversationWorkspace = await workspaceOf(sessionId);
    if (!conversationWorkspace) throw new OpError('NOT_FOUND', 'Conversation not found.');
    if (conversationWorkspace !== 'personal' && selectedWorkspace && selectedWorkspace !== conversationWorkspace) {
      throw new OpError('WORKSPACE_FORBIDDEN', 'This conversation is restricted to its organization.');
    }
    return { uid, conversationWorkspace, workspace: selectedWorkspace ?? conversationWorkspace };
  }

  async function list(sessionId, selectedWorkspace) {
    const { uid, conversationWorkspace, workspace } = await scope(sessionId, selectedWorkspace);
    let items;
    try { items = (await listWorkspaceTenants(session.client, uid)).map(workspaceItem); }
    catch (error) { throw agentError(error); }
    if ((await session.status({ refresh: false })).uid !== uid) {
      throw new OpError('WORKSPACE_FORBIDDEN', 'Pleiad Plus account changed');
    }
    items = items.filter(item => conversationWorkspace === 'personal' || item.id === conversationWorkspace);
    const selected = items.find(item => workspace === 'personal' ? item.kind === 'personal' : item.id === workspace);
    return { uid, items, selected };
  }

  return {
    async list(sessionId) {
      const { items, selected } = await list(sessionId);
      return { items, current: selected?.id ?? null };
    },
    async prepareScreen(sessionId, selectedWorkspace) {
      const { uid, selected } = await list(sessionId, selectedWorkspace);
      if (!selected) throw new OpError('WORKSPACE_FORBIDDEN', 'Workspace is unavailable to this account.');
      return { uid, tenantId: selected.id };
    },
    async runScreen(operation, input, fixed) {
      const key = JSON.stringify([fixed.uid, fixed.tenantId]);
      if (!relays.has(key)) {
        if (relays.size >= 20) relays.delete(relays.keys().next().value);
        relays.set(key, createPlusWorkspacePages({ session, fixed }));
      }
      try { return await relays.get(key).run(operation, input); }
      catch (error) { throw agentError(error); }
    },
    async prepare(sessionId, op, input, selectedWorkspace) {
      const { uid, workspace } = await scope(sessionId, selectedWorkspace);
      const sessionRef = createHash('sha256').update(sessionId).digest('hex');
      const digest = createHash('sha256').update(stableStringify(JSON.parse(JSON.stringify(input)))).digest('hex');
      const grant = await request('/v1/workspace-agent/grant', {
        workspace, sessionRef, op, digest, targetId: input.pageId ?? input.databaseId ?? null, expectedUid: uid,
      }, uid);
      return { ...grant, uid };
    },
    execute(op, input, { tenantId, ticket, uid }) {
      return request('/v1/tenants/' + encodeURIComponent(tenantId) + '/workspace-agent/' + op,
        input, uid, { 'x-pleiad-workspace-grant': ticket });
    },
  };
}
