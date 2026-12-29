import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleIds, type TitleTranslations } from './history/ConversationTitle';
import { Button } from './components/Button';
import { createRoot } from 'react-dom/client';
import { createLocationSource } from './data-location/source';
import { FirstLocation } from './data-location/DataLocationSettings';
import { DataLocationNotice } from './data-location/DataLocationNotice';
import { DataLocationWindows } from './data-location/DataLocationWindows';
import { presentCallWindow } from './call-window';
import { lazy, Suspense, useReducer, useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { PageLoading } from './workspace-pages/PageLoading';
import { linkedPageTarget, type PagePlace } from './workspace-pages/page-location';
import { t } from '../i18n.mjs';
import { createHistoryBodies } from './history/HistoryBodies';
import { ScheduledOutbox } from './history/ScheduledOutbox';
import { ConversationHeader, presentBrowserEntry, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { AuthLinkContents } from './components/AuthLinkContents';
import { RangeField, type RangeFieldProps } from './components/RangeField';
import { ContextInstructions } from './side-tools/ContextInstructions';
import { mountHeaderUsage as presentHeaderUsage } from './composer/HeaderUsage';
import { mountAgentCard as presentAgentCard } from './composer/AgentCard';
import { mountWorkspacePlace as presentWorkspacePlace } from './composer/WorkspacePlacePop';
import { mountCommentTray as presentCommentTray } from './preview/CommentTray';
import { commentsGet, commentsRemoveSent, commentsSnapshot, commentsWatch } from './preview/comments';
import { inkClearSent, inkEntries, inkMetaSnapshot, inkSnapshot, type InkMetaSnapshot, type InkSnapshot } from './preview/ink';
import { requestShot, type ShotAsk } from './preview/shot';
import { mountWaitsBar } from './composer/WaitsBar';
import { createChannelPosts as mountPosts, LoadError } from './channels/ChannelPosts';
import { mountSendingRow } from './channels/SendingRow';
import { contentsHost, plainHost, createComposerNotices as mountComposerNotices, createThreadComposer as mountThreadComposer } from './channels/ChannelComposer';
import { getSelfPerson, personSrc, PersonFaceView, subscribeSelfPerson, type PersonFaceProps } from './parts/PersonFace';
import { ReactionAddButton, ReactionRow } from './channels/Reactions';
import { ThreadFoot } from './channels/ThreadFoot';
import { ChannelBoard, type ChannelBoardProps } from './channels/ChannelBoard';
import { BoardDest, type BoardDestProps } from './channels/BoardDest';
import { LayoutSegment, ViewSegment, type ChannelViewSwitchProps } from './channels/ChannelViewSwitch';
import { FoldRow, type FoldRowApi } from './channels/FoldRow';
import { CallEntry, RoomMarks, ContinuedCall, type Entry } from './channels/ConversationCall';
import { requestId } from './call/parts';
import { createCallController } from './call/controller.mjs';
import { CALL_VERSION, PageChunk, POST_LIMIT, parseCallOutput } from '../../core/call/contract.mjs';
import { SharePicker, type CallPicker } from './channels/ChannelCall';
import { CallScreen, IncomingCards, MiniWindow, type CallWindowProps } from './call';
import { bindAndroidCalls } from './call/android.mjs';
import { ThreadHeader, THREAD_IDS, type ThreadCrumb, type ThreadHeaderActions, type ThreadHeaderParts, type ThreadHeaderTranslations } from './channels/ThreadHeader';
import { createBotPage as mountBotPage } from './channels/BotPage';
import { createDeleteConfirmation as mountDeleteConfirmation } from './channels/BotDeleteDialog';
import { createAbortConfirmation as mountAbortConfirmation } from './patterns/AbortConfirm';
import { createBotOnboarding as mountOnboarding } from './channels/BotOnboarding';
import { createBotIdentity as mountIdentity } from './channels/BotIdentity';
import { createBotFolders as mountFolders } from './channels/BotFolders';
import { openRoutineDialog as mountRoutine } from './channels/RoutineDialog';
import { openChannelSettings as mountChannelSettings } from './channels/ChannelSettingsDialog';
import { createRoutingCandidateUsage as mountUsage } from './channels/RoutingCandidateUsage';
import { createMessageOverlays as configureMessageOverlays, createMenuPresentation as configureMenuPresentation } from './components/MessageOverlays';
import type { MenuLabels } from './components/Menu';
import { NotificationList, type NotificationListProps } from './conversation-support/NotificationList';
import { createMobileNotifyBand as presentMobileNotifyBand } from './conversation-support/MobileNotifyBand';
import { ChangeLog, type ChangeLogProps } from './conversation-support/ChangeLog';
import { NoAgent, type NoAgentView } from './conversation-support/NoAgent';
import { ArowList } from './agents/ArowList';
import { LoginBox } from './agents/LoginBox';
import { WorkList, type WorkListProps } from './conversation-support/WorkList';
import { ResumeStrip, type ResumeStripProps } from './conversation-support/ResumeStrip';
import { OpenDelegate } from './history/DelegateCard';
import { presentResendBand } from './history/ResendBand';
import { presentMermaid } from './history/MermaidDiagram';
import { registerFoldControls } from './history/FoldControls';
import { registerCodeCopy } from './history/CodeCopy';
import { presentPagePreview, registerMessageRefs } from './history/MessageRefs';
import { presentLatestButton } from './conversation-support/LatestButton';
import { RailTip } from './conversation-support/RailTip';
import { TocRows, type TocRow } from './conversation-support/TocRows';
import { ConnectionNotice, type ConnectionNoticeProps } from './conversation-support/ConnectionNotice';
import { WorkDialog, type WorkDialogLabels } from './conversation-support/WorkDialog';
import { openMountedDialog } from './components/Dialog';
import { WorkDetailHead, type WorkDetailHeadProps } from './conversation-support/WorkDetailHead';
import { UpdateNotices, type UpdateNoticesProps } from './conversation-support/UpdateNotices';
import { watchRowsPrivacyPlacement } from '../rows-privacy-placement.mjs';
import { mountDictation as presentDictation, mountVoiceControls as presentVoiceControls } from './conversation-support/VoiceControls';
import { mountTodoRow as presentTodoRow } from './conversation-support/TodoRow';
import { mountTodoControls as presentTodoControls } from './conversation-support/TodoControls';
import { createTodoMenu as presentTodoMenu } from './conversation-support/TodoMenu';
import { mountTodoPage as presentTodoPage } from './conversation-support/TodoPage';
import { TaskChrome, type TaskChromeProps } from './conversation-support/TaskChrome';
import * as todoPresentation from './conversation-support/TodoPresentation';
import { mountTodoBoard as presentTodoBoard } from './conversation-support/TodoBoard';
import { mountTodoChooser } from './conversation-support/TodoChooser';
import { mountMarkdownToolbar } from './conversation-support/MarkdownToolbar';
import { mountMarkdownAttachment as presentMarkdownAttachment } from './conversation-support/MarkdownAttachment';
import { mountPlusApproval as presentPlusApproval } from './frame/settings/PlusApproval';
import { mountRemoteApproval as presentRemoteApproval } from './frame/settings/RemoteApproval';
import * as searchSurfaces from './conversation-support/SearchSurfaces';
import * as routingRetry from './conversation-support/RoutingRetry';
import { CompactionControls, ContextMeterMenu, ContextStripMeter, ContextStripStatus, ContextUsage } from './history/ContextUsage';
import type { ComponentProps, ComponentType, ReactNode } from 'react';
import { FilePreviewContent } from './side-tools/FilePreviewContent';
import { type FilePreviewPaneActions } from './side-tools/FilePreviewPane';
import { mountFilePreviewPane as presentFilePreviewPane, mountFilePreviewState as presentFilePreviewState } from './side-tools/filePresentation';
import { mountBrowserTreeFrame as presentBrowserTreeFrame } from './side-tools/BrowserTreeFrame';
import { AddressSuggestions, type AddressSuggestionsProps } from './side-tools/AddressSuggestions';
import { AddressLocation, type AddressLocationProps } from './side-tools/AddressLocation';
import { mountBrowserPageStatus as presentBrowserPageStatus } from './side-tools/BrowserPageStatus';
import { mountAddressToolbar as presentAddressToolbar } from './side-tools/AddressToolbar';
import { PdfPreview, type PdfPreviewProps } from './side-tools/PdfPreview';
import { GitDiffView, type GitDiffViewProps } from './side-tools/GitDiffView';
import { GitCommitGraph, type GitCommitGraphProps } from './side-tools/GitCommitGraph';
import { GitChangeBox, type GitChangeBoxProps } from './side-tools/GitChangeBox';
import { GitBranch, GitNotice, GitTabs, type GitBranchProps, type GitTabsProps } from './side-tools/GitPanelHeader';
import { GitPullRequests, type GitPullRequestsProps } from './side-tools/GitPullRequests';
import { mountLinkStatus as presentLinkStatus } from './side-tools/LinkStatus';
import { mountPanelHandoff as presentPanelHandoff } from './side-tools/PanelHandoff';
import { ImageLightbox, type ImageLightboxProps } from './side-tools/ImageLightbox';
import { WorktreeList, type WorktreeListProps } from './side-tools/WorktreeList';
import { PhoneInputSheet, type PhoneInputSheetProps } from './side-tools/PhoneInputSheet';
import { PendingAttachment } from './side-tools/PendingAttachment';
import { ComputerCaptureDialog } from './side-tools/ComputerCaptureDialog';
import { registerReactEntry } from '../react-entry.mjs';
import { ChromeSurface, type ChromeSurfaceProps } from './side-tools/ChromeSurface';
import { DownloadRows, type DownloadRowsProps } from './side-tools/DownloadRows';
import { BrowserOverview, type BrowserOverviewProps } from './side-tools/BrowserOverview';
import { ContextChanges, type ContextChangesProps } from './side-tools/ContextChanges';
import { LineDifferenceRows, type LineDifferenceProps } from './patterns/LineDifference';
import { ContextAmount, type ContextAmountProps } from './side-tools/ContextAmount';
import { ContextPlace, type ContextPlaceProps } from './side-tools/ContextPlace';
import { BrowserTab, type BrowserTabProps } from './side-tools/BrowserTab';
import { BrowserControlBadge, type BrowserControlBadgeProps } from './side-tools/BrowserControlBadge';
import { FileTreeRow, type FileTreeRowProps } from './side-tools/FileTreeRow';
import { createSidebarViewport as configureSidebarViewport } from './SidebarViewport';
import { AppFrame, type AppFrameProps } from './frame/AppFrame';
import { provideNavHistory, type NavHistoryStore } from './frame/nav-history-hub';
import { desktopSettingsEntries, watchSettingTabs, type DesktopSettingsSources } from './frame/desktopSettings';
import type { FrameArea, FrameState, SettingsEntry, Translate } from './frame/types';
import { createCheckingHost, mountPlusEntrance as mountEntrance, PlusEntrance } from './frame/PlusEntrance';
import { plusSettingsEntries, type PlusSettingsContract, type PlusSettingsHandlers } from './frame/PlusSettingsEntry';
import { frameId } from '../frame-routes.mjs';
import { BellIcon, SolidRailIcon } from './frame/icons';
import { createWorkspaceDataTransport } from '../transport.mjs';
import { notify } from '../file-actions.mjs';
import type { WorkspaceTransport } from './data/workspace-http';
import { createWorkspaceClient, type WorkspaceClient } from './workspace-pages/workspace-client';
import { openExternalLink } from '../link-open.mjs';
import { setShownOnChange } from './shown-state.mjs';
import { sectionUrls } from './frame/settings/plus-page';
import { StorageBanner } from './storage/StorageBanner';
import { createStorageOpener, createWorkspaceSettingsOpener } from './storage/open-storage';

export const mountDictation = mountDetached(presentDictation);

export function mountVoiceControls(...args: Parameters<typeof presentVoiceControls> extends [unknown, ...infer Args] ? Args : never) {
  return presentVoiceControls(createRoot(document.createDocumentFragment()), ...args);
}

/** One ToDo row at the end of parent (its own root, so each row unmounts on its own). */
export const mountTodoRow = mountDetached(presentTodoRow);

/** The whole ToDo panel at the end of host; the deliverables view (drawn with the returned renderArtifacts) goes at the end of the body. */
export const mountTodoControls = mountDetached(presentTodoControls);

export function createTodoMenu(host: HTMLElement, onClose: () => void) {
  return presentTodoMenu(createRoot(document.createDocumentFragment()), host, onClose);
}

export function mountWorkDialog(host: HTMLDialogElement, labels: WorkDialogLabels, setFolded: (folded: boolean) => void) {
  const root = createRoot(host);
  let waiting = false;
  const render = () => root.render(<WorkDialog labels={labels} close={() => host.close()} setFolded={setFolded} waiting={waiting} />);
  flushSync(render);
  return {
    open: () => openMountedDialog(host),
    setWaiting(next: boolean) {
      if (next === waiting) return;
      waiting = next;
      render();
    },
  };
}

export function mountConnectionNotice(props: ConnectionNoticeProps) {
  const root = createRoot(document.createDocumentFragment());
  root.render(<ConnectionNotice {...props} />);
  return () => root.unmount();
}

export function createUpdateNoticesPresentation(host: HTMLElement, rowsHost: HTMLElement) {
  watchRowsPrivacyPlacement(rowsHost);
  const root = createRoot(host);
  return (props: UpdateNoticesProps) => root.render(<UpdateNotices {...props} rowsHost={rowsHost} />);
}

export function createRailTipPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (props: ComponentProps<typeof RailTip>) => flushSync(() => root.render(<RailTip {...props} />));
}

export function createTocRowsPresentation(host: HTMLElement) {
  const root = createRoot(host);
  const paint = (rows: TocRow[], empty: string) => flushSync(() => root.render(<TocRows rows={rows} empty={empty} />));
  return Object.assign(paint, { dispose: () => root.unmount() });
}

export function mountResumeStrip(host: HTMLElement, props: ResumeStripProps) {
  const root = createRoot(host);
  root.render(<ResumeStrip {...props} />);
}

export function createWorkListPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (props: WorkListProps) => flushSync(() => root.render(<WorkList {...props} />));
}

