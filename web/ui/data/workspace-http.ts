import { createWorkspaceHttpTransport } from '../../transport.mjs';

export { createWorkspaceHttpTransport };

/** 共同編集で手元に持つ 1 ページの複製（core/plus/live-page.mjs の openLivePage） */
/** 送る状態（core/workspace-data/sync.mjs の pageSync の state。quota は容量を超えたときだけ） */
export type LiveSyncState = { status: string; dirty: boolean; code?: string; quota?: { kind: string; limit: number } };
export type LivePage = {
  ready: Promise<void>;
  access: () => 'read' | 'edit' | undefined;
  status: () => LiveSyncState;
  blocks: () => unknown[];
  edit: (edits: unknown[]) => unknown[];
  refresh: () => Promise<void>;
  flush: () => Promise<void>;
  close: () => void;
};
export type LivePageHandlers = {
  onChange?: () => void;
  onState?: (state: LiveSyncState) => void;
  onStructure?: (structure: { type: string; id: string; version?: number }) => void;
};
export type LivePages = { open: (meta: { id: string; generation: number; databaseViews?: unknown[] }, handlers?: LivePageHandlers) => LivePage };

export type WorkspaceTransport = ReturnType<typeof createWorkspaceHttpTransport> & { readOnly?: boolean; live?: LivePages };
