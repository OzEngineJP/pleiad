import { openWorkspaceData as openStore } from './store.mjs';
import { workspaceTransfer } from './transfer.mjs';

export function openWorkspaceData(dataDir, options) {
  const store = openStore(dataDir, options);
  const { transfer, ...service } = store;
  return { ...service, ...workspaceTransfer(store) };
}
