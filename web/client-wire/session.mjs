import { createHostAccounts } from '../host-accounts.mjs';
// 入口（web/client.mjs）が順に呼ぶ配線: 効き・認証・設定・接続の選択・使用量・左の一覧・会話の選択。
// 元の client.mjs（分ける前）の L1024–1215 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { remoteBridge } from '../shell-bridge.mjs';
import { createSidebarActions, createSidebarViewport, mountRecentSearch, mountSidebarFilter } from '../generated/react.mjs';
import { createEffortsView } from '../composer-vocab.mjs';
import { watchDisplayedCompletions } from '../unread.mjs';
import { mountSessionSidebar } from '../session-list-sync.mjs';
import { channelHosts } from '../workspace-hosts.mjs';
import { createMainConversationSelection, mountMainSessionSettings } from '../generated/client-conversation.mjs';
import { createChannelActions } from '../generated/react.mjs';
import { t } from '../i18n.mjs';
import { createClientOverlays } from '../client-overlays.mjs';
import { createAgentAuthentication, createConnectionChoices } from '../agent-connections.mjs';
import { createComposerUsage } from '../ui/data/client-settings.mjs';
import { desktopHost } from '../link-open.mjs';
import { announceWorkspaceSwitch, workspaceSwitchDetail, wireWorkspaceReconnect, reopenAfterWorkspaceSwitch } from '../workspace-switch.mjs';
import { currentWorkspaceId, currentWorkspaceReady } from '../current-workspace.mjs';
import { holdWorkspaceSwitch } from '../workspace-switch-gate.mjs';
import { app } from '../client-app.mjs';
import { isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';

/** 口が connecting のままのとき、検索を待つ長さ（sessions.search の打ち切り 10 秒に合わせる） */
const HOST_WAIT_MS = 10_000;

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { refreshAuth, openAgentConns, loadConfirmedEndpoints, renderAuth, submitAuthCode, authLogin, checkAuthNow, authFailureRow, resendFailedTurn, noteEndpointFailure, receiveNextSettings, chooseSettings, paintSettingsNotice, accountList, loadAccounts, accountOptionsOf, accountLabel, defaultEndpointLabel, endpointLabel, endpointViewOf, renderSessions, startNew, select, openConversation, syncHistory, forkFrom });

export function wireWorkspaceConnection(desktop) {
  let switched = false;
  const connected = desktop && wireWorkspaceReconnect({
    doc: document, hold: holdWorkspaceSwitch,
    reconnectPeers() {
      app.resetDesktopHosts?.();
      app.sessionList.invalidate();
    },
    reconnect() {
      switched = true;
      app.transport.retire();
      app.approvals.disconnect();
      app.connect();
    },
  });
  return {
    get query() { return switched ? '&workspaceEvents=1' : ''; },
    disconnected() { if (connected) connected.disconnected(); },
    receive(change) {
      // 手元の切り替えは旧接続の一覧処理より先に受け取る。
      if (!connected || !change || !(switched || desktopHost() || remoteBridge(window))) return false;
      const detail = workspaceSwitchDetail(change);
      if (!detail) return false;
      announceWorkspaceSwitch(detail);
      return true;
    },
    resume(change) {
      // 切替先を開く処理と、通常の復帰で前の会話・投稿を開き直す処理を競合させない。
      if (connected && connected(change)) return false;
      app.conversationPanels.reconnectPanels();
      // 同じ会話やスレッドを開いたままでも、切断中に受け取れなかった ToDo を取り直す。
      app.sessionTodo.reconnected();
      app.channelsUi.reconnected();
      for (const presence of [app.presenceReporter, app.channelPresence]) {
        presence.reset();
        presence.report(true);
      }
      app.detail.reconnect();
      return true;
    },
  };
}

