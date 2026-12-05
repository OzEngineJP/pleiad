import { openWorkspaceData as openStore } from './store.mjs';
import { workspaceTransfer } from './transfer.mjs';

export function openWorkspaceData(dataDir, options) {
  const store = openStore(dataDir, options);
  const { transfer, ...service } = store;
  return { ...service, ...workspaceTransfer(store) };
}

/** The same, with the store's own helpers kept (transfer): for the host's AI page operations and moves between places. */
export function openWorkspaceStore(dataDir, options) {
  const store = openStore(dataDir, options);
  return { ...store, ...workspaceTransfer(store) };
}