export function createTaskChromePresentation(host: HTMLElement) {
  const root = createRoot(host);
  return { draw: (props: TaskChromeProps) => flushSync(() => root.render(<TaskChrome {...props} />)), destroy: () => root.unmount() };
}

export function createWorkDetailHeadPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (props: WorkDetailHeadProps | null) => flushSync(() => root.render(props ? <WorkDetailHead {...props} /> : null));
}

export { mountWorkCommand } from './conversation-support/mountWorkCommand';

export function createNoAgentPresentation(host: HTMLElement, fixed: Pick<NoAgentView, 'agents' | 'kit'>) {
  const root = createRoot(host);
  host.classList.add('setup');
  return (view: Omit<NoAgentView, 'agents' | 'kit'>) => {
    // 出るときは、離れる動き（leave）が先に薄くしているので、その後は口を通さずに隠す。それ以外は口で出し隠す
    if (!view.visible && host.classList.contains('leave')) {
      host.hidden = true;
    } else void setShownOnChange(host, view.visible);
    host.classList.toggle('leave', view.leaving);
    root.render(<NoAgent {...view} {...fixed} />);
  };
}

let changeLogRoot: ReturnType<typeof createRoot> | null = null;
export function openChangeLog(props: Omit<ChangeLogProps, 'onClose'>) {
  changeLogRoot?.unmount();
  const root = createRoot(document.createDocumentFragment());
  changeLogRoot = root;
  flushSync(() => root.render(<ChangeLog {...props} onClose={() => {
    root.unmount();
    if (changeLogRoot === root) changeLogRoot = null;
  }} />));
}

export { createChannelActions } from './data/channel-actions.mjs';
export { createConversationDrafts } from './data/conversation-drafts.mjs';
export { createConversationTitleSaves } from './data/conversation-title.mjs';
export { createNotificationInbox } from './data/notification-inbox.mjs';
// web/client-wire/panels.mjs が束から受け取る（open-waits.mjs は zod を読むので、生の web/ からは直接読まない）
export { createOpenWaits } from './data/open-waits.mjs';
export { createConversationSupportOperations } from './data/conversation-support.mjs';

export type MountRoot = typeof createRoot;
export function loadErrorRow(props: Parameters<typeof LoadError>[0]) {
  const host = contentsHost();
  flushSync(() => createRoot(host).render(<LoadError {...props} />));
  return host;
}

