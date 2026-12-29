import { loadSession } from "../../core/load-session.mjs";
import { createLoadTiming } from "../../core/load-timing.mjs";
import { createClosedQuestions } from '../../web/history-closed-questions.mjs';
import fs from "node:fs/promises";
import { mock } from 'node:test';
import { createTransport } from '../../web/transport.mjs';
import { conversationView } from '../lib/conversation-page.mjs';
import { withReactHistory } from '../lib/history-react.mjs';
import os from "node:os";
import path from "node:path";
import { clientEvents } from '../lib/client-events.mjs';
import { createMainSessionRouting, createSessionLoads } from "../../web/session-stream.mjs";
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createMainConversationSelection } from '../../web/ui/data/conversation-writes.mjs';
import { createSessionStore } from "../../web/session-store.mjs";
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { createConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { createOpenGate } from '../../web/child-route.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createApprovalPresentation } from '../../web/history/approvals.mjs';
import { historyBodies } from '../lib/history-react.mjs';
import { createCompletionNotifications, createNotificationEvents } from '../../web/notifications.mjs';
import { createHistoryEvents } from '../../web/conversation-view.mjs';
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";
import { testRows } from '../lib/conversation-rows.mjs';

export const name = "session-stream";
export const title = "途中で開いたセッションを履歴と受信イベントから欠落なく復元する";

async function selectionTest(t) {
  const noop = () => {};
  const notices = [];
  const completionNotifications = createCompletionNotifications({ host: { plyDesktop: { notifyCompletion: notice => notices.push(notice) } }, openSession: noop });
  let releaseHistory, releaseBranches, syncs = 0;
  const firstBranchStarted = Promise.withResolvers();
  const uiStore = createUiStore();
  const state = { current: "other", sessions: [], auth: new Map(), runningIds: new Set(["target"]), stopping: new Set(), waitingCards: new Map() };
  const shownUpTo = new Map();
  let failHistory = null;
  const { view: mainView, thread, log } = conversationView('main', {
    currentSession: () => state.current, isLoadingSession: () => !!state.loadingSession,
    onEvent: (ev, replay) => deliver(ev, replay),
  });
  const bodies = () => thread.querySelectorAll('.body[data-raw]');
  const loads = mainView.loads;
  Object.defineProperty(state, 'displayLoad', { get: () => mainView.displayLoad, set: value => { mainView.displayLoad = value; } });
  const context = {
    conversationRows: testRows(state),
    channelsUi: { tab: 'chats', onEvent: noop }, clearThread: mainView.historyPane.clearThread, mainView, thread, log, closedQuestions: createClosedQuestions({}), completionNotifications,
    mobileNotify: { completed: noop },
    // ヘッダーの使用量のチップ（web/header-usage.mjs）。ターンの終わりで取り直す。このテストの対象外
    headerUsage: { turnEnded: noop }, workUsage: null,  // 作業のダイアログの使用量の札（未作成のとき null）
    // 会話の移動（web/conversation-nav-view.mjs）。最新へのボタンの新着と弧。このテストの対象外
    nav: { reset: noop, replyArrived: noop, syncRunning: noop }, navSession: null, toc: { reset: () => {}, refresh: () => {} },
    filePreview: { sessionChanged: noop },
    // 見ている場所のアドレス（web/view-address.mjs）。会話を開くと残す。このテストの対象外
    viewAddress: { note: noop },
    // 脇のスレッドの行の読み直し（channels.threads）。このテストの対象外
    threadIndex: { onEvent: noop }, noteNativeAddress: noop, watchTaskRoot: noop,
    displayed: { clearShown: id => shownUpTo.delete(id), acknowledge: noop, onEvent: () => false },
    panels: { refreshContext: noop, isContextOpen: () => false, isGitOpen: () => false, gitChanged: noop },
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
    browserEntry: null, browserSettings: { receiveWaiting: noop },
    pruneSettingCards: noop, bg: { view: null },
    syncWaitingStatus: () => false, syncStopAndResume: noop, controls: { fit: noop }, paintDelegateCards: noop,
    // 描き終えた履歴の時点（閲覧状況の報告に載せ、通知の一覧の既読に使う）
    shownUpTo, noteShown: (id, at) => { if (id && Number.isFinite(at)) shownUpTo.set(id, at); },
    readCompletions: { mark: noop }, renderSessions: noop, acknowledgeDisplayed: noop,
    branchSnapshots: () => [], activity: mainView.liveTurn.activity, localStorage: { setItem: noop },
    // 系譜は待たずに描く（paintSession）。届くのは描いた後
    branches: {
      load: () => new Promise(resolve => {
        releaseBranches = resolve;
        firstBranchStarted.resolve();
      }),
      reset: noop, has: () => false,
    }, scrollToEnd: noop,
    $: () => ({}), syncRunState: noop, syncTopbar: async () => {}, syncWorkEntry: noop, refreshGit: async () => {}, gitPanel: null, restorePastSubagents: noop,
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
    openGate: createOpenGate(),
  };
  const approvals = context.approvals = createHistoryApprovals({
    canPrune: () => !loads.isPending(state.displayLoad),
    onChange: event => {
      state.waitingCards = approvals.cards;
      context.paintWaitingCards(event);
    },
  });
  approvals.connect('host');
  context.openCards = approvals.open;
  state.toolCards = mainView.liveTurn.toolCards;
  window.HTMLElement.prototype.scrollIntoView = noop;
  Object.assign(context, createApprovalPresentation({
    ...context, historyBodies: historyBodies(), append: mainView.append, wrap: mainView.wrap,
    closeTurnEl: mainView.liveTurn.closeTurnEl, transport: { generation: 1 }, slowClient: { recordWaiting: noop },
  }));
  const renderedPermissions = () => thread.querySelectorAll('.mw[data-key="perm:during-replay"]');
  context.loadHistory = createSessionStore({ cmd: (...args) => context.cmd(...args) }).loadHistory;
  context.loadBranches = (id) => context.branches.load(id);   // client.mjs の const loadBranches（窓の先頭を添えて系譜を読む）
  context.mainView.syncSavedHistory = () => { syncs++; return { kind: 'unchanged' }; };
  context.sessionRouting = createMainSessionRouting(context);
  context.notificationEvents = createNotificationEvents({
    state, completionNotifications, mobile: () => context.mobileNotify,
  });
  Object.assign(context, createMainConversationSelection(context), context.sessionRouting);
  // onEvent が出来事ごとに呼ぶ履歴の受け口は本物（web/conversation-view.mjs の createHistoryEvents）。本文を描く出来事は mainView.apply へ届く
  Object.assign(context, createHistoryEvents({
    state, paintContextStrip: noop, settleSettingCards: noop, sessionStore: { invalidateLineage: noop, invalidateLineageHistory: noop },
    onComputerState: noop, acceptCompaction: noop, acceptRebuild: noop, closedQuestions: context.closedQuestions,
    trackSwitch: noop, mainView: context.mainView, onChatGptError: noop, conversationRows: context.conversationRows,
  }));
  const event = (text, streamSeq) => ({ type: "text.delta", sessionId: "target", text, streamSeq });
  const deliver = await clientEvents({ state, sessionLoads: loads, sessionRouting: context.sessionRouting,
    completion: context.notificationEvents.completion, isMine: context.sessionRouting.isMine,
    mainView, applyHistoryEvent: context.applyHistoryEvent });
  const waiting = (revision, cards, hostInstance = 'host') =>
    context.applyWaitingCards({ type: 'waitingCards', hostInstance, revision, cards });
  const css = globalThis.CSS;
  globalThis.CSS ??= window.CSS ?? { escape: String };
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  try {
    deliver(event("先頭", 1)); // Not viewing this session yet.
    const selection = context.select('target');
    deliver(event("・取得中", 2));
    t.ok("履歴読み込み中の本文は描画を保留する", bodies().length === 0);
    releaseHistory({ messages: [], presents: [], stream: { events: [event("先頭", 1), event("・取得中", 2)] }, streamCursor: 2 });
    // 履歴の再生は途中で処理を譲ることがある。分岐の読み込みが始まってから次の本文を届ける。
    await Promise.race([firstBranchStarted.promise, selection]);
    if (!releaseBranches) throw new Error('分岐の読み込みを開始せずに会話の選択が終わった');
    deliver(event("・分岐読込中", 3));
    releaseBranches();
    await selection;
    deliver(event("・続き", 4));
    t.ok("先頭・取得中・描画待ち・続きが一度ずつ同じ本文に入る", bodies().length === 1 && bodies()[0].dataset.raw === "先頭・取得中・分岐読込中・続き");

    // A completion while the history is loading must run after snapshot reconstruction.
    state.current = "other";
    const next = context.select('target');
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
    t.ok("読込中に終了しても全文を残して履歴同期する", bodies()[0]?.dataset.raw === "全文" && syncs === 1);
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
    const longSelection = context.select('target');
    const many = Array.from({ length: 150 }, (_, i) => event(String(i) + ",", 20 + i));
    releaseHistory({ messages: [], presents: [], stream: { events: many }, streamCursor: 169 });
    await new Promise(setImmediate);
    const beforeSync = syncs;
    t.ok('分割再生を始める前に骨組みの状態を解除する', uiStore.getState().historyWait === null);
    waiting(2, [{ id: 'during-replay', sessionId: 'target', toolUseID: 'pending-tool', kind: 'tool', name: 'Read', input: {} }]);
    waiting(1, []);
    t.ok('再生中の承認は最新の待ち一覧に残り、ツール行を復元するまでは描かない', state.waitingCards.has('during-replay') && !renderedPermissions().length);
    deliver(event("tail", 170));
    deliver({ type: "text.end", sessionId: "target", streamSeq: 171 });
    deliver({ type: "turnEnd", sessionId: "target", streamSeq: 172, outcome: 'ok', completedAt: 200 });
    t.ok("再生の待ち中に届いた終了は復元を追い越さない", yielded && syncs === beforeSync && state.loadingSession === 'target');
    releaseReplay();
    await longSelection;
    t.ok("分割再生の本文と到着した末尾を一度ずつ残し、最後に履歴を同期する", bodies()[0]?.dataset.raw === many.map(e => e.text).join('') + 'tail' && syncs === beforeSync + 1 && state.loadingSession === null);
    t.ok('再生後に受信した承認を一度だけ描く', renderedPermissions().length === 1);
    const previousWaiting = state.waitingCards;
    approvals.disconnect();
    waiting(2, [...previousWaiting.values()]);
    t.ok('同じホストに同じ番号で戻ったら回答を再開し、カードは描き直さない', approvals.ready && state.waitingCards === previousWaiting && renderedPermissions().length === 1);
    waiting(10, [], 'previous-host');
    t.ok('古いホストの番号が大きくても待ち一覧を替えない', state.waitingCards === previousWaiting);
    waiting(3, []);
    t.ok('新しい空の待ち一覧で承認が消える', state.waitingCards.size === 0);
    loads.replay = originalReplay;

    // 読み込みの失敗: 開き直しで前の位置を消し、失敗したら付け直さない（通知の一覧をその会話の分まで既読にしない）
    state.current = "other";
    shownUpTo.set('target', 300);
    const failing = context.select('target');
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
    const oldSelection = context.select('target');
    const oldReply = releaseHistory;
    const otherSelection = context.select('other');
    const otherReply = releaseHistory;
    const latestSelection = context.select('target');
    releaseHistory({ messages: [], presents: [], stream: { events: [event("最新", 11)] }, streamCursor: 11 });
    await latestSelection;
    releaseBranches();
    deliver(event("の続き", 12));
    otherReply({ messages: [], presents: [], streamCursor: 9 });
    oldReply({ messages: [], presents: [], streamCursor: 8 });
    await Promise.all([oldSelection, otherSelection]);
    t.ok("A→B→Aを素早く開いても古い応答が上書き・受信妨害しない", bodies().length === 1 && bodies()[0].dataset.raw === "最新の続き");

  } finally {
    if (!css) delete globalThis.CSS;
    setOwnHostSource(null);
    mainView.dispose();
  }
}

export default async function (t) {
  await withReactHistory(selectionTest)(t);
  // 履歴の読み出しを待っている間に、最後の差分が届いてターンが実行中の一覧から外れる。
  {
    const started = Promise.withResolvers();
    const transcript = Promise.withResolvers();
    const liveReads = new Set();
    const lines = [];
    const event = (text, streamSeq) => ({ type: "text.delta", sessionId: "target", text, streamSeq });
    const stream = { messages: [], presents: [], user: { role: "user", text: "input" }, events: [event("先頭", 1)] };
    const turns = new Map([["target", { stream }]]);
    const loading = loadSession({ args: { sessionId: "target", live: true } }, (ok, data) => ({ ok, data }), {
      runtime: { turns }, liveReads, getStreamSequence: () => stream.events.at(-1).streamSeq,
      resolveBackendForSession: async () => ({ id: "fixture" }),
      store: { get: async () => ({}), getCompactions: async () => [] },
      isInternalSessionId: async () => false,
      history: { loadTranscript() { started.resolve(); return transcript.promise; } },
      sessionSearch: { refreshOpened() {} },
      shellRuns: { decorate: rows => rows, placeKept: rows => rows, rows: () => [] },
      compactionScheduler: { get: () => null },
      makeTiming: options => createLoadTiming({ ...options, threshold: 0, log: line => lines.push(line) }),
    });
    await Promise.race([started.promise, loading]);
    t.ok("履歴の読み込み中だけ対象のターンを保持する", liveReads.size === 1 && [...liveReads][0].sessionId === "target");
    stream.events.push(event("末尾", 2), { type: "turnEnd", sessionId: "target", streamSeq: 3 });
    turns.delete("target");
    transcript.resolve({ messages: [], presents: [] });
    const { ok, data } = await loading;
    t.ok("サーバーの履歴取得中に終了しても保持したターンから末尾まで返す",
      ok && data.streamCursor === 3 && data.stream?.events.length === 3
      && data.stream.events[0].text === "先頭" && data.stream.events[1].text === "末尾" && data.stream.events[2].type === "turnEnd");
    t.ok("サーバーの読込待ち参照を解放する", liveReads.size === 0);
    const prefix = "[loadSession] ";
    const line = lines[0]?.trimStart();
    const row = line?.startsWith(prefix) ? JSON.parse(line.slice(prefix.length)) : null;
    t.ok("[loadSession] に会話の識別子・バックエンド・読み方と件数を記録する",
      lines.length === 1 && row?.sid === "target" && row.backend === "fixture" && row.mode === "live"
      && row.n?.served === data.messages.length && row.n.total === 1);
  }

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
    await client.cmd("runTurn", { sessionId: id, messageId: "stream-initial", prompt: `echo:${text}`, cwd: ROOT });
    await client.waitFor(e => e.type === "text.delta", { from, ms: 10000 });
    viewer = await open(server);
    const received = [];
    const loads = createSessionLoads();
    const load = loads.begin(id);
    // open() keeps all events, including events before the response.
    const snapshot = await viewer.cmd("loadSession", { sessionId: id, live: true });
    t.ok("途中から開いても最初の発言の識別子が残る", snapshot.initialMessageId === "stream-initial");
    t.ok("実行中の履歴は開始前の履歴と今回の入力だけ", snapshot.messages.length === 3 && snapshot.messages[1].text === "前の発言" && snapshot.messages[2].text === `echo:${text}`);
    t.ok("後から接続しても既受信の先頭を取得できる", snapshot.stream?.events.some(e => e.type === "text.delta" && e.text.startsWith("先頭")));
    await viewer.waitFor(e => e.type === "turnEnd" && e.sessionId === id, { ms: 10000 });
    const deliver = await clientEvents({ state: { current: id }, sessionLoads: loads });
    for (const event of viewer.turnResult(0).events) if (event.sessionId === id) deliver(event);
    await loads.replay(load, snapshot, { apply: event => received.push(event) });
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
