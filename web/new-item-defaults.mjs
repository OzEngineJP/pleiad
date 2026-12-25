import { currentWorkspaceId } from './current-workspace.mjs';

export function creationDefaults(filter, { defaultHost, defaultBackend, blockedHost }, kind) {
  // ほかのホストの行から作った候補はフォルダーの名前だけで、作業場所にはできない
  const dir = /[\\/]/.test(filter.dir ?? '') ? filter.dir : null;
  const selected = filter.backends ?? [];
  const backend = selected.includes(defaultBackend) ? defaultBackend : selected[0];
  const hostId = !currentWorkspaceId() && filter.host && !blockedHost?.(filter.host) ? filter.host : defaultHost;
  if (kind === 'bot') return { hostId, backend, folders: dir ? [{ path: dir, access: 'rw' }] : [] };
  if (kind === 'channel') return { hostId };
  const thread = { cwd: dir ?? undefined, status: filter.status };
  return kind === 'thread' ? thread : { ...thread, hostId, backend };
}