export const createChannelPosts = mountPosts.bind(null, createRoot);
export const showSendingRow = mountSendingRow.bind(null, createRoot);
export const createComposerNotices = mountComposerNotices.bind(null, createRoot);
export const createThreadComposer = mountThreadComposer.bind(null, createRoot);
export const createWaitsBar = mountWaitsBar.bind(null, createRoot);
export { answerTodo as answerTodoWait, configureWaitsHub } from './composer/waits-hub.mjs';
export { mountAskMarks } from './composer/ask-marks.mjs';
export { withReaction } from './channels/reaction-model.mjs';

/** リアクションの行。.reactions の要素そのものを React の取り付け先にし、中の札だけを React が描く（スマホの格子の配置を変えない） */
export function renderReactions(post: Parameters<typeof ReactionRow>[0]['post'], options: Omit<Parameters<typeof ReactionRow>[0], 'post'>) {
  const host = plainHost();
  host.className = 'reactions';
  flushSync(() => createRoot(host).render(<ReactionRow post={post} {...options} />));
  return host;
}

/** 今の自分（ホストのオーナーの名前・uid。web/ui/parts/PersonFace.tsx）と、人の顔の画像の URL（宛先の塊の顔が使う） */
export { getSelfPerson, personSrc };

// 人の顔の取り付け（投稿の行・チャンネルの頭のメンバー）。投稿の行は mjs が描き直すたびに作り直し、外した根を unmount しない。
// 根ごとに自分の知らせを受けると捨てた行が残り続けるので、器は弱い参照で持ち、自分が替わったときは画面にある器だけを描き直す。
// 器が捨てられれば根も一緒に消える（消えた参照は、描き直すときと数が増えたときに払う）
const personFaces = new WeakMap<Element, { root: ReturnType<typeof createRoot>; props: PersonFaceProps }>();
const personFaceRefs = new Set<WeakRef<HTMLElement>>();
let personFaceSweepAt = 256;
const paintPersonFace = (root: ReturnType<typeof createRoot>, props: PersonFaceProps) => root.render(<PersonFaceView self={getSelfPerson()} {...props} />);
function sweepPersonFaces(paint: boolean) {
  for (const ref of personFaceRefs) {
    const host = ref.deref();
    const mounted = host && personFaces.get(host);
    if (!host || !mounted) personFaceRefs.delete(ref);
    // 知らせは AccountMenu の effect の中から来るので、flushSync にしない（React が描いている間は同期で描けない）
    else if (paint && host.isConnected) paintPersonFace(mounted.root, mounted.props);
  }
}
subscribeSelfPerson(() => sweepPersonFaces(true));

/**
 * 人の顔を描いた器（display: contents）を返す。reuse に前に返した器を渡すと、
 * 同じ根で描き直して返す（読み込んだ画像を捨てない。描き直すたびに 1 字へ戻らない）
 */
export function personFace(props: PersonFaceProps, reuse?: Element | null): HTMLElement {
  const known = reuse instanceof HTMLElement ? personFaces.get(reuse) : undefined;
  const host = known ? reuse as HTMLElement : contentsHost();
  const root = known?.root ?? createRoot(host);
  host.dataset.personFace = '';
  personFaces.set(host, { root, props });
  if (!known) {
    personFaceRefs.add(new WeakRef(host));
    if (personFaceRefs.size > personFaceSweepAt) {
      sweepPersonFaces(false);
      personFaceSweepAt = Math.max(256, personFaceRefs.size * 2);
    }
  }
  flushSync(() => paintPersonFace(root, props));
  return host;
}

/** 流れの根の投稿の足元（返信の要約と状態の札）。器は .post-foot の行。要約も札も無ければ null */
export function threadFoot(props: ComponentProps<typeof ThreadFoot>) {
  if (!props.count && !props.chip && !props.showEmpty) return null;
  const host = plainHost();
  host.className = 'post-foot';
  flushSync(() => createRoot(host).render(<ThreadFoot {...props} />));
  return host;
}

/** チャンネルのボード。器は #chFeed の中の .bd-host。key はチャンネル（替わるとアーカイブの開閉を畳み直す） */
export function createChannelBoard() {
  const host = plainHost();
  host.className = 'bd-host';
  const root = createRoot(host);
  return {
    el: host,
    render(props: ChannelBoardProps, key: string) { flushSync(() => root.render(<ChannelBoard key={key} {...props} />)); },
  };
}

/** ボードの下の入力欄の置き場（.bd-compose。頭の ＋ で高さ 0 から開く）と、入力欄の箱の上に置く行き先の段（.bd-dest） */
export function createBoardCompose() {
  const wrap = plainHost();
  wrap.className = 'bd-compose';
  const slot = plainHost();
  slot.className = 'bd-compose-in';
  wrap.append(slot);
  wrap.inert = true;
  const dest = plainHost();
  dest.className = 'bd-dest';
  const root = createRoot(dest);
  return {
    el: wrap,
    slot,
    dest,
    render(props: BoardDestProps & { open: boolean }) {
      const { open, ...rest } = props;
      wrap.classList.toggle('open', open);
      wrap.inert = !open;
      flushSync(() => root.render(<BoardDest {...rest} />));
    },
  };
}

/** チャンネルの頭の切り替え: ［投稿｜ボード］（view）と並べ方（layout）。頭の別々の場所に置くので器を 2 つ返す */
export function createChannelViewSwitch() {
  const view = plainHost();
  view.className = 'seg ch-view-seg';
  view.setAttribute('role', 'group');
  view.setAttribute('aria-label', t('channels:board.view.label'));
  const layout = plainHost();
  layout.className = 'ch-lay-seg';
  layout.setAttribute('role', 'group');
  layout.setAttribute('aria-label', t('channels:board.layout.label'));
  const root = createRoot(view);
  return {
    view,
    layout,
    render(props: ChannelViewSwitchProps) {
      layout.classList.toggle('seg', !props.narrow);
      layout.classList.toggle('lay-off', props.view !== 'board');
      layout.inert = props.view !== 'board';
      flushSync(() => root.render(<><ViewSegment {...props} />{createPortal(<LayoutSegment {...props} />, layout)}</>));
    },
  };
}

/** 新しい通話を使う画面だけが、頭と脇の部品を取り付ける。 */
export const conversationCallUI = {
  requestId,
  createController: createCallController,
  bindAndroidCalls, getSelfPerson,
  displays(page: HTMLElement, cards: HTMLElement, picker: HTMLElement) {
    const roots = new Map<Element, ReturnType<typeof createRoot>>();
    function show(el: Element, node: ReactNode) {
      if (!roots.has(el)) roots.set(el, createRoot(el));
      roots.get(el)!.render(node);
    }
    return {
      render(props: CallWindowProps | null) {
        show(page, props && <CallScreen {...props} />);
      },
      pick(value: CallPicker | null) { show(picker, <SharePicker picker={value} />); },
      renderCards(props: Parameters<typeof IncomingCards>[0]) { show(cards, <IncomingCards {...props} />); },
      renderMini(body: HTMLElement, props: CallWindowProps | null) {
        if (props) show(body, <MiniWindow {...props} frame="os" />);
        else { roots.get(body)?.unmount(); roots.delete(body); }
      },
      dispose() {
        for (const root of roots.values()) root.unmount();
      },
    };
  },
  contract: { CALL_VERSION, PageChunk, POST_LIMIT, parseCallOutput },
  head() {
    const el = contentsHost();
    const root = createRoot(el);
    return (entry: Entry | null) => {
      flushSync(() => root.render(<CallEntry entry={entry} />));
      return el;
    };
  },
  card(side: Element | null, strip: Element | null) {
    if (!side || !strip) return () => {};
    const root = createRoot(side);
    return (view: Parameters<typeof ContinuedCall>[0]['view'] | null, dispatch: Parameters<typeof ContinuedCall>[0]['dispatch']) =>
      root.render(view ? <ContinuedCall strip={strip} view={view} dispatch={dispatch} /> : null);
  },
  mark(props: Parameters<typeof RoomMarks>[0], reuse?: HTMLElement) {
    return renderCallMark(<RoomMarks {...props} />, reuse);
  },
};

const callMarks = new WeakMap<Element, ReturnType<typeof createRoot>>();

/** 脇の印は同じ器に描き直す。 */
function renderCallMark(mark: ReactNode, reuse?: Element | null) {
  const known = reuse ? callMarks.get(reuse) : undefined;
  const host = known ? reuse as HTMLElement : contentsHost();
  const root = known ?? createRoot(host);
  callMarks.set(host, root);
  flushSync(() => root.render(mark));
  return host;
}

