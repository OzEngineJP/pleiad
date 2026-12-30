// 入口（web/client.mjs）が順に呼ぶ配線: 作業カード・Chrome の窓・作業の詳細・読み取り専用の履歴・委譲カード。
// 元の client.mjs（分ける前）の L1223–1372 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { createReadonlyHistory } from '../conversation-presentation.mjs';
import { createDelegateCards } from '../history/delegate-cards.mjs';
import { createTocRowsPresentation, mountWorkCommand, openTocSheet } from '../generated/react.mjs';
import { createClientTaskCards } from '../task-cards.mjs';
import { createClientWorkDetail } from '../work-detail.mjs';
import { createRoot } from '../generated/react.mjs';
import { mountHistoryView } from '../conversation-presentation.mjs';
import { createConversationBrowserWindows, visiblePanelSession } from '../ui/side-tools/browser-windows.mjs';
import { ownHostIdOrNull } from '../host-ref.mjs';
import { app } from '../client-app.mjs';

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { openChildChromeWindow, closeChildChromeWindow, refreshTaskChromeWindows });

export function wireWork() {
  // ---------------------------------------------------------------- バックグラウンド
  // サブエージェント・委譲した Pleiad タスク・裏で動くコマンドを 1 つのダイアログ（左に一覧、右に詳細）にまとめる。
  // 利用者から見ればネイティブのサブエージェントと Pleiad タスクの違いは要らないので、どちらも「サブエージェント」として並べ、
  // モデル名で見分けられるようにする。入口は会話末尾の「バックグラウンド N」と、会話の中の委譲のツールカード。
  // 詳細はメインパネルと同じ部品（筋・節・発言者と時刻・考えた内容・ツールカード・画像）で描く。

  app.cards = createClientTaskCards({
    currentActivity: () => app.currentActivity(),
    noteSessionHost: (id, host) => app.hostRouter.noteSessionHost(id, host),
    currentHostId: () => app.hostRouter?.currentHostId ?? ownHostIdOrNull(),
    get $() { return app.$; },
    get activity() { return app.activity; },
    get paintDelegateCards() { return app.paintDelegateCards; },
    get renderBackground() { return app.renderBackground; },
    get restoreChildSubagents() { return app.restoreChildSubagents; },
    get sessionStore() { return app.sessionStore; },
    get state() { return app.state; },
    get syncWorkEntry() { return app.syncWorkEntry; },
    get thread() { return app.thread; },
  });
  ({
    belongsHere: app.belongsHere, subagentsHere: app.subagentsHere, subagentLive: app.subagentLive, stateMark: app.stateMark, watchTaskRoot: app.watchTaskRoot,
    delegateRoots: app.delegateRoots, notifyWatchers: app.notifyWatchers, loadTaskCards: app.loadTaskCards, watchSessions: app.watchSessions, repaintTasks: app.repaintTasks,
  } = app.cards);
  ({ TASK_STATUS: app.TASK_STATUS, TASK_LIVE: app.TASK_LIVE, taskIndex: app.taskIndex } = app.cards.mountTaskIndex());
  /** browser.chromeWindows の行そのまま（この会話と直接の子。入口の窓数と ⋯ の一覧が読む）。会話を替えたら捨てる */
  app.chromeWindowRows = [];
  app.conversationBrowserWindows = createConversationBrowserWindows({
    state: app.state, runtime: app.runtime,
    waitingCards: id => {
      const host = app.hostRouter?.knownHostOfSession(id);
      return host ? app.approvals.cardsOf(host).values() : [];
    },
    visibleSession: () => visiblePanelSession(app.state, app.channelsUi),
    get chromeWindowRows() { return app.chromeWindowRows; }, set chromeWindowRows(value) { app.chromeWindowRows = value; },
    get panels() { return app.panels; }, $: app.$,
    get reportPanelError() { return app.reportPanelError; }, openConversation: app.openConversation, modalPaneTarget: (...args) => app.modalPaneTarget(...args),
    get modalRightPane() { return app.modalRightPane; }, paintDelegateCards: (...args) => app.paintDelegateCards(...args), conversationSupport: app.conversationSupport, showMenu: app.showMenu,
    get rightPane() { return app.rightPane; },
    get browserEntry() { return app.browserEntry; },
  });
  ({ taskChromeRows: app.taskChromeRows, closingChildWindows: app.closingChildWindows, handoffWaiting: app.handoffWaiting } = app.conversationBrowserWindows);
  ({ channelTaskListeners: app.channelTaskListeners, channelRoots: app.channelRoots, cardCtx: app.cardCtx, allTasks: app.allTasks, taskById: app.taskById } = app.cards.taskSubscriptions());
  app.detail = createClientWorkDetail({
    currentActivity: id => app.currentActivity(id),
    get $() { return app.$; },
    get TASK_LIVE() { return app.TASK_LIVE; },
    get activeBackendId() { return app.activeBackendId; },
    aiMsg: app.aiMsg,
    get allTasks() { return app.allTasks; },
    get backgroundHere() { return app.backgroundHere; },
    get bg() { return app.bg; },
    get cachedVocabFor() { return app.cachedVocabFor; },
    get capsOf() { return app.capsOf; },
    get conversationSupport() { return app.conversationSupport; },
    get conversationWrites() { return app.conversationWrites; },
    createRoot,
    createTocRowsPresentation,
    get dialogPanelId() { return app.dialogPanelId; },
    get displayed() { return app.displayed; },
    get elapsedText() { return app.elapsedText; },
    get filePreview() { return app.filePreview; },
    get historyBodies() { return app.historyBodies; },
    get historyPresent() { return app.historyPresent; },
    get isBoundaryTool() { return app.isBoundaryTool; },
    get itemAccount() { return app.itemAccount; },
    get labelOf() { return app.labelOf; },
    get linkDelegateCard() { return app.linkDelegateCard; },
    get loadHistory() { return app.loadHistory; },
    markSentBy: app.markSentBy,
    markSentLate: app.markSentLate,
    get modalChild() { return app.modalChild; },
    set modalChild(value) { app.modalChild = value; },
    get modalPresence() { return app.modalPresence; },
    mountHistoryView,
    mountWorkCommand,
    get navNarrow() { return app.navNarrow; },
    noteEndpointFailure: app.noteEndpointFailure,
    get noteShown() { return app.noteShown; },
    openConversation: app.openConversation,
    openTocSheet,
    get outboxes() { return app.outboxes; },
    get paintDelegateStates() { return app.paintDelegateStates; },
    get paintDetailHead() { return app.paintDetailHead; },
    paintUser: app.paintUser,
    paintUserTools: app.paintUserTools,
    get panels() { return app.panels; },
    get permissionCard() { return app.permissionCard; },
    get questionCard() { return app.questionCard; },
    get readonlyThread() { return app.readonlyThread; },
    // 開いて最新が見えるまでの印（web/history-open.mjs）。会話だけの窓は、ほかの印（recordWaiting）と同じく出さない
    get recordHistoryOpen() { return app.runtime?.conversationOnly || !app.slowClient ? null : (entry) => app.slowClient.recordHistoryOpen(entry); },
    get refreshOutbox() { return app.refreshOutbox; },
    get ensureListRows() { return app.ensureListRows; },
    get syncWorkResume() { return app.syncWorkResume; },
    get renderBackground() { return app.renderBackground; },
    get renderDetailApproval() { return app.renderDetailApproval; },
    get repaintTasks() { return app.repaintTasks; },
    get rowApprovalCard() { return app.rowApprovalCard; },
    get sessionStore() { return app.sessionStore; },
    get settingsConnection() { return app.settingsConnection; },
    setupComposerUsage: app.setupComposerUsage,
    spine: app.spine,
    get state() { return app.state; },
    stripActions: app.stripActions,
    get subagentToolsOf() { return app.subagentToolsOf; },
    syncDialogPanels: app.syncDialogPanels,
    syncRunState: app.syncRunState,
    get syncWorkStop() { return app.syncWorkStop; },
    systemHistoryNode: app.systemHistoryNode,
    taskNoticeNode: app.taskNoticeNode,
    get timeOf() { return app.timeOf; },
    get traceWaitingDraw() { return app.traceWaitingDraw; },
    turnFailedRow: app.turnFailedRow,
    userMsg: app.userMsg,
    get userRaw() { return app.userRaw; },
    get workComposer() { return app.workComposer; },
    get workControls() { return app.workControls; },
    wrap: app.wrap,
  });
  ({
    taskWaiting: app.taskWaiting, hostMark: app.hostMark, hostOnlineNow: app.hostOnlineNow, hostUntil: app.hostUntil, clockOf: app.clockOf, syncWorkUsage: app.syncWorkUsage, compactFromDialog: app.compactFromDialog,
    syncWorkContext: app.syncWorkContext, stopFromDialog: app.stopFromDialog, openDetail: app.openDetail, flushDetailSettled: app.flushDetailSettled, waitDetailSettled: app.waitDetailSettled,
    followDetail: app.followDetail, refreshDetail: app.refreshDetail, openOnHost: app.openOnHost, paintDetailWaitingCards: app.paintDetailWaitingCards, modalChildPermission: app.modalChildPermission,
    routeModalChild: app.routeModalChild, syncModalChildItem: app.syncModalChildItem, disposeModalChild: app.disposeModalChild, stopBackground: app.stopBackground,
    modalPaneTarget: app.modalPaneTarget, modalWatchId: app.modalWatchId, syncModalWatch: app.syncModalWatch, workThread: app.workThread,
  } = app.detail);
  ({ hostTree: app.hostTree } = app.detail.mountHostTree());
  ({ bg: app.bg, childSubagents: app.childSubagents } = app.work.mountWorkList());
  app.detail.initializeChildContext();
  app.modalChild = null;
  app.detail.initializeDetail();
  /**
   * 読むだけの筋。メインパネルの paintHistory と同じ部品（wrap・userMsg・aiMsg・考えた内容・ツールカード・画像）で、描く先だけを変える。
   * 発言のメニューは本体と同じ部品（⋯・右クリック・コピー）で、分岐・編集・再送は出さない（この会話の発言ではない。項目は CHILD_MENU が絞る）。走っている子は末尾に稼働表示（弧だけ）を置く。
   * 依頼元（親）は「あなた」と同じ扱いで、最初の「依頼」も追加の指示も自分の発言と同じ部品（Markdown・吹き出し・畳み方・時刻）で描き、
   * 発言者の語だけ「依頼」「追加の指示」にする。まだ子に渡っていない追加の指示は、差し込み待ち（sending）ならメインパネルの作業中の送信と同じ状態の行、
   * 待機（queued。途中送信できない子）なら末尾に時計の印、届かず終わったもの（dropped）は弱い字
   */
  ({
    historyPresent: app.historyPresent, readonlyThread: app.readonlyThread,
  } = createReadonlyHistory({
    get conversationRows() { return app.conversationRows; },
    activeBackendId: app.activeBackendId, backFromWorktree: app.backFromWorktree, capsOf: app.capsOf, get clockIcon() { return app.clockIcon; }, historyBodies: app.historyBodies,
    historyRow: app.historyRow, itemAccount: app.itemAccount, labelOf: app.labelOf, openOnHost: app.openOnHost, startWorktree: app.startWorktree, state: app.state, userMsg: app.userMsg, worktreeLineMode: app.worktreeLineMode, wrap: app.wrap,
  }));

  // ---- 会話の中の委譲のカードから開く

  ({
    isDelegateTool: app.isDelegateTool, clockIcon: app.clockIcon, goButton: app.goButton, watchValueWidth: app.watchValueWidth, linkDelegateCard: app.linkDelegateCard, routingNames: app.routingNames, routingLogo: app.routingLogo,
    paintDelegateCards: app.paintDelegateCards, paintDelegateStates: app.paintDelegateStates, cardNote: app.cardNote,
  } = createDelegateCards({
    conversationHostId: () => app.hostRouter?.currentHostId,
    $: app.$, activeBackendId: app.activeBackendId, backgroundItems: app.backgroundItems, cachedVocabFor: app.cachedVocabFor, capsOf: app.capsOf, cardCtx: app.cardCtx, clockOf: app.clockOf,
    clockText: app.clockText, closeChildChromeWindow: app.closeChildChromeWindow, closingChildWindows: app.closingChildWindows, conversationSupport: app.conversationSupport, delegateRoots: app.delegateRoots, elapsedText: app.elapsedText,
    hostMark: app.hostMark, labelOf: app.labelOf, loadVocab: app.loadVocab, markOf: app.markOf, modelText: app.modelText, get onboarding() { return app.onboarding; },
    openChildChromeWindow: app.openChildChromeWindow, openFromCard: app.openFromCard, openWork: app.openWork, get settingsConnection() { return app.settingsConnection; },
    state: app.state, subagentToolsOf: app.subagentToolsOf, TASK_LIVE: app.TASK_LIVE, TASK_STATUS: app.TASK_STATUS, taskChromeRows: app.taskChromeRows, taskIndex: app.taskIndex,
    get taskRoot() { return app.cards.taskRoot; }, thread: app.thread, timeOf: app.timeOf,
  }));

  // ---- 委譲カードの振り分けの理由
  // 閉じたカードは 1 行（「委譲・ロゴ・題 …… 状態の印・経過」）。ロゴは委譲先。開くと「依頼」「委譲先」（自動・種類・難しさ → 行き先、飛ばした候補）と
  // 内訳（web/delegation-routing-view.mjs）、入力・出力の JSON は折りたたみの奥。自動で選んだときだけ「自動」の印・判定・候補・やり直し（固定の委譲には持ち込まない）

  /** カード -> 結果から読んだ routing（タスクの一覧から外れていても出せるように） */

  app.work.bindDialogClose();
}
function openChildChromeWindow(...args) { return app.conversationBrowserWindows.openChildChromeWindow(...args); }
function closeChildChromeWindow(...args) { return app.conversationBrowserWindows.closeChildChromeWindow(...args); }
function refreshTaskChromeWindows(...args) { return app.conversationBrowserWindows.refreshTaskChromeWindows(...args); }
