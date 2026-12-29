// 入口（web/client.mjs）が順に呼ぶ配線: 保存領域・実行時の状態・履歴の要素・作業の支え（work）を作り、最初の画面の部品を取り付ける。
// 元の client.mjs（分ける前）の L350–490 の文を、順序のまま移した。最上位の名前は共有の表 app（client-app.mjs）に載る。
import { createHistoryElements } from '../conversation-presentation.mjs';
import { notify } from '../file-actions.mjs';
import { browserEmbedded, installHostDownloads } from '../remote/browser-view.mjs';
import { answerTodoWait, createTodoMenu, createWorkDetailHeadPresentation, createWorkListPresentation, mountContextMeterMenu, mountTodoCanvas, mountTodoControls, mountTodoEdges, mountTodoMap, mountTodoPage, mountTodoRow, mountTodoStack, mountTodoTabs, mountWorkDialog } from '../generated/react.mjs';
import { createClientWorkSupport } from '../work-side.mjs';
import { createConversationReadState } from '../unread.mjs';
import { initializeSidebarButtons } from '../sidebar-drawer.mjs';
import { t, applyDom } from '../i18n.mjs';
import { createClientRuntime, readLocalStorage } from '../client-runtime.mjs';
import { createWorkComposer } from '../composer/work-composer.mjs';
import { createWorkControls } from '../composer/work-controls.mjs';
import { app } from '../client-app.mjs';

export function subscribeRuntimeHost(onHostMessage) {
  // ホスト切り替え時は切断の通知を挟まず読み込みに移ることもある。
  const unsubscribeVoice = app.plusHost?.subscribeStatus(() => app.voiceUi?.sync());
  const unsubscribeHost = app.transport.subscribe(onHostMessage);
  return () => {
    unsubscribeVoice?.();
    unsubscribeHost();
  };
}