/** ホバーの道具の＋。器は display:contents なので、既存の道具の列の間隔は変わらない */
export function addReactionButton(post: Parameters<typeof ReactionAddButton>[0]['post'],
  onToggle: Parameters<typeof ReactionAddButton>[0]['onToggle'], className?: string) {
  const host = contentsHost();
  flushSync(() => createRoot(host).render(<ReactionAddButton post={post} onToggle={onToggle} className={className} />));
  return host;
}

/**
 * bot のページの畳んだ行。中身は React で作り、呼ぶ側が今までどおり details そのものを挿せるように返す
 * （この部品は React の出入りを持たず、開閉は details の動きのまま）
 */
export function foldRow({ id, title }: { id?: string; title: string }) {
  const host = contentsHost();
  const mounted: { api?: FoldRowApi } = {};
  flushSync(() => createRoot(host).render(<FoldRow id={id} title={title} ready={(next) => { mounted.api = next; }} />));
  const api = mounted.api;
  if (!api?.el || !api.body) throw new Error('fold row did not mount');
  return { el: api.el, body: api.body, setValue: api.setValue };
}

// 見出しは流れを開くと #chFeed に移る。画面の初期化時に一度だけ参照を取る。
export const createBotPage = (host: Parameters<typeof mountBotPage>[1], body: HTMLElement | null) => {
  const view = body?.closest<HTMLElement>('#channelsView') ?? null;
  const top = Array.from(view?.children ?? []).find(child => child.classList.contains('top')) as HTMLElement | undefined;
  return mountBotPage(createRoot, host, {
    body,
    getTop: () => top ?? null,
    getChannelsView: () => view,
  });
};
export const createDeleteConfirmation = mountDeleteConfirmation.bind(null, createRoot);
// 入力欄の「中断」の確かめ。チャット（web/interrupt.mjs）とスレッド（ChannelComposer）で同じ部品を使う
export const createAbortConfirmation = mountAbortConfirmation.bind(null, createRoot);
export const createBotOnboarding = mountOnboarding.bind(null, createRoot);
export const createBotIdentity = mountIdentity.bind(null, createRoot);
export const createBotFolders = mountFolders.bind(null, createRoot);
export const openRoutineDialog = mountRoutine.bind(null, createRoot);
export const openChannelSettings = mountChannelSettings.bind(null, createRoot);
export const createRoutingCandidateUsage = mountUsage.bind(null, createRoot);
export { createSidebarActions } from './data/sidebar-actions.mjs';
export { createScreenItems, storedPlaces } from './data/screen-items.mjs';
export const createSidebarViewport = (scroll: HTMLElement, store: ReturnType<typeof createUiStore>) =>
  configureSidebarViewport(createRoot(document.createDocumentFragment()), scroll, store);
export function createMessageOverlays() {
  return configureMessageOverlays(() => createRoot(document.createDocumentFragment()));
}
export { createConversationDelivery, createConversationRequests, createConversationSchedules, createConversationWrites } from './data/conversation-writes.mjs';
export { mountConversationSideTools } from './side-tools/entry';
export { createRoot };

const outboxRoots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();

export function renderOutbox(target: HTMLElement, entries: ComponentProps<typeof ScheduledOutbox>['entries'], actions: ComponentProps<typeof ScheduledOutbox>['actions']) {
  let root = outboxRoots.get(target);
  if (!root) {
    root = createRoot(target);
    outboxRoots.set(target, root);
  }
  const now = Date.now();
  flushSync(() => root.render(<ScheduledOutbox entries={entries} actions={actions} now={now} />));
  void setShownOnChange(target, Boolean(actions) && entries.length > 0);
}
export { createSideToolOperations } from './data/side-tools.mjs';

/** 使用量の面の読むだけの形（文脈のグラフと注記。スレッドの bot の会話。操作は出さない） */
export function mountContextUsage(target: HTMLElement) {
  const root = createRoot(target);
  return {
    paint(info: ComponentProps<typeof ContextUsage>['info']) {
      flushSync(() => root.render(<ContextUsage info={info} />));
    },
    dispose: () => root.unmount(),
  };
}

export function mountCompactionControls(target: HTMLElement) {
  const root = createRoot(target);
  return {
    paint(props: ComponentProps<typeof CompactionControls>) {
      flushSync(() => root.render(<CompactionControls {...props} />));
    },
    dispose: () => root.unmount(),
  };
}

/**
 * 入力欄の設定の面の「コンテキスト」の行（web/composer-controls.mjs）に範囲の欄を取り付ける。
 * 面は選ぶたびに行ごと描き直され、host は外れる。欄はタイマーも外への購読も持たないので、外れた host の根は片付けを要さず回収される。
 */
export function mountRangeField(host: HTMLElement, props: RangeFieldProps) {
  flushSync(() => createRoot(host).render(<RangeField {...props} />));
}

export function mountContextStripMeter(target: HTMLElement) {
  const root = createRoot(target);
  return (props: ComponentProps<typeof ContextStripMeter>) => flushSync(() => root.render(<ContextStripMeter {...props} />));
}

export function mountContextStripStatus(target: HTMLElement) {
  const root = createRoot(target);
  return (props: Omit<ComponentProps<typeof ContextStripStatus>, 'id'>) => flushSync(() =>
    root.render(<ContextStripStatus {...props} id={target.id.replace(/Status$/, 'Text')} />));
}

export function mountContextMeterMenu(target: HTMLElement) {
  const root = createRoot(target);
  return (props: ComponentProps<typeof ContextMeterMenu>) => flushSync(() => root.render(<ContextMeterMenu {...props} />));
}

export function createMenuPresentation(labels?: MenuLabels) {
  return configureMenuPresentation(() => createRoot(document.createDocumentFragment()),
    () => [...document.querySelectorAll<HTMLElement>('dialog[open]')].at(-1), labels);
}

/** 通知の画面を、左のアイコンの列（チャンネルとページの間）に登録する。右の面は持たず、会話・チャンネルの本物の画面を出す（nativeBody） */
export function registerNotificationArea(props: NotificationListProps) {
  return registerAppArea({
    id: 'notifications', get label() { return props.t('inbox.panel'); }, icon: <BellIcon />, nativeBody: true, requiresPlus: false,
    List: () => <NotificationList {...props} />,
  });
}

export async function mountReadOnlyPage(container: HTMLElement) {
  installCodeCopy();
  installMessageRefs();
  const { mount } = await import('./read-only-pages/entry');
  return mount(container, createRoot, gitPanelViews);
}

export function mountConversation(title: HTMLElement, wait: HTMLElement, header: HTMLElement, subtitle: HTMLElement,
  store: ReturnType<typeof createUiStore>, translations: Translations & TitleTranslations & HeaderTranslations,
  actions: TitleActions & HeaderActions) {
  const root = createRoot(title);
  flushSync(() => root.render(<>
    <ConversationTitle store={store} translations={translations} actions={actions} />
    {createPortal(<HistoryWait store={store} translations={translations} />, wait)}
    <ConversationHeader store={store} header={header} subtitle={subtitle} actions={actions} translations={translations} />
  </>));
  return () => root.unmount();
}

// Phones hide the title row; the ⋮ menu shows the same title part (rename, ✦) at its top. `channel` is the thread's "# channel",
// a button back to the feed (the same as the PC title row's crumb).
const MENU_TITLE_IDS: TitleIds = { field: 'menuTitleField', edit: 'menuTitleEdit', wand: 'menuTitleWand' };
type MenuChannel = { label: string; title: string; onClick: () => void };
export function conversationMenuTitle(store: ReturnType<typeof createUiStore>, translations: TitleTranslations, actions: TitleActions, channel?: MenuChannel) {
  return <div className="menu-title-row">
    {channel && <Button className="menu-title-channel" title={channel.title} aria-label={channel.title} onClick={channel.onClick}>{channel.label}</Button>}
    <ConversationTitle store={store} translations={translations} actions={actions} ids={MENU_TITLE_IDS} />
  </div>;
}