export function wireSession() {
  ({ efforts: app.effortsLoader, loadHistory: app.loadHistory } = app.sessionStore);
  app.effortsView = createEffortsView({ loader: app.effortsLoader });
  app.noEfforts = () => ({ '': { label: t('chat.next.useDefault') } });

  // ---------------------------------------------------------------- エージェントの認証
  // ログインの持ち方はエージェントごとに違う（Claude は Claude Code のログインをそのまま、
  // codex は app-server 越しに ChatGPT）。カードは全エージェントに出す（login に対応しない
  // エージェントにもインストール・CLI の情報がある。サインインなどの操作は capabilities ごとに畳む）。
  // 置き場は設定メニューの中。常設しない。ログインが要るときだけ脇の下に一行で知らせる。
  // 設定モーダル内にURLを出し、コールバックを取れないときは手貼りの欄を出す。

  app.noAgent = null;
  app.agentAuthentication = createAgentAuthentication({
    openNotificationTarget: app.desktopNotices ? app.openNotificationTarget : null,
    get conversationRows() { return app.conversationRows; },
    requestHost: (command, args) => app.requestHost(command, args),
    currentActivity: id => app.currentActivity(id),
    openSettings: app.openSettings,
    get claudeAccounts() { return app.claudeAccounts; }, forgetVocab: app.forgetVocab,
    get channelsUi() { return app.channelsUi; },
    get agentAccounts() { return app.agentAccounts; },
    get compatEndpoints() { return app.compatEndpoints; }, effortsLoader: app.effortsLoader, sessionStore: app.sessionStore, syncTopbar: app.syncTopbar, state: app.state,
    settingsOperations: app.settingsOperations,
    get onboarding() { return app.onboarding; }, get noAgent() { return app.noAgent; }, capsOf: app.capsOf, accountList: app.accountList,
    loadAccounts: app.loadAccounts,
    get openPlusPage() { return app.openPlusPage; },
    get plusSettings() { return app.plusSettings; }, $: app.$,
    get settingsConnection() { return app.settingsConnection; },
    get syncAuthDot() { return app.syncAuthDot; }, repaintSendFailures: app.repaintSendFailures, sys: app.sys, historyActions: app.historyActions, historyBodies: app.historyBodies,
    messageRow: app.messageRow, syncHistory: app.syncHistory, composerError: app.composerError, resendFrom: app.resendFrom, conversationRequests: app.conversationRequests, rewindSend: app.rewindSend,
    messageAttachments: app.messageAttachments, thread: app.thread, wrap: app.wrap, relayoutBranches: (...args) => app.relayoutBranches(...args), append: app.append,
    hostOfSession: id => app.hostRouter.hostOfSession(id),
  });
  ({ agentConnections: app.agentConnections, connIsDefault: app.connIsDefault, setConnDefault: app.setConnDefault, askConnLists: app.askConnLists, connCounts: app.connCounts,
    askLogout: app.askLogout, revealAgentConns: app.revealAgentConns, closeAgentConns: app.closeAgentConns, toggleAgentConn: app.toggleAgentConn,
    authCancelling: app.authCancelling, rowAgent: app.rowAgent, usableNow: app.usableNow,
    agentRows: app.agentRows, focusTargets: app.focusTargets,
    authListeners: app.authListeners } = app.agentAuthentication);
  // ---------------------------------------------------------------- 入力欄の combo
  // 人間が入力する箇所は同時に候補も出す。

  app.mainSessionSettings = mountMainSessionSettings({
    get hostAccounts() { return app.hostAccounts; },
    get conversationRows() { return app.conversationRows; },
    currentActivity: id => app.currentActivity(id),
    transport: app.hostTransport, state: app.state, composerWait: app.composerWait, $: app.$, labelOf: app.labelOf,
    worktreeNextText: app.worktreeNextText, capsOf: app.capsOf, conversationRequests: app.conversationRequests,
    get syncTopbar() { return app.syncTopbar; }, get syncWorkResume() { return app.syncWorkResume; },
    get applySessionListDelta() { return app.applySessionListDelta; }, get shellComposer() { return app.shellComposer; },
    get openRemote() { return app.openRemote; },
    get paintWorktreeLines() { return app.paintWorktreeLines; }, get scheduleSessionPaint() { return app.scheduleSessionPaint; },
    get controls() { return app.controls; }, get belongsHere() { return app.belongsHere; },
    get isRunningHere() { return app.isRunningHere; }, get compatEndpoints() { return app.compatEndpoints; },
    get endpointLabel() { return app.endpointLabel; }, get accountLabel() { return app.accountLabel; },
    get applyNewChildHosts() { return app.applyNewChildHosts; },
    refresh: (...args) => app.refresh(...args),
  });
  ({ turnSettings: app.turnSettings, settingsWrites: app.settingsWrites, settingsFailures: app.settingsFailures, modeWrites: app.modeWrites, writeMode: app.writeMode, reserveSettings: app.reserveSettings, justCreated: app.justCreated, noteDraftChange: app.noteDraftChange, draftView: app.draftView, sendDraftSettings: app.sendDraftSettings, syncSettingsHold: app.syncSettingsHold } = app.mainSessionSettings);

  app.connectionChoices = createConnectionChoices({
    requestHost: app.requestHost, sessionStore: app.sessionStore, $: app.$,
    get onboarding() { return app.onboarding; }, forgetVocab: app.forgetVocab, agentConnections: app.agentConnections, renderAuth: app.renderAuth, connIsDefault: app.connIsDefault,
    setConnDefault: app.setConnDefault, labelOf: app.labelOf, capsOf: app.capsOf, state: app.state, effortsLoader: app.effortsLoader, syncTopbar: app.syncTopbar,
    get usageSource() { return app.usageSource; }, openAgentConns: app.openAgentConns, get frame() { return app.frame; },
  });
  ({ claudeAccounts: app.claudeAccounts,
    agentAccounts: app.agentAccounts } = app.connectionChoices);
  /**
   * 会話の予約を書いている間の選択（まだ nextSettings に載っていない分）。書いている間に来た一覧の写しは書く前の予約を持つので、
   * そのまま表示すると、選んだ直後のチップが前の選択へ戻る。最後に選んだ意図を、一覧の写しや保存の応答より優先して見せる。
   * エージェントを変える選択は、その先の既定へ戻る（draftView と同じ）ので reset を付け、前のエージェントの予約の値を読ませない。
   * 取り消す操作（cancel）が混ざるときは重ねない（保存できた値を見せる）
   */
  /**
   * 接続先の警告（入力欄の上の一文）は 1 つ。互換の接続先を選んでいればその警告、公式なら選んだアカウントの警告
   */

  ({ compatEndpoints: app.compatEndpoints } = app.connectionChoices.startEndpoints());
  ({ connChoices: app.connChoices } = app.connectionChoices.connectChoices());

  ({ folderUpload: app.folderUpload } = app.chatAttachments.initFolderUpload());
  app.attachMenu = null;   // 添付のボタン（+）のメニュー（wireDropZone で作る。どの接続でも開く）


  /** モデルの一覧・エフォートの段が見る作業場所。会話があればその次のターンの場所、まだ無い草稿では選んでいる場所。
   *  その場所のプロジェクト設定が Claude のモデルの一覧・段を変える。 */

  // 使用量の取得は設定の「使用量」とヘッダーのチップで共有する（同じエージェントの取得が走っていれば相乗り）。
  // 入力欄の controls は作る時点で get() を呼ぶ（承認モードのチップの when）ので、それより前に作る
  app.usageSource = app.sessionStore.usage;
  app.hostAccounts = createHostAccounts({
    openSettings: (...args) => app.settingsConnection.openSettings(...args),
    local: { ...app.connectionChoices, compatEndpoints: app.compatEndpoints, usageSource: app.usageSource, connections: app.sessionStore.connections },
    hostConnections: app.hostConnections, agents: () => app.hostAgents,
    onChange: () => { app.sessionStore.invalidateHeader(); app.syncTopbar?.().catch(() => {}); },
    repaint: () => { if (app.controls?.panels.model.open) app.controls.paint(); },
  });
  ({ setupComposerUsage: app.setupComposerUsage, usageLogin: app.usageLogin } = createComposerUsage({
    $: app.$, source: app.usageSource, getBackends: () => app.state.backends, claudeAccounts: app.claudeAccounts, accountList: app.accountList,
    openSettings: hostId => { void app.settingsConnection.openSettings('connections', ['usage'], { hostId }); },
  }));
  // i18n-dynamic: channels:side.botState.
  ({ controls: app.controls, slashSkills: app.slashSkills } = app.mainControls.mountControls());


  // ---------------------------------------------------------------- セッション一覧（web/side.mjs）

  // 脇の検索が問い合わせるホスト。止まったクラウド・未承認・権限の無いホストへは張らず、最初から「届かなかった」側に回す。
  const sidebarSearchHosts = {
    hosts() {
      return channelHosts({
        workspace: () => app.mainControls?.workspace?.(),
        localHost: () => ({ name: app.runtime?.hostName ?? '' }),
        ownHostId: app.ownHostId,
        plusHosts: () => app.plusHost?.status?.hosts ?? app.mainControls?.plusHosts?.(),
        remoteHosts: () => app.state?.work?.remoteHosts,
        hostStateOf: id => isOwnHost(id) ? (app.transport?.connected ? 'ready' : 'connecting') : app.hostConnections?.hostStateIfOpen?.(id),
      });
    },
    async search(hostId, input) {
      const connection = app.hostConnections.hostConnection(hostId);
      if (connection.state === 'connecting') {
        // 待ちには期限を置く。待ち切れずに打ち切られた検索は送らない（つながってから、捨てた語で走らせない）
        const state = await new Promise(resolve => {
          let timer = 0;
          const off = connection.onState(next => {
            if (next === 'connecting') return;
            clearTimeout(timer);
            off();
            resolve(next);
          });
          timer = setTimeout(() => { off(); resolve(null); }, HOST_WAIT_MS);
        });
        if (state === null) throw { hostId, state: 'error', reason: 'timeout' };
      }
      return connection.request('sessions.search', input);
    },
  };

  app.sessionSidebar = mountSessionSidebar({
    $: app.$,
    get hostAccounts() { return app.hostAccounts; },
    mountHostSidebar: overrides => app.mountHostSidebar(overrides),
    get hostAgents() { return app.hostAgents; }, get openRemote() { return app.openRemote; },
    get loadVocab() { return app.loadVocab; }, get effortsLoader() { return app.effortsLoader; },
    get labelOf() { return app.labelOf; }, get syncTopbar() { return app.syncTopbar; },
    requestHost: app.requestHost, uiStore: app.uiStore, state: app.state, sideNote: app.sideNote, frame: app.frame,
    readCompletions: app.readCompletions, backendLabels: app.backendLabels,
    createSidebarActions, createChannelActions, createClientOverlays, mountRecentSearch, createSidebarViewport,
    mountSidebarFilter, searchHosts: sidebarSearchHosts,
    // 状態の見出しの作成・改名・アイコンを届くほかのホストにも送る（U-4-3）
    hostTargets: () => sidebarSearchHosts.hosts().filter((h) => !isOwnHost(h.id) && h.askable),
    remoteConnection: (hostId) => app.hostConnections.hostConnection(hostId),
    currentHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    // 作る入口の初期値（web/new-item-defaults.mjs）。新しいチャットの既定のホスト（組織で使えるホストが無ければ null）・既定のエージェント
    defaultHost: () => app.plusHost?.status?.readOnly ? app.plusHost.status.hosts[0]?.id
      : (app.defaultHost ? app.defaultHost() : ownHostIdOrNull()),
    blockedHost: (hostId) => Boolean(app.blockedHost?.(hostId)),
    defaultBackend: () => app.state.backendId ?? null,
    deferDraft: () => Boolean(app.deferDraft?.()),
    get channelsUi() { return app.channelsUi; }, get nativeNavigation() { return app.nativeNavigation; },
    get startNew() { return app.startNew; }, get openFromSearch() { return app.openFromSearch; },
    get botEnablement() { return app.botEnablement; }, get settleDrawer() { return app.settleDrawer; },
    get setStatusOf() { return app.setStatusOf; }, get rowMenu() { return app.rowMenu; },
    get groupMenu() { return app.groupMenu; }, get menus() { return app.menus; },
    get setGrouped() { return app.setGrouped; }, get joinGroup() { return app.joinGroup; },
    get moveGroup() { return app.moveGroup; }, get showSidebarMenu() { return app.showSidebarMenu; },
    get newGroupItem() { return app.newGroupItem; }, get openSettings() { return app.openSettings; },
    get narrowView() { return app.narrowView; }, get drawerOpen() { return app.drawerOpen; },
    get copy() { return app.copy; }, get workComposer() { return app.workComposer; },
    get plusHost() { return app.plusHost; }, get cloudStatus() { return app.plusHost?.status; }, get hostConnections() { return app.hostConnections; },
    get firstSend() { return app.submittingMessages?.has(null) ? app.receiptFor(null) : null; },
    get visibleSessionRows() { return app.visibleSessionRows; }, get sidebarWrites() { return app.sidebarWrites; },
    get nativeAddress() { return app.nativeAddress; }, get pendingRows() { return app.pendingRows; },
    get pendingStatuses() { return app.pendingStatuses; }, get schedules() { return app.schedules; },
    get hostActivity() { return app.hostActivity; },
    get syncResumeStrip() { return app.syncResumeStrip; }, get syncResume() { return app.syncResume; },
    get syncTitleOnly() { return app.syncTitleOnly; },
    // Pleiad の外で作った会話の読み足し（一覧の終わりまで来たとき）。一覧の受け手（app.sessionList）は後で作る
    externalState: () => app.sessionList?.externalState(),
    loadMoreExternal: () => app.sessionList?.loadMoreExternal(),
    // 見えない間は小さい一覧だけを頼む（core/session-list-window.mjs）。開いたら全部へ広げ、届くまで骨組みを出す
    listPartial: () => app.sessionList?.partial() ?? false,
    widenList: () => { app.sessionList?.widen().catch(() => {}); },
  });
  app.listVisible = app.sessionSidebar.listVisible;
  app.otherRows = app.sessionSidebar.otherRows;
  app.hostRows = app.otherRows.hostRows;
  app.hostRows.subscribe(hostId => app.hostRowsChanged?.(hostId));
  ({ sidebarActions: app.sidebarActions, channelActions: app.channelActions, side: app.side, listLoaded: app.listLoaded, threadIndex: app.threadIndex, loadThreadIndex: app.loadThreadIndex } = app.sessionSidebar);
  ({ contextMenu: app.contextMenu, showMessageSource: app.showMessageSource, closeMenu: app.closeMenu, showMenu: app.showMenu, showChannelMenu: app.showChannelMenu } = app.sessionSidebar.overlays);

  // ---------------------------------------------------------------- 中断と再開

  ({ resume: app.resume, resumeSettled: app.resumeSettled } = app.interrupt.bindResume());
  ({ limitOp: app.limitOp, schedules: app.schedules } = app.chatOutbox.initSchedules());

  ({ resumeStrip: app.resumeStrip } = app.interrupt.mountResume());
  watchDisplayedCompletions({
    displayed: app.displayed, state: app.state,
  });

  app.creatingSession = null;
  app.historyWaitId = 0;
  app.mainConversationSelection = createMainConversationSelection({
    get plusHost() { return app.plusHost; },
    currentActivity: id => app.currentActivity(id),
    state: app.state, uiStore: app.uiStore, runtime: app.runtime, draftView: app.draftView, activeBackendId: app.activeBackendId,
    mainHostId: () => app.mainHostId?.() ?? ownHostIdOrNull(),
    // ほかのホストに作る会話のエージェントの一覧（web/host-agents.mjs）とホーム（READY の homeDir）
    get hostAgents() { return app.hostAgents; }, get hostConnections() { return app.hostConnections; },
    presetDraftHost: (hostId) => app.presetDraftHost?.(hostId),
    noteSessionHost: app.noteSessionHost,
    get openRemote() { return app.openRemote; },
    get conversationRows() { return app.conversationRows; }, get hostRows() { return app.hostRows; },
    hostOfSession: (id) => app.hostRouter.hostOfSession(id),
    sessionHost: (id) => app.hostRouter?.knownHostOfSession(id) ?? null,
    currentHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    setCurrentHost: (hostId, id) => app.hostRouter?.setCurrent(hostId, id),
    prepareHost: app.prepareHost,
    resolveConversationTarget: app.resolveConversationTarget,
    hostStatusMessage: app.hostStatusMessage,
    saveReceipts: app.saveReceipts, composerWait: app.composerWait, $: app.$, clearThread: app.clearThread,
    conversationWrites: app.conversationWrites, side: app.side, sendDraftSettings: app.sendDraftSettings, renderSessions: app.renderSessions, settingsWrites: app.settingsWrites,
    modeWrites: app.modeWrites, conversationRequests: app.conversationRequests, chatRecall: app.chatRecall, chatAttach: app.chatAttach, closedQuestions: app.closedQuestions,
    paintContextStrip: app.paintContextStrip, syncSettingsHold: app.syncSettingsHold, chatSuggestion: app.chatSuggestion, suggestions: app.suggestions, connStatus: app.connStatus,
    sessionStore: app.sessionStore, sessionLoads: app.sessionLoads, displayed: app.displayed, loadHistory: app.loadHistory, sys: app.sys,
    mainView: app.mainView, paintOutbox: app.paintOutbox, refreshOutbox: app.refreshOutbox, restoreSwitched: app.restoreSwitched, nav: app.nav,
    thread: app.thread, paintPendingPerms: app.paintPendingPerms, paintComputerWait: app.paintComputerWait, paintInterruptLine: app.paintInterruptLine, acknowledgeDisplayed: app.acknowledgeDisplayed,
    noteShown: app.noteShown, activity: app.activity, behindHere: app.behindHere, syncResume: app.syncResume, atBottom: app.atBottom,
    scrollToEnd: app.scrollToEnd, resendPayload: app.resendPayload, provisionalByMessage: app.provisionalByMessage, provisionalPresent: app.provisionalPresent, log: app.log,
    settingsFailures: app.settingsFailures, transport: app.hostTransport, composerError: app.composerError, startForkPending: app.startForkPending,
    get creatingSession() { return app.creatingSession; }, set creatingSession(value) { app.creatingSession = value; }, get setDrawer() { return app.setDrawer; },
    get bootHold() { return app.bootHold; }, set bootHold(value) { app.bootHold = value; }, get saveDraft() { return app.saveDraft; },
    get watchTaskRoot() { return app.watchTaskRoot; }, get drafts() { return app.drafts; },
    switchBlankDraft: id => app.mainConversationDrafts.switchBlankDraft(id),
    get draftRevision() { return app.draftRevision; }, set draftRevision(value) { app.draftRevision = value; }, get renderAttached() { return app.renderAttached; },
    get fitPrompt() { return app.fitPrompt; }, get syncTopbar() { return app.syncTopbar; },
    get settleDrawer() { return app.settleDrawer; }, get applySessionListDelta() { return app.applySessionListDelta; },
    get dropBlankDraft() { return app.dropBlankDraft; }, get persistDraft() { return app.persistDraft; },
    get adoptUploads() { return app.adoptUploads; }, get noAgent() { return app.noAgent; },
    get onboarding() { return app.onboarding; }, get refresh() { return app.refresh; },
    get branches() { return app.branches; }, get openingDraft() { return app.openingDraft; }, set openingDraft(value) { app.openingDraft = value; },
    get taskChromeRows() { return app.taskChromeRows; }, get chromeWindowRows() { return app.chromeWindowRows; }, set chromeWindowRows(value) { app.chromeWindowRows = value; },
    get channelsUi() { return app.channelsUi; }, get noteNativeAddress() { return app.noteNativeAddress; },
    get syncWorkEntry() { return app.syncWorkEntry; }, get freshSessionId() { return app.freshSessionId; }, set freshSessionId(value) { app.freshSessionId = value; },
    get syncRunState() { return app.syncRunState; }, get loadDraft() { return app.loadDraft; },
    get revealMessage() { return app.revealMessage; }, get narrowView() { return app.narrowView; },
    get taskById() { return app.taskById; }, get taskIndex() { return app.taskIndex; },
    get ensureListRows() { return app.ensureListRows; },
    get backgroundItems() { return app.backgroundItems; }, get openWork() { return app.openWork; },
    get bg() { return app.bg; }, get waitDetailSettled() { return app.waitDetailSettled; },
    get historyWaitId() { return app.historyWaitId; }, set historyWaitId(value) { app.historyWaitId = value; }, get branchSnapshots() { return app.branchSnapshots; },
    get navSession() { return app.navSession; }, set navSession(value) { app.navSession = value; }, get toc() { return app.toc; },
    get isRunningHere() { return app.isRunningHere; }, get placeJunctions() { return app.placeJunctions; },
    get panels() { return app.panels; }, get refreshContextInfo() { return app.refreshContextInfo; },
    get rightPane() { return app.rightPane; }, get refreshTaskChromeWindows() { return app.refreshTaskChromeWindows; },
    get loadTaskCards() { return app.loadTaskCards; }, get backgroundCounts() { return app.backgroundCounts; },
    get relayoutBranches() { return app.relayoutBranches; }, get promptPlaceholder() { return app.promptPlaceholder; },
    get restorePastSubagents() { return app.restorePastSubagents; }, get loadBranches() { return app.loadBranches; },
    get pendingBranchReload() { return app.pendingBranchReload; }, set pendingBranchReload(value) { app.pendingBranchReload = value; }, get pendingHistorySync() { return app.pendingHistorySync; }, set pendingHistorySync(value) { app.pendingHistorySync = value; },
    get finishBranchChange() { return app.finishBranchChange; }, get branchAnchor() { return app.branchAnchor; },
    // 開いてから最新が見えるまでの印（web/history-open.mjs）。会話だけの窓は印を出さない
    get recordHistoryOpen() { return app.runtime?.conversationOnly || !app.slowClient ? null : (entry) => app.slowClient.recordHistoryOpen(entry); },
  });
  ({ draftReview: app.draftReview, canEditDraft: app.canEditDraft, openFromSearch: app.openFromSearch, openGate: app.openGate, beginHistoryWait: app.beginHistoryWait, mostRecentSession: app.mostRecentSession, forkTail: app.forkTail, switchTo: app.switchTo } = app.mainConversationSelection);

  let initialChatPreparation = null;
  app.prepareInitialChat = () => {
    if (app.state.current || app.creatingSession || app.composerWait.mode !== 'connect') return Promise.resolve(false);
    return initialChatPreparation ??= (async () => {
      try {
        const lazy = Boolean(await app.deferDraftSettled?.());
        if (app.state.current || app.creatingSession || app.channelsUi?.tab !== 'chats' || app.composerWait.mode !== 'connect') return false;
        await app.startNew({ keepDrawer: true, lazy });
        return true;
      } finally { initialChatPreparation = null; }
    })();
  };

  // ワークスペースの切り替え（web/ui/workspace-pages/workspaces.ts が出す）: 会話の一覧を読み直し、そのワークスペースで前に
  // 開いていた会話（lastSessionId）を開く。無い・消えているときは今の会話を閉じて空の状態へ。素早く 2 回切り替えたときは、
  // 後から届いた古い答えで上書きしない（番号の大きい、最後の切り替えだけが画面を動かす）
  let workspaceSwitchRun = 0;
  let lastWorkspaceSwitchId = 0;
  document.addEventListener('pleiad:workspace-switched', event => {
    // 切り替えた窓には、自分の答えと、サーバーが全員へ送る同じ切り替えの知らせの両方が届く。番号で 2 回目を捨てる
    // （古い番号の知らせも捨てる。順が入れ替わっても最後の切り替えだけが画面を動かす）
    const switchId = event.detail?.switchId;
    if (typeof switchId === 'number') {
      if (switchId <= lastWorkspaceSwitchId) return;
      lastWorkspaceSwitchId = switchId;
    }
    const mine = ++workspaceSwitchRun;
    // 読み直しと開き直しが終わるまで、前のワークスペースの画面を帯で覆っておく（web/workspace-switch-gate.mjs）。次の切り替えに替わったら外す
    const release = holdWorkspaceSwitch('chat', event.detail?.workspaceId);
    void (async () => {
      // 切り替えた先で開き直す会話は小さい一覧に入っていないことがある。全部を頼む
      app.sessionList.invalidate();
      app.state.sessions = [];
      app.listLoaded.sessions = false;
      app.renderSessions();
      app.sessionList.widen({ refetch: false });
      await app.clientSessionList.refresh();
      if (mine !== workspaceSwitchRun) return;
      // 新しい会話を作っている・送っている（作成の約束）・分岐を移っている（state.busy）間は、startNew・select が何もせずに戻る。
      // 終わるのを待ってから替える（前のワークスペースの会話を開いたまま残さない）
      await conversationWritesSettled(() => mine !== workspaceSwitchRun);
      if (mine !== workspaceSwitchRun) return;
      // 新しい会話の欄の下書きはワークスペースごと。前のワークスペースの分を預け、新しいワークスペースの分を戻す（開き直しの前に）
      if (currentWorkspaceReady()) app.mainConversationDrafts?.switchBlankDraft?.(currentWorkspaceId());
      const reopen = reopenAfterWorkspaceSwitch(app.state.sessions, event.detail?.lastSessionId);
      if (reopen) {
        await app.openConversation(reopen);
      } else {
        await app.startNew({ lazy: true });
      }
    })().catch(() => {}).finally(release);
  });
}
/** 会話の書き込み（新しい会話の作成・分岐の移り）が終わるまで待つ。stale が true になったら（次の切り替えが来た）待つのをやめる */
async function conversationWritesSettled(stale, limitMs = 30_000) {
  const until = Date.now() + limitMs;
  while (!stale() && Date.now() < until) {
    const creating = app.creatingSession;
    if (creating) { await Promise.resolve(creating).catch(() => {}); continue; }
    if (!app.state.busy) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
function refreshAuth(...args) { return app.agentAuthentication.refreshAuth(...args); }
function openAgentConns(...args) { return app.agentAuthentication.openAgentConns(...args); }
function loadConfirmedEndpoints(...args) { return app.agentAuthentication.loadConfirmedEndpoints(...args); }
function renderAuth(...args) { return app.agentAuthentication.renderAuth(...args); }
function submitAuthCode(...args) { return app.agentAuthentication.submitAuthCode(...args); }
function authLogin(...args) { return app.agentAuthentication.authLogin(...args); }
function checkAuthNow(...args) { return app.agentAuthentication.checkAuthNow(...args); }
function authFailureRow(...args) { return app.agentAuthentication.authFailureRow(...args); }
function resendFailedTurn(...args) { return app.agentAuthentication.resendFailedTurn(...args); }
function noteEndpointFailure(...args) { return app.agentAuthentication.noteEndpointFailure(...args); }
function receiveNextSettings(...args) { return app.mainSessionSettings.receiveNextSettings(...args); }
function chooseSettings(...args) { return app.mainSessionSettings.chooseSettings(...args); }
function paintSettingsNotice(...args) { return app.mainSessionSettings.paintSettingsNotice(...args); }
function accountList(...args) { return app.connectionChoices.accountList(...args); }
function loadAccounts(...args) { return app.connectionChoices.loadAccounts(...args); }
function accountOptionsOf(...args) { return app.connectionChoices.accountOptionsOf(...args); }
function accountLabel(...args) { return app.connectionChoices.accountLabel(...args); }
function defaultEndpointLabel(...args) { return app.connectionChoices.defaultEndpointLabel(...args); }
function endpointLabel(...args) { return app.connectionChoices.endpointLabel(...args); }
function endpointViewOf(...args) { return app.connectionChoices.endpointViewOf(...args); }
function renderSessions(...args) { return app.sessionSidebar.renderSessions(...args); }
function startNew(...args) { return app.mainConversationSelection.startNew(...args); }
function select(...args) { return app.mainConversationSelection.select(...args); }
function openConversation(...args) { return app.mainConversationSelection.openConversation(...args); }
function syncHistory(...args) { return app.mainConversationSelection.syncHistory(...args); }
function forkFrom(...args) { return app.mainConversationSelection.forkFrom(...args); }
