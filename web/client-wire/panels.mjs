import { personStorage } from '../person-storage.mjs';
// 入口（web/client.mjs）が順に呼ぶ配線: 枠の見た目・ドロワー・下書き・右パネル・音声・Channels・通知の受信箱。
// 元の client.mjs（分ける前）の L1374–1478 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { desktopBridge } from '../shell-bridge.mjs';
import { configureWaitsHub, createWaitsBar, mountAskMarks, createNotificationInbox, createOpenWaits,createTocRowsPresentation, createTodoMenu, registerNotificationArea, mountTodoCanvas, mountTodoControls, mountTodoEdges, mountTodoMap, mountTodoPage, mountTodoRow, mountTodoStack, mountTodoTabs, openTocSheet, renderOutbox } from '../generated/react.mjs';
import { createPresenceReporter } from '../presence.mjs';
import { readLegacyBotView, toShowDetail } from '../view-address.mjs';
import { mountClientSidebarDrawer } from '../sidebar-drawer.mjs';
import { mountMainConversationDrafts } from '../generated/client-conversation.mjs';
import { createClientNativeRoutes } from '../view-address.mjs';
import { mountClientChannels } from '../channels/index.mjs';
import { mountClientNotificationInbox } from '../notification-inbox.mjs';
import { createBotFolders, createBotIdentity, createBotOnboarding, createBotPage, createChannelPosts, createComposerNotices, createDeleteConfirmation, createRoutingCandidateUsage, createThreadComposer, openRoutineDialog } from '../generated/react.mjs';
import { randomId } from '../dom.mjs';
import { createClientFramePresentation } from '../ui/data/frame-presentation.mjs';
import { createConversationPanels } from '../ui/side-tools/conversation-panels.mjs';
import { hostOfSessionOrNull } from '../ui/side-tools/panel-host.mjs';
import { app } from '../client-app.mjs';
import { hostOrOwn, isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { applyLocale, watchTitleBar, saveDraftSoon, saveDraft, persistDraft, dropBlankDraft, loadDraft, updatePanelEnvironment, syncDialogPanels, closeModalPane, openLightbox, paintHeaderEntries, paintMoreEntry, refreshContextInfo, startWorktree, backFromWorktree, paintWorktreeLines, chromeAgentName, openConversationMenu });

