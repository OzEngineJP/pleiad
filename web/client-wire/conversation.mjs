// 入口（web/client.mjs）が順に呼ぶ配線: 会話の状態（state）・ストア・エージェント・割り込み・稼働状況・履歴・圧縮・移動。
// 元の client.mjs（分ける前）の L549–757 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { createHistoryRequests, createHistoryHeader, createMainHistory } from '../conversation-presentation.mjs';
import { createHistoryBoundaries } from '../history/boundaries.mjs';
import { createHistoryNavigation } from '../history/navigation.mjs';
import { createAbortConfirmation, mountResumeStrip } from '../generated/react.mjs';
import { createClientWorkStatus } from '../work-status.mjs';
import { createClientInterrupt } from '../interrupt.mjs';
import { createSessionAccess, createSessionStore } from '../session-store.mjs';
import { createClientAgents } from '../client-agents.mjs';
import { createHostAgents } from '../host-agents.mjs';
import { createConversationRepository } from '../repository-status.mjs';
import { createConversationCompaction } from '../ui/side-tools/conversation-context.mjs';
import { createConversationRows } from '../conversation-rows.mjs';
import { isOwnHost } from '../host-ref.mjs';
import { app } from '../client-app.mjs';
import { agentLogo } from '../side.mjs';

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { canCompactHere, cancelScheduledCompaction, showRowCompactionError, requestCompaction, openAutoCompactionSettings });

