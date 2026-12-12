import { createClosedQuestions } from '../../web/history-closed-questions.mjs';
import fs from "node:fs/promises";
import vm from "node:vm";
import { mock } from 'node:test';
import { createTransport } from '../../web/transport.mjs';
import { cutFunction, readClientAndLiveTurn, readWeb, liveTurnStateDecl, bindLiveState, openBridge } from "../lib/cut-source.mjs";
import os from "node:os";
import path from "node:path";
import { createLoadTiming } from '../../core/load-timing.mjs';
import { liveSnapshot } from '../../core/live-snapshot.mjs';
import { createMainSessionRouting, createSessionLoads } from "../../web/session-stream.mjs";
import { createClientSessionList } from "../../web/session-list-sync.mjs";
import { createMainConversationSelection } from '../../web/ui/data/conversation-writes.mjs';
import { createSessionStore } from "../../web/session-store.mjs";
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { createConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { createOpenGate } from '../../web/child-route.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createHistoryApprovalCards } from '../../web/history-approval-cards.mjs';
import { createCompletionNotifications, createNotificationEvents } from '../../web/notifications.mjs';
import { createHistoryEvents } from '../../web/conversation-view.mjs';
import { createTurnPresentation } from '../../web/history/turn.mjs';
import { mergeCompactionHistory, attachCompactSummaries } from '../../core/compaction-history.mjs';
import { serveFrom, serveHistory, syncRequest, joinReply, retainPlan, WINDOW_MESSAGES, WINDOW_BYTES } from '../../web/history-sync.mjs';
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";

export const name = "session-stream";
export const title = "途中で開いたセッションを履歴と受信イベントから欠落なく復元する";

export default async function (t) {
  const source = readClientAndLiveTurn();   // appendText 〜 resetLiveTurn は web/live-turn.mjs（-3）
  // 切り出す関数が動いて見つからなくなったとき、空のまま通さずに落とす
  const cut = (from, name) => {
    const code = cutFunction(from, name, { withAsync: true });
    if (!code) throw new Error(`切り出す関数 ${name} が見つからない`);
    return code;
  };
  // 承認カードを描く paintWaitingCards は web/history/approvals.mjs の createApprovalPresentation の中（dependencies 越しに画面の部品を読む）。
  // ターンの終わりの仕事（turnFailedRow ほか）は web/history/turn.mjs の createTurnPresentation の本物を使う
  const functions = [
    ...["onEvent", "appendText", "flushStream", "cancelStream", "endStream", "openTurnEl", "closeTurnEl", "resetLiveTurn", "resetThinking", "clearThread"].map(name => cut(source, name)),
    cut(readWeb('history/approvals.mjs'), 'sendBrowserWaiting'),
    cut(readWeb('history/approvals.mjs'), 'paintWaitingCards'),
  ].join("\n");
  const noop = () => {};
  const notices = [];
  const completionNotifications = createCompletionNotifications({ host: { plyDesktop: { notifyCompletion: notice => notices.push(notice) } }, openSession: noop });
  let bodies = [], releaseHistory, releaseBranches, syncs = 0;
  const renderedPermissions = [];
  const uiStore = createUiStore();
  const state = { current: "other", sessions: [], auth: new Map(), runningIds: new Set(["target"]), stopping: new Set(), waitingCards: new Map() };
  const shownUpTo = new Map();
  let failHistory = null;
  const loads = createSessionLoads();
  const context = vm.createContext({
    closedQuestions: createClosedQuestions({}),
    // 本文の描き直しは 1 コマに 1 回（client.mjs の flushStream）。このテストは本文の raw だけを見る
    runningTools: { batch: fn => fn() },
    modalChild: null, routeModalChild: () => false,   // モーダルの子の実例は開いていない（onEvent の振り分けが読む）
    pendingHistorySync: false, batchToolUpdates: fn => fn(), batchToolMeasurements: fn => fn(), batchTerminalUpdates: fn => fn(),
    requestAnimationFrame: () => 1, cancelAnimationFrame: noop, streamFrame: 0, streamTarget: null, stoppingHere: () => false, stopping: () => false,
    setTimeout: () => 1, clearTimeout: noop, heightSettler: null, prepareHistoryHeights: noop,
    completionNotifications, syncRequest, joinReply, retainPlan, retainThread: noop, holdReading: noop,
    // ヘッダーの使用量のチップ（web/header-usage.mjs）。ターンの終わりで取り直す。このテストの対象外
    headerUsage: { turnEnded: noop }, workUsage: null,  // 作業のダイアログの使用量の札（未作成のとき null）
    // スマホのアプリの帯（web/mobile-notify.mjs）と設定 › 通知（web/notify-settings.mjs）。このテストの対象外
    mobileNotify: { completed: noop }, notifySettings: { event: noop },
    // 通話モード（web/voice/）の設定の画面と部品。設定・キーが変わったときに onEvent が渡す。このテストの対象外
    voiceSettings: { event: noop }, voiceUi: { refresh: noop },
    // 会話の移動（web/conversation-nav-view.mjs）。最新へのボタンの新着と弧。このテストの対象外
    nav: { reset: noop, replyArrived: noop, syncRunning: noop }, navSession: null, toc: { reset: () => {}, refresh: () => {} },
    filePreview: { sessionChanged: noop },
    // 子の会話のモーダルの読み直し（web/detail-follow.mjs の出来事の口）。このテストの対象外
    followDetail: noop,
    // bot・Channels・ルーティンの画面（web/channels/）。onEvent の先頭で出来事を渡す。このテストの対象外
    sessionSidebar: { onChannelEvent: () => false }, channelsUi: { tab: 'chats', onEvent: noop },
    // 見ている場所のアドレス（web/view-address.mjs）。会話を開くと残す。このテストの対象外
    viewAddress: { note: noop },
    // 脇のスレッドの行の読み直し（channels.threads）。このテストの対象外
    threadIndex: { onEvent: noop }, noteNativeAddress: noop, watchTaskRoot: noop,
    // 委譲の設定の知らせ（web/task-cards.mjs）・子の会話の読み直し（web/work-detail.mjs）・送った発言の受け取りの片付け。このテストの対象外
    cards: { receiveTaskSettings: () => false }, detail: { receiveChildContext: noop }, settleReceipt: noop,
    displayed: { clearShown: id => shownUpTo.delete(id), acknowledge: noop, onEvent: () => false },
    panels: { refreshContext: noop, isContextOpen: () => false, isGitOpen: () => false, gitChanged: noop },
    // 脇の欄の出来事の口（web/ui/side-tools/conversation-panels.mjs の conversationPanels。onEvent が先頭と途中で渡す）。このテストの対象外
    conversationPanels: { browserEvent: () => false, worktreeEvent: () => false, chromeConnectionEvent: () => false, contextEvent: () => false },
    // 設定の出来事の口（web/ui/data/client-settings.mjs の clientSettings。設定・通知・通話・使用量の出来事を受ける）。このテストの対象外
    clientSettings: { preferencesEvent: () => false, settingsChangeEvent: () => false, accountSettingsEvent: () => false, usageEvent: () => false },
    paintContextStrip: noop, paintCompactions: noop,
    // 安全装置のモデルの切り替えの印（client.mjs の trackSwitch・restoreSwitched）。tests/unit/model-switch.mjs が見る。このテストの対象外
    trackSwitch: noop, restoreSwitched: noop,
    // 狭い画面の引き出し（client.mjs の setDrawer）。会話を開くと閉じる。このテストの対象外
    setDrawer: noop,
    performance, uiStore, historyWaitId: 0, historyWaitMounted: true, openingDraft: null, draftRevision: 'initial', bootHold: null,
    // 入力欄の待ち（web/composer-wait.mjs）。tests/unit/composer-wait.mjs が見る。このテストの対象外
    composerWait: { busy: noop, idle: noop, failed: noop, cancel: noop, queued: false }, freshSessionId: null,
    connStatus: { blocksSend: () => false },
    promptPlaceholder: () => "chat.composer.placeholder",
    state, drafts: createConversationDrafts({}), repository: { invalidateGit: noop }, sessionLoads: loads, outboxes: new Map(), paintOutbox: noop, syncOutboxRows: noop, refreshOutbox: async () => [],
    displayedCompletions: new Map(), document: { visibilityState: "visible" },
    renderPermission: ev => renderedPermissions.push(ev),
    browserEntry: null, browserSettings: { receiveWaiting: noop },
    pruneSettingCards: noop, bg: { view: null },
    syncWaitingStatus: () => false, syncStopAndResume: noop, controls: { fit: noop }, paintDelegateCards: noop,
    paintPendingPerms: id => { for (const ev of state.waitingCards.values()) if (ev.sessionId === id) context.renderPermission(ev); }, paintComputerWait: noop,
    // 描き終えた履歴の時点（閲覧状況の報告に載せ、通知の一覧の既読に使う）
    shownUpTo, noteShown: (id, at) => { if (id && Number.isFinite(at)) shownUpTo.set(id, at); },
    readCompletions: { mark: noop }, renderSessions: noop, acknowledgeDisplayed: noop, el: () => ({ dataset: {} }), renderMarkdown: x => x, paintStream: (target, raw) => { target.innerHTML = raw; },
    closeBundle: noop, settleStrays: noop, followBottom: noop, closeThink: noop, activity: { show: noop, hide: noop }, atBottom: () => false,
    ensureTurnEl: () => ({ append: x => bodies.push(x) }),
    thread: { replaceChildren: () => { bodies = []; }, classList: { toggle: noop, remove: noop }, querySelectorAll: () => [] },
    spine: noop, branchSnapshots: () => [], localStorage: { setItem: noop },
    // 系譜は待たずに描く（paintSession）。届くのは描いた後
    branches: { load: () => new Promise(r => { releaseBranches = r; }), reset: noop, has: () => false }, scrollToEnd: noop,
    $: () => ({}), syncRunState: noop, syncTopbar: async () => {}, syncWorkEntry: noop, refreshGit: async () => {}, gitPanel: null, restorePastSubagents: noop, log: { scrollTop: 0, scrollHeight: 0 },
    loadDraft: noop, saveDraft: async () => {}, settingsFailure: null, syncSettingsHold: noop, sys: noop,
    paintHistory: () => [], placeJunctions: () => [], isRunningHere: () => false, behindHere: () => null, backgroundCounts: () => ({ live: 0, ended: 0 }),
    relayoutBranches: noop, relayout: noop, branchIsFresh: () => false, setUuid: noop,
    paintHeaderEntries: noop, refreshContextInfo: async () => null, isManagedContext: () => false,
    // 会話の右パネル（ターンの終わりに開いていれば描き直す）。このテストの対象外
    sessionContext: { isOpen: () => false, refresh: noop },
    syncHistory: () => { syncs++; }, refresh: async () => {},
    // 委譲の行（会話の分）を一緒に読む（web/task-cards.mjs）。このテストの対象外
    loadTaskCards: async () => {},
    repaintTasks: noop, rightPane: { isOpen: () => false },
    taskChromeRows: new Map(), chromeWindowRows: [],
    cmd: () => new Promise((r, j) => { releaseHistory = r; failHistory = j; }),
    // 文言（web/i18n.mjs の t と client.mjs の html.t・ACTIVITY_LABEL）。このテストは文言を見ない
    t: key => key, html: { t: key => key }, ACTIVITY_LABEL: {},
    // 入力欄の「編集中」（web/composer/edit-mode.mjs・client.mjs の chatEdit / syncEdit）。このテストの対象外（編集中ではない会話だけ）
    chatEdit: { active: false, sending: false, snapshot: () => null, reset: noop, restore: noop }, syncEdit: noop, syncEditTail: noop,
    // 入力欄の ↑ の呼び出し・次のメッセージの候補・設定 › 入力（web/composer/recall.mjs・suggestion.mjs・web/ui/frame/settings/InputSettings.tsx）。このテストの対象外
    chatRecall: { release: noop, reset: noop, input: noop, active: false }, chatSuggestion: { set: noop, refresh: noop }, suggestions: new Map(), dropSuggestion: noop, inputSettings: { paint: noop },
    // 中断と再開（client.mjs の syncResume / paintInterruptLine、web/interrupt.mjs）。このテストの対象外
    syncResume: noop, paintInterruptLine: noop, isInterrupted: () => false, interruptReadPoint: () => 0, resumeSettled: () => false,
    // 会話を開くときの窓と手前を足す仕事。このテストの対象外
    // 履歴の面（web/history-pane.mjs の createHistoryPane の実例）の状態。client の paintSession などが historyPane 越しに読み書きする（-4）
    WINDOW_MESSAGES, WINDOW_BYTES, historyPane: { backfill: null, paintBefore: null, painting: false, olderFail: null },
    cancelBackfill: noop, maybeLoadOlder: noop, hideOlder: noop, splitFirstPaint: () => null, paintedFloor: () => 0,
    // 子の会話を開く呼び出しの世代（select が他の会話へ移ると古い呼び出しを止める）
    openGate: createOpenGate(),
    // createHistoryPane が主の会話から受ける値（clearThread が使う）
    toolCardMap: () => state.toolCards, historyBodies: null,
    // 人が上へ巻いたかの見張り（web/pull-up.mjs の watchPullUp。clearThread が描き直しで戻す）
    pull: { reset: noop },
  });
  // 入口（web/client.mjs）の最上位の名前は、共有の表 app の項目（`app.名前`）として書いてある。この vm では、上の名前の一式がそのまま global にあるので、app は global を指す
  vm.runInContext('var app = globalThis;', context);
  const approvals = context.approvals = createHistoryApprovals({
    canPrune: () => !loads.isPending(state.displayLoad),
    onChange: ev => {
      state.waitingCards = approvals.cards;
      context.snapshot = ev;
      vm.runInContext('paintWaitingCards(snapshot)', context);
    },
  });
  approvals.connect('host');
  context.openCards = approvals.open;
  context.applyWaitingCards = createHistoryApprovalCards({ approvals }).applyWaitingCards;
  context.loadHistory = createSessionStore({ cmd: (...args) => context.cmd(...args) }).loadHistory;
  context.loadBranches = (id) => context.branches.load(id);   // client.mjs の const loadBranches（窓の先頭を添えて系譜を読む）
  bindLiveState(state, context);
  vm.runInContext(`${liveTurnStateDecl()}\n${functions}\n${openBridge()}`, context);   // mainView は web/conversation-view.mjs の会話を開く仕事（-5）
  context.mainView = vm.runInContext('mainView', context);
  context.mainView.syncSavedHistory = () => { syncs++; return { kind: 'unchanged' }; };
  context.sessionRouting = createMainSessionRouting(context);
  context.clientSessionList = createClientSessionList(context);
  context.notificationEvents = createNotificationEvents({
    state, completionNotifications, mobile: () => context.mobileNotify,
  });
  Object.assign(context, createMainConversationSelection(context), context.sessionRouting);
  // onEvent が出来事ごとに呼ぶ履歴の受け口は本物（web/conversation-view.mjs の createHistoryEvents）。本文を描く出来事は mainView.apply へ届く
  Object.assign(context, createHistoryEvents({
    state, paintContextStrip: noop, settleSettingCards: noop, sessionStore: { invalidateLineage: noop, invalidateLineageHistory: noop },
    onComputerState: noop, acceptCompaction: noop, acceptRebuild: noop, closedQuestions: context.closedQuestions,
    trackSwitch: noop, mainView: context.mainView, onChatGptError: noop,
  }));
  context.dependencies = context;   // paintWaitingCards が dependencies.bg などで読む画面の部品は、この vm の同名の値
  Object.assign(context, createTurnPresentation({
    authFailureRow: noop, connectorsFailure: noop, isRunningHere: context.isRunningHere, mainView: context.mainView, nav: context.nav,
    refreshAuth: async () => {}, state, syncRunState: noop, sys: context.sys,
    get toc() { return context.toc; }, get resumeSettled() { return context.resumeSettled; },
  }));
  const event = (text, streamSeq) => ({ type: "text.delta", sessionId: "target", text, streamSeq });
  const deliver = ev => { context.event = ev; vm.runInContext("onEvent(event)", context); };
  const waiting = (revision, cards, hostInstance = 'host') => {
    context.snapshot = { type: 'waitingCards', hostInstance, revision, cards };
    vm.runInContext('applyWaitingCards(snapshot)', context);
  };
  deliver(event("先頭", 1)); // Not viewing this session yet.
  const selection = vm.runInContext("select('target')", context);
  deliver(event("・取得中", 2));
  t.ok("履歴読み込み中の本文は描画を保留する", bodies.length === 0);
  releaseHistory({ messages: [], presents: [], stream: { events: [event("先頭", 1), event("・取得中", 2)] }, streamCursor: 2 });
  await new Promise(setImmediate);
  deliver(event("・分岐読込中", 3));
  releaseBranches();
  await selection;
  deliver(event("・続き", 4));
  t.ok("先頭・取得中・描画待ち・続きが一度ずつ同じ本文に入る", bodies.length === 1 && bodies[0].dataset.raw === "先頭・取得中・分岐読込中・続き");

  // A completion while the history is loading must run after snapshot reconstruction.
  state.current = "other";
  const next = vm.runInContext("select('target')", context);
  deliver({ type: "text.end", sessionId: "target", streamSeq: 6 });
  deliver({ type: "turnEnd", sessionId: "target", streamSeq: 7, outcome: 'ok', completedAt: 100 });
  t.ok('turnEnd 自体は OS 通知を出さない', notices.length === 0);
  deliver({ type: 'completionReady', sessionId: 'target', completedAt: 100 });
  t.ok("読込中の終了による同期は復元まで待つ", syncs === 0);
  t.ok('読み込み中は、その会話を「表示した」と言わない（閲覧状況の報告に位置を付けない）', !shownUpTo.has('target'));
  releaseHistory({ messages: [], presents: [], stream: { events: [event("全文", 5)] }, streamCursor: 5, shownAt: 50 });
  await next;
  t.ok('描き終えたら、返事が映す履歴の時点（shownAt）を表示した位置として覚える', shownUpTo.get('target') === 50);
  t.ok("系譜を待たずに描き終える", syncs === 1);
  releaseBranches();
  await new Promise(setImmediate);
  t.ok("読込中に終了しても全文を残して履歴同期する", bodies[0]?.dataset.raw === "全文" && syncs === 1);
  t.ok('履歴読込中の完了も一度だけ通知する', notices.length === 1 && notices[0].sessionId === 'target');

  // Pause the actual paintSession at a replay yield, then deliver completion.
  const originalReplay = loads.replay;
  let releaseReplay;
  let yielded = false;
  loads.replay = (load, data, options) => originalReplay(load, data, {
    ...options,
    yieldTask: async () => {
      if (!yielded) { yielded = true; await new Promise(resolve => { releaseReplay = resolve; }); }
    },
  });
  state.current = "other";
  const longSelection = vm.runInContext("select('target')", context);
  const many = Array.from({ length: 150 }, (_, i) => event(String(i) + ",", 20 + i));
  releaseHistory({ messages: [], presents: [], stream: { events: many }, streamCursor: 169 });
  await new Promise(setImmediate);
  const beforeSync = syncs;
  t.ok('分割再生を始める前に骨組みの状態を解除する', uiStore.getState().historyWait === null);
  waiting(2, [{ id: 'during-replay', sessionId: 'target', toolUseID: 'pending-tool', kind: 'tool' }]);
  waiting(1, []);
  t.ok('再生中の承認は最新の待ち一覧に残り、ツール行を復元するまでは描かない', state.waitingCards.has('during-replay') && !renderedPermissions.length);
  deliver(event("tail", 170));
  deliver({ type: "text.end", sessionId: "target", streamSeq: 171 });
  deliver({ type: "turnEnd", sessionId: "target", streamSeq: 172, outcome: 'ok', completedAt: 200 });
  t.ok("再生の待ち中に届いた終了は復元を追い越さない", yielded && syncs === beforeSync && state.loadingSession === 'target');
  releaseReplay();
  await longSelection;
  t.ok("分割再生の本文と到着した末尾を一度ずつ残し、最後に履歴を同期する", bodies[0]?.dataset.raw === many.map(e => e.text).join('') + 'tail' && syncs === beforeSync + 1 && state.loadingSession === null);
  t.ok('再生後に受信した承認を一度だけ描く', renderedPermissions.length === 1 && renderedPermissions[0].id === 'during-replay');
  const previousWaiting = state.waitingCards;
  approvals.disconnect();
  waiting(2, [...previousWaiting.values()]);
  t.ok('同じホストに同じ番号で戻ったら回答を再開し、カードは描き直さない', approvals.ready && state.waitingCards === previousWaiting && renderedPermissions.length === 1);
  waiting(10, [], 'previous-host');
  t.ok('古いホストの番号が大きくても待ち一覧を替えない', state.waitingCards === previousWaiting);
  waiting(3, []);
  t.ok('新しい空の待ち一覧で承認が消える', state.waitingCards.size === 0);
  loads.replay = originalReplay;

  // 読み込みの失敗: 開き直しで前の位置を消し、失敗したら付け直さない（通知の一覧をその会話の分まで既読にしない）
  state.current = "other";
  shownUpTo.set('target', 300);
  const failing = vm.runInContext("select('target')", context);
  await new Promise(setImmediate);
  failHistory(new Error('offline'));
  await failing.catch(() => {});
  t.ok('読み込みに失敗した会話は、表示した位置を持たない（前の位置も持ち越さない）', !shownUpTo.has('target'));

  // 実際の送信待ちを時計だけ進め、既存の「もう一度読む」に戻す。
  const originalCommand = context.cmd;
  const originalFailed = context.composerWait.failed;
  let retry, sent;
  const link = createTransport({ canSend: () => true, message: key => key });
  link.attach({ readyState: WebSocket.OPEN, send: raw => { sent = JSON.parse(raw); } }, {});
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    context.cmd = link.request;
    context.composerWait.failed = action => { retry = action; };
    state.current = 'other';
    const pending = context.select('target');
    await new Promise(setImmediate);
    mock.timers.tick(29_999);
    t.ok('履歴要求に追跡番号が付き、上限の直前は読み込み中', sent?.args?.historyRequestId && state.loadingSession === 'target' && !retry);
    mock.timers.tick(1);
    await pending;
    t.ok('返事がないまま30秒で読み込み表示を外し「もう一度読む」を渡す',
      state.loadingSession === null && uiStore.getState().historyWait === null && typeof retry === 'function');
  } finally {
    mock.timers.reset();
    context.cmd = originalCommand;
    context.composerWait.failed = originalFailed;
  }

  const cancelled = loads.begin("target");
  loads.cancel(cancelled);
  t.ok("中止した読込は以後の受信を保留しない", !loads.capture(event("次", 8), "target"));
  const branchLoad = loads.begin("target");
  t.ok("分岐先を読み込む間も現在のセッションは動く", !loads.capture({ ...event("別", 9), sessionId: "other" }, "other"));
  loads.capture(event("枝", 10), "other");
  t.ok("まだ選択されていない分岐先の受信も保持する", loads.finish(branchLoad, { streamCursor: 9 })[0]?.text === "枝");

  state.current = "other";
  const oldSelection = vm.runInContext("select('target')", context);
  const oldReply = releaseHistory;
  const otherSelection = vm.runInContext("select('other')", context);
  const otherReply = releaseHistory;
  const latestSelection = vm.runInContext("select('target')", context);
  releaseHistory({ messages: [], presents: [], stream: { events: [event("最新", 11)] }, streamCursor: 11 });
  await new Promise(setImmediate);
  releaseBranches();
  await latestSelection;
  deliver(event("の続き", 12));
  otherReply({ messages: [], presents: [], streamCursor: 9 });
  oldReply({ messages: [], presents: [], streamCursor: 8 });
  await Promise.all([oldSelection, otherSelection]);
  t.ok("A→B→Aを素早く開いても古い応答が上書き・受信妨害しない", bodies.length === 1 && bodies[0].dataset.raw === "最新の続き");

  const serverSource = await fs.readFile(new URL("../../core/server.mjs", import.meta.url), "utf8");
  const loadCase = serverSource.slice(serverSource.indexOf('case "loadSession": {') + 'case "loadSession": {'.length,
    serverSource.indexOf('// Allocate the host identity')).trim().replace(/\}\s*$/, "");
  let resolveTranscript;
  const liveReads = new Set();
  const turn = { stream: { messages: [], presents: [], user: { role: "user", text: "input" }, initialMessageId: 'msg-initial', events: [event("先頭", 1)] } };
  const turns = new Map([["target", turn]]);
  // server.mjs の case "loadSession" の本文をここで走らせる。本文で新しい関数を呼んだら、ここにも渡す（無いと ReferenceError）
  // 遅い読みの行（[loadSession]）は、しきい値 0 にして必ず出させ、server.mjs が載せる会話の id・バックエンド・件数を見る
  const loadLines = [];
  const serverContext = vm.createContext({
    createLoadTiming: (options) => createLoadTiming({ ...options, threshold: 0, log: line => loadLines.push(line) }), performance, liveSnapshot,
    msg: { args: { sessionId: "target", live: true } }, runtime: { turns, waiting: new Map() }, liveReads,
    resolveBackendForSession: async () => ({ id: 'fixture' }), store: { get: async () => ({}), getCompactions: async () => [] }, compactionScheduler: { get: () => null },
    mergeCompactionHistory, attachCompactSummaries, serveFrom, serveHistory,
    // 入力欄の `!`（core/shell-runs.mjs）。このテストの対象外
    shellRuns: { decorate: m => m, rows: () => [], placeKept: m => m },
    decorateScheduled: m => m,
    // 旧内部会話の境界（core/internal-conversation.mjs）。この試験の会話は通常の会話
    isInternalSessionId: async () => false,
    history: { loadTranscript: () => new Promise(r => { resolveTranscript = r; }) },
    // 検索の索引の更新を頼む口。このテストの対象外
    sessionSearch: { refreshOpened: () => {} },
    reply: (ok, data) => data, streamSequence: 3,
  });
  const placeBotStartFailures = cutFunction(serverSource, "placeBotStartFailures");
  const loading = vm.runInContext(`${placeBotStartFailures}\n(async () => { ${loadCase} })()`, serverContext);
  await new Promise(setImmediate);
  turn.stream.events.push(event("末尾", 2), { type: "turnEnd", sessionId: "target", streamSeq: 3 });
  turns.delete("target");
  resolveTranscript({ messages: [], presents: [] });
  const completedDuringRead = await loading;
  t.ok("サーバーの履歴取得中に終了しても保持したターンから末尾まで返す", completedDuringRead.stream.events.length === 3 && completedDuringRead.stream.events.at(-1).type === "turnEnd");
  t.ok('初回発言の ID は userMessage より前の履歴取得でも保つ', completedDuringRead.initialMessageId === 'msg-initial');
  t.ok("サーバーの読込待ち参照を解放する", liveReads.size === 0);
  const loadRow = loadLines.length === 1 ? JSON.parse(loadLines[0].slice(loadLines[0].indexOf('{'))) : null;
  t.ok("[loadSession] の行に会話の id（画面の history-open の sessionId と同じ引数）・バックエンド・渡した件数と全体の件数が載る",
    loadRow?.sid === 'target' && loadRow.backend === 'fixture' && loadRow.mode === 'live'
      && loadRow.n?.served === completedDuringRead.messages.length && Number.isFinite(loadRow.n?.total), loadLines.join('\n'));

  // Real server and a fresh socket: no browser-side cache can supply the prefix.
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-stream-"));
  const server = await startServer({ env: { PLEIAD_BACKENDS: "fake" }, dataDir: scratch });
  let client, viewer;
  try {
    client = await open(server);
    const first = await client.runTurn({ prompt: "echo:前の発言", cwd: ROOT, backend: "fake" });
    const id = first.sessionId;
    const from = client.mark();
    const text = "先頭から最後まで🌸".repeat(300);
    await client.cmd("runTurn", { sessionId: id, prompt: `echo:${text}`, cwd: ROOT });
    await client.waitFor(e => e.type === "text.delta", { from, ms: 10000 });
    viewer = await open(server);
    const received = [];
    // open() keeps all events, including events before the response.
    const snapshot = await viewer.cmd("loadSession", { sessionId: id, live: true });
    t.ok("実行中の履歴は開始前の履歴と今回の入力だけ", snapshot.messages.length === 3 && snapshot.messages[1].text === "前の発言" && snapshot.messages[2].text === `echo:${text}`);
    t.ok("後から接続しても既受信の先頭を取得できる", snapshot.stream?.events.some(e => e.type === "text.delta" && e.text.startsWith("先頭")));
    await viewer.waitFor(e => e.type === "turnEnd" && e.sessionId === id, { ms: 10000 });
    received.push(...snapshot.stream.events, ...viewer.turnResult(0).events.filter(e => e.streamSeq > snapshot.streamCursor && e.sessionId === id));
    const full = received.filter(e => e.type === "text.delta").map(e => e.text).join("");
    t.ok("スナップショット境界の重複を除いて全文を復元できる", full === text);
    const store = createSessionStore({ cmd: (command, args) => viewer.cmd(command, args) });
    let requestId;
    const done = await store.loadHistory({ sessionId: id, live: true }, null, {
      open: true, onRequest: key => { requestId = key; },
    });
    await server.waitLine(new RegExp(requestId + ' replied'));
    const trace = server.lines(new RegExp(requestId)).map(row => row.line.trim());
    t.ok('画面と同じ要求番号でホストの受信と返信を記録し、本文や会話番号は載せない',
      trace.length === 2 && trace[0].endsWith('[history-request] ' + requestId + ' received')
      && trace[1].endsWith('[history-request] ' + requestId + ' replied') && trace.every(line => !line.includes(id)));
    t.ok("終了後は保存済み履歴だけを返す", !done.stream && done.messages.at(-1).text === text);
  } finally {
    viewer?.close(); client?.close(); await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