export function wirePanels() {
  app.clientFramePresentation = createClientFramePresentation({
    reload: () => app.reloadView(),
    runtime: app.runtime, updatePanelEnvironment: app.updatePanelEnvironment, state: app.state,
  });
  ({ applyTheme: app.applyTheme, savedTheme: app.savedTheme, initTheme: app.initTheme,
    watchShellTheme: app.watchShellTheme } = app.clientFramePresentation);
  ({ promptPlaceholder: app.promptPlaceholder } = app.mainComposer.initPlaceholder());
  ({ sidebarDrawer: app.sidebarDrawer, setDrawer: app.setDrawer, settleDrawer: app.settleDrawer, drawerOpen: app.drawerOpen, setSidebar: app.setSidebar, paintSideFoot: app.paintSideFoot, openPlusPage: app.openPlusPage, syncAuthDot: app.syncAuthDot, narrowView: app.narrowView } = mountClientSidebarDrawer({
    side: app.side, frame: app.frame, workSide: app.workSide, syncStripVisible: app.syncStripVisible,
    get plusSettings() { return app.plusSettings; }, get settingsConnection() { return app.settingsConnection; },
    get channelsUi() { return app.channelsUi; }, get paintMoreEntry() { return app.paintMoreEntry; },
    get filePreview() { return app.filePreview; }, get relayoutBranches() { return app.relayoutBranches; },
  }));
  app.draftRevision = randomId();
  app.openingDraft = null;
  app.mainConversationDrafts = mountMainConversationDrafts({
    state: app.state, conversationRequests: app.conversationRequests, transport: app.hostTransport, composerEditor: app.composerEditor, chatEdit: app.chatEdit,
    $: app.$, chatAttach: app.chatAttach, editTarget: app.editTarget,
    // 下書きを、その会話のホストへ送る。会話のホスト（知らなければ null）と、手元以外のホストの口が今使えるか
    // （開いていない口は張らない・止まったクラウドは起こさない。更新の前の保存がそれを待たないため）
    hostOfSession: id => app.hostRouter?.knownHostOfSession(id) ?? null,
    mainHostId: () => app.mainHostId?.(),
    draftHosts: () => {
      if (app.plusHost) return app.plusHost.status?.hosts ?? [];
      const pcs = [ownHostIdOrNull(), ...Object.keys(app.state.work?.remoteHosts ?? {})];
      return [...(app.mainControls?.plusHosts?.() ?? []), ...pcs.map(id => ({ id }))];
    },
    hostReady: hostId => {
      const id = hostOrOwn(hostId);
      return isOwnHost(id) || (app.hostConnections.openHosts().includes(id) && app.hostConnections.hostConnection(id).state === 'ready');
    },
    hostStopped: hostId => {
      const id = hostOrOwn(hostId);
      if (!isOwnHost(id) && !app.hostConnections.openHosts().includes(id)) return false;
      const connection = app.hostConnections.hostConnection(id);
      return connection.state === 'cloud-stopped' || (connection.state === 'connecting' && connection.cloud);
    },
    get draftRevision() { return app.draftRevision; }, set draftRevision(value) { app.draftRevision = value; }, get openingDraft() { return app.openingDraft; },
    get shellComposer() { return app.shellComposer; }, get fitPrompt() { return app.fitPrompt; },
    get renderAttached() { return app.renderAttached; }, get attachMenu() { return app.attachMenu; },
  });
  ({ drafts: app.drafts, flushDraft: app.flushDraft } = app.mainConversationDrafts);
  // 引き継いで戻した行（present kind: 'chromeHandover'）の「Claude に戻しました」の名前
  app.dialogPanelId = null;
  app.conversationPanels = createConversationPanels({
    isRunningHere: () => app.isRunningHere(),
    sessionStore: app.sessionStore, refreshWorktree: app.refreshWorktree, state: app.state, loadTaskCards: app.loadTaskCards, labelOf: app.labelOf, activeBackendId: app.activeBackendId, requestHost: app.requestHost,
    get channelsUi() { return app.channelsUi; }, $: app.$,
    get dialogPanelId() { return app.dialogPanelId; }, set dialogPanelId(value) { app.dialogPanelId = value; },
    get workComposer() { return app.workComposer; }, attachHostFiles: app.attachHostFiles, useGitText: app.useGitText, jumpToConversation: app.jumpToConversation,
    showMenu: app.showMenu, runtime: app.runtime,
    get relayoutBranchesStill() { return app.relayoutBranchesStill; }, repository: app.repository, draftReview: app.draftReview,
    claudeAccounts: app.claudeAccounts,
    get settingsConnection() { return app.settingsConnection; }, openConversation: app.openConversation,
    get chromeWindowRows() { return app.chromeWindowRows; }, handoffWaiting: app.handoffWaiting, refreshTaskChromeWindows: app.refreshTaskChromeWindows,
    updateHeaderEntry: app.updateHeaderEntry, contextMenu: app.contextMenu, narrowView: app.narrowView,
    menuTitle: app.menuTitle, get toc() { return app.toc; },
    get sessionTodo() { return app.sessionTodo; }, reserveSettings: app.reserveSettings, applyCwd: app.applyCwd, worktreeLineMode: app.worktreeLineMode, thread: app.thread,
    transport: app.transport, hostStartup: app.hostStartup,
    fetchForSession: app.fetchHost,
    currentHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    hostOfSession: id => hostOfSessionOrNull(session => app.hostRouter.hostOfSession(session), id),
    // ほかのホストで開いている会話の行（入力欄がそのホストの sessions.get から読んだ行。ここでは読まない）
    remoteSession: id => { const host = app.hostRouter?.knownHostOfSession(id); return host ? app.openRemote?.peek(id, host) ?? null : null; },
    get remoteSettings() { return app.remoteSettings; },
    get deviceSettings() { return app.deviceSettings; },
    get browserSettings() { return app.browserSettings; }, syncAttachButton: app.syncAttachButton, renderAttached: app.renderAttached,
    conversationContext: (...args) => app.conversationContext(...args), canCompactHere: app.canCompactHere, requestCompaction: app.requestCompaction, cancelScheduledCompaction: app.cancelScheduledCompaction, historyActions: app.historyActions,
    renderSessions: app.renderSessions,
    get headerUsage() { return app.headerUsage; }, capsOf: app.currentCapsOf, get copy() { return app.copy; },
    get conversationRows() { return app.conversationRows; }, get otherRows() { return app.otherRows; },
    callEntry: () => app.chatVoice?.callEntry() ?? null,
  });
  ({ panels: app.panels, reportPanelError: app.reportPanelError, filePreview: app.filePreview,
    rightPane: app.rightPane } = app.conversationPanels);
  app.browserEntry = app.conversationPanels.browserEntry;
  app.modalPresence = createPresenceReporter({
    send: (visible, sessionId, shownAt) => app.conversationSupport.presence(visible, sessionId, shownAt, 'modal'),
    current: app.modalWatchId, visible: app.watchingNow, shown: app.displayed.shownUpTo });
  ({ modalRightPane: app.modalRightPane } = app.conversationPanels.bindBrowserEntries());
  app.nativeAddress = null;
  app.lastChannelAddress = toShowDetail(readLegacyBotView(personStorage()));
  ({ initialNativeRoute: app.initialNativeRoute, initialNativeAddress: app.initialNativeAddress, noteNativeAddress: app.noteNativeAddress, reloadView: app.reloadView, forgetChannelViews: app.forgetChannelViews, nativeNavigation: app.nativeNavigation } = createClientNativeRoutes({
    frame: app.frame, state: app.state, plusBrowser: app.plusBrowser,
    get nativeAddress() { return app.nativeAddress; }, set nativeAddress(value) { app.nativeAddress = value; }, get lastChannelAddress() { return app.lastChannelAddress; }, set lastChannelAddress(value) { app.lastChannelAddress = value; },
    get channelsUi() { return app.channelsUi; }, get openFromSearch() { return app.openFromSearch; }, get panels() { return app.panels; },
  }));
  // 通話モード（承認済み 2026-10-06。web/voice/、docs/specs/web.md）。部品を差し込む口は 1 か所ずつ: Chats の会話はこの下の voiceUi.mount、スレッドは web/channels/thread.mjs
  ({ voiceUi: app.voiceUi } = app.chatVoice.initVoice());
  ({ botEnablement: app.botEnablement, channelsUi: app.channelsUi } = mountClientChannels({
    callOptions: {
      page: app.$('callPage'), cards: app.$('callIncoming'), picker: app.$('callPicker'),
      refreshVoice: () => app.voiceUi.sync(),
      createAttention: options => app.createAttention(options),
      createPip: options => app.createPip(options),
      quiet: () => app.notifyPc?.reply === false,
    },
    openTocSheet, createTocRowsPresentation, createBotFolders, createBotIdentity,
    createBotOnboarding, createBotPage, createChannelPosts, createComposerNotices,
    createDeleteConfirmation, createRoutingCandidateUsage, openRoutineDialog, mountTodoControls, mountTodoRow,
    createThreadComposer: options => createThreadComposer({ ...options, connection: { store: app.uiStore, act: app.connStatus.hostAction } }),
    createTodoMenu, mountTodoCanvas, mountTodoTabs, mountTodoPage, mountTodoEdges,
    mountTodoMap, mountTodoStack,
    transport: app.transport, $: app.$, sessionStore: app.sessionStore, initialNativeRoute: app.initialNativeRoute, nativeNavigation: app.nativeNavigation,
    voiceUi: app.voiceUi, channelActions: app.channelActions, renderOutbox, narrowView: app.narrowView, setDrawer: app.setDrawer, state: app.state,
    filePreview: app.filePreview, side: app.side, whenOnline: app.whenOnline, traceWaitingDraw: app.traceWaitingDraw, questionCard: app.questionCard,
    permissionCard: app.permissionCard, watchingNow: app.watchingNow, noteNativeAddress: app.noteNativeAddress, forgetChannelViews: app.forgetChannelViews, renderSessions: app.renderSessions, usageSource: app.usageSource,
    agentRows: app.agentRows, rowAgent: app.rowAgent, cwdOptions: app.cwdOptions, openMemorySettings: app.openMemorySettings, runtime: app.runtime, plusHost: app.plusHost,
    connChoices: app.connChoices, capsOf: app.capsOf, claudeAccounts: app.claudeAccounts, agentAccounts: app.agentAccounts, openAgentConns: app.openAgentConns, reloadBackends: app.reloadBackends,
    loginMemory: (...args) => app.clientSettings?.loginMemory?.(...args),
    watchSessions: app.watchSessions, backgroundItems: app.backgroundItems, channelTaskListeners: app.channelTaskListeners, openWork: app.openWork, linkDelegateCard: app.linkDelegateCard,
    channelRoots: app.channelRoots, paintDelegateCards: app.paintDelegateCards, setSidebar: app.setSidebar, conversationSupport: app.conversationSupport, labelOf: app.labelOf,
    commandMsg: app.commandMsg, showMenu: app.showMenu, get closeMenu() { return app.closeMenu; }, showChannelMenu: app.showChannelMenu, showMessageSource: app.showMessageSource, historyPresent: app.historyPresent,
    // ほかのホストの Channels・bot の一覧と操作（U-4-3）
    get hostConnections() { return app.hostConnections; }, get ownHostId() { return app.ownHostId; },
    get hostActivity() { return app.hostActivity; }, get hostAgents() { return app.hostAgents; },
    readOffline: (hostId, reads) => app.otherRows.readOffline(hostId, reads),
    otherRows: () => app.otherRows,
    conversationHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),   // Chats で開いている会話のホスト
    noteSessionHost: (id, hostId) => app.noteSessionHost?.(id, hostId),
    hostStateOf: (id) => app.hostConnections?.hostStateIfOpen?.(id) ?? undefined,
    desktop: () => Boolean(desktopBridge(globalThis)),
    // 作る入口の初期値（web/new-item-defaults.mjs）と、組織につないでいないホスト（web/workspace-place.mjs）
    workspace: () => app.mainControls?.workspace?.(),
    desktopHosts: () => app.mainControls?.plusHosts?.(),
    workspaceHostsSettled: () => app.mainControls?.workspaceHostsSettled?.(),
    defaultHost: () => (app.defaultHost ? app.defaultHost() : ownHostIdOrNull()),
    blockedHost: (hostId) => Boolean(app.blockedHost?.(hostId)),
    defaultBackend: () => app.state.backendId ?? null,
    // 右の欄（browserUnify）を返すホストか。会話の側の getCapabilities（web/ui/side-tools/conversation-panels.mjs）と同じ読み方
    browserAvailable: (hostId) => Boolean(hostId && (app.hostStartup?.capabilitiesFor?.(hostId)
      ?? (isOwnHost(hostId) ? app.runtime.hostCaps : null))?.browserUnify),
    get lastChannelAddress() { return app.lastChannelAddress; }, get listLoaded() { return app.listLoaded; }, get openLightbox() { return app.openLightbox; },
    get prepareInitialChat() { return app.prepareInitialChat; },
    get mountCommentTray() { return app.composerPorts?.mountCommentTray; }, get previewComments() { return app.composerPorts?.previewComments; },
    get channelPresence() { return app.channelPresence; }, get setupComposerUsage() { return app.setupComposerUsage; },
    // 開いて最新が見えるまでの印（web/history-open.mjs）。会話だけの窓は、ほかの印（recordWaiting）と同じく出さない
    get recordHistoryOpen() { return app.runtime?.conversationOnly || !app.slowClient ? null : (entry) => app.slowClient.recordHistoryOpen(entry); },
    get settingsConnection() { return app.settingsConnection; }, get showSidebarMenu() { return app.showSidebarMenu; },
    // チャンネルのスレッド・DM の［ログインし直す］（CLI のログイン。web/channels/index.mjs の accountLogin）
    authLogin: (...args) => app.authLogin?.(...args), cancelAuthLogin: (backend) => { void app.historyActions?.cancelLogin?.(backend)?.catch?.(() => {}); },
    get ensureListRows() { return app.ensureListRows; }, get hostRows() { return app.hostRows; },
    // 終わった通話のページ（web/call/pages.mjs）: スレッドの「開く」の行が開く先と、写さない画面（Plus のブラウザー）
    openPage: (pageId) => app.frame?.navigate?.({ area: 'pages', path: [pageId] }), plusBrowser: Boolean(app.plusBrowser),
  }));
  // 手元のほかに、つながっているホスト（ほかの PC・クラウド）の受信箱・あなた待ちも読む。送り先は外側の hostId でルーターが振り分ける
  const notificationHosts = () => app.notificationHosts?.() ?? [];
  const invokeOnHost = (hostId, op, args = {}) => app.requestHost('invoke', { op, args, hostId });
  const invokeOwn = (op, args) => invokeOnHost(hostOrOwn(null), op, args);
  ({ notificationInbox: app.notificationInbox } = mountClientNotificationInbox({
    uiStore: app.uiStore, invoke: invokeOwn, conversationRows: app.conversationRows, openNotificationTarget: app.openNotificationTarget, state: app.state,
    narrowView: app.narrowView, createNotificationInbox, registerNotificationArea, hosts: notificationHosts, invokeOn: invokeOnHost,
    // ほかのホストの行に出す名前は、脇の一覧のホスト名と同じもの
    hostName: (hostId) => app.side?.hostName?.(hostId) ?? null,
  }));
  // 開いたあなた待ちの 1 つの元（入力欄の上の「あなた待ち」・脇の ◆・ToDo の ◆。web/ui/data/open-waits.mjs）
  app.openWaits = createOpenWaits({ store: app.uiStore, invoke: invokeOwn, hosts: notificationHosts, invokeOn: invokeOnHost,
    onChange: () => app.applyOpenWaits(app.uiStore.getState().openWaits.items) });
  configureWaitsHub({
    store: app.uiStore, invoke: invokeOwn, invokeOn: invokeOnHost,
    open: (target) => app.openNotificationTarget(target),
    send: (hostId, args) => app.requestHost('sendMessage', { ...args, hostId }),
    drop: (id, outcome) => app.openWaits.drop(id, outcome),
    titleOf: (id) => { const title = app.conversationRows.find(id)?.title; return title && title !== '(no title)' ? title : ''; },
    // 見ている会話・チャンネルのホスト（チャンネルの面はチャンネルのホスト、会話は会話のホスト）。ほかの PC なら質問した発言のリンクにそのホストを載せる
    hostId: () => (app.uiStore.getState().frame.route.area === 'channels' ? app.nativeAddress?.hostId : app.hostRouter?.currentHostId) ?? ownHostIdOrNull(),
  });
  void app.openWaits.load();
  // 会話・スレッドの中の質問した発言の ◆／◇ 回答済み（web/ui/composer/ask-marks.mjs）
  mountAskMarks(document.body);
  // 会話・bot の DM の入力欄の上の「あなた待ち」（段 #contextStrip の左）。チャンネルのスレッド・投稿の入力欄は web/ui/channels/ChannelComposer.tsx
  const strip = app.$('contextStrip'), form = app.$('composer'), prompt = app.$('prompt');
  if (strip && form && prompt) {
    app.waitsBar = createWaitsBar({
      strip, form, input: prompt, idPrefix: 'main',
      place: () => (app.state.current ? `s/${app.state.current}` : null),
      closeSuggest: () => app.slashSkills?.close?.(),
      onShownChange: () => app.syncStripVisible?.(),
    });
  }
  // 通話モードの差し込み口（Chats の会話）。契約は web/voice/index.mjs の冒頭。入力欄・頭・メインの面へは、ここの 1 か所だけで繋ぐ
  app.chatVoice.mountVoice();
  app.mainComposer.watchDraft();
}
function applyLocale(...args) { return app.clientFramePresentation.applyLocale(...args); }
function watchTitleBar(...args) { return app.clientFramePresentation.watchTitleBar(...args); }
function saveDraftSoon(...args) { return app.mainConversationDrafts.saveDraftSoon(...args); }
function saveDraft(...args) { return app.mainConversationDrafts.saveDraft(...args); }
function persistDraft(...args) { return app.mainConversationDrafts.persistDraft(...args); }
function dropBlankDraft(...args) { return app.mainConversationDrafts.dropBlankDraft(...args); }
function loadDraft(...args) { return app.mainConversationDrafts.loadDraft(...args); }
function updatePanelEnvironment(...args) { return app.conversationPanels.updatePanelEnvironment(...args); }
function syncDialogPanels(...args) { return app.conversationPanels.syncDialogPanels(...args); }
function closeModalPane(...args) { return app.conversationPanels.closeModalPane(...args); }
function openLightbox(...args) { return app.conversationPanels.openLightbox(...args); }
function paintHeaderEntries(...args) { return app.conversationPanels.paintHeaderEntries(...args); }
function paintMoreEntry(...args) { return app.conversationPanels.paintMoreEntry(...args); }
function refreshContextInfo(...args) { return app.conversationPanels.refreshContextInfo(...args); }
function startWorktree(...args) { return app.conversationPanels.startWorktree(...args); }
function backFromWorktree(...args) { return app.conversationPanels.backFromWorktree(...args); }
function paintWorktreeLines(...args) { return app.conversationPanels.paintWorktreeLines(...args); }
function chromeAgentName(...args) { return app.conversationPanels.chromeAgentName(...args); }
function openConversationMenu(...args) { return app.conversationPanels.openConversationMenu(...args); }
