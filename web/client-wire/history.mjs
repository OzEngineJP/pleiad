// 入口（web/client.mjs）が順に呼ぶ配線: 会話の行・承認・ルーティング・履歴のイベント・コネクターのログイン。
// 元の client.mjs（分ける前）の L765–901 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { createHistoryMessageActions } from '../message-actions.mjs';
import { createMessageRows } from '../history/message-rows.mjs';
import { createHistoryEvents } from '../conversation-view.mjs';
import { createModelSwitchPresentation } from '../history/model-switch.mjs';
import { createApprovalPresentation } from '../history/approvals.mjs';
import { createTurnPresentation } from '../history/turn.mjs';
import { createMainSessionRouting } from '../session-stream.mjs';
import { createOperationNotices } from '../client-overlays.mjs';
import { createConnectorLogin } from '../ui/data/connector-login.mjs';
import { app } from '../client-app.mjs';
import { installCodeCopy, installFoldControls, installMessageRefs, mountMermaid } from '../generated/react.mjs';
import { installMarkdownMermaid } from '../md-mermaid-browser.mjs';
import { t } from '../i18n.mjs';

// 関数宣言（下）は、読み込み時に app へ載せる（元の巻き上げと同じに、入口の最初の呼び出しの前に使える）
Object.assign(app, { followBottom, connectorsLoginEvent, connectorsFailure });