// The channel thread's title row (web/ui/channels/ThreadHeader.tsx): the chat's title and header parts with the thread's own store and ids.
// `el` is a display:contents host to append into the thread; the buttons are real elements the thread hands to its panels as openers.
export function mountThreadHeader(translations: ThreadHeaderTranslations, actions: ThreadHeaderActions) {
  const store = createUiStore();
  const el = contentsHost();
  const root = createRoot(el);
  const parts: ThreadHeaderParts = {};
  let crumb: ThreadCrumb = { channel: '', hash: true };
  const render = () => flushSync(() => root.render(<ThreadHeader store={store} crumb={crumb} translations={translations} actions={actions} parts={parts} />));
  render();
  const entries = parts.entries as HTMLDivElement;
  const button = (id: string) => entries.children.namedItem(id) as HTMLButtonElement;
  return {
    el, store, entries, marks: parts.marks,
    top: entries.parentElement as HTMLElement,
    side: parts.side as HTMLButtonElement,
    todoButton: button(THREAD_IDS.header.todo),
    tocButton: button(THREAD_IDS.header.toc),
    moreButton: button(THREAD_IDS.header.more),
    setCrumb(next: ThreadCrumb) {
      if (next.channel === crumb.channel && next.hash === crumb.hash && next.call === crumb.call) return;
      crumb = { ...next };
      render();
    },
    // `leave` closes the menu before going back to the feed
    menuTitle: (channel: string, leave: () => void) => conversationMenuTitle(store, translations, actions,
      { label: channel, title: translations.backLabel(crumb.channel), onClick: () => { leave(); actions.back(); } }),
    unmount: () => root.unmount(),
  };
}

export function createThreadPresentation(thread: HTMLElement, workDialog?: HTMLElement) {
  return createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()), workDialog);
}

function mountContent<Props extends object>(container: HTMLElement, View: ComponentType<Props>, props: Props, synchronous = false) {
  const root = createRoot(container);
  const update = (next: Props) => {
    const render = () => root.render(<View {...next} />);
    if (synchronous) flushSync(render);
    else render();
  };
  update(props);
  return { update, dispose: () => root.unmount() };
}

export const mountFilePreviewContent = (container: HTMLElement, props: Parameters<typeof FilePreviewContent>[0]) =>
  mountContent(container, FilePreviewContent, props);

export function mountFilePreviewPane(container: HTMLElement, actions: FilePreviewPaneActions, translate: (key: string) => string) {
  return presentFilePreviewPane(createRoot, container, actions, translate);
}

export const mountPdfPreview = (container: HTMLElement, props: PdfPreviewProps) =>
  mountContent(container, PdfPreview, props, true);

export const mountFilePreviewState = (element: HTMLElement, props: Parameters<typeof presentFilePreviewState>[2]) =>
  presentFilePreviewState(createRoot, element, props);

export const mountGitDiffView = (container: HTMLElement, props: GitDiffViewProps) =>
  mountContent(container, GitDiffView, props, true);
export const mountGitCommitGraph = (container: HTMLElement, props: GitCommitGraphProps) =>
  mountContent(container, GitCommitGraph, props, true);
export const mountGitChangeBox = (container: HTMLElement, props: GitChangeBoxProps) =>
  mountContent(container, GitChangeBox, props, true);
export const mountGitBranch = (container: HTMLElement, props: GitBranchProps) =>
  mountContent(container, GitBranch, props, true);
export const mountGitTabs = (container: HTMLElement, props: GitTabsProps) =>
  mountContent(container, GitTabs, props, true);
export const mountGitNotice = (container: HTMLElement, props: { text: string }) =>
  mountContent(container, GitNotice, props, true);
export const mountGitPullRequests = (container: HTMLElement, props: GitPullRequestsProps) =>
  mountContent(container, GitPullRequests, props, true);

export const mountWorktreeList = (container: HTMLElement, props: WorktreeListProps) =>
  mountContent(container, WorktreeList, props);

export const gitPanelViews = {
  mountGitBranch, mountGitTabs, mountGitNotice, mountGitPullRequests, mountGitCommitGraph, mountGitChangeBox, mountGitDiffView, mountWorktreeList,
};

export const mountContextPlace = (container: HTMLElement, props: ContextPlaceProps) =>
  mountContent(container, ContextPlace, props, true);

function OnboardingCwd({ cwd, home }: { cwd: string; home: boolean }) {
  return <>{cwd}{home && <> <span className="onboarding-cwd-home">{t('dialog.onboarding.cwdHome')}</span></>}</>;
}

export const mountOnboardingCwd = (container: HTMLElement, props: Parameters<typeof OnboardingCwd>[0]) =>
  mountContent(container, OnboardingCwd, props, true);

// 初回の案内のエージェントの一覧（radiogroup の中身）と、ログインの URL・認可コードの欄
export const mountOnboardingAgents = (container: HTMLElement, props: Parameters<typeof ArowList>[0]) =>
  mountContent(container, ArowList, props, true);

type OnboardingAuthProps = { backend: Parameters<typeof LoginBox>[0]['backend'] | null; pending: Parameters<typeof LoginBox>[0]['pending'] | null; submitCode: Parameters<typeof LoginBox>[0]['submitCode'] };
function OnboardingAuth({ backend, pending, submitCode }: OnboardingAuthProps) {
  return backend && pending ? <>
    <div className="auth-links"><AuthLinkContents value={pending.url} /></div>
    <LoginBox key={backend.id} backend={backend} pending={pending} submitCode={submitCode} t={t} />
  </> : null;
}
export const mountOnboardingAuth = (container: HTMLElement, props: OnboardingAuthProps) =>
  mountContent(container, OnboardingAuth, props, true);

export const mountPhoneInputSheet = (container: HTMLElement, props: PhoneInputSheetProps) =>
  mountContent(container, PhoneInputSheet, props, true);

export const mountPendingAttachment = (frame: HTMLElement) =>
  mountContent(frame, PendingAttachment, { frame });

export const mountComputerCaptureDialog = mountDetached((root, props: ComponentProps<typeof ComputerCaptureDialog>) => {
  root.render(<ComputerCaptureDialog {...props} />);
  return { dispose: () => root.unmount() };
});

export const mountChromeSurface = (container: HTMLElement, props: ChromeSurfaceProps) =>
  mountContent(container, ChromeSurface, props, true);

export const mountDownloadRows = (container: HTMLElement, props: DownloadRowsProps) =>
  mountContent(container, DownloadRows, props, true);

export const mountBrowserOverview = (container: HTMLElement, props: BrowserOverviewProps) =>
  mountContent(container, BrowserOverview, props, true);

export const mountBrowserControlBadge = (container: HTMLElement, props: BrowserControlBadgeProps) =>
  mountContent(container, BrowserControlBadge, props, true);

export const mountContextChanges = (container: HTMLElement, props: ContextChangesProps) =>
  mountContent(container, ContextChanges, props);

export const mountLineDifference = (container: HTMLElement, props: LineDifferenceProps) =>
  mountContent(container, LineDifferenceRows, props, true);

export const mountContextAmount = (container: HTMLElement, props: ContextAmountProps) =>
  mountContent(container, ContextAmount, props);

export const mountContextInstructions = (container: HTMLElement, props: Parameters<typeof ContextInstructions>[0]) =>
  mountContent(container, ContextInstructions, props, true);

export function createBrowserTabPresentation() {
  let root: ReturnType<typeof createRoot> | undefined;
  return {
    render(entries: { el: HTMLElement; props: BrowserTabProps; key: number }[]) {
      if (!root && entries.length === 0) return;
      const view = root ??= createRoot(document.createDocumentFragment());
      flushSync(() => view.render(entries.map(({ el, props, key }) => createPortal(<BrowserTab {...props} />, el, key))));
    },
    dispose() { root?.unmount(); root = undefined; },
  };
}

export const mountBrowserTreeFrame = (container: HTMLElement, props: Parameters<typeof presentBrowserTreeFrame>[2]) =>
  presentBrowserTreeFrame(createRoot, container, props);

export const mountAddressSuggestions = (container: HTMLElement, props: AddressSuggestionsProps) =>
  mountContent(container, AddressSuggestions, props, true);
export const mountAddressLocation = (container: HTMLElement, props: AddressLocationProps) =>
  mountContent(container, AddressLocation, props, true);
export const mountBrowserPageStatus = (options: Parameters<typeof presentBrowserPageStatus>[1]) =>
  presentBrowserPageStatus(createRoot, options);
export const mountAddressToolbar = (container: HTMLElement) => presentAddressToolbar(createRoot, container);

export function createFileTreePresentation() {
  let root: ReturnType<typeof createRoot> | undefined;
  return (rows: { row: HTMLElement; props: FileTreeRowProps; key: string }[]) => {
    if (!root && rows.length === 0) return;
    const view = root ??= createRoot(document.createDocumentFragment());
    flushSync(() => view.render(rows.map(({ row, props, key }) => createPortal(<FileTreeRow {...props} />, row, key))));
  };
}

