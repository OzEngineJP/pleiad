// 入口（web/client.mjs）が順に呼ぶ配線: 添付・一覧の書き込み・履歴の位置・行の接続メニュー・題・会話の一覧・分岐・通知の移動。
// 元の client.mjs（分ける前）の L1499–1615 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { mountOwnHostSync } from '../own-host-sync.mjs';
import { createHistoryLocation } from '../conversation-view.mjs';
import { createHistoryTitle } from '../history/title.mjs';
import { createHistoryBranches } from '../history/branches.mjs';
import { openChangeLog } from '../generated/react.mjs';
import { mountNotificationNavigation } from '../notifications.mjs';
import { createClientSessionList, createListRowsEnsure, localListKeep } from '../session-list-sync.mjs';
import { mountSidebarWrites } from '../sidebar-writes.mjs';
import { createRowConnectionMenu } from '../sidebar-menus.mjs';
import { createConversationBootTitle } from '../conversation-startup.mjs';
import { createSaveOperation } from '../generated/store.mjs';
import { endpointOf } from '../agent-connections.mjs';
import { app } from '../client-app.mjs';
import { isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';

/**
 * 小さい一覧に必ず入れておく、通知で開く会話・画面に出している会話の数（上限を超えたら古い方から外す）。
 * サーバーは keep を先頭から 20 件まで受ける（core/session-list-window.mjs）。今の会話・起動で開く会話の 2 つを足しても収まる数
 */
const LIST_KEEP_MAX = 18;

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { jumpToConversation, rowConnItems, selectedMode, commitTitle, applySessionListDelta, openNotificationSettings });

