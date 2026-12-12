import { currentWorkspaceId } from './current-workspace.mjs';

export function creationDefaults(filter, { defaultHost, defaultBackend, blockedHost }, kind) {
  const selected = filter.backends ?? [];
  const backend = selected.includes(defaultBackend) ? defaultBackend : selected[0];
  const hostId = !currentWorkspaceId() && filter.host && !blockedHost?.(filter.host) ? filter.host : defaultHost;
  if (kind === 'bot') return { hostId, backend, folders: filter.dir ? [{ path: filter.dir, access: 'rw' }] : [] };
  if (kind === 'channel') return { hostId };
  const thread = { cwd: filter.dir ?? undefined, status: filter.status };
  return kind === 'thread' ? thread : { ...thread, hostId, backend };
}