export function wireRuntime() {
  app.readStorage = readLocalStorage();
  app.runtime = createClientRuntime({
    isConnected: () => app.transport.connected, browserScoped: Boolean(app.plusBrowser) || browserEmbedded,
    plusHost: app.plusHost, onHostNameChanged: () => app.channelsUi?.hostsChanged?.(),
  });
  ({ whenOnline: app.whenOnline } = app.runtime);
  ({ readCompletions: app.readCompletions, displayed: app.displayed, acknowledgeDisplayed: app.acknowledgeDisplayed, noteShown: app.noteShown } = createConversationReadState({
    readStorage: app.readStorage,
    get sessionList() { return app.sessionList; }, get sessions() { return app.state.sessions; },
    scheduleRefresh: () => app.scheduleRefresh(),
    get conversationSupport() { return app.conversationSupport; }, get renderSessions() { return app.renderSessions; },
  }));
  // 更新の知らせ（web/updates.mjs）。実行中の件数が変わったら脇の知らせの一行を描き直す。setupUpdates が下で入れる
  app.updatesUi = null;

  app.token = new URL(location.href).searchParams.get("token") ?? "";
  app.$ = (id) => document.getElementById(id);
  installHostDownloads(notify);
  ({
    log: app.log, thread: app.thread,
  } = createHistoryElements({
    $: app.$,
  }));
  // 静的な HTML の文言（data-i18n*）を今の言語で埋める。以降の処理が書き換える文言より先に済ませる
  app.work = createClientWorkSupport({
    get conversationRows() { return app.conversationRows; },
    get $() { return app.$; },
    activityForHost: id => app.currentActivity(id),
    get TASK_LIVE() { return app.TASK_LIVE; },
    get TASK_STATUS() { return app.TASK_STATUS; },
    get accountList() { return app.accountList; },
    get activeBackendId() { return app.activeBackendId; },
    adoptAttachment: app.adoptAttachment,
    answerTodoWait,
    get allTasks() { return app.allTasks; },
    get attachedKey() { return app.attachedKey; },
    get belongsHere() { return app.belongsHere; },
    get cachedVocabFor() { return app.cachedVocabFor; },
    get cancelReceipt() { return app.cancelReceipt; },
    get capsOf() { return app.capsOf; },
    get cardCtx() { return app.cardCtx; },
    get cardNote() { return app.cardNote; },
    get channelActions() { return app.channelActions; },
    get clockOf() { return app.clockOf; },
    closeModalPane: app.closeModalPane,
    get compactFromDialog() { return app.compactFromDialog; },
    get compatEndpoints() { return app.compatEndpoints; },
    get completionNotifications() { return app.completionNotifications; },
    get connChoices() { return app.connChoices; },
    get conversationRequests() { return app.conversationRequests; },
    get conversationSupport() { return app.conversationSupport; },
    createTodoMenu,
    createWorkComposer,
    createWorkControls,
    createWorkDetailHeadPresentation,
    createWorkListPresentation,
    get cwdOptions() { return app.cwdOptions; },
    get disposeModalChild() { return app.disposeModalChild; },
    get drafts() { return app.drafts; },
    get effortsLoader() { return app.effortsLoader; },
    get filePreview() { return app.filePreview; },
    get flushDetailSettled() { return app.flushDetailSettled; },
    get hostMark() { return app.hostMark; },
    get hostOnlineNow() { return app.hostOnlineNow; },
    get hostTree() { return app.hostTree; },
    get hostUntil() { return app.hostUntil; },
    get isRunningHere() { return app.isRunningHere; },
    get labelOf() { return app.labelOf; },
    get limitOp() { return app.limitOp; },
    get loadTaskCards() { return app.loadTaskCards; },
    get loadVocab() { return app.loadVocab; },
    get modalChild() { return app.modalChild; },
    set modalChild(value) { app.modalChild = value; },
    get modalToc() { return app.modalToc; },
    get modeWrites() { return app.modeWrites; },
    mountContextMeterMenu,
    mountTodoCanvas,
    mountTodoControls,
    mountTodoEdges,
    mountTodoMap,
    mountTodoPage,
    mountTodoRow,
    mountTodoStack,
    mountTodoTabs,
    mountWorkDialog,
    get navNarrow() { return app.navNarrow; },
    get noEfforts() { return app.noEfforts; },
    get notifyWatchers() { return app.notifyWatchers; },
    openAutoCompactionSettings: app.openAutoCompactionSettings,
    get openDetail() { return app.openDetail; },
    openLightbox: app.openLightbox,
    get openOnHost() { return app.openOnHost; },
    paintMoreEntry: app.paintMoreEntry,
    paintReceiptRow: app.paintReceiptRow,
    get peekVocab() { return app.peekVocab; },
    pendingChoice: app.pendingChoice,
    persistDraft: app.persistDraft,
    get receipts() { return app.receipts; },
    get refreshDetail() { return app.refreshDetail; },
    get refreshOutbox() { return app.refreshOutbox; },
    refreshTaskChromeWindows: app.refreshTaskChromeWindows,
    get resumeSession() { return app.resumeSession; },
    get revalidateVocab() { return app.revalidateVocab; },
    get runtime() { return app.runtime; },
    get saveReceipts() { return app.saveReceipts; },
    get schedules() { return app.schedules; },
    get select() { return app.select; },
    get sendingIds() { return app.sendingIds; },
    get settingsWrites() { return app.settingsWrites; },
    get settleReceipt() { return app.settleReceipt; },
    get state() { return app.state; },
    get stateMark() { return app.stateMark; },
    get stopBackground() { return app.stopBackground; },
    get stopFromDialog() { return app.stopFromDialog; },
    get subagentLive() { return app.subagentLive; },
    get subagentToolsOf() { return app.subagentToolsOf; },
    get subagentsHere() { return app.subagentsHere; },
    get submittingMessages() { return app.submittingMessages; },
    get syncModalChildItem() { return app.syncModalChildItem; },
    get syncModalWatch() { return app.syncModalWatch; },
    get syncStripVisible() { return app.syncStripVisible; },
    get syncWorkContext() { return app.syncWorkContext; },
    get syncWorkResume() { return app.syncWorkResume; },
    get syncWorkUsage() { return app.syncWorkUsage; },
    get taskById() { return app.taskById; },
    get taskIndex() { return app.taskIndex; },
    get taskWaiting() { return app.taskWaiting; },
    get uiStore() { return app.uiStore; },
    get unsentLocal() { return app.unsentLocal; },
    get updateHeaderEntry() { return app.updateHeaderEntry; },
    get watchSessions() { return app.watchSessions; },
    get whenOnline() { return app.whenOnline; },
    get workComposer() { return app.workComposer; },
    set workComposer(value) { app.workComposer = value; },
  });
  ({
    backgroundHere: app.backgroundHere, timeOf: app.timeOf, restorePastSubagents: app.restorePastSubagents, restoreChildSubagents: app.restoreChildSubagents, backgroundItems: app.backgroundItems,
    backgroundCounts: app.backgroundCounts, syncWorkEntry: app.syncWorkEntry, itemAccount: app.itemAccount, modelText: app.modelText, clockText: app.clockText, elapsedText: app.elapsedText, markOf: app.markOf,
    renderBackground: app.renderBackground, openWork: app.openWork, paintDetailHead: app.paintDetailHead, syncWorkStop: app.syncWorkStop, openFromCard: app.openFromCard,
  } = app.work);
  app.work.mountDialog();
  applyDom(document);
  app.mainComposer.captureTemplate();
  // 「サイドバーを開く」の名前は件数を入れて書く（web/open-sidebar-mark.mjs）ので、HTML の data-i18n には置かない。一覧が届くまでは件数なし
  initializeSidebarButtons();
  ({ workSide: app.workSide } = app.work.mountListSide());
  // CSS の content: に出す文言。style.css・file-preview.css が var(--i18n-…) で読む（CSS に言語ごとの文言を持たない）
  for (const [name, text] of [["untitled", t("session.untitled")], ["default", t("chat.model.default")], ["showing", ` ${t("app.previewShowing")}`]]) {
    document.documentElement.style.setProperty(`--i18n-${name}`, JSON.stringify(text));
  }
}
