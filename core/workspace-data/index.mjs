import { openData } from '../data-schema.mjs';
import { workspaceAttachmentsDir } from '../paths.cjs';
import { workspaceData } from './store.mjs';
import { workspaceTransfer } from './transfer.mjs';

/** The store on this PC's database. close() gives the database back. */
function openStore(dataDir, options) {
  const handle = openData(dataDir);
  try {
    return { ...workspaceData(handle.db, { ...options, attachmentsDir: workspaceAttachmentsDir(dataDir) }), close: handle.release };
  } catch (error) { handle.release(); throw error; }
}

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