export function wireHistory() {
  installCodeCopy();
  installFoldControls();
  installMessageRefs();
  installMarkdownMermaid(t, mountMermaid);
  /**
   * 操作の失敗・知らせは会話の流れに入れない。会話の中の出来事の行（sys）は、その会話のターンの失敗・履歴を読めない・
   * 圧縮と接続の問題のように、会話そのものの出来事だけにする。
   * 脇の行・メニューからの操作は脇の帯（side.showUndo。失敗は再試行の無い形）へ、入力欄・メッセージ・タイトルからの操作は入力欄の上のエラー行（#settingsError）へ、
   * ログインの時間切れ・失敗はそのエージェントのカードの中（state.authNote）へ出す
   */
  ({ sideNote: app.sideNote, composerError: app.composerError } = createOperationNotices({
    showUndo: (...args) => app.side.showUndo(...args),
    showComposerError: text => { app.$("settingsError").textContent = text; },
  }));
  ({
    spine: app.spine, messageHeader: app.messageHeader, stripActions: app.stripActions, replyHead: app.replyHead, copiedMessages: app.copiedMessages, messageCopyText: app.messageCopyText, forkAtReplyEnd: app.forkAtReplyEnd, messageAttachments: app.messageAttachments,
  } = createHistoryMessageActions({
    openMessageMenu: app.openMessageMenu, historyBodies: app.historyBodies, get userRaw() { return app.userRaw; },
  }));

  /**
   * 発言の「編集して再送信」「再送信」。基本は同じ会話の中で送り直す（後ろの発言は消える）。
   * 編集は、いつもの入力欄に元の本文と添付を入れて「編集中」にする（chatEdit。送り直すと消えるものは入力欄の上の帯に出る）。
   * 後ろに消えるものがある再送信も同じ形で、［送り直す］へフォーカスを置く。何も消えない再送信はすぐ送り直す
   */


  ({ editRead: app.editRead } = app.messageEditing.mountMessageMenus());
  // 同じ会話で送り直している間の会話（サーバーの rewind イベントで自分の画面を二重に読み直さない）
  app.rewindingNow = null;




  // ---- 入力欄の「編集中」の持ち分（chatEdit の host。web/composer/edit-mode.mjs）

  ({
    whoLine: app.whoLine, userMsg: app.userMsg, markSentBy: app.markSentBy, markSentLate: app.markSentLate, userRaw: app.userRaw, paintUser: app.paintUser, paintUserTools: app.paintUserTools, provisionalPresent: app.provisionalPresent,
    taskNoticeNode: app.taskNoticeNode, systemHistoryNode: app.systemHistoryNode, commandMsg: app.commandMsg, paintHeaderUsage: app.paintHeaderUsage, aiMsg: app.aiMsg, isBoundaryTool: app.isBoundaryTool,
  } = createMessageRows({
    activeBackendId: app.activeBackendId, cachedVocabFor: app.cachedVocabFor, capsOf: app.capsOf, changeShellSkip: app.changeShellSkip, get controls() { return app.controls; },
    get filePreview() { return app.filePreview; }, historyActions: app.historyActions,
    historyBodies: app.historyBodies, get isDelegateTool() { return app.isDelegateTool; }, labelOf: app.labelOf,
    openConversation: app.openConversation, openLightbox: app.openLightbox, openWork: app.openWork, retiredHere: app.retiredHere, get routingLogo() { return app.routingLogo; }, setUuid: app.setUuid,
    get shellHistory() { return app.shellHistory; }, state: app.state, get switchRow() { return app.switchRow; }, syncTopbar: app.syncTopbar,
    get TASK_STATUS() { return app.TASK_STATUS; }, get taskById() { return app.taskById; },
    get turnFailedRow() { return app.turnFailedRow; }, get watchValueWidth() { return app.watchValueWidth; },
    messageHeader: app.messageHeader,
  }));
  /** 送ってから吹き出しができるまでの仮の添付（messageId で引く。行を作るときに 1 度だけ使う） */

  /**
   * Pleiad の完了通知の 1 行。「✓（失敗は ✕）・委譲先のロゴ・依頼の題 …… 届いた時刻」の並びで、字は出さない（委譲のカードと同じ並び）。
   * 「委譲の結果（完了）」は読み上げ名と title、委譲先の名前はロゴの title が持つ。時刻は触れたときだけ。子の会話へは矢印のアイコン。
   * 開くと結果の本文だけで、エージェントに渡した全文は奥の折りたたみ。読めない形（まとめ通知・古い形）や本文が無いときは、従来の「再開しました」の 1 行
   */

  /**
   * `!` の行の「入力欄に写す」（走らせない）。空の欄で走らせられる会話なら、シェルの形でコマンドを入れる（web/shell-composer.mjs）。
   * 書きかけがある・使えない会話では、`! コマンド` の文として後ろに足す
   */

  ({ shellHistory: app.shellHistory } = app.chatShell.initHistory());





  ({
    switchRow: app.switchRow, trackSwitch: app.trackSwitch, restoreSwitched: app.restoreSwitched, answeredByChosen: app.answeredByChosen,
  } = createModelSwitchPresentation({
    chooseModel: app.chooseModel, get controls() { return app.controls; }, paintHeaderUsage: app.paintHeaderUsage, retryWithModel: app.retryWithModel, state: app.state,
  }));

  /** モデルを人が選んだ（入力欄・「次のターンから使う」）。切り替わった印は人の選択で消える */


  app.switchedHere = () => (app.state.switched && app.state.switched.sessionId === app.state.current ? app.state.switched.model : null);
  ({
    applyWaitingCards: app.applyWaitingCards, clearSettingCards: app.clearSettingCards, enableWaitingTrace: app.enableWaitingTrace, onComputerState: app.onComputerState, paintComputerWait: app.paintComputerWait,
    paintPendingPerms: app.paintPendingPerms, permissionCard: app.permissionCard, questionCard: app.questionCard, renameHandoffCards: app.renameHandoffCards, renderDetailApproval: app.renderDetailApproval, rowApprovalCard: app.rowApprovalCard,
    settleSettingCards: app.settleSettingCards, stopComputer: app.stopComputer, traceWaitingDraw: app.traceWaitingDraw, paintWaitingCards: app.paintWaitingCards,
  } = createApprovalPresentation({
    get conversationRows() { return app.conversationRows; },
    $: app.$, activeBackendId: app.activeBackendId, activity: app.activity, append: app.append, approvals: app.approvals, get bg() { return app.bg; },
    get browserEntry() { return app.browserEntry; }, get browserSettings() { return app.browserSettings; }, capsOf: app.capsOf,
    get channelsUi() { return app.channelsUi; }, chromeAgentName: app.chromeAgentName, closeTurnEl: app.closeTurnEl, get controls() { return app.controls; },
    handoffActions: app.handoffActions, historyActions: app.historyActions, historyBodies: app.historyBodies, historyBrowser: app.historyBrowser, isRunningHere: app.isRunningHere,
    get modalChild() { return app.modalChild; }, modalChildPermission: (...args) => app.modalChildPermission(...args), openConversation: app.openConversation, openWork: app.openWork,
    get paintDelegateCards() { return app.paintDelegateCards; }, paintDetailWaitingCards: (...args) => app.paintDetailWaitingCards(...args),
    get panels() { return app.panels; }, renderBackground: app.renderBackground, renderSessions: app.renderSessions,
    get reportPanelError() { return app.reportPanelError; }, get ensureListRows() { return app.ensureListRows; }, runtime: app.runtime, sessionLoads: app.sessionLoads, slowClient: app.slowClient, state: app.state, syncStopAndResume: app.syncStopAndResume,
    syncWaitingStatus: app.syncWaitingStatus, syncWorkEntry: app.syncWorkEntry, thread: app.thread, transport: app.hostTransport, wrap: app.wrap,
  }));

  // ---------------------------------------------------------------- イベント

  app.sessionRouting = createMainSessionRouting({
    currentActivity: id => app.currentActivity(id),
    state: app.state,
    get syncWorkEntry() { return app.syncWorkEntry; }, get syncTopbar() { return app.syncTopbar; },
    get mainView() { return app.mainView; }, displayed: app.displayed, get headerUsage() { return app.headerUsage; },
    get openRemote() { return app.openRemote; },
    renderSessions: app.renderSessions, get scheduleRefresh() { return app.scheduleRefresh; },
    get rewindingNow() { return app.rewindingNow; }, select: app.select,
  });
  ({ isMine: app.isMine } = app.sessionRouting);

  // ---- 途中送信の配達（server の userMessage.pending / userMessage.delivered）
  //
  ({
    turnFailedRow: app.turnFailedRow, onStopping: app.onStopping, onTurnOk: app.onTurnOk, onReplyArrived: app.onReplyArrived, onTurnSettled: app.onTurnSettled, messageRow: app.messageRow, markDelivery: app.markDelivery,
    ensureMessageRow: app.ensureMessageRow,
  } = createTurnPresentation({
    currentActivity: id => app.currentActivity(id),
    authFailureRow: app.authFailureRow, connectorsFailure: app.connectorsFailure, isRunningHere: app.isRunningHere, mainView: app.mainView, nav: app.nav, refreshAuth: app.refreshAuth,
    get resumeSettled() { return app.resumeSettled; }, state: app.state, syncRunState: app.syncRunState, sys: app.sys, get toc() { return app.toc; },
  }));

  ({ receiveHistorySettings: app.receiveHistorySettings, receiveHistoryLineage: app.receiveHistoryLineage, applyHistoryEvent: app.applyHistoryEvent } = createHistoryEvents({
    state: app.state, paintContextStrip: app.paintContextStrip, settleSettingCards: app.settleSettingCards, sessionStore: app.sessionStore, onComputerState: app.onComputerState, acceptCompaction: app.acceptCompaction, acceptRebuild: app.acceptRebuild,
    closedQuestions: app.closedQuestions, trackSwitch: app.trackSwitch, mainView: app.mainView, conversationRows: app.conversationRows,
  }));

  /**
   * 送れなかった原因が「エージェントがまだ使えない」ことなら、原因の一文と、設定と同じ形の行をその場に出す（web/send-fail.mjs）。
   * 状態が変わるたびに描き直し（renderAuth → repaintSendFailures）、直ったら「再送する」が塗りになる。
   */


  /**
   * 登録した Claude アカウントの claude.ai のコネクターで止まった発言・ターンの、直す入口（web/connectors-fail.mjs）。
   * outbox: 発言は渡っていない（送信待ちの「送れませんでした」）。送り直しは送信待ちの再送（messageAction の retry）。
   * そうでなければ（ターンの途中で切れた）、ログインの期限切れの行と同じ巻き戻しの送り直し（resendFailedTurn）
   */
  // claude.ai のログイン（使用量の認可）を待っている失敗の行（アカウントの id → 済んだ・失敗・取り消しを渡す口）
  app.connectorLogin = createConnectorLogin({
    get conversationRows() { return app.conversationRows; },
    get claudeAccounts() { return app.claudeAccounts; }, state: app.state, conversationRequests: app.conversationRequests, resendFailedTurn: app.resendFailedTurn,
    composerError: app.composerError,
    present: app.historyBodies.connectorsFailure,
  });
}
/** 会話の下端に付いていく（本体は web/conversation-view.mjs） */
function followBottom(ms = 320) { app.mainView.followBottom(ms); }
function connectorsLoginEvent(...args) { return app.connectorLogin.connectorsLoginEvent(...args); }
function connectorsFailure(...args) { return app.connectorLogin.connectorsFailure(...args); }