export function createImageLightbox() {
  let root: ReturnType<typeof createRoot> | undefined;
  let generation = 0;
  return (props: Omit<ImageLightboxProps, 'onClose'>) => {
    const surface = root ??= createRoot(document.createDocumentFragment());
    surface.render(<ImageLightbox key={++generation} {...props} onClose={() => flushSync(() => surface.render(null))} />);
  };
}

function mountAt<Args extends unknown[], Result>(present: (root: ReturnType<typeof createRoot>, ...args: Args) => Result) {
  return (host: Parameters<typeof createRoot>[0], ...args: Args) => present(createRoot(host), ...args);
}

export const mountCallWindow = mountAt(presentCallWindow);
export const mountLatestButton = mountDetached(presentLatestButton);
export const mountResendBand = mountDetached(presentResendBand);
export const mountMermaid = mountDetached(presentMermaid);
// A fresh root every time: the page unmounts when it closes, and an unmounted root cannot be used again
export const mountTodoPage = mountDetached(presentTodoPage);
export const installCodeCopy = () => registerCodeCopy(createRoot);
export const installMessageRefs = () => registerMessageRefs(createRoot, mountDetached(presentPagePreview));
export const installFoldControls = () => registerFoldControls(createRoot);
export const mountOpenDelegate = mountAt((root, props: ComponentProps<typeof OpenDelegate>) => {
  flushSync(() => root.render(<OpenDelegate {...props} />));
});

function mountDetached<Args extends unknown[], Result>(present: (root: ReturnType<typeof createRoot>, ...args: Args) => Result) {
  return (...args: Args) => mountAt(present)(document.createDocumentFragment(), ...args);
}

export const mountTodoCanvas = mountAt(todoPresentation.mountTodoCanvas);
export const mountBrowserEntry = (button: HTMLButtonElement) => presentBrowserEntry(createRoot(button), button);
const authLinkRoots = new Map<HTMLElement, ReturnType<typeof createRoot>>();
let authLinkObserver: MutationObserver | undefined;

export function mountAuthLinks(host: HTMLElement, value: string, className: string) {
  const root = createRoot(host);
  authLinkRoots.set(host, root);
  flushSync(() => root.render(<AuthLinkContents value={value} className={className} />));
  if (authLinkObserver) return;
  authLinkObserver = new MutationObserver(records => {
    if (!records.some(record => record.removedNodes.length > 0)) return;
    for (const [node, surface] of authLinkRoots) {
      if (node.isConnected) continue;
      surface.unmount();
      authLinkRoots.delete(node);
    }
    if (!authLinkRoots.size) {
      authLinkObserver?.disconnect();
      authLinkObserver = undefined;
    }
  });
  authLinkObserver.observe(host.ownerDocument.documentElement, { childList: true, subtree: true });
}
export const mountPlusApproval = mountDetached(presentPlusApproval);
export const mountDataLocation = mountAt((root, input: Parameters<typeof createLocationSource>[0], first?: HTMLElement | null) => {
  const source = createLocationSource(input);
  root.render(<><DataLocationWindows location={source.location} /><DataLocationNotice location={source.location} />
    {first && createPortal(<FirstLocation location={source.location} />, first)}</>);
  return source;
});
export const mountRemoteApproval = mountDetached(presentRemoteApproval);
export const createMarkdownToolbar = mountDetached(mountMarkdownToolbar);
/** The upload box and the controls of one attachment in the Markdown editor (a fresh root per attachment; md-editor.mjs unmounts it when the card leaves the editor) */
export const mountMarkdownAttachment = mountDetached(presentMarkdownAttachment);
export const createMobileNotifyBand = (host: HTMLElement) => presentMobileNotifyBand(host, createRoot);
export function mountTodoTabs(
  rail: HTMLElement, board: HTMLElement, chooser: HTMLElement, ...args: Parameters<typeof todoPresentation.mountTodoTabs> extends [unknown, ...infer Args] ? Args : never
) {
  return {
    drawTabRail: todoPresentation.mountTodoTabs(createRoot(rail), ...args),
    presentBoard: presentTodoBoard(createRoot(board)),
    picker: mountTodoChooser(createRoot(chooser)),
  };
}
export const mountTodoMap = mountAt(todoPresentation.mountTodoMap);
export const mountTodoEdges = mountAt(todoPresentation.mountTodoEdges);
export const mountTodoStack = mountDetached(todoPresentation.mountTodoStack);
export const mountRecentSearch = mountDetached(searchSurfaces.mountRecentSearch);
export const mountSidebarFilter = (host: HTMLElement) => searchSurfaces.mountSidebarFilter(createRoot(host));
export const mountLinkStatus = mountDetached(presentLinkStatus);
export const mountPanelHandoff = mountDetached(presentPanelHandoff);
export const openTocSheet = mountDetached(searchSurfaces.openTocSheet);
export const mountRetryEntry = mountAt(routingRetry.mountRetryEntry);
export const openRoutingRetry = mountDetached(routingRetry.openRoutingRetry);
export const mountRoutingFailure = mountAt(routingRetry.mountRoutingFailure);
export const showRoutingCandidates = mountAt(routingRetry.showRoutingCandidates);
export const showRetriedTasks = (...args: [HTMLElement, Parameters<typeof routingRetry.showRetriedTasks>[2], Parameters<typeof routingRetry.showRetriedTasks>[3]]) =>
  routingRetry.showRetriedTasks(createRoot, ...args);
type FrameWiring = Omit<AppFrameProps, keyof FrameState> & { subscribeLanguage: Translations['subscribe'] };
type Store = ReturnType<typeof createUiStore>;
let applicationStore: Store | undefined;

function ConnectedFrame({ store, subscribeLanguage, ...wiring }: FrameWiring & { store: Store }) {
  const snapshot = useStore(store, state => state.frame);
  const [, refreshLanguage] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => subscribeLanguage(refreshLanguage), [subscribeLanguage]);
  // 左の列のワークスペースのボタンは、ページの画面と同じ client の切り替えを使う（選ぶとページの画面も移る）
  // ログインしていなくても、この PC のページは使える（この PC の個人のワークスペースが出る）ので、読み込みはログインを待たない
  const workspaces = useWorkspaceClient(store, true)?.workspaces;
  return <AppFrame {...snapshot} {...wiring} workspaces={workspaces} notify={notify} />;
}

export function mountAppFrame(element: HTMLElement, store: Store, { navHistory, ...wiring }: FrameWiring & { navHistory?: NavHistoryStore | null }) {
  applicationStore = store;
  // 戻る・進む・履歴の記録（web/frame-nav-history.mjs）。画面枠の ‹ › と履歴の一覧が、この状態から描く
  provideNavHistory(navHistory ?? null);
  const root = createRoot(element);
  // Existing controllers attach to the generated buttons once during client startup.
  flushSync(() => root.render(<ConnectedFrame store={store} {...wiring} />));
  return () => root.unmount();
}

function register<K extends 'areas' | 'settings'>(key: K, entry: FrameState[K][number]) {
  const store = applicationStore;
  if (!store) throw new Error('The application frame has not been mounted');
  const update = (entries: Array<FrameArea | SettingsEntry>) =>
    store.setState(({ frame }) => ({ frame: { ...frame, [key]: entries } }));
  const current = store.getState().frame[key];
  if (current.some(item => item.id === entry.id)) throw new Error(`Already registered: ${entry.id}`);
  update([...current, entry]);
  return () => update(store.getState().frame[key].filter(item => item !== entry));
}

export function registerAppArea(area: FrameArea) {
  if (!frameId.test(area.id)) throw new Error(`Invalid application area ID: ${area.id}`);
  if (['settings', 'account'].includes(area.id)) throw new Error('Use registerAppSetting for settings');
  return register('areas', area);
}

export function registerAppSetting(entry: SettingsEntry) {
  if (!entry.id) throw new Error('A settings entry needs an ID');
  return register('settings', entry);
}

export { createSettingsConnection } from './data/settings-connection.mjs';
export { createInputSettings, createNotificationSettings } from './data/desktop-settings.mjs';
export { createBrowserSettings } from './data/browser-settings.mjs';
export { createDeviceSettings } from './data/device-settings.mjs';
export { createUpdateSettings } from './data/update-settings.mjs';
export { createAutoCompactionSettings } from './data/auto-compaction-settings.mjs';
export { createHostMemoryPageOperations, createMemoryPageOperations } from './data/memory-page-settings.mjs';
export { createDelegationPageOperations } from './data/delegation-page-settings.mjs';
export { createSecretStorageWatch } from './data/secret-storage-watch.mjs';
/** 入口の画面（Plus のブラウザー版でログインしていない人に出す）を body の上に重ねる。根はここで作る（frame/PlusEntrance.tsx） */
export const mountPlusEntrance = ({ translate }: { translate: Translate }) => mountEntrance({ translate, createRoot });
export function mountPersonCheck(translate: Translate) {
  const host = createCheckingHost();
  const root = createRoot(host);
  root.render(<PlusEntrance screen={{ kind: 'loading' }} translate={translate} />);
  return () => { root.unmount(); host.remove(); };
}

