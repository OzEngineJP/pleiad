import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { createChildSubagentIndex, groupByOwner, visibleRows } from '../../background-model.mjs';
import { t } from '../../i18n.mjs';
import { closeDialog, openDialog } from '../../motion.mjs';
import { createWorkDetail, createWorkHostTree } from '../../work-detail.mjs';
import { createWorkSide, workDialogState } from '../../work-side.mjs';
import { DelayedWait } from '../components/DelayedWait';
import { WorkDialog, type WorkDialogLabels } from './WorkDialog';
import { WorkDetailHead, type WorkDetailHeadProps } from './WorkDetailHead';
import { WorkList, type WorkListProps } from './WorkList';

export type WorkItem = {
  key: string; group: string; title: string; request?: string; source?: string;
  childId?: string; depth?: number; rootLive?: boolean; live: boolean; waiting?: boolean; owner?: string | null;
  taskId?: string; rootTaskId?: string; parentId?: string; agentId?: string; host?: { hostId: string };
};
type SideOptions = Omit<Parameters<typeof createWorkSide>[0], 'dialog' | 'openButton' | 'closeButton'>;
type Snapshot = { [key: string]: unknown; messages?: unknown[] };
type WorkEvent = { type: string; sessionId?: string; [key: string]: unknown };
type Slots = {
  dialog: HTMLDialogElement; history: HTMLElement; frame: HTMLElement; composer: HTMLElement;
  toc: HTMLElement; browser: HTMLElement; more: HTMLElement;
};
export type WorkRootFactory = (host: HTMLElement) => { render(node: ReactNode): void; unmount(): void };
type ChildTimelineOptions = { window?: boolean; bulk?: boolean; tail?: number; tailBytes?: number; older?: Record<string, unknown> };

export type WorkOptions = {
  createRoot: WorkRootFactory;
  operations: {
    childTimeline: (sessionId: string, options?: ChildTimelineOptions) => Promise<Snapshot>;
    instructions: ReturnType<typeof import('../data/conversation-support.mjs').createConversationSupportOperations>['instructions'];
    watchModal: ReturnType<typeof import('../data/conversation-support.mjs').createConversationSupportOperations>['watchModal'];
    loadSubagent: ReturnType<typeof import('../data/conversation-support.mjs').createConversationSupportOperations>['loadSubagent'];
    hostTaskView: ReturnType<typeof import('../data/conversation-support.mjs').createConversationSupportOperations>['hostTaskView'];
    taskStatus: ReturnType<typeof import('../data/conversation-support.mjs').createConversationSupportOperations>['taskStatus'];
  };
  readChild?: (id: string, options?: ChildTimelineOptions) => Promise<Snapshot>;
  loadHistory?: (args: { sessionId: string; live?: boolean }, prev: Snapshot | null, options?: { window?: boolean; bulk?: boolean }) => Promise<Snapshot>;
  loadOlderHistory?: (id: string, older: Record<string, unknown>, options?: { bulk?: boolean }) => Promise<Snapshot>;
  mountHistory: (host: HTMLElement, target: {
    frame: HTMLElement; item: WorkItem; mode: 'child' | 'host' | 'native' | 'ledger';
    loadOlder?: (older: Record<string, unknown>, options?: { bulk?: boolean }) => Promise<Snapshot>;
  }) => {
    setSnapshot(data: Snapshot, options: { item: WorkItem; initial: boolean; full: boolean }): unknown;
    update(item: WorkItem): void;
    onEvent(event: WorkEvent): void;
    dispose(): void;
  };
  mountComposer: (host: HTMLElement, target: { sessionId: string; item: WorkItem }) => {
    adopt(data: Snapshot): void;
    update(item: WorkItem): void;
    onEvent(event: WorkEvent): void;
    dispose(): void;
  };
  mountRightPanel: (target: Omit<Slots, 'history'> & { sessionId: string | null; item: WorkItem; history: ReturnType<WorkOptions['mountHistory']> }) => { dispose(): void };
  mountCommand: (host: HTMLElement, item: WorkItem) => { update(item: WorkItem): void; dispose(): void };
  hostInfo: (id: string) => { online?: boolean; view?: boolean; features?: { instructionAnchor?: boolean } } | undefined;
  currentSession: () => string | null;
  hold?: (history: HTMLElement, urgent: boolean) => boolean;
  reread?: () => boolean;
  now?: () => number;
  dialog: HTMLDialogElement;
  content: HTMLElement;
  labels: WorkDialogLabels;
  side: SideOptions;
  items: (scope: string[] | null, hosts: ReturnType<typeof createWorkHostTree>, archive: ReturnType<typeof createChildSubagentIndex> | null) => WorkItem[];
  nativeArchive?: {
    subagents: ReturnType<typeof import('../data/conversation-support.mjs').createConversationSupportOperations>['subagents'];
    tasks: (scope: string[] | null) => object[];
  };
  watchIndex: (ids: string[], listener: () => void) => () => void;
  ownerGroup?: (owner: string | null) => { name: string; logo?: Node | null };
  row: (item: WorkItem) => WorkListProps['groups'][number]['rows'][number];
  head: (item: WorkItem, controls: { back: () => void; entries: HTMLElement[] }) => WorkDetailHeadProps;
  onStatus?: (status: { item: WorkItem; state: 'loading' | 'ready' | 'failed'; error?: unknown; retained?: boolean; shownAt?: number }) => void;
};

