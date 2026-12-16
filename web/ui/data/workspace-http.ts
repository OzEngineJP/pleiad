import { createWorkspaceHttpTransport } from '../../transport.mjs';

export { createWorkspaceHttpTransport };

/** 共同編集で手元に持つ 1 ページの複製（core/plus/live-page.mjs の openLivePage） */
/** 送る状態（core/workspace-data/sync.mjs の pageSync の state。quota は容量を超えたときだけ） */
export type LiveSyncState = { status: string; dirty: boolean; code?: string; quota?: { kind: string; limit: number } };
/** 画面の中の 1 点: ブロックの id、入れ物の中の子の番号（path）、改行で分けた何行目か（segment）、その行の中の UTF-16 の位置（offset） */
export type CursorPoint = { blockId: string; path: number[]; segment: number; offset: number };
export type CursorSelection = { anchor: CursorPoint; head: CursorPoint };
/** このページを開いている、自分以外の人。cursor は、いまの複製の上の位置（読むだけの人・外れている人は無い） */
export type PagePeer = { uid: string; name: string; color: string; cursor?: CursorSelection };
export type LivePage = {
  ready: Promise<void>;
  access: () => 'read' | 'edit' | undefined;
  status: () => LiveSyncState;
  blocks: () => unknown[];
  edit: (edits: unknown[]) => unknown[];
  refresh: () => Promise<void>;
  flush: () => Promise<void>;
  presence: () => PagePeer[];
  setCursor: (selection: CursorSelection | null) => void;
  close: () => void;
};
export type LivePageHandlers = {
  onChange?: () => void;
  onState?: (state: LiveSyncState) => void;
  onStructure?: (structure: { type: string; id: string; version?: number }) => void;
  onPresence?: (peers: PagePeer[]) => void;
};
export type LivePages = { open: (meta: { id: string; generation: number; databaseViews?: unknown[] }, handlers?: LivePageHandlers) => LivePage };

/** 開いているデータベースの変更の知らせ（core/plus/live-page.mjs の createLiveDatabases・workspace-live-host.mjs の hostLiveDatabases） */
export type LiveDatabases = { watch: (databaseId: string, onNotice: (notice: { type: string }) => void) => () => void };

export type WorkspaceTransport = Omit<ReturnType<typeof createWorkspaceHttpTransport>, 'places'> & { places?: boolean; readOnly?: boolean; live?: LivePages; liveDatabases?: LiveDatabases; attachmentUrls?: boolean };
