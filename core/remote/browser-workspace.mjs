import { randomUUID } from 'node:crypto';
import { BUNDLE_PATH, staticAssetPath } from '../../web/remote/browser-wire.mjs';

export const BROWSER_SCOPE_HEADER = 'x-pleiad-browser-scope';
const pending = new Map();

// The forwarder and the host HTTP server run in the same process. Pass a
// single-use handle over loopback, never a workspace supplied by the client.
export function forwardBrowserScope(scope) {
  const handle = randomUUID();
  pending.set(handle, scope);
  return { handle, release: () => pending.delete(handle) };
}

export function takeBrowserScope(handle) {
  const scope = pending.get(handle);
  pending.delete(handle);
  return scope;
}

export function browserWorkspaceKey(scope) {
  return scope.workspaceKind === 'personal' ? null : scope.tenantId;
}

export function browserPartition(scope) {
  return scope ? JSON.stringify([scope.uid, scope.tenantId]) : null;
}

const WORKSPACE_COMMANDS = new Set(['listSessions', 'newSession', 'backends', 'modes', 'models', 'efforts']);
const CONVERSATION_COMMANDS = new Set([
  'loadSession', 'watchSession', 'presence', 'sendMessage', 'listMessages', 'saveDraft',
  'setTurnSettings', 'applyTurnSettingsNow', 'abort', 'resume', 'messageAction', 'attachFile', 'attachStart',
]);

// The optional claims of a browser admission ticket that may widen the access. Plus names the host a cloud host
// (cloudGeneration) and, for an organization's cloud host, the member's role in it (workspaceRole).
// null: the ticket is malformed and must be refused.
export function browserTicketExtras(claims) {
  const { workspaceKind, workspaceRole, cloudGeneration } = claims ?? {};
  if (workspaceRole !== undefined &&
      (workspaceKind !== 'organization' || !['owner', 'admin', 'member'].includes(workspaceRole))) return null;
  if (cloudGeneration !== undefined && !(Number.isInteger(cloudGeneration) && cloudGeneration >= 0)) return null;
  return {
    ...(cloudGeneration !== undefined ? { hostKind: 'cloud', cloudGeneration } : {}),
    ...(workspaceRole !== undefined ? { workspaceRole } : {}),
  };
}

// What a browser connection may do on this host (docs/specs/remote-relay.md).
// 'remote': the same commands as a paired phone or PC, settings included. A personal workspace is always
// its owner's own host. An organization's cloud host serves only that organization, so its owner or admin
// gets the same. The role comes from the Plus ticket, and the host checks its own cloud identity, so a
// ticket for another organization or for a PC never widens anything.
// 'conversation': only the conversations of that workspace (an organization on a PC, or a member).
// Place limits stay for both: browser connections are never local (OS actions, voice, host-only commands).
export function browserAccess(scope, { cloudTenantId = null } = {}) {
  if (!scope) return null;
  // A member of a shared host (owner:false, core/remote/shared-host.mjs) is never the host's owner: only that workspace's conversations.
  if (scope.owner === false) return 'conversation';
  if (scope.workspaceKind === 'personal') return 'remote';
  const ownCloud = typeof cloudTenantId === 'string' && cloudTenantId &&
    scope.hostKind === 'cloud' && scope.tenantId === cloudTenantId.toLowerCase();
  if (ownCloud && (scope.workspaceRole === 'owner' || scope.workspaceRole === 'admin')) return 'remote';
  return 'conversation';
}

// The session a browser command touches. null: none (host-wide). undefined: refused.
// 'conversation' connections have no generic operation or host-management surface.
export function browserCommandTarget(command, args, access = 'conversation') {
  if (WORKSPACE_COMMANDS.has(command)) return args?.sourceSessionId ?? args?.sessionId ?? null;
  if (access === 'remote') {
    const inner = command === 'invoke' ? args?.args : args;
    const id = inner?.sessionId ?? inner?.sourceSessionId;
    return typeof id === 'string' && id ? id : null;
  }
  if (!CONVERSATION_COMMANDS.has(command)) return undefined;
  if (command === 'watchSession' && ![undefined, 'main', 'modal'].includes(args?.slot)) return undefined;
  if (['watchSession', 'loadSession', 'presence'].includes(command) && !args?.sessionId) return null;
  return typeof args?.sessionId === 'string' && args.sessionId ? args.sessionId : undefined;
}

export function browserHttpResource(pathname, access = 'conversation') {
  if (['/present-body', '/tool-input', '/local-file'].includes(pathname)) return 'conversation';
  if (pathname === '/' || pathname === '/index.html' || pathname === '/auth-check' ||
      pathname === BUNDLE_PATH || /^\/bulk\/[a-f0-9]{32}$/.test(pathname)) return 'application';
  if (staticAssetPath(pathname)) return 'application';
  if (access === 'remote') {
    if (pathname === '/file-preview') return 'conversation';
    if (/^\/computer-shot\/[0-9a-f]{32}\.jpg$/.test(pathname)) return 'application';
  }
  return null;
}