export function registerDesktopSettings(sources: DesktopSettingsSources) {
  for (const entry of desktopSettingsEntries(sources, t)) registerAppSetting(entry);
  // アカウントのメニュー（列のいちばん下の丸）の「ログイン」「ログアウト」は、設定の Pleiad Plus のボタンと同じ操作を送る
  const store = applicationStore;
  const plus = sources.plus;
  // 範囲を持つ設定の項目（帯）が読み書きする口。ブラウザー版でも同じ（Plus の有無に関わらない）
  const scope = sources.scope;
  if (store && scope) store.setState(({ frame }) => ({ frame: { ...frame, settingsScope: scope } }));
  // プロフィール画像の操作も同じ口（core の WS）。Plus が画像を持たない版なら、面が avatarVersion を見て出さない
  const actions = plus ? {
    signIn: () => { void plus.source.send('plusLogin'); }, signOut: () => { void plus.source.send('plusLogout'); },
    ...(plus.source.avatar && { avatar: plus.source.avatar }),
  } : undefined;
  if (store && actions) store.setState(({ frame }) => ({ frame: { ...frame, accountActions: actions } }));
  // 読んだ中身で出す・出さないが決まるタブがある。変わったら左の列とタブを描き直す
  const stopTabs = store && watchSettingTabs(sources, () =>
    store.setState(({ frame }) => ({ frame: { ...frame, settings: [...frame.settings] } })));
  // 登録したものだけを戻す（あとから別の登録が差し替えていれば、それは残す）
  return () => {
    if (stopTabs) stopTabs();
    store?.setState(({ frame }) => ({
      frame: {
        ...frame,
        ...(actions && frame.accountActions === actions ? { accountActions: undefined } : {}),
        ...(scope && frame.settingsScope === scope ? { settingsScope: undefined } : {}),
      },
    }));
  };
}

/**
 * ページの一覧の「Plus でできること」の案内が出す 2 つの入口: ログイン（ホストの Plus へのログイン）と、Plus の支払いの画面。
 * ログインはデスクトップ版だけ（フレームがアカウントの操作を持つとき）。支払いは、設定の Plus の節の登録があればそれ、無ければ既定のリンク
 */
function plusEntrance(store: Store) {
  const frame = () => store.getState().frame;
  return {
    billing: () => {
      const sections = frame().plusSections;
      if (sections) void sections('payment', 'personal').catch(() => openExternalLink(sectionUrls.billing));
      else openExternalLink(sectionUrls.billing);
    },
  };
}

/** ページの画面とチャットの上の保存容量の帯が、同じ client（同じ使用量の入れ物）を使うための、画面で 1 つの読み込み口 */
let loadWorkspaceClient: (() => Promise<WorkspaceClient>) | undefined;
let pageLocation: import('./workspace-pages/pages-store').PageLocation | undefined;

function pagesArea(translate: (key: string) => string, options: Omit<FrameArea, 'id' | 'label' | 'icon'>): FrameArea {
  return { ...options, id: 'pages', get label() { return translate('app.frame.pages'); }, icon: <SolidRailIcon name="pages" /> };
}

/**
 * デスクトップ版の共同編集の口（live・liveDatabases）は、transport を作るときには読まず、ページの領域を開くときに読む。
 * 左の列のワークスペースの切り替えが、画面の起動のときに client を読む（その client に複製の Yjs は要らない）
 */
const deferredLive = new WeakMap<object, () => Promise<Pick<WorkspaceTransport, 'live' | 'liveDatabases'>>>();

export function registerWorkspacePages(store: Store, translate: (key: string) => string,
  loadTransport: () => WorkspaceTransport | Promise<WorkspaceTransport> = () => {
    // デスクトップ版: 本文はホストの中継で同期し、collab の知らせはホストの SSE で受ける（共同編集）。
    // 複製（Yjs）は最初の画面の束に入れず、ページの領域を開くときに読む（Plus の画面の generated/workspace.mjs と同じ遅さ）
    const transport: WorkspaceTransport = { ...createWorkspaceDataTransport() };
    deferredLive.set(transport, async () => {
      const { hostLiveDatabases, hostLivePages } = await import('./data/workspace-live-host.mjs');
      const live = hostLivePages(transport);
      const liveDatabases = hostLiveDatabases();
      return { ...(live ? { live } : {}), ...(liveDatabases ? { liveDatabases } : {}) };
    });
    return transport;
  }, location?: import('./workspace-pages/pages-store').PageLocation,
  remotePages?: {
    directory: NonNullable<import('./workspace-pages').PagesAreaOptions['pageHosts']>;
    transport: (target: import('./workspace-pages').PageHostTarget) => WorkspaceTransport & { fetch: typeof fetch };
  }) {
  // transport は 1 つだけ作る（client は (store, transport) ごとに 1 つ。帯とページで client を分けない）。読み込みに失敗したら次の呼び出しでやり直す
  let transport: Promise<WorkspaceTransport> | undefined;
  let client: Promise<WorkspaceClient> | undefined;
  const loadClient = () => {
    client ??= (transport ??= Promise.resolve(loadTransport())).then(loaded => createWorkspaceClient(store, loaded), error => {
      client = undefined;
      transport = undefined;
      throw error;
    });
    return client;
  };
  const hostClients = new WeakMap<import('./workspace-pages').PageHostTarget, Promise<WorkspaceClient>>();
  function loadHostClient(target: import('./workspace-pages').PageHostTarget) {
    let loaded = hostClients.get(target);
    if (!loaded) {
      loaded = Promise.resolve().then(async () => {
        const transport = remotePages!.transport(target);
        if (target.place.kind === 'plus') {
          const { hostLiveDatabases, hostLivePages, hostEventSource } = await import('./data/workspace-live-host.mjs');
          const events = { EventSource: hostEventSource(transport.fetch) };
          Object.assign(transport, { live: hostLivePages(transport, events), liveDatabases: hostLiveDatabases(events) });
        }
        // The remote host serves the selected PC's personal store even when its own window is in a team.
        return createWorkspaceClient(store, transport, { getSnapshot: () => target.place.id, subscribe: () => () => {} });
      }).catch(error => { hostClients.delete(target); throw error; });
      hostClients.set(target, loaded);
    }
    return loaded;
  }
  loadWorkspaceClient = loadClient;
  pageLocation = location;
  const openStorage = createStorageOpener(store, notify);
  const openPolicy = createWorkspaceSettingsOpener(store, notify);
  const loadArea = () => Promise.all([
    import('./workspace-pages'),
    import('./workspace-pages/database'),
    loadClient(),
  ]).then(async ([pages, database, client]) => {
    // 共同編集の口は、ページの領域を作る前に client へ付ける（領域は作るときに client.live を見る）
    const attach = deferredLive.get(await transport!);
    if (attach) Object.assign(client, await attach());
    // notify: 削除のあとの「元に戻す」の知らせ（client.mjs と同じ、画面の下の知らせ）
    // storage: 保存容量の帯（80/95/100%）と、添付が容量で断られたときの「ストレージを管理」
    // openPolicy: ページの共有ダイアログから、管理者がワークスペースの共有ポリシーを変えに行く先（ダイアログでは変えない）
    return pages.createPagesArea({ client, translate, notify, storage: { client, open: openStorage }, openPolicy, location, plusEntrance: plusEntrance(store),
      ...(remotePages && { loadHostClient, pageHosts: remotePages.directory }), ...database });
  });
  let area: ReturnType<typeof loadArea> | undefined;
  const load = () => area ??= loadArea();
  const List = lazy(() => load().then(area => ({ default: area.List })));
  const Body = lazy(() => load().then(area => ({ default: area.Body })));
  const directory = remotePages?.directory;
  // Resume pending writes even if the window reopens in a conversation.
  function recover() {
    if (!directory) return;
    for (const { id } of directory.getState().items) {
      const target = directory.getTarget(id);
      if (!target?.recovery || target.status !== 'ready') continue;
      target.recovery = false;
      void load().then(area => area.recover(target)).catch(() => { target.recovery = true; });
    }
  }
  const stopRecovery = directory?.subscribe(recover);
  recover();
  const Title = lazy(() => import('./workspace-pages/PagesHostTitle').then(module => ({ default: module.PagesHostTitle })));
  // requiresPlus: false: ログインしていなくても、この PC のページを開ける（Plus のブラウザー版は入口の画面が覆うので変わらない）
  const remove = registerAppArea(pagesArea(translate, {
    providesHeader: true, requiresPlus: false,
    List: props => <Suspense><List {...props} /></Suspense>,
    ListTitle: directory && (props => <Suspense fallback={<h2 id="sideAreaTitle">{props.label}</h2>}>
      <Title {...props} directory={directory} />
    </Suspense>),
    Body: props => <Suspense fallback={<PageLoading />}>
      <Body {...props} />
    </Suspense>,
  }));
  // ブラウザー版は Plus を直接読む。デスクトップ版は、ホストが Plus へ中継する（core/plus/workspace-pages.mjs）。
  // どちらもこの画面からページへ届くので、左の列に出してよい（ログインしていないときは枠が閉じる）
  store.setState(({ frame }) => ({ frame: { ...frame, pagesReady: true } }));
  return () => { stopRecovery?.(); remove(); };
}