export function wireConversation() {
  ({
    historyActions: app.historyActions, handoffActions: app.handoffActions, historyBrowser: app.historyBrowser,
  } = createHistoryRequests({
    approvals: app.approvals, requestHost: app.requestHost,
    hostForRequest: (command, args) => app.hostRouter.hostForRequest(command, args),
  }));
  ({
    historyBodies: app.historyBodies, updateHeaderEntry: app.updateHeaderEntry, setRemoteOrigin: app.setRemoteOrigin, startForkPending: app.startForkPending,
    menuTitle: app.menuTitle,
  } = createHistoryHeader({
    $: app.$, get browserEntry() { return app.browserEntry; }, get commitTitle() { return app.commitTitle; },
    get openMainConversationMenu() { return app.openMainConversationMenu; },
    get sessionTodo() { return app.sessionTodo; }, get suggestTitle() { return app.suggestTitle; }, thread: app.thread,
    get toc() { return app.toc; }, uiStore: app.uiStore,
  }));
  app.sessionStore = createSessionStore({ cmd: app.requestHost, conversationOnly: () => app.runtime.conversationOnly });
  ({ outboxes: app.outboxes, receipts: app.receipts, saveReceipts: app.saveReceipts, refreshOutbox: app.refreshOutbox, settleReceipt: app.settleReceipt, cancelReceipt: app.cancelReceipt, receiptFor: app.receiptFor, sendingIds: app.sendingIds, unsentLocal: app.unsentLocal, conversationWrites: app.conversationWrites } = app.chatDelivery.initDelivery());
  app.sessionAccess = createSessionAccess(app.uiStore, app.sessionStore);
  // 開いている会話のエージェントでできること。ほかのホストの会話は、そのホストのエージェントの一覧から読む（手元の値で代わりをしない）
  app.currentCapsOf = id => {
    const host = app.conversationRows.hostOf(app.sessionAccess.currentId());
    return host ? app.hostAgents?.capsOn(host, id) ?? {} : app.capsOf(id);
  };
  // 会話の行は、自分のホストもほかのホストもここから引く（web/conversation-rows.mjs）
  app.conversationRows = createConversationRows({
    list: app.sessionAccess.sessions, currentId: app.sessionAccess.currentId,
    currentHost: () => app.hostRouter?.currentHostId, isOwnHost,
    knownHost: id => app.hostRouter?.knownHostOfSession(id),
    held: (id, hostId) => app.openRemote?.peek(id, hostId),
    hostRow: (hostId, id) => app.hostRows?.find(hostId, id),
  });
  app.agents = createClientAgents({
    sessions: app.sessionAccess.sessions, currentId: app.sessionAccess.currentId, getDefaultBackend: () => app.state.backendId,
    currentRow: () => app.conversationRows.current(),
    remoteHost: () => app.conversationRows.hostOf(app.sessionAccess.currentId()),
    remoteDefaultBackend: hostId => app.hostAgents?.defaultOn(hostId),
    fetchBackends: () => app.conversationRequests.backends(), beforeBrands: () => app.renameHandoffCards(),
    onBackends(backends) {
      app.state.backendId = backends.some(b => b.id === app.state.prefs.backend)
        ? app.state.prefs.backend : backends.find(b => b.id === app.state.backendId)?.id ?? backends[0]?.id ?? null;
      app.state.shownBackend ??= app.state.backendId;
      app.controls.paint();
      app.inputSettings.receiveBackends(backends);
      app.autoCompactionSettings.receiveBackends(backends);
      app.refreshAuth().catch(() => {});
    },
    getComposerBackend: () => app.composerSelection().backend, syncTopbar: app.syncTopbar, sessionStore: app.sessionStore,
  });
  ({ retiredHere: app.retiredHere, activeBackendId: app.activeBackendId, capsOf: app.capsOf, subagentToolsOf: app.subagentToolsOf, labelOf: app.labelOf, backendLabels: app.backendLabels, loadBackends: app.loadBackends, reloadBackends: app.reloadBackends,
    cachedVocabFor: app.cachedVocabFor, peekVocab: app.peekVocab, loadVocab: app.loadVocab, revalidateVocab: app.revalidateVocab, forgetVocab: app.forgetVocab, subscribeBrands: app.subscribeBrands, cwdOptions: app.cwdOptions } = app.agents);
  // ほかのホストのエージェントの一覧（入力欄はメインのホストのエージェント・モデルを出す。web/host-agents.mjs）
  app.hostAgents = createHostAgents({
    request: (command, args) => app.requestHost(command, args, { settingsPage: true }),
    onChange: () => { app.sessionStore.invalidateHeader(); app.syncTopbar?.().catch(() => {}); app.controls?.paint?.(); app.channelsUi?.hostAgentsChanged(); },
  });
  app.state = {
    // 安全装置で別のモデルに切り替わった印（承認済み 2026-11-13）。{ sessionId, model, from, turnLive }。
    // 入力欄のモデルの札の「⇄ X」と使用量の行き先に使い、切り替わらずに終わったターンの後か、人がモデルを替えたときに消える
    switched: null,
    threadIndex: { threads: [], totals: {} },   // bot のスレッドの索引（channels.threads。脇の置き場所の木）
    get current() { return app.sessionAccess.currentId(); },
    set current(id) { app.sessionAccess.select(id); },
    get loadingSession() { return app.sessionAccess.loadingId(); },
    set loadingSession(id) { app.uiStore.setState({ loadingSession: id }); },
    draft: { status: null, cwd: "" },   // 新規セッションの予約（引き継いだ状態と作業ディレクトリ）。current が null のときだけ意味を持つ
    get sessions() { return app.sessionAccess.sessions(); },
    set sessions(sessions) { app.uiStore.setState({ sessions }); },
    statuses: [],
    get backends() { return app.agents.backends(); },
    backendId: null,    // 新しいセッションを始めるときに使うエージェント
    modes: {},
    mode: "default",     // 次のターンに使う承認モード
    models: {},
    vocabKey: null,   // models・modes がどの選択（エージェント・アカウント・作業場所）の一覧か（web/composer-vocab.mjs）
    model: "",           // 次のターンに使うモデル（空 = 既定に従う）
    // 入力欄のチップ（web/composer-controls.mjs）が出す値。予約があれば予約の値
    cwd: "",             // 次のターンの作業ディレクトリ
    shownBackend: null,  // 次のターンのエージェント
    efforts: {},         // 選べるエフォートの段（core/effort.mjs の形。'' の resolvesTo が既定の段）
    effort: "",          // 次のターンのエフォート（空 = 既定に従う）
    effortDisabled: false,
    account: "",         // 次のターンの Claude のアカウント（空 = ログイン中のアカウント）
    accountShown: false, // アカウントの選択を出すか（登録が無く、選んでもいない会話には出さない）
    endpoint: "",        // 次のターンの互換の接続先（空 = 公式）。Claude Code・Codex だけ
    endpointShown: false, // 接続先の節を出すか（接続先を選べるエージェントのとき）
    prefs: {},           // 新しいセッションを始めるときの既定
    awaitingSession: false,  // 新規セッションの id 待ち（自分が送った直後だけ真）
    attached: [],        // 次の送信で渡す添付（{name, path, kind}）
    askedFor: new Set(), // 一覧に無いセッションのために取り直した記録（取り直しの繰り返しを防ぐ）
    work: { count: 0, turns: [], subagents: [], background: [] },
    runningIds: new Set(),   // いま走っているセッション（サーバの running が正）
    stopping: new Set(),     // 中断を頼んだが、まだ止まり終えていないセッション（押した瞬間と、サーバの running の stopping）
    bgWaiting: new Map(),    // 裏を待っているセッション -> 待っている本数（running のターン行の phase と background が正）
    waitingIds: new Set(),   // 承認・回答を待っているセッション
    chromeWaitIds: new Set(),
    todoWaits: [],           // ToDo の人の返事待ち（todoWaits イベント。[{ itemId, scopeKind, scopeId, sessionIds, botId? }]）。開いた待ちの行が付く会話を足すのに使う
    openWaits: [],           // 開いたあなた待ちの行（notifications.waits。web/ui/data/open-waits.mjs）。ask 'text' の行の会話が「回答待ち」
    answerWaitIds: new Set(),   // waitingIds のうち、待っているものが質問への回答だけのセッション（一覧は「回答待ち」と言う。Issue #231）   // waitingIds のうち、待っているものが Chrome の操作だけのセッション（一覧は「Chrome の操作待ち」と言う）
    // 未解決の承認: id -> permission イベントの中身。会話を開き直すたびに描き直す材料。
    // running が載せるのは id と道具名だけなので、カードを組み立てられるのはこちらだけ
    get waitingCards() { return app.approvals.cards; },
    // 会話ごとのコンピューター操作の状態（computer.state。running / waiting のものだけ。idle は消す）。waiting の行の表示に使う
    submitting: false,       // 新規セッションを送った直後（id が決まるまで）
    contextInfo: null,   // 今のセッションの読み込み記録（sessionContext の戻り）。右パネル「この会話のコンテキスト」と「…」の変更ありの点に使う
    contextInfoId: null, // 上の記録がどのセッションのものか
    auth: new Map(),         // backendId -> authStatus の戻り（{ supported, loggedIn, account?, detail?, pending?, unconfirmed? }。unconfirmed は受動では分からない = 未ログインと断定しない）
    authUrl: new Map(),      // backendId -> { url, message } ログインの途中で出た URL
    authNote: new Map(),     // backendId -> 直前のログインの時間切れ・失敗の一文（カードの中に出す。次のログインで消える）
    logoutNote: new Map(),   // backendId -> 直前のログアウトの失敗の一文（押したカードの中に出す。次のログアウト・ログインで消える）
    busy: false,             // 枝の動きの最中。重ねて動かさない
    compactions: [],
    rebuilds: [],            // 記録からの組み立て直しの区切り（contextRebuild イベント・loadSession の rebuilds）
    handoff: null,           // 外で作った会話を Pleiad で続けた所（loadSession の handoff = { beforeMessageId }）
    contextWindow: null,
    compactionAt: null,
    compactionPhase: null,
    rebuildPhase: null,      // 組み立て中（contextRebuild phase start）の帯の印
  };
  app.conversationRepository = createConversationRepository({
    currentActivity: id => app.currentActivity(id),
    sessionStore: app.sessionStore, state: app.state, get panels() { return app.panels; }, paintMoreEntry: app.paintMoreEntry,
    get controls() { return app.controls; }, paintSettingsNotice: app.paintSettingsNotice, paintWorktreeLines: app.paintWorktreeLines,
    conversationOnly: () => app.runtime.conversationOnly, composerHost: () => app.mainHostId?.(),
  });
  ({ repository: app.repository, refreshGit: app.refreshGit, refreshWorktree: app.refreshWorktree, worktreeTurnsChanged: app.worktreeTurnsChanged, worktreeLineMode: app.worktreeLineMode,
    worktreeBusyPlan: app.worktreeBusyPlan, worktreeCheckState: app.worktreeCheckState,
    worktreeNextText: app.worktreeNextText } = app.conversationRepository);

  // 中断と再開・作業の状態（web/interrupt.mjs・web/work-status.mjs）。下の履歴・承認の部品が値で受けるので、その前に作る
  app.interrupt = createClientInterrupt({
    get connStatus() { return app.connStatus; },
    get bg() { return app.bg; },
    get $() { return app.$; },
    accountLabel: app.accountLabel,
    get activity() { return app.activity; },
    get append() { return app.append; },
    authFailureRow: app.authFailureRow,
    get backgroundItems() { return app.backgroundItems; },
    get belongsHere() { return app.belongsHere; },
    get capsOf() { return app.capsOf; },
    get completionNotifications() { return app.completionNotifications; },
    get controls() { return app.controls; },
    get conversationRequests() { return app.conversationRequests; },
    get conversationSupport() { return app.conversationSupport; },
    get conversationRows() { return app.conversationRows; },
    get hostRows() { return app.hostRows; },
    createAbortConfirmation,
    // 動いている委譲の子の増減の合図（中断の確かめを開いている間、本文の子の数を描き直す）。解除する関数を返す
    watchBackground: (listener) => { app.channelTaskListeners.add(listener); return () => app.channelTaskListeners.delete(listener); },
    get freshSessionId() { return app.freshSessionId; },
    historyBodies: app.historyBodies,
    mountResumeStrip,
    get outboxes() { return app.outboxes; },
    get promptPlaceholder() { return app.promptPlaceholder; },
    currentActivity: id => app.currentActivity(id),
    readRunning: (sessionId) => app.readRunning(sessionId),
    renderSessions: app.renderSessions,
    get retiredHere() { return app.retiredHere; },
    get runtime() { return app.runtime; },
    get state() { return app.state; },
    get submittingMessages() { return app.submittingMessages; },
    syncRunState: app.syncRunState,
    syncSendMore: app.syncSendMore,
    get syncWorkStop() { return app.syncWorkStop; },
    get thread() { return app.thread; },
    get uiStore() { return app.uiStore; },
    get updatesUi() { return app.updatesUi; },
    uploadsHere: app.uploadsHere,
    get workComposer() { return app.workComposer; },
  });
  ({
    paintInterruptLine: app.paintInterruptLine, syncResume: app.syncResume, resumeSession: app.resumeSession, syncWorkResume: app.syncWorkResume,
    syncResumeStrip: app.syncResumeStrip, isRunningHere: app.isRunningHere, stoppingHere: app.stoppingHere, syncStopAndResume: app.syncStopAndResume,
  } = app.interrupt);
  app.status = createClientWorkStatus({
    get $() { return app.$; },
    get activity() { return app.activity; },
    get belongsHere() { return app.belongsHere; },
    get paintDelegateCards() { return app.paintDelegateCards; },
    paintSettingsNotice: app.paintSettingsNotice,
    get refresh() { return app.refresh; },
    get renderBackground() { return app.renderBackground; },
    renderSessions: app.renderSessions,
    get restoreChildSubagents() { return app.restoreChildSubagents; },
    get restorePastSubagents() { return app.restorePastSubagents; },
    get resumeSettled() { return app.resumeSettled; },
    get scheduleRefresh() { return app.scheduleRefresh; },
    get sessionTodo() { return app.sessionTodo; },
    get state() { return app.state; },
    currentActivity: id => app.currentActivity(id),
    localWaitingCards: () => app.approvals?.cardsOf?.(null)?.values() ?? app.state.waitingCards.values(),
    hostsChanged: () => { app.channelsUi?.hostsChanged?.(); app.mainControls?.hostsChanged?.(); app.pageHosts?.reconcile(); },
    syncRunState: app.syncRunState,
    get syncWorkEntry() { return app.syncWorkEntry; },
    get taskIndex() { return app.taskIndex; },
    get updatesUi() { return app.updatesUi; },
    get worktreeTurnsChanged() { return app.worktreeTurnsChanged; },
  });
  ({
    behindHere: app.behindHere, turnStartHere: app.turnStartHere, syncWaitingStatus: app.syncWaitingStatus, applyRunning: app.applyRunning,
    applyTodoWaits: app.applyTodoWaits, applyOpenWaits: app.applyOpenWaits,
  } = app.status);

  ({ voiceDelivery: app.voiceDelivery } = app.chatVoice.initVoiceDelivery());
  // 送った直後の仮の添付（messageId -> 添付）。本物の添付が届くまで、吹き出しにその場で出す
  ({
    provisionalByMessage: app.provisionalByMessage, mainView: app.mainView, sessionLoads: app.sessionLoads, activity: app.activity, closeTurnEl: app.closeTurnEl, clearThread: app.clearThread, historyRow: app.historyRow, paintedFloor: app.paintedFloor,
  } = createMainHistory({
    $: app.$, activeBackendId: () => {
      const id = app.sessionAccess.currentId();
      const host = id ? app.mainHostId?.() : null;
      return (host && id ? app.openRemote?.peek?.(id, host)?.backend : null) ?? (host ? app.hostAgents?.defaultOn?.(host) : null) ?? app.activeBackendId();
    }, get aiMsg() { return app.aiMsg; }, backgroundCounts: app.backgroundCounts, behindHere: app.behindHere,
    get branches() { return app.branches; }, cachedVocabFor: app.cachedVocabFor, chatEdit: app.chatEdit, conversationWrites: app.conversationWrites, historyBodies: app.historyBodies,
    get historyPresent() { return app.historyPresent; }, get isBoundaryTool() { return app.isBoundaryTool; },
    isRunningHere: app.isRunningHere, get linkDelegateCard() { return app.linkDelegateCard; }, log: app.log, markFailedMessage: app.markFailedMessage,
    get markSentBy() { return app.markSentBy; }, get markSentLate() { return app.markSentLate; },
    get nav() { return app.nav; }, noteEndpointFailure: app.noteEndpointFailure, onEvent: app.onEvent, get onReplyArrived() { return app.onReplyArrived; },
    get onStopping() { return app.onStopping; }, get onTurnOk() { return app.onTurnOk; },
    get onTurnSettled() { return app.onTurnSettled; }, outboxes: app.outboxes, get paintable() { return app.paintable; },
    get paintCompactions() { return app.paintCompactions; },
    get paintDelegateStates() { return app.paintDelegateStates; }, paintInterruptLine: app.paintInterruptLine, paintOutbox: app.paintOutbox,
    get paintUser() { return app.paintUser; }, get paintUserTools() { return app.paintUserTools; },
    get placeJunctions() { return app.placeJunctions; }, select: app.select, sessionStore: app.sessionStore, setUuid: app.setUuid,
    get spine() { return app.spine; }, state: app.state, get stopComputer() { return app.stopComputer; }, stoppingHere: app.stoppingHere,
    get stripActions() { return app.stripActions; }, subagentToolsOf: app.subagentToolsOf, syncEdit: app.syncEdit, syncHistory: app.syncHistory, syncWorkEntry: app.syncWorkEntry,
    get systemHistoryNode() { return app.systemHistoryNode; }, get taskNoticeNode() { return app.taskNoticeNode; },
    thread: app.thread, get turnFailedRow() { return app.turnFailedRow; }, get turnStartHere() { return app.turnStartHere; },
    get userMsg() { return app.userMsg; }, get userRaw() { return app.userRaw; }, voiceDelivery: app.voiceDelivery,
  }));

  app.conversationCompaction = createConversationCompaction({
    state: app.state, capsOf: app.currentCapsOf, selectedBackend: app.selectedBackend, retiredHere: app.retiredHere,
    currentRow: () => app.conversationRows.current(),
    get narrowView() { return app.narrowView; }, paintMoreEntry: app.paintMoreEntry, historyActions: app.historyActions, select: app.select, sys: (...args) => app.sys(...args),
    get onboarding() { return app.onboarding; },
  });
  ({ paintContextStrip: app.paintContextStrip, syncStripVisible: app.syncStripVisible,
    phoneView: app.phoneView } = app.conversationCompaction);
  ({
    paintable: app.paintable, paintCompactions: app.paintCompactions, closedQuestions: app.closedQuestions, acceptCompaction: app.acceptCompaction, acceptRebuild: app.acceptRebuild,
  } = createHistoryBoundaries({
    get conversationRows() { return app.conversationRows; },
    $: app.$, get append() { return app.append; }, canCompactHere: app.canCompactHere, get filePreview() { return app.filePreview; }, fitPrompt: app.fitPrompt,
    historyBodies: app.historyBodies, paintContextStrip: app.paintContextStrip, paintedFloor: app.paintedFloor, requestCompaction: app.requestCompaction, state: app.state, submit: app.submit, thread: app.thread,
    agentLogo, get labelOf() { return app.labelOf; },
  }));
  ({
    wrap: app.wrap, atBottom: app.atBottom, scrollToEnd: app.scrollToEnd, navNarrow: app.navNarrow, nav: app.nav, place: app.place, append: app.append, sys: app.sys,
  } = createHistoryNavigation({
    $: app.$, isRunningHere: app.isRunningHere, log: app.log, mainView: app.mainView, thread: app.thread,
  }));

  // 会話の移動（最新へ）。末尾へ送るのは上の scrollToEnd（実寸の確定を待つ）
  app.navSession = null;   // 最新へのボタンの新着を数えている会話。替わったら数え直す（paintSession）
}
function canCompactHere(...args) { return app.conversationCompaction.canCompactHere(...args); }
function cancelScheduledCompaction(...args) { return app.conversationCompaction.cancelScheduledCompaction(...args); }
function showRowCompactionError(...args) { return app.conversationCompaction.showRowCompactionError(...args); }
function requestCompaction(...args) { return app.conversationCompaction.requestCompaction(...args); }
function openAutoCompactionSettings(...args) { return app.conversationCompaction.openAutoCompactionSettings(...args); }