export function wireLists() {
  // ---------------------------------------------------------------- 添付
  // present の逆方向。AI が人間に見せるのと同じ流れに、人間からも置けるようにする（設計メモ §7）。
  // 添付は字の欄の、置いた位置の 1 行の印（[添付] パス）として持つ（web/md-editor.mjs）。state.attached が添付の実体
  // （パス・名前・出どころ）、文中の位置は本文が持つ。文中に無い添付（古い下書き・平文の間に足したもの）は「文末に付く」で、
  // 送るときに末尾へ印を足す。会話に載るのは送信のとき（runTurn の attachments → present）。
  // 札・入口・一覧・送っている途中のものは入力欄の部品（web/composer/attachments.mjs の chatAttach）が持つ。

  ({ attachedKey: app.attachedKey, attachedByPath: app.attachedByPath, composerAgentLang: app.composerAgentLang } = app.chatAttachments.initAttachmentLookups());



  // 切れている間に待っている断片の送り手。ready で起こす（attach-upload.mjs の online）
  app.conversationPanels.bindImageLightbox();
  /** この端末のファイルを添付として送る（ドロップ・貼り付け・クリップの「ファイル…」）。web/composer/attachments.mjs の attachFiles */



  // ---------------------------------------------------------------- 右クリックのメニュー
  // サブメニューはホバーで右へ展開。端では左へ返し、クリックとキーボードでも辿れる。

  ({ sidebarWrites: app.sidebarWrites, pendingRows: app.pendingRows, pendingStatuses: app.pendingStatuses, visibleSessionRows: app.visibleSessionRows, receiveSessionMove: app.receiveSessionMove, scheduleSessionPaint: app.scheduleSessionPaint, setGrouped: app.setGrouped, joinGroup: app.joinGroup, moveGroup: app.moveGroup, menus: app.menus, showSidebarMenu: app.showSidebarMenu, copy: app.copy, setStatusOf: app.setStatusOf, rowMenu: app.rowMenu, groupMenu: app.groupMenu, newGroupItem: app.newGroupItem, hostRowMenu: app.hostRowMenu, hostRowWrites: app.hostRowWrites } = mountSidebarWrites({
    sidebarActions: app.sidebarActions, state: app.state, renderSessions: app.renderSessions, side: app.side, sideNote: app.sideNote,
    drafts: app.drafts, narrowView: app.narrowView, phoneView: app.phoneView, repository: app.repository, panels: app.panels,
    reportPanelError: app.reportPanelError, showMenu: app.showMenu, capsOf: app.capsOf, labelOf: app.labelOf, showRowCompactionError: app.showRowCompactionError,
    endpointOf, loadVocab: app.loadVocab, effortsLoader: app.effortsLoader,
    createSaveOperation, openChangeLog,
    get applySessionListDelta() { return app.applySessionListDelta; }, get refresh() { return app.refresh; },
    get openConversation() { return app.openConversation; }, get commitTitle() { return app.commitTitle; },
    get forkTail() { return app.forkTail; }, get selectedMode() { return app.selectedMode; },
    get rowConnItems() { return app.rowConnItems; },
    // 手元と同じに扱うホスト（WSL）の行のメニュー（hostRowMenu）が、そのホストへ宛てる口
    createHostSidebarActions: hostId => app.sessionSidebar.hostSidebarActions(hostId),
    refreshHostRows: () => app.remoteSessionLists?.refresh().catch(() => {}),
    hostRows: hostId => app.side.remoteRowsOf(hostId),
    currentHostId: () => app.hostRouter?.currentHostId ?? null,
    openOnHost: (id, hostId) => { app.channelsUi?.setTab('chats'); return app.openFromSearch(id, null, hostId); },
    requestHost: (...args) => app.requestHost(...args),
    capsOn: (hostId, bid) => app.hostAgents?.capsOn(hostId, bid) ?? app.capsOf(bid),
    hostConnKit: hostId => app.hostConnKit?.(hostId) ?? null,
    get startNew() { return app.startNew; },
  }));

  // ---------------------------------------------------------------- 読み込んだコンテキスト
  app.conversationPanels.bindConversationContext();
  /** 会話の中のこの場所へ（ツールの行は畳まれたまとまりを開いて）。見つからなければ false。狭い画面は右パネルが全面なので閉じてから */
  ({
    jumpToConversation: app.jumpToHistory, revealMessage: app.revealMessage, flashMessage: app.flashMessage,
  } = createHistoryLocation({
    $: app.$, filePreview: app.filePreview, log: app.log, mainView: app.mainView, get modalChild() { return app.modalChild; },
    get modalNav() { return app.modalNav; }, get modalToc() { return app.modalToc; }, narrowView: app.narrowView, nav: app.nav, state: app.state, thread: app.thread,
    get toc() { return app.toc; }, get workThread() { return app.workThread; },
  }));

  // ---------------------------------------------------------------- 上部と入力欄の同期

  app.rowConnectionMenu = createRowConnectionMenu({
    capsOf: app.capsOf, loadAccounts: app.loadAccounts, compatEndpoints: app.compatEndpoints, endpointOf, defaultEndpointLabel: app.defaultEndpointLabel,
    endpointLabel: app.endpointLabel, accountLabel: app.accountLabel, sidebarActions: app.sidebarActions, sideNote: app.sideNote,
    get refresh() { return app.refresh; },
  });

  ({
    titleSaves: app.titleSaves, syncTitle: app.syncTitleOnly, syncTitleControls: app.syncTitleControls, selectedMode: app.historySelectedMode, commitTitle: app.saveHistoryTitle,
    openMainConversationMenu: app.openMainConversationMenu, conversationContext: app.conversationContext,
    suggestTitle: app.suggestTitle,
  } = createHistoryTitle({
    activeBackendId: app.activeBackendId, get bootHold() { return app.bootHold; }, set bootHold(value) { app.bootHold = value; },
    canCompactHere: app.canCompactHere, capsOf: app.capsOf, composerError: app.composerError, contextMenu: app.contextMenu, labelOf: app.labelOf, narrowView: app.narrowView, openConversationMenu: app.openConversationMenu,
    paintHeaderEntries: app.paintHeaderEntries, rowMenu: app.rowMenu, selectedBackend: app.selectedBackend, get sessionTodo() { return app.sessionTodo; }, sideNote: app.sideNote, state: app.state,
    transport: app.hostTransport, uiStore: app.uiStore, updateHeaderEntry: app.updateHeaderEntry,
    currentHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    fullAccessHost: id => Boolean(app.wslHosts?.has?.(id)), get hostRowMenu() { return app.hostRowMenu; },
    refreshHostRows: () => app.remoteSessionLists?.refresh().catch(() => {}),
    remoteRow: id => {
      const host = app.hostRouter?.currentHostId;
      if (!host || isOwnHost(host)) return undefined;
      // 開いて読んだ行（sessions.get）を土台に、題は脇の一覧の行を優先する（最初の送信で付いた題・改名は一覧の読み直しで届く）
      const open = app.openRemote?.peek(id, host) ?? null;
      const listed = app.side?.remoteRow(host, id) ?? null;
      if (open && listed?.title && listed.title !== '(no title)') return { ...open, title: listed.title };
      return open ?? listed;
    },
  }));
  app.bootHold = null; app.rememberedTitle = "";
  ({ inMobileShell: app.inMobileShell, rememberTitle: app.rememberTitle, readBootTitle: app.readBootTitle } = createConversationBootTitle({
    initialNativeRoute: app.initialNativeRoute, initialNativeAddress: app.initialNativeAddress,
    get rememberedTitle() { return app.rememberedTitle; }, set rememberedTitle(value) { app.rememberedTitle = value; },
  }));


  // 一覧が見えていない間（スマホの引き出しを閉じている）は、小さい一覧だけを頼む。今の会話・起動で開く会話・通知で開く会話は必ず含める
  // （id -> 宛先のホスト。分かっている行き先だけ持つ。手元へ頼むときに、ほかのホストの会話を外す）
  const listKeep = new Map();
  app.rememberListKeep = (id, hostId = null) => {
    if (typeof id !== 'string' || !id) return;
    listKeep.delete(id);
    listKeep.set(id, typeof hostId === 'string' && hostId ? hostId : null);
    if (listKeep.size > LIST_KEEP_MAX) listKeep.delete(listKeep.keys().next().value);
  };
  // 今の会話の宛先は、開いたときにルーターが覚える（web/host-router.mjs の setCurrent）。宛先が決まらない会話は NO_HOST で失敗する
  const hostRoutes = {
    hostOfSession: id => app.hostRouter.hostOfSession(id),
  };
  app.clientSessionList = createClientSessionList({
    listWindow: {
      active: () => !app.listVisible?.(),
      pageSize: () => Math.max(1, Math.ceil((app.$('groups')?.clientHeight || innerHeight * 0.75) / 54) + 2),
      keep: () => localListKeep([
        app.state.current,
        { id: app.initialNativeAddress?.sessionId, hostId: app.initialNativeAddress?.hostId ?? null },
        ...[...listKeep].map(([id, hostId]) => ({ id, hostId })),
      ], hostRoutes),
    },
    sidebarActions: app.sidebarActions, state: app.state, titleSaves: app.titleSaves, sidebarWrites: app.sidebarWrites, turnSettings: app.turnSettings,
    renameHandoffCards: app.renameHandoffCards, syncSettingsHold: app.syncSettingsHold, readCompletions: app.readCompletions, composerWait: app.composerWait, $: app.$,
    listLoaded: app.listLoaded, renderSessions: app.renderSessions, syncTopbar: app.syncTopbar, panels: app.panels, loadBackends: app.loadBackends,
    applyRunning: app.applyRunning,
    onSessionsRefreshed: () => app.channelsUi?.sessionsRefreshed?.(),
    get creatingSession() { return app.creatingSession; }, get branches() { return app.branches; },
    get paintBranchNames() { return app.paintBranchNames; }, get reloadBranches() { return app.reloadBranches; }, watchTaskRoot: app.watchTaskRoot, clearThread: app.clearThread, loadDraft: app.loadDraft, closedQuestions: app.closedQuestions, paintContextStrip: app.paintContextStrip, refreshContextInfo: app.refreshContextInfo,
    get openingDraft() { return app.openingDraft; }, get canEditDraft() { return app.canEditDraft; },
    get inputSettings() { return app.inputSettings; }, get autoCompactionSettings() { return app.autoCompactionSettings; },
    get browserSettings() { return app.browserSettings; }, get deviceSettings() { return app.deviceSettings; },
  });
  ({ sessionList: app.sessionList, refresh: app.refresh, scheduleRefresh: app.scheduleRefresh } = app.clientSessionList);
  // 画面に出している会話の行を、一覧を閉じている間も手元に置く（スレッドの札・通知の行き先・承認待ちの題など。web/session-list-sync.mjs）
  app.ensureListRows = createListRowsEnsure({
    remember: app.rememberListKeep,
    // 小さい一覧に加え、広い画面の一覧（脇に出ない委譲された子を外したもの）でも、無い行は keep に足して頼み直す
    partial: () => app.sessionList?.trimmed() ?? false,
    has: id => app.state.sessions.some(row => row.id === id),
    refresh: () => app.sessionList.refresh({ listedOnly: true }),
  });
  // つなぎ直したら、見えていない一覧は小さい一覧から頼み直す。通知で開く会話（取り出して返す）は、その一覧に必ず入れる
  app.reconnectListWindow = () => {
    app.sessionList.reconnected();
    // 端末に残っている保存前の下書き（更新・再起動の前に送れなかった分）も、つながったホストへ送り直す
    void app.drafts.flush();
    const wanted = app.mobileNotify.takeOpenTarget();
    // ホスト指定のない通知は手元の会話。初回の一覧が届くまでルーターは子の宛先を知らない。
    app.rememberListKeep(typeof wanted === 'string' ? wanted : wanted?.sessionId, typeof wanted === 'string' ? ownHostIdOrNull() : wanted?.hostId);
    return wanted;
  };

  // ---------------------------------------------------------------- 履歴と枝（web/branches.mjs）
  app.pendingBranchReload = false; app.pendingHistorySync = false;
  ({
    branches: app.branches, relayoutBranches: app.relayoutBranches, relayoutBranchesStill: app.relayoutBranchesStill, reloadBranches: app.reloadBranches, loadBranches: app.loadBranches, finishBranchChange: app.finishBranchChange,
    paintBranchNames: app.paintBranchNames, branchAnchor: app.branchAnchor, branchSnapshots: app.branchSnapshots, placeJunctions: app.placeJunctions, receiveHistoryFork: app.receiveHistoryFork,
  } = createHistoryBranches({
    historyBodies: app.historyBodies, log: app.log, mainView: app.mainView, paintedFloor: app.paintedFloor,
    get pendingBranchReload() { return app.pendingBranchReload; }, set pendingBranchReload(value) { app.pendingBranchReload = value; },
    get pendingHistorySync() { return app.pendingHistorySync; }, set pendingHistorySync(value) { app.pendingHistorySync = value; },
    refresh: app.refresh, requestHost: app.requestHost, sessionStore: app.sessionStore, state: app.state, switchTo: app.switchTo, syncHistory: app.syncHistory, thread: app.thread,
  }));

  /**
   * セッションを開く。keepUpTo を渡すと、その添字より前の発言は画面に残したまま続きだけ描く
   * （枝の切り替え。共通部分は動かさない）。
   * reload は同じ会話の読み直し（つなぎ直したとき）。今の表示・入力欄・引き出しはそのままにして裏で読み、
   * 読めたら 1 回で描き替える。入力欄を止めない（止めると書いている途中でスマホのキーボードが閉じる）
   * fresh は作ったばかりの会話（startNew）。空なので骨組みも「読み込み中」も出さず、入力欄に触らない（書いている字が正本）。
   * retry は読み込みに失敗した今の会話を読み直す（「もう一度読む」。開き直しと同じ見せ方）
   * jump は脇の検索の抜粋から開いたとき。読み込んだ後にその発言へ送って輪を付ける（openFromSearch・revealMessage）
   * keepDrawer は起動・つなぎ直しで自動で開くとき。利用者が開いている脇のパネルを閉じない（行を押して選ぶ道は閉じる）
   * viaOpen は openConversation が根の会話を開くとき。利用者の選び直しとは違うので、開く途中の呼び出しの順番札（openGate）を古くしない
   */

  app.notificationNavigationController = mountNotificationNavigation({
    sessionRow: id => app.sessionRow?.(id),
    openConversation: app.openConversation, nativeNavigation: app.nativeNavigation, narrowView: app.narrowView, setDrawer: app.setDrawer, $: app.$, state: app.state,
    transport: app.transport, get settingsConnection() { return app.settingsConnection; }, get onboarding() { return app.onboarding; },
    // 受信箱・OS の通知のログイン切れの行（target.settings が 'conn:<backend>:<account>'）: 設定 › 接続先 のそのカードを開く
    openConnection: (backend, account) => {
      const kind = app.capsOf?.(backend)?.accounts;
      if (kind === 'token' && account) return app.claudeAccounts?.open({ focus: account });
      if (kind === 'agent' && account) return app.agentAccounts?.open(backend, { focus: account });
      return app.openAgentConns?.(backend);
    },
    // 通知の移動で行を補うのは手元の会話だけ（ほかのホストは notifications.mjs で除外済み）。
    ensureListRows: ids => app.ensureListRows(ids, ownHostIdOrNull()),
  });
  ({ notificationNavigation: app.notificationNavigation } = app.notificationNavigationController);


  // ---------------------------------------------------------------- 送信


  app.chatVoice.initVoiceSender();

  app.chatDelivery.initSender();

  // 自分のホストの口。自分の ID は接続の hello か Plus の土台のホストで分かるので、分かった時点で口を張って状態を追う
  return mountOwnHostSync({
    ownHostId: ownHostIdOrNull,
    connectionOf: id => app.hostConnections.hostConnection(id),
    subscribeFrames: listener => app.transport.subscribe?.(listener),
    subscribeStatus: listener => app.plusHost?.subscribeStatus(listener),
    get sessionList() { return app.sessionList; },
    get listLoaded() { return app.listLoaded; },
    get state() { return app.state; },
    renderSessions: () => app.renderSessions(),
    reloadBackends: options => app.reloadBackends(options),
    onPlusState: () => {
      app.controls.paint();
      app.renderSessions();
      if (app.submittingMessages.has(null)) app.paintOutbox();
    },
  });
}
function jumpToConversation(location) { return app.jumpToHistory(location); }
function rowConnItems(...args) { return app.rowConnectionMenu.rowConnItems(...args); }
function selectedMode(...args) { return app.historySelectedMode(...args); }
function commitTitle(...args) { return app.saveHistoryTitle(...args); }
function applySessionListDelta(...args) { return app.clientSessionList.applySessionListDelta(...args); }
function openNotificationSettings(...args) { return app.notificationNavigationController.openNotificationSettings(...args); }