export function mountWorkSupport(options: WorkOptions) {
  const { dialog, content, createRoot } = options;
  const elements = new Map<string, HTMLElement>();
  const slot = (name: string) => (element: HTMLElement | null) => {
    if (element) elements.set(name, element);
    else elements.delete(name);
  };
  const shell = createRoot(content);
  let listWaiting = false;
  const renderShell = () => shell.render(<WorkDialog labels={options.labels} close={close} slot={slot}
    setFolded={folded => side.set(folded)} waiting={listWaiting} />);
  flushSync(renderShell);
  function node(id: string) {
    const element = elements.get(id);
    if (!element) throw new Error(`Work dialog is missing ${id}`);
    return element;
  }
  const listRoot = createRoot(node('workList'));
  const headRoot = createRoot(node('workHead'));
  const statusRoot = createRoot(node('workLoadStatus'));
  const split = node('workSplit');
  const count = node('workCount');
  const slots = {
    dialog, history: node('workBody'), frame: node('workBodyFrame'), composer: node('workComposerSlot'),
    toc: node('workTocEntry'), browser: node('workBrowserEntry'), more: node('workMore'),
  };
  const entries = [slots.toc, slots.browser, slots.more];
  const side = createWorkSide({ ...options.side, dialog, openButton: node('workOpenList'), closeButton: node('workCloseList') });
  const hosts = createWorkHostTree({ changed: render, now: options.now });
  const archive = options.nativeArchive && createChildSubagentIndex({ subagents: options.nativeArchive.subagents, changed: render, now: options.now });
  const detail = createWorkDetail({
    ...options,
    onHostTree: hosts.update,
    onStatus(status: Parameters<NonNullable<WorkOptions['onStatus']>>[0]) {
      options.onStatus?.(status);
      const loading = t('dialog.work.loading');
      const message = status.error instanceof Error ? status.error.message : String(status.error ?? '');
      statusRoot.render(status.state === 'loading'
        ? <DelayedWait key={status.item.key} label={loading}><div className="work-head">{loading}</div></DelayedWait>
        : status.state === 'failed' ? <div className="work-head">{t('dialog.work.readFailed', { error: message })}</div> : null);
    },
    hold: options.hold,
  });
  let selected: string | null = null;
  let scope: string[] | null = null;
  let unwatch: (() => void) | null = null;
  let endedLimit = 10;
  let disposed = false;
  let opened = false;
  let closing = false;
  let narrowDetail = false;
  node('workTitle').textContent = t('dialog.work.title');

  function render() {
    if (!opened || disposed) return;
    if (options.nativeArchive) archive?.update(options.nativeArchive.tasks(scope));
    const items = options.items(scope, hosts, archive ?? null);
    const previous = detail.item as WorkItem | null;
    const item = items.find(row => row.key === selected) ?? (previous?.group === 'command' && previous.key === selected ? previous : items[0]) ?? null;
    selected = item?.key ?? null;
    const { live: liveCount, ended: endedCount, waiting } = workDialogState(items);
    count.textContent = t('dialog.work.count', { live: liveCount, ended: endedCount });
    if (waiting !== listWaiting) {
      listWaiting = waiting;
      renderShell();
    }
    split.classList.toggle('showing', Boolean(selected && narrowDetail));
    const agents = items.filter(row => row.group !== 'command');
    const live = agents.filter(row => row.rootLive ?? row.live);
    const ended = agents.filter(row => !(row.rootLive ?? row.live));
    const commands = items.filter(row => row.group === 'command');
    const limited = visibleRows(ended, endedLimit);
    const groups: WorkListProps['groups'] = [];
    if (scope && options.ownerGroup) {
      for (const [owner, rows] of groupByOwner(agents)) {
        const shown = visibleRows(rows as WorkItem[], endedLimit);
        groups.push({ id: String(owner), ...options.ownerGroup(owner), rows: shown.rows.map(options.row),
          ...(shown.remaining ? { more: t('dialog.work.showMore', { count: shown.remaining }) } : {}) });
      }
    } else {
      if (live.length) groups.push({ id: 'running', name: t('dialog.work.groupRunning'), rows: live.map(options.row) });
      if (ended.length) groups.push({ id: 'ended', name: t('dialog.work.groupEnded'), rows: limited.rows.map(options.row),
        ...(limited.remaining > 0 ? { more: t('dialog.work.showMore', { count: limited.remaining }) } : {}) });
    }
    if (commands.length) groups.push({ id: 'commands', name: t('dialog.work.groupCommands'), rows: commands.map(options.row) });
    listRoot.render(<WorkList groups={groups} selected={selected} empty={t('dialog.work.none')}
      select={select} showMore={() => { endedLimit += 10; render(); }} />);
    headRoot.render(item ? <WorkDetailHead {...options.head(item, { entries, back })} /> : null);
    if (!item || item.group === 'command') statusRoot.render(null);
    detail.select(item, slots);
  }
  function select(key: string) { selected = key; narrowDetail = true; render(); }
  function back() { narrowDetail = false; render(); }
  function onClose() {
    if (!opened) return;
    opened = false;
    closing = false;
    unwatch?.();
    unwatch = null;
    void detail.close();
    archive?.close();
    statusRoot.render(null);
    side.end();
  }
  // 閉じる動きの間は片付けを待つ（動きの終わりの dialog.close() で来る close イベントが onClose を呼ぶ）。動かさない環境は、その場で閉じて片付ける
  function close() {
    if (dialog.open) {
      void closeDialog(dialog);
      if (dialog.open) { closing = true; return; }
    }
    onClose();
  }
  dialog.addEventListener('close', onClose);

  return {
    open(key?: string, roots?: string[]) {
      if (disposed) return;
      if (!opened) {
        endedLimit = 10;
        side.begin();
        void openDialog(dialog);
        opened = true;
      } else if (closing) {
        // 閉じる動きの途中で開き直した: 今の見た目から開く側へ返す
        closing = false;
        void openDialog(dialog);
      }
      scope = roots ?? null;
      narrowDetail = Boolean(key);
      selected = key ?? null;
      unwatch?.();
      const current = options.currentSession();
      unwatch = options.watchIndex(scope ?? (current ? [current] : []), render);
      render();
    },
    close, select, update: render,
    onEvent: detail.onEvent, reconnect: detail.reconnect, waitForDetail: detail.waitForDetail,
    layout: side.layout, toggleList: side.toggle,
    get selectedItem() { return detail.item; },
    get history() { return detail.history; },
    dispose() {
      if (disposed) return;
      close();
      onClose(); // 閉じる動きの途中でも、片付けはここで済ませる
      disposed = true;
      dialog.removeEventListener('close', onClose);
      void detail.dispose();
      hosts.dispose();
      archive?.dispose();
      side.dispose();
      listRoot.unmount();
      headRoot.unmount();
      statusRoot.unmount();
      node('workEntries').append(...entries);
      shell.unmount();
    },
  };
}