/**
 * ページの画面（client の読み込み口）が登録されたときに読む。既定では、Plus にログインしている間だけ（保存容量の帯は Plus のもの）。
 * 読めないときは undefined。anyone: ログインしていなくても読む（この PC のページの画面と、左の列の個人のワークスペース用）
 */
function useWorkspaceClient(store: Store, anyone = false) {
  const connected = useStore(store, state => state.frame.plus.connected);
  const ready = useStore(store, state => state.frame.pagesReady);
  const [client, setClient] = useState<WorkspaceClient>();
  useEffect(() => {
    if (!(connected || anyone) || !ready || !loadWorkspaceClient) return;
    let live = true;
    void loadWorkspaceClient().then(loaded => { if (live) setClient(loaded); }, () => {});
    return () => { live = false; };
  }, [connected, ready, anyone]);
  return connected || anyone ? client : undefined;
}

function ChatStorageBanner({ store }: { store: Store }) {
  // 読めなければ帯は出ない
  const client = useWorkspaceClient(store);
  const open = useMemo(() => createStorageOpener(store, notify), [store]);
  return <StorageBanner client={client} enabled={Boolean(client)} openStorage={open} />;
}

/** チャットの画面の上（頭の行の下）の、保存容量の帯。ページの画面と同じ使用量を読む */
export function mountStorageBanner(host: HTMLElement, store: Store) {
  createRoot(host).render(<ChatStorageBanner store={store} />);
}

/** 組織のリンクを PC 版へ渡したタブの、「PC 版で開きました」（web/pc-app-handoff.mjs が出し引きを決める） */
function PcAppHandoff({ browser }: { browser: () => void }) {
  return <div className="pc-handoff" role="status">
    <div className="pc-handoff-title">{t('app.pcHandoff.title')}</div>
    <Button type="button" className="btn" onClick={browser}>{t('app.pcHandoff.browser')}</Button>
  </div>;
}

/** 引き渡しの画面を host に出す。返す関数で消す */
export function mountPcAppHandoffView(host: HTMLElement, browser: () => void) {
  const root = createRoot(host);
  flushSync(() => root.render(<PcAppHandoff browser={browser} />));
  return () => root.unmount();
}

/** 会話の中のページのリンクのカード（web/message-refs.mjs）は、ページの画面と同じ client と保存先の決め方で読む */
async function linkedClient() {
  if (!loadWorkspaceClient) throw Object.assign(new Error('The pages are not registered'), { code: 'NOT_READY' });
  return loadWorkspaceClient();
}

/** リンクのページを読む先（web/ui/workspace-pages/page-location.ts） */
export async function readPageTarget(workspaceId: string | null, browserWorkspace: string | null) {
  return linkedPageTarget(await linkedClient(), pageLocation, workspaceId, browserWorkspace);
}

export async function readLinkedPage(id: string, place: PagePlace) {
  const client = await linkedClient();
  return client.request('getPage', client.places ? { id, place } : { id });
}

export async function readLinkedAttachment(id: string, pageId: string, place: PagePlace) {
  const client = await linkedClient();
  return client.request('getAttachment', client.places ? { id, pageId, place } : { id, pageId });
}

/** Plus の設定でワークスペースの名前や削除予定が変わったとき、左の列と設定の見出しのワークスペース一覧を読み直す */
export function refreshWorkspaces() {
  void loadWorkspaceClient?.().then(client => client.workspaces?.refresh(), () => {});
}

/**
 * Plus が配る画面（ブラウザー版）の設定の契約（web/plus-settings-contract.mjs）が返した項目を、設定の左の列に登録する。
 * 戻り値で外せる（アカウントが変わったときは外して登録し直す）。途中で登録に失敗したら、そこまでの分を外して投げる。
 */
export function registerPlusSettingsContract(contract: PlusSettingsContract, handlers: PlusSettingsHandlers) {
  const removers: Array<() => void> = [];
  try {
    for (const entry of plusSettingsEntries(contract, handlers, t)) removers.push(registerAppSetting(entry));
  } catch (error) {
    for (const remove of removers) remove();
    throw error;
  }
  return () => { for (const remove of removers) remove(); };
}

/**
 * Plus が配る画面（ブラウザー版）と、デスクトップ版の両方が、組織・請求の設定を開く関数をここへ渡す。
 * 設定の項目は増やさず、Pleiad Plus のページの「使用状況と請求・組織」の行が、この関数で開く。
 */
export function registerPlusBrowserSettings(open: NonNullable<FrameState['plusSections']>) {
  const store = applicationStore;
  if (!store) throw new Error('The application frame has not been mounted');
  store.setState(({ frame }) => ({ frame: { ...frame, plusSections: open } }));
  return () => store.setState(({ frame }) => frame.plusSections === open
    ? { frame: { ...frame, plusSections: undefined } }
    : { frame });
}

export const mountHeaderUsage = (chip: HTMLElement, title: HTMLElement, body: HTMLElement) => presentHeaderUsage(createRoot, chip, title, body);
export { connectSummaryPicker } from './workspace-pages/notetaker/choice.mjs';
export const mountAgentCard = (chip: HTMLElement, pop: HTMLElement, initial: Record<string, any>) => presentAgentCard(createRoot, chip, pop, initial);
export const mountWorkspacePlace = (pop: HTMLElement, initial: Record<string, any>) => presentWorkspacePlace(createRoot, pop, initial);
export const mountCommentTray = (host: HTMLElement, ports: Parameters<typeof presentCommentTray>[2]) => presentCommentTray(createRoot, host, ports);
/** 送る側（web/composer/chat-delivery.mjs）が読む、プレビューのコメントと書き込みの下書き。送信が成功したら、送った分だけコメントとえんぴつの書き込みを消す。
 *  inkMeta は書き込みのファイルの情報（位置の割合・名前）。pictures は送る文に添えた PNG のファイルの鍵 */
export type PreviewSent = { comments: ReturnType<typeof commentsSnapshot>; ink: InkSnapshot; inkMeta?: InkMetaSnapshot; pictures?: Set<string> };
export const previewComments = {
  get: commentsGet,
  /** 送る直前の写し（送れなかったときは残す。送っている間に足した分も残す） */
  snapshot: (scope: string): PreviewSent => ({ comments: commentsSnapshot(scope), ink: inkSnapshot(scope), inkMeta: inkMetaSnapshot(scope) }),
  clearSent: (scope: string, sent: PreviewSent) => { commentsRemoveSent(scope, sent.comments); inkClearSent(scope, sent.ink, sent.pictures); },
  watch: (listener: () => void) => commentsWatch(listener),
  /** 書き込みだけでも送れるように、今の書き込みの組を返す（送る前の判定に使う） */
  inkEntries: (scope: string) => inkEntries(scope),
  /** パスのあるファイルの PNG を、開いているプレビューに頼んで作る */
  capture: (ask: ShotAsk & { scope: string; id: string }) => requestShot(ask.scope, ask.id, ask),
};

// 束ねた素の JavaScript（添付の枠・ログインの操作・フックの差分・操作の画像）が読む取り付け（web/react-entry.mjs）。
registerReactEntry({ mountPendingAttachment, mountAuthLinks, mountLineDifference, mountComputerCaptureDialog });
