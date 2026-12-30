// 新しい会話を作っている間の入力欄（web/client.mjs の startNew・select・submit を、最小の DOM と偽の cmd で流す）。
//   - 作成の応答と空の履歴かどうかの確認を待つ間に書いた字が、最後まで欄に残り、作った会話の下書きとして保存される。
//     欄は無効にも readonly にもならない。
//   - "" の下書き（作っている間の仮置き）は、作った会話が引き取ったら消える
//   - 作っている間の送信は、押した瞬間に欄が空になり（入力欄の上に「送信中」は出さない）、できしだい作った会話へ送る。送った発言は会話の吹き出しが持つ
//   - 閲覧可能な会話を開く間と失敗後も下書きを保存できる。「もう一度読む」で前の下書きに戻らない
//   - 作っている間に選んだ設定（作業場所・モデル・effort・承認モード・エージェント）は、できた会話の setTurnSettings に載る。
//     承認モードでグローバルの既定は変えない。
// 見た目（150ms 後の弧・待機文言）は tests/unit/composer-wait.mjs、送った発言の吹き出しは tests/unit/send-display.mjs、ブラウザーでは tests/browser/composer-loading.cjs。
import { createClosedQuestions } from '../../web/history-closed-questions.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { failureOf } from '../../web/host-connection.mjs';
import { restoreConversationAtStartup } from '../../web/conversation-startup.mjs';
import { createHostAgents } from '../../web/host-agents.mjs';
import { createClientInterrupt } from '../../web/interrupt.mjs';
import { splitConversationWorktree } from '../../web/ui/side-tools/conversation-panels.mjs';
import { conversationView } from '../lib/conversation-page.mjs';
import { withReactHistory } from '../lib/history-react.mjs';
import { N } from '../lib/dom-stub.mjs';
import { markdownToDoc, docToMarkdown, snapshotEditing, restoreEditing, backspaceAtStart, caret } from '../../web/md-doc.mjs';
import { createSessionLoads } from '../../web/session-stream.mjs';
import { createOpenGate } from '../../web/child-route.mjs';
import { createComposerWait } from '../../web/composer-wait.mjs';
import { createComposerAttachments } from '../../web/composer/attachments.mjs';
import { createMainComposer, draftAttachmentHost } from '../../web/composer/main-composer.mjs';
import { createChatDelivery } from '../../web/composer/chat-delivery.mjs';
import { createChatOutbox } from '../../web/outbox.mjs';
import { blankKey } from '../../web/window-drafts.mjs';
import { PERSONAL } from '../../web/workspace-key.mjs';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { createChatAttachments } from '../../web/composer/chat-attachments.mjs';
import { createMainControls } from '../../web/composer/main-controls.mjs';
import { retainPlan } from '../../web/history-sync.mjs';
import { createSessionStore } from '../../web/session-store.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { mountMainSessionSettings } from '../../web/ui/data/session-settings.mjs';
import { createClientSessionList, createSessionListSync } from '../../web/session-list-sync.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { createSideToolOperations, startConversationWorktree } from '../../web/ui/data/side-tools.mjs';
import { mountMainConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { createConversationDelivery, createConversationRequests, createConversationSchedules, createConversationWrites, createMainConversationSelection } from '../../web/ui/data/conversation-writes.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { testRows } from '../lib/conversation-rows.mjs';

export const name = 'composer-new-session';
export const title = '新しい会話を作っている間に書いた字が消えない・作成中の送信の予約・作成中の作業場所と設定の反映・読み込み失敗で欄が戻る';

export default withReactHistory(async function (t) {
  let workspace = null, changed, availability = 'ready';
  const stop = watchCurrentWorkspace({
    getState: () => availability === 'unreachable'
      ? { status: 'ready', current: workspace, fallback: 'unreachable' }
      : { status: availability, current: workspace },
    subscribe: fn => { changed = fn; return () => {}; },
  });
  t.after?.(stop);
  setOwnHostSource(() => 'hostlocalzzzzzzzzzzuqtvcue');
  t.after?.(() => setOwnHostSource(null));
  const noop = () => {};
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) { const n = new N(id === 'prompt' ? 'textarea' : 'div'); n.id = id; if (id === 'prompt') n.value = ''; els.set(id, n); } return els.get(id); };
  $('send').append(new N('svg'));
  $('composerBusyText');
  $('composerBusy').append($('composerBusyText'));
  let repaints = 0;
  let timers = [];
  const flushTimers = () => { const run = timers; timers = []; for (const h of run) h.fn(); };

  // 偽の cmd。newSession・loadSession は手で返す。saveDraft・sendMessage は記録してすぐ返す
  const calls = [];
  const waiting = [];
  const sysNotes = [];   // 会話の面に出す一言（sys）
  let holdSave = null;  // saveDraft の応答を止める
  let failSave = null;   // saveDraft をこのメッセージで失敗させる
  let holdSend = null;   // sendMessage の応答を止める（遅い送信受理テスト用）
  let holdChildHosts = null; // sessions.setChildHosts の応答を止める（送信との順序テスト用）
  const cmd = (command, args = {}) => {
    calls.push({ command, args });
    if (command === 'backends') return Promise.resolve([{ id: 'fake' }]);
    if (command === 'hostCapabilities') return Promise.resolve({ features: { childHosts: true } });
    if (command === 'invoke' && args?.op === 'sessions.setChildHosts') {
      if (holdChildHosts) return new Promise((res) => { const fn = holdChildHosts; holdChildHosts = null; fn(res, args.args); });
      return Promise.resolve({ sessionId: args.args.sessionId, hosts: args.args.hosts, changed: true });
    }
    if (command === 'saveDraft' && holdSave) return new Promise(holdSave);
    if (command === 'saveDraft' && failSave) return Promise.reject(new Error(failSave));
    if (command === 'sendMessage' && holdSend) return new Promise(res => { const fn = holdSend; holdSend = null; fn(res); });
    if (command === 'newSession' || command === 'loadSession' || command === 'watchSession') return new Promise((res, rej) => waiting.push({ command, args, res, rej }));
    if (command === 'sendMessage') return Promise.resolve({ id: args.messageId, args, at: new Date().toISOString(), status: 'queued' });
    if (command === 'setTurnSettings' && args.cwd) return Promise.resolve({ cwd: args.cwd });
    return Promise.resolve(command === 'listMessages' ? [] : {});
  };
  const reply = async (command, value, fail = false) => {
    for (let i = 0; i < 20 && !waiting.some(w => w.command === command); i++) await new Promise(setImmediate);
    const i = waiting.findIndex(w => w.command === command);
    if (i < 0) throw new Error(`${command} が呼ばれていない`);
    const [w] = waiting.splice(i, 1);
    if (fail) w.rej(value instanceof Error ? value : new Error(value));
    else if (command === 'newSession') w.res({ ...value, session: {
      id: value.sessionId, cwd: w.args.cwd, backend: w.args.backend ?? 'fake', mode: w.args.mode ?? 'default',
      unsent: true, ...value.session,
    } });
    else w.res(value);
    for (let k = 0; k < 5; k++) await new Promise(setImmediate);
  };
  const refresh = () => { throw new Error('creation requested a list refresh'); };

  const uploading = [];
  const state = { model: '', effort: '', switched: null, shownBackend: null, current: 'old', busy: false, loadingSession: null, attached: [], sessions: [], messages: [], presents: [],
    waitingCards: new Map(), cwd: '', homeDir: 'C:/home', backendId: 'fake', prefs: {}, draft: {}, mode: 'default', runningIds: new Set(), stopping: new Set(), worktree: {}, work: { turns: [] } };
  const storage = new Map();
  let restoredDraft = null;
  const editor = (overrides = {}) => ({
    attachmentKeys: () => new Set(), hasAttachment: () => false,
    snapshotEditing: () => snapshotEditing(restoreEditing($('prompt').value, restoredDraft?.text === $('prompt').value ? restoredDraft.editing : undefined)),
    restoreDraft: (text, editing) => { $('prompt').value = text; restoredDraft = { text, editing }; },
    ...overrides,
  });
  let now = Date.now(), draftTimer = null;
  const transport = {
    generation: 1,
    connected: true,
    subscribeStatus: () => () => {},
    request: async (command, args, options) => {
      const nextSettings = await context.cmd(command, args, options);
      if (command !== 'setTurnSettings') return nextSettings;
      const event = { sessionId: args.sessionId, nextSettings, ...(args.worktreePending === false ? { worktreePending: false } : {}) };
      context.receiveNextSettings(event);
      return nextSettings;
    },
  };
  const fetchedSchedules = [];
  const context = {
    conversationRows: testRows(state),
    cwdOptions: () => [],
    closedQuestions: createClosedQuestions({}),
    voiceUi: { sync() {} },
    // Chats の面か（web/channels/index.mjs）と、見ている場所のアドレス（web/view-address.mjs）。会話を開くと残す。このテストの対象外
    channelsUi: { tab: 'chats', onEvent: () => false }, viewAddress: { note: () => {} },
    state, $, cmd, refresh, performance, transport, createConversationDelivery, createConversationWrites,
    mainView: { syncOutboxRows: noop }, capsOf: () => ({}), endpointOf: () => "",
    loadVocab: async () => ({ models: {} }), effortsLoader: { load: async () => {} }, effortsView: { fresh: () => true },
    sessionStore: {}, readStorage: null,
    conversationRequests: createConversationRequests((...args) => context.cmd(...args)),
    watchTaskRoot: noop, noteNativeAddress: noop, displayed: { clearShown: noop },
    panels: {
      isContextOpen: () => false,
      startWorktree: input => startConversationWorktree({
        ...input, currentSession: () => state.current,
        split: createSideToolOperations({ request: (...args) => context.cmd(...args) }).worktrees.split,
      }),
    }, uiStore: createUiStore(), historyWaitId: 0, openingDraft: null,
    draftRevision: 'initial', provisionalByMessage: new Map(), provisionalPresent: item => item,
    composerSelection: () => {
      const session = state.sessions.find(s => s.id === state.current);
      return { session, draft: state.current ? session?.nextSettings : context.draftView(state.draft.changes ?? []), backend: 'fake' };
    }, loadHistory: createSessionStore({ cmd }).loadHistory, retainPlan, historyPane: { backfill: null, paintBefore: null, painting: false, olderFail: null },
    taskChromeRows: new Map(), chromeWindowRows: [], sessionContext: { isOpen: () => false }, rightPane: { isOpen: () => false },
    repaintTasks: noop,
    cancelBackfill: noop, maybeLoadOlder: noop, hideOlder: noop, splitFirstPaint: () => null, paintedFloor: () => 0, requestAnimationFrame: noop, loadBranches: (id) => context.branches.load(id), retainThread: noop, holdReading: noop, t: (k, params) => params?.error ? `${k}: ${params.error}` : k, html: { t: (k, p) => (p?.error ? `${k}: ${p.error}` : k) }, sys: (message) => sysNotes.push(message), escText: x => x, NL: '\n',
    creatingSession: null, freshSessionId: null,
    scheduleSessionPaint: noop, paintWorktreeLines: noop, syncWorkResume: noop,
    refreshWorktree: async () => {}, activeBackendId: () => 'fake',
    runtime: createClientRuntime({ isConnected: () => true }),
    peekVocab: () => null, vocabCwd: () => '',
    // 選んだ直後に始めるエフォート・モデル一覧の取得（web/composer-vocab.mjs。tests/unit/composer-vocab.mjs が見る）。このテストは設定の流れだけ
    adoptEfforts: async () => true, warmAgentChoices: noop,
    draftKey: () => state.current ?? '',
    localStorage: { setItem: (k, v) => storage.set(k, v), getItem: k => storage.get(k) ?? null },
    setDrawer: noop, settleDrawer: noop, takeBootPrefetch: () => null, bootHold: null, randomId: () => Math.random().toString(36).slice(2), renderAttached: noop, fitPrompt: noop, clearThread: noop, prepareHistoryHeights: noop, syncTopbar: async () => {},
    restoreSwitched: noop, retryRow: null, resendFrom: noop, syncWorkEntry: noop, refreshGit: async () => {}, restorePastSubagents: noop, loadTaskCards: async () => {}, paintContextStrip: noop, paintCompactions: noop,
    pendingRows: new Map(), renderSessions: noop, pendingAfterDelay: () => noop, side: { keep: noop, showUndo: noop },
    filePreview: { sessionChanged: noop }, setTimeout: () => 1, clearTimeout: noop, el: () => new N('div'), append: noop,
    activity: { show: noop, hide: noop }, sessionLoads: createSessionLoads(), openGate: createOpenGate(),
    batchToolMeasurements: fn => fn(), batchTerminalUpdates: fn => fn(), batchToolUpdates: fn => fn(),
    runningTools: { batch: fn => fn() }, flushStream: noop,
    branchSnapshots: () => [], paintOutbox: () => { repaints++; }, refreshOutbox: async sessionId => { calls.push({ command: 'listMessages', args: { sessionId } }); return []; }, branches: { load: async () => {}, reset: noop, has: () => false, nameOf: () => '' }, scrollToEnd: noop, atBottom: () => false,
    log: { scrollTop: 0, scrollHeight: 0, clientHeight: 0 }, thread: { children: [], querySelectorAll: () => [], classList: { toggle: noop } },
    setUuid: noop, closeTurnEl: noop, paintHistory: () => [], syncOutboxRows: noop, outboxes: new Map(), onEvent: noop, paintPendingPerms: noop, paintComputerWait: noop,
    acknowledgeDisplayed: noop, placeJunctions: () => [], refreshContextInfo: async () => null,
    // 描き終えた履歴の時点・片付いた承認の覚え。このテストの対象外
    shownUpTo: new Map(), noteShown: noop, adoptPendingPerms: noop, settledPerms: new Set(),
    isRunningHere: () => false, behindHere: () => null, backgroundCounts: () => ({ live: 0, ended: 0 }), relayoutBranches: noop, branchIsFresh: () => true, promptPlaceholder: () => '',
    ACTIVITY_LABEL: {}, attachMenu: null, setDraftNote: noop,
    isWaitingHere: () => false, stoppingHere: () => false, controls: { fit: noop, paint: noop }, retiredHere: () => null, submittingMessages: new Set(),
    // 送りかけの発言の吹き出し（client.mjs の paintOutbox → paintReceiptRow）。ここでは何回描き直したかだけ数える
    unsentLocal: new Map(), sendingIds: new Set(), openConversation: noop,
    slowClient: { track: (_c, _a, p) => p, recordSubmitWait: noop, configure: noop, flush: noop },
    connStatus: { blocksSend: () => false },
    // 会話の移動（web/conversation-nav-view.mjs）。最新へのボタンの弧を合わせる呼び出しだけ受ける
    nav: { syncRunning: noop, reset: noop }, navSession: null, toc: { reset: () => {}, refresh: () => {} },
    // 入力欄の `!`（web/shell-composer.mjs）。tests/unit/shell-composer.mjs が見る。このテストでは使わない（ふつうの欄のまま）
    shellComposer: { active: false, blocked: false, draftText: () => prompt.value, reset: noop, sync: noop },
    completionNotifications: { requestPermission: noop }, slashSkills: { close: noop }, uiLang: 'ja', attachmentLine: (l, p) => p,
    // 入力欄の編集欄（web/md-editor.mjs）と添付（文中の札・送っている途中）。このテストでは添付は使わない
    composerEditor: editor(), chatAttach: null,
    uploadBlockReason: () => null, orderedAttachments: () => state.attached.slice(), attachedKey: p => `p:${p}`, notify: noop, flashAttachEntry: noop,
    receipts: new Map(), saveReceipts: noop, messageRow: () => true, ensureMessageRow: noop, markDelivery: noop,
    createComposerWait,
    // 添付を送る（runUpload）。sendAttachment は手で終わらせる
    whenOnline: async () => {},
    // 入力欄の「編集中」（web/composer/edit-mode.mjs・client.mjs の chatEdit / syncEdit）。このテストの対象外（編集中ではない会話だけ）
    chatEdit: { active: false, sending: false, snapshot: () => null, reset: noop, restore: noop }, syncEdit: noop, syncEditTail: noop,
    // 入力欄の ↑ の呼び出し・次のメッセージの候補・設定 › 入力（web/composer/recall.mjs・suggestion.mjs・web/ui/frame/settings/InputSettings.tsx）。このテストの対象外
    chatRecall: { release: noop, reset: noop, sent: noop, input: noop, active: false }, chatSuggestion: { set: noop, refresh: noop }, suggestions: new Map(), dropSuggestion: noop, noteSent: noop, inputSettings: { paint: noop },
    // 中断と再開（web/interrupt.mjs・client.mjs の syncResume / paintInterruptLine）。ここでは中断していない会話だけ
    syncResume: noop, syncWorkResume: noop, syncSendMore: noop, syncWorkStop: noop, paintInterruptLine: noop, isInterrupted: () => false, interruptReadPoint: () => 0, resumeSettled: () => false,
    // 送信予定（日時を指定した送信）
    schedules: createConversationSchedules({ invoke: async () => fetchedSchedules, generation: () => 1 }),
    scheduleAttempt: null, limitOp: async (command, args) => { calls.push({ command, args }); return {}; }, paintArmed: noop,
    // 使えるエージェントが無いときの案内（web/no-agent.mjs）。このテストは使える状態だけ
    noAgent: { blocks: () => false, sync: noop, visible: () => false },
    onboarding: { gated: () => false },
    usableNow: () => ({ levels: new Map(), usable: [{}], count0: false }),
  };
  const fetching = context.schedules.refresh();
  const entry = { kind: 'send', id: 'plan', sessionId: 'chat', at: 100 };
  context.schedules.receive([entry]);
  await fetching;
  t.ok('取得中に届いた送信予定は遅れて空の一覧が返っても残る', context.schedules.forSession('chat')[0]?.id === entry.id);
  fetchedSchedules.push({ ...entry, id: 'fetched' });
  await context.schedules.refresh();
  t.ok('通知が割り込まなければ取得した送信予定が一覧に載る', context.schedules.forSession('chat')[0]?.id === 'fetched');

  const interrupt = createClientInterrupt(context);
  interrupt.bindResume();
  context.syncStopAndResume = interrupt.syncStopAndResume;
  const { view: mainView } = conversationView('main', {
    ...context, currentSession: () => state.current, isEditing: () => context.chatEdit.active,
    isBusy: () => state.busy, isLoadingSession: () => state.loadingSession,
    outbox: id => context.outboxes.get(id) ?? [], batchPaint: fn => fn(),
  });
  for (const key of ['displayLoad', 'initialMessageId']) {
    Object.defineProperty(state, key, { get: () => mainView[key], set: value => { mainView[key] = value; } });
  }
  context.mainView = mainView;
  context.sessionLoads = mainView.loads;
  context.historyPane = mainView.historyPane;
  const ports = new Proxy(context, {
    get(target, key) { return key in state ? state[key] : target[key]; },
    set(target, key, value) { (key in state ? state : target)[key] = value; return true; },
  });
  const mainComposer = createMainComposer(ports);
  const delivery = createChatDelivery(ports);
  const { applyCwd, uploadsHere, adoptUploads, uploadBlockReason, adoptAttachment } = createChatAttachments(ports);
  Object.assign(context, delivery.initDelivery(), { applyCwd, uploadsHere, adoptUploads, uploadBlockReason, adoptAttachment,
    submit: delivery.submit, syncRunState: mainComposer.syncRunState,
  });
  delivery.initSender();
  let on;
  context.chatComposer = { fit: noop, useControls: input => { on = input.on; return context.controls; }, useSlash: noop };
  const mainControls = createMainControls(ports);
  mainControls.mountControls();
  Object.assign(context, { applyNewChildHosts: mainControls.applyNewChildHosts, settleChildHosts: mainControls.settleChildHosts });
  context.composerWait = createComposerWait({ box: $('cbox'), prompt: $('prompt'), send: $('send'), note: $('composerNote'),
    busyLine: $('composerBusy'), busyText: $('composerBusyText'), t: k => k, runMark: () => { const s = new N('span'); s.className = 'run'; return s; },
    onChange: () => context.syncRunState(),
    setTimer: (fn) => { const h = { fn }; timers.push(h); return h; }, clearTimer: (h) => { timers = timers.filter(x => x !== h); } });
  // 添付（web/composer/attachments.mjs）は client.mjs と同じ引数で作る。断片の送り手は手で終わらせる
  context.chatAttach = createComposerAttachments({
    host: { cmd, ...draftAttachmentHost({
      get plusHost() { return context.plusHost; },
      get hostConnections() { return context.hostConnections; },
      mainHostId: () => context.mainHostId?.() ?? 'hostbzzzzzzzzzzzzzzq4kuqxt',
    }) },
    owner: () => state.current ?? null, store: { get: () => state.attached, set: (items) => { state.attached = items; } },
    accepts: () => context.composerWait.accepts(), say: noop, onChange: () => { context.saveDraft().catch(() => {}); }, changeOnAtoms: false,
    onRender: () => context.syncRunState(), adopt: (...args) => context.adoptAttachment(...args),
    sendFile: (o) => new Promise((res, rej) => uploading.push({ o, res, rej })),
  });
  context.attachFiles = (...args) => context.chatAttach.attachFiles(...args);
  context.uploads = context.chatAttach.uploads;
  context.storage = context.localStorage;
  context.clock = {
    now: () => now,
    setTimeout: (fn, ms) => { draftTimer = { fn, ms }; return 1; },
    clearTimeout: () => { draftTimer = null; },
  };
  context.hostOfSession = () => 'hostlocalzzzzzzzzzzuqtvcue';
  const mountedDrafts = mountMainConversationDrafts(context);
  Object.assign(context, mountedDrafts, mountMainSessionSettings(context));
  const sessionListSync = createSessionListSync();
  context.list = sessionListSync;
  context.belongsHere = () => false;
  const { applySessionListDelta } = createClientSessionList(context);
  context.applySessionListDelta = applySessionListDelta;
  Object.assign(context, createMainConversationSelection(context));
  const { drafts } = mountedDrafts;
  const prompt = $('prompt');
  // 打鍵: 欄が受け付けるときだけ字が増える（readonly・disabled なら捨てられる）。input で下書きを保存する（client.mjs と同じ）
  const type = (text) => {
    if (prompt.readOnly || prompt.disabled) return false;
    prompt.value += text;
    context.draftRevision = context.randomId(); context.saveDraft();
    return true;
  };

  // ---------------------------------------------------------------- 作っている間に書いた字
  const exited = backspaceAtStart({ blocks: markdownToDoc('> 引用\n> 本文'), sel: caret(1, 0) });
  const priorText = docToMarkdown(exited.blocks), priorEditing = snapshotEditing(exited.blocks);
  context.composerEditor.restoreDraft(priorText, priorEditing);
  await context.saveDraft();
  const priorSaved = calls.filter(c => c.command === 'saveDraft' && c.args.sessionId === 'old').at(-1)?.args;
  t.ok('下書き保存は本文と2編集行の境界情報を一緒に渡す', priorSaved?.text === priorText && JSON.stringify(priorSaved.editing) === JSON.stringify(priorEditing));
  prompt.value = ''; restoredDraft = null;
  context.loadDraft();
  t.ok('下書き復元は編集APIへ境界情報を渡し2行を保つ', prompt.value === priorText && restoreEditing(prompt.value, restoredDraft.editing).length === 2);
  drafts.replace('', { text: '', attached: [] });
  const making = context.startNew();
  t.ok('別の会話から移ったら欄を空にする', prompt.value === '');
  const parked = drafts.get('old');
  t.ok('新規開始時も前の会話の本文と編集境界を退避する', parked?.text === priorText && JSON.stringify(parked.editing) === JSON.stringify(priorEditing) && JSON.parse(storage.get('pleiad-drafts-v1')).some(([id, d]) => id === 'old' && d.editing?.rows.length === 2));
  t.ok('作り始めても欄は書ける（無効にも readonly にもしない）', !prompt.disabled && !prompt.readOnly && !$('cbox').hasAttribute('aria-busy'));
  type('あ');
  await reply('newSession', { sessionId: 'new' });
  t.ok('一覧取得なしで作成応答の行を開く', state.current === 'new' && state.sessions.some(row => row.id === 'new'));
  const typedInRefresh = type('い');
  t.ok('監視の登録を待つ間も書ける', typedInRefresh && prompt.value === 'あい');
  for (let k = 0; k < 5; k++) await new Promise(setImmediate);
  t.ok('監視の登録を待つ間も入力欄を保つ', type('う') && !prompt.readOnly && !prompt.disabled && state.current === 'new');
  t.ok('作ったばかりの会話は送信を押せる（予約になる）', $('send').disabled === false);
  await reply('watchSession', { empty: true });
  await making;
  t.ok('作り終えても欄の字はそのまま（写しで上書きしない）', prompt.value === 'あいう', prompt.value);
  const saved = calls.filter(c => c.command === 'saveDraft' && c.args.sessionId === 'new').at(-1);
  t.ok('欄の字が作った会話の下書きとして保存される', saved?.args.text === 'あいう', JSON.stringify(saved?.args));
  t.ok('"" の仮置きは消える（後で current が null に戻っても古い字が出ない）', !drafts.get('') && !JSON.parse(storage.get('pleiad-drafts-v1') ?? '[]').some(([k]) => k === ''));

  // ---------------------------------------------------------------- 新しい会話の欄の下書きは、ワークスペースごと
  {
    const book = () => JSON.parse(storage.get('pleiad-blank-drafts-v1') ?? 'null');
    const opened = state.current;
    state.current = null;
    prompt.value = '';
    storage.set('pleiad-blank-drafts-v1', JSON.stringify({ owner: '', parked: {} }));
    type('個人で書きかけ');
    context.switchBlankDraft('ws-acme');
    t.ok('切り替えると、新しい会話の欄の下書きを前のワークスペースへ預け、欄を空にする',
      prompt.value === '' && !drafts.get('') && book()?.owner === 'ws-acme' && book()?.parked['']?.text === '個人で書きかけ', JSON.stringify(book()));
    type('Acme で書きかけ');
    context.switchBlankDraft(null);
    t.ok('元のワークスペースへ戻すと、その下書きが欄に戻る（離れるワークスペースの分も預ける）',
      prompt.value === '個人で書きかけ' && drafts.get('')?.text === '個人で書きかけ' && book()?.owner === '' && book()?.parked['ws-acme']?.text === 'Acme で書きかけ' && !book()?.parked[''], JSON.stringify(book()));
    context.switchBlankDraft(null);
    t.ok('同じワークスペースへの切り替えでは欄に触らない', prompt.value === '個人で書きかけ' && drafts.get('')?.text === '個人で書きかけ');
    drafts.discard('');
    storage.delete('pleiad-blank-drafts-v1');
    prompt.value = '';
    state.current = opened;
  }

  // ---------------------------------------------------------------- 作っている間の送信
  prompt.value = '';
  const making2 = context.startNew();
  t.ok('送信前から作り始めた会話にも作成先を付ける', waiting.find(w => w.command === 'newSession')?.args.workspaceId === null);
  type('送る字');
  const sending = context.submit();
  t.ok('作っている間に送信を押すと、その瞬間に欄が空になる（書けるまま。無効にも readonly にもしない）', prompt.value === '' && !prompt.readOnly && !prompt.disabled);
  t.ok('押した瞬間に、会話の中の吹き出しを描く（受け取りが同期で置かれる）', repaints > 0 && [...context.receipts.values()].some(r => r.prompt === '送る字'));
  flushTimers();
  t.ok('入力欄の上に「送信中」も、送信ボタンの弧も出さない（待たせる表示は吹き出しだけ）', !$('composerNote').shown && !$('send').querySelector('.run') && !$('send').classList.contains('wait'));
  await reply('newSession', { sessionId: 'new2' });
  await reply('watchSession', { empty: true });
  await making2; await sending;
  t.ok('作成から送信の受付まで一覧・履歴・送信待ちを読み直さない',
    !calls.some(c => ['listSessions', 'loadSession', 'listMessages'].includes(c.command)));
  const sent = calls.filter(c => c.command === 'sendMessage');
  t.ok('できしだい、作った会話へ送る', sent.length === 1 && sent[0].args.sessionId === 'new2' && sent[0].args.prompt === '送る字', JSON.stringify(sent.map(s => s.args)));
  t.ok('送った後は欄が空で書ける・受け取りも片付く', prompt.value === '' && !prompt.readOnly && !$('composerNote').shown && !$('send').classList.contains('wait')
    && context.receipts.size === 0 && context.sendingIds.size === 0);

  const peerDraft = { text: '別端末から先に届いた下書き', attached: [], revision: 'peer' };
  calls.length = 0;
  const openingPeerDraft = context.startNew();
  await reply('newSession', { sessionId: 'peer-draft' });
  await reply('watchSession', { empty: true, draft: peerDraft });
  await openingPeerDraft;
  t.ok('未入力なら別端末の下書きを表示し、空の履歴と送信待ちは取り直さない', prompt.value === peerDraft.text
    && !calls.some(c => ['loadSession', 'listMessages'].includes(c.command)));
  const openingWhileTyping = context.startNew();
  await reply('newSession', { sessionId: 'peer-local-edit' });
  await reply('watchSession', { empty: false });
  t.ok('別端末の書き込みを読み込む間も入力できる', type('この端末の入力'));
  await reply('loadSession', { messages: [], presents: [], draft: peerDraft });
  await openingWhileTyping;
  t.ok('読み込み中に入力した字は別端末の下書きで上書きされない', prompt.value === 'この端末の入力');

  const checkingFirstSend = context.startNew();
  await reply('newSession', { sessionId: 'check-first-send' });
  type('履歴を確認してから送信');
  const firstSendWhileChecking = context.submit();
  const firstSends = () => calls.filter(c => c.command === 'sendMessage' && c.args.sessionId === 'check-first-send');
  await reply('watchSession', { empty: false });
  t.ok('正式な会話 ID が届いても、別端末の書き込みの確認中は受付要求を出さない', $('send').disabled && firstSends().length === 0);
  await reply('loadSession', { messages: [], presents: [], draft: peerDraft });
  await checkingFirstSend; await firstSendWhileChecking;
  t.ok('読み込み後に押したときの本文を一度だけ送る', firstSends().length === 1 && firstSends()[0].args.prompt === '履歴を確認してから送信');

  // 発言の編集を再開する。履歴が届く前に打っても、脇に置いた書きかけを失わない。
  {
    const id = 'waiting-edit';
    const edit = { v: 1, id: 'message', stash: { text: 'a', attached: [] } };
    state.sessions.push({ id, backend: 'fake' });
    drafts.replace(id, { text: 'b', attached: [], edit, dirty: true, revision: 'before' });
    const previous = context.chatEdit.restore;
    let restored = null;
    context.chatEdit.restore = value => { restored = value; };
    const reading = context.select(id);
    const typed = type('c');
    const saved = new Map(JSON.parse(storage.get('pleiad-drafts-v1'))).get(id);
    t.ok('履歴待ちの一打で編集前の書きかけを端末から消さない', typed && saved?.edit?.stash?.text === edit.stash.text && !restored);
    await reply('loadSession', { messages: [], presents: [], draft: null });
    await reading;
    t.ok('履歴到着時には打鍵を残したまま編集を再開する', prompt.value === 'bc' && restored?.stash?.text === edit.stash.text);
    context.chatEdit.restore = previous;
  }

  // ---------------------------------------------------------------- 別の会話を開く・読み込みの失敗
  state.sessions.push({ id: 'existing', backend: 'fake' });
  drafts.replace('existing', { text: '既存の下書き', attached: [] });
  const opening = context.select('existing');
  t.ok('別の会話を開く間は、選択した会話の下書きが書ける', !prompt.readOnly && !prompt.disabled && !$('cbox').hasAttribute('aria-busy'));
  t.ok('開いている間は打鍵を受け付け、送信は押せない', type('x') && $('send').disabled === true);
  await reply('loadSession', 'forced failure', true);
  await opening;
  t.ok('読み込みに失敗したら欄を書けるように戻す（以前は無効のまま）', !prompt.readOnly && !prompt.disabled && !$('cbox').hasAttribute('aria-busy'));
  t.ok('失敗したら欄の上に「もう一度読む」、送信は押せず理由を title に', !$('composerNote').hidden && $('composerNote').querySelector('button')?.textContent === 'chat.composer.historyRetry'
    && $('send').disabled === true && $('send').getAttribute('title') === 'chat.composer.historyNotLoaded');
  t.ok('失敗の前後に書いた字は残る', type('!') && prompt.value === '既存の下書きx!');
  $('composerNote').querySelector('button').onclick();
  t.ok('「もう一度読む」で、欄を書けるまま読み直す', !prompt.readOnly && calls.filter(c => c.command === 'loadSession' && c.args.sessionId === 'existing').length === 2);
  await reply('loadSession', { messages: [], presents: [], draft: { text: '既存の下書き', attached: [] } });
  for (let k = 0; k < 5; k++) await new Promise(setImmediate);
  t.ok('読めたら書けて送れる。失敗の前後に書いた字は残る', !prompt.readOnly && $('send').disabled === false && $('composerNote').hidden && prompt.value === '既存の下書きx!', prompt.value);

  // ---------------------------------------------------------------- 新しい会話を作っている間に始めた添付（会話ができても消えず、送信を止め、できた会話の本文の位置に入る）
  const resolved = [], pendingTouched = [], notices = [];
  let inserted = 0;
  context.composerEditor = editor({ hasAttachment: () => true, insertAttachment: () => { inserted++; return 'inserted'; },
    updatePending: (pid) => pendingTouched.push(pid), resolvePending: (pid, path) => resolved.push({ pid, path }), refresh: noop });
  context.chatAttach.bind(context.composerEditor, prompt);
  context.sys = (text) => notices.push(text);
  context.notify = noop;
  state.attached = [];
  prompt.value = '';
  const makingUp = context.startNew();
  t.ok('作り始めた（state.current は null）', state.current === null);
  const attaching = context.attachFiles([{ name: 'a.png', size: 10, type: 'image/png' }]);
  t.ok('作っている間に始めた添付は、この欄の送信中として数える', context.uploadsHere().length === 1 && inserted === 1);
  t.ok('会話の id がまだ無い添付は、会話を作るホスト（draftHost）へ置く', uploading[0]?.o.sessionId === null && uploading[0]?.o.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt',
    JSON.stringify({ sessionId: uploading[0]?.o.sessionId, hostId: uploading[0]?.o.hostId }));
  await reply('newSession', { sessionId: 'up1' });
  for (let k = 0; k < 5; k++) await new Promise(setImmediate);
  const upload = [...context.uploads.values()][0];
  t.ok('会話ができたら持ち主がその会話になり、送っている途中の判定が途切れない', state.current === 'up1' && upload.owner === 'up1' && context.uploadsHere().length === 1 && Boolean(context.uploadBlockReason()));
  context.syncRunState();
  t.ok('会話ができた後も送信ボタンは押せない', $('send').disabled === true);
  await reply('watchSession', { empty: true });
  await makingUp;
  const beforeUp = calls.filter(c => c.command === 'sendMessage').length;
  prompt.value = '添付を待つ字';
  await context.submit();
  t.ok('届くまで送らない', calls.filter(c => c.command === 'sendMessage').length === beforeUp);
  await new Promise(setImmediate);
  uploading[0].res({ path: 'C:\\up\\up1.png', kind: 'image' });
  await attaching;
  t.ok('届いたら、できた会話の添付になり、札は同じ位置でパスを持つ札に替わる',
    state.attached.length === 1 && state.attached[0].path === 'C:\\up\\up1.png' && resolved.length === 1 && resolved[0].pid === upload.id && resolved[0].path === 'C:\\up\\up1.png' && context.uploads.size === 0);
  t.ok('できた会話の下書きに、本文の位置を保った添付として保存される', (() => { const d = calls.filter(c => c.command === 'saveDraft' && c.args.sessionId === 'up1').at(-1)?.args; return d?.attached?.length === 1 && d.text === '添付を待つ字'; })());
  context.syncRunState();
  t.ok('届けば送信ボタンは押せる', $('send').disabled === false);

  // 送っている間に別の会話へ移った: その会話の下書きに積む。保存できなければ札は消さず、本当の理由を出す
  state.attached = []; state.current = 'up1'; resolved.length = 0; pendingTouched.length = 0; notices.length = 0; uploading.length = 0;
  const attaching2 = context.attachFiles([{ name: 'b.md', size: 5, type: 'text/markdown' }]);
  const upload2 = [...context.uploads.values()][0];
  t.ok('会話がある添付は、会話のホストへ送る（作るホストを付けない）', uploading[0]?.o.sessionId === 'up1' && uploading[0]?.o.hostId === null);
  state.current = 'elsewhere';
  failSave = 'disk full';
  await new Promise(setImmediate);
  uploading[0].res({ path: 'C:\\up\\b.md', kind: 'file' });
  await attaching2;
  t.ok('保存できなかったら札を消さず、失敗の理由は「disk full」', context.uploads.has(upload2.id) && upload2.failed === 'disk full' && pendingTouched.includes(upload2.id), String(upload2.failed));
  failSave = null;
  context.uploads.clear();
  state.current = 'existing';

  // ---------------------------------------------------------------- 文中の添付: 本文の印はそのまま送り、文中に無い添付だけ末尾に足す
  const A = 'C:\\up\\a.png', B = 'C:\\up\\b.md';
  state.attached = [{ path: B, name: 'b.md', kind: 'file', mime: '' }, { path: A, name: 'a.png', kind: 'image', mime: 'image/png' }];
  context.composerEditor = editor({ attachmentKeys: () => new Set([context.attachedKey(A)]) });   // a.png だけ文中に置いてある
  context.orderedAttachments = () => [state.attached[1], state.attached[0]];             // 文中の位置の順（文中のものが先）
  prompt.value = `# 見出し\n[添付] ${A}\n説明`;
  const before = calls.filter(c => c.command === 'sendMessage').length;
  await context.submit();
  const inline = calls.filter(c => c.command === 'sendMessage').slice(before);
  t.ok('本文の印は 1 回だけ（二重にしない）・文中に無い添付だけ末尾に印を足す',
    inline.length === 1 && inline[0].args.prompt === `# 見出し\n[添付] ${A}\n説明\n\n[添付] ${B}` && inline[0].args.prompt.split(A).length === 2, JSON.stringify(inline.map(c => c.args.prompt)));
  t.ok('runTurn の attachments は今までどおり全件（文中の位置の順）', inline[0].args.attachments?.map(a => a.path).join() === `${A},${B}`, JSON.stringify(inline[0].args.attachments));

  // 送っている途中・失敗の添付があるうちは送らない
  state.attached = [];
  prompt.value = 'あとで送る';
  let told = null;
  context.uploadBlockReason = () => '添付を送っている間は送れません';
  context.notify = (text) => { told = text; };
  const held = calls.filter(c => c.command === 'sendMessage').length;
  await context.submit();
  t.ok('送信中・失敗の添付があれば送らず、理由を知らせる', calls.filter(c => c.command === 'sendMessage').length === held && told === '添付を送っている間は送れません' && prompt.value === 'あとで送る');
  t.ok('送信ボタンは押せず、title に理由を出す', (context.syncRunState(), $('send').disabled === true && $('send').getAttribute('title') === '添付を送っている間は送れません'));
  // シェルの形（!）の実行は添付の送信と関係ないので、送っている途中の添付があってもボタンは押せて、title にも理由を出さない
  mainComposer.setShellMode(true, 'shell');
  context.syncRunState();
  t.ok('シェルの形では、送っている途中の添付があっても送信ボタンは押せる（理由も出さない）', $('send').disabled === false && $('send').getAttribute('title') !== '添付を送っている間は送れません');
  mainComposer.setShellMode(false, null);
  context.uploadBlockReason = () => null;
  context.syncRunState();
  t.ok('添付が届けば送信ボタンと title は元に戻る', $('send').disabled === false && $('send').getAttribute('title') !== '添付を送っている間は送れません', `${$('send').disabled} ${$('send').getAttribute('title')}`);

  // 打鍵ごとの保存は間引く: 静かな間の最初の打鍵はすぐ、続く打鍵は 1 回にまとめ、最後の打鍵の分は必ず保存する。直ちに保存するときは待ちを捨てる
  const savesOf = () => calls.filter(c => c.command === 'saveDraft' && c.args.sessionId === 'existing');
  const settle = async () => { for (let k = 0; k < 4; k++) await new Promise(setImmediate); };
  now += 400;
  state.attached = [];
  await settle();
  const savesBefore = savesOf().length;
  prompt.value = '打鍵 1'; context.saveDraftSoon(); await settle();
  prompt.value = '打鍵 2'; context.saveDraftSoon();
  prompt.value = '打鍵 3'; context.saveDraftSoon(); await settle();
  t.ok('静かな間の最初の打鍵はすぐ保存し、続く打鍵は保存せず待つ', savesOf().length === savesBefore + 1 && savesOf().at(-1).args.text === '打鍵 1' && draftTimer && draftTimer.ms <= 400);
  draftTimer.fn(); await settle();
  t.ok('待っていた分は最後の打鍵の字で 1 回だけ保存する', savesOf().length === savesBefore + 2 && savesOf().at(-1).args.text === '打鍵 3' && draftTimer === null);
  prompt.value = '打鍵 4'; context.saveDraftSoon(); await settle();
  t.ok('間引く間に来た打鍵は flushDraft で直ちに保存できる（欄を離れる・ページを隠すとき）', draftTimer && (context.flushDraft(), await settle(), savesOf().at(-1).args.text === '打鍵 4' && draftTimer === null));
  context.flushDraft(); await settle();
  t.ok('待ちが無ければ flushDraft は何も保存しない', savesOf().at(-1).args.text === '打鍵 4' && savesOf().length === savesBefore + 3);

  // 下書きは本文（印を含む Markdown）と添付の実体を version: 2 で保存する。印の無い古い下書きは添付だけ（文末に付く）
  state.attached = [{ path: A, name: 'a.png', kind: 'image', mime: 'image/png' }];
  prompt.value = `x\n[添付] ${A}\ny`;
  await context.saveDraft();
  const draft = calls.filter(c => c.command === 'saveDraft').at(-1).args;
  t.ok('下書きは印を含む本文・添付の実体・version: 2 を保存する', draft.text === `x\n[添付] ${A}\ny` && draft.attached.length === 1 && draft.version === 2, JSON.stringify(draft));
  drafts.replace('existing', { text: '古い下書き', attached: [{ path: B, name: 'b.md', kind: 'file' }] });
  context.loadDraft();
  t.ok('古い下書き（本文に印が無い）は本文と添付の実体をそのまま読む（位置は推測しない）', prompt.value === '古い下書き' && state.attached.length === 1 && state.attached[0].path === B);

  // ---------------------------------------------------------------- 作成中に作業場所を選ぶ（新しい会話への反映・送信予約）
  context.orderedAttachments = () => state.attached.slice();
  context.composerEditor = editor();
  // 1. 作成中に作業場所を選んだら、できた会話に setTurnSettings で反映され、その後の送信もその場所で走る
  state.cwd = 'C:/home';
  state.attached = [];
  prompt.value = '';
  const makingCwd1 = context.startNew();
  t.ok('作成開始時の draft.cwd は初期 cwd', state.draft.cwd === 'C:/home');
  context.applyCwd('D:/project-a');
  t.ok('作成中に選んだ場所は draft.cwd に入る', state.draft.cwd === 'D:/project-a' && state.cwd === 'D:/project-a');
  await reply('newSession', { sessionId: 'cwd1' });
  const turnSettings1 = calls.filter(c => c.command === 'setTurnSettings' && c.args.sessionId === 'cwd1');
  t.ok('できた会話に setTurnSettings で作業場所を反映する', turnSettings1.length === 1 && turnSettings1[0].args.cwd === 'D:/project-a');
  await reply('watchSession', { empty: true });
  await makingCwd1;
  prompt.value = 'hello cwd';
  await context.submit();
  const sentCwd1 = calls.filter(c => c.command === 'sendMessage' && c.args.sessionId === 'cwd1');
  t.ok('送信時の cwd は選んだ場所になる', sentCwd1.length === 1 && sentCwd1[0].args.settings.cwd === 'D:/project-a', JSON.stringify({ sentCwd1, notice: $('composerBusyText').textContent, held: context.composerWait.held, mode: context.composerWait.mode, current: state.current, loading: state.loadingSession, settingsFailure: context.settingsFailures.get('cwd1') }));

  // 2. 作成中に作業場所を選び、作成中に送信を予約する
  state.cwd = 'C:/home';
  state.attached = [];
  prompt.value = '';
  const makingCwd2 = context.startNew();
  context.applyCwd('D:/project-b');
  prompt.value = 'queued with cwd';
  const sendingCwd2 = context.submit();
  await reply('newSession', { sessionId: 'cwd2' });
  const turnSettings2 = calls.filter(c => c.command === 'setTurnSettings' && c.args.sessionId === 'cwd2');
  t.ok('送信予約があっても setTurnSettings で作業場所を反映する', turnSettings2.length === 1 && turnSettings2[0].args.cwd === 'D:/project-b');
  await reply('watchSession', { empty: true });
  await makingCwd2; await sendingCwd2;
  const sentCwd2 = calls.filter(c => c.command === 'sendMessage' && c.args.sessionId === 'cwd2');
  t.ok('予約された送信も選んだ場所で走る', sentCwd2.length === 1 && sentCwd2[0].args.settings.cwd === 'D:/project-b' && sentCwd2[0].args.prompt === 'queued with cwd');

  // 3. 作成中に別の会話へ移った場合も、作成中に選んだ場所はできた会話に反映する
  state.cwd = 'C:/home';
  state.attached = [];
  prompt.value = '';
  const makingCwd3 = context.startNew();
  context.applyCwd('D:/project-c');
  state.current = 'other-session';
  await reply('newSession', { sessionId: 'cwd3' });
  const turnSettings3 = calls.filter(c => c.command === 'setTurnSettings' && c.args.sessionId === 'cwd3');
  t.ok('作成中に別の会話へ移っても、できた会話に作業場所を反映する', turnSettings3.length === 1 && turnSettings3[0].args.cwd === 'D:/project-c');
  await makingCwd3;

  // 4. 反映に失敗したときは、送信を止める
  state.cwd = 'C:/home';
  state.attached = [];
  prompt.value = '';
  let failTurnSettings = 'folder not found';
  const oldCmd = context.cmd;
  context.cmd = (command, args = {}) => {
    if (command === 'setTurnSettings' && failTurnSettings) return Promise.reject(new Error(failTurnSettings));
    return oldCmd(command, args);
  };
  const makingCwdFail = context.startNew();
  context.applyCwd('D:/deleted-dir');
  prompt.value = 'doomed send';
  const sendingCwdFail = context.submit();
  await reply('newSession', { sessionId: 'cwd-fail' });
  await reply('watchSession', { empty: true });
  await makingCwdFail; await sendingCwdFail;
  t.ok('反映に失敗したら settingsFailure が記録される', context.settingsFailures.has('cwd-fail'));
  const sentFail = calls.filter(c => c.command === 'sendMessage' && c.args.sessionId === 'cwd-fail');
  t.ok('クリック時の作業場所は、予約の保存とは別に送信要求に記録する', sentFail[0]?.args.settings.cwd === 'D:/deleted-dir');
  context.cmd = oldCmd;
  context.settingsFailures.clear();

  // ---------------------------------------------------------------- 作成中に設定（モデル・effort・承認モード・エージェント・作業場所）を変える
  // 変えた時点 3 つ × 項目 5 つ。どれも、できた会話の予約（setTurnSettings。承認モードは会話が開いた後なら setMode）に載る
  const turnSettingsOf = (id) => calls.filter(c => c.command === 'setTurnSettings' && c.args.sessionId === id).map(c => c.args);
  context.activeBackendId = () => 'fake';
  context.composerError = noop;
  const ITEMS = {
    cwd: { apply: () => on.cwd('D:/chosen'), live: a => a.cwd === 'D:/chosen' },
    model: { apply: () => on.model('fast'), live: a => a.model === 'fast' && a.rememberModel === true },
    effort: { apply: () => on.effort('low'), live: a => a.effort === 'low' && a.rememberEffort === true },
    backend: { apply: () => on.backend('codex'), live: a => a.backend === 'codex' && a.model === '' },
    mode: { apply: () => on.mode('auto'), live: a => a.mode === 'auto' && a.rememberMode === true },
  };
  let n = 0;
  for (const [item, spec] of Object.entries(ITEMS)) {
    for (const when of ['before', 'watch', 'opened']) {
      const id = `s${++n}`;
      state.cwd = 'C:/home'; state.attached = []; prompt.value = '';
      const before = calls.length;
      const making = context.startNew();
      if (when === 'before') spec.apply();
      await reply('newSession', { sessionId: id });
      if (when === 'watch') spec.apply();
      state.sessions.push({ id, cwd: 'C:/home', nextSettings: null });
      await settle();
      await reply('watchSession', { empty: true });
      await making;
      if (when === 'opened') spec.apply();
      await settle();
      const mine = calls.slice(before);
      const label = `${item}・${{ before: 'newSession の応答前', watch: '監視を登録中', opened: '会話を開いた後' }[when]}`;
      // 作った会話は応答のすぐ後に開く（state.current になる）ので、承認モードのチップは応答後なら setMode を送る
      if (item === 'mode' && when !== 'before') {
        t.ok(`${label}に変えたら、開いた会話の承認モードを変える`, mine.some(c => c.command === 'setTurnSettings' && c.args.sessionId === id && c.args.mode === 'auto'), JSON.stringify(mine.map(c => c.command)));
      } else {
        const sent = turnSettingsOf(id);
        t.ok(`${label}に変えたら、できた会話の setTurnSettings に載る`, sent.some(spec.live), JSON.stringify(sent));
      }
      if (item === 'mode') t.ok(`${label}: 承認モードを変えても setPref でグローバルの既定を書き換えない`, !mine.some(c => c.command === 'setPref'), JSON.stringify(mine.map(c => c.command)));
      t.ok(`${label}: 会話が開き、集めた設定は渡し終えて空になる`, state.current === id && !state.draft.changes?.length && state.draft.created === null);
    }
  }

  // 作成の完了は、チップの描き直し（syncTopbar: 語彙・エフォート・アカウントの取得）を待たない。描き直しが返らなくても、会話は開いて作成が終わる
  {
    const id = 's-no-topbar-wait';
    const realTopbar = context.syncTopbar;
    context.syncTopbar = () => new Promise(() => {});
    state.cwd = 'C:/home'; state.attached = []; prompt.value = '';
    const making = context.startNew();
    on.model('fast');   // 作っている間に選んだ（できた会話へ流し、終わりにチップを描き直す分岐に入る）
    await reply('newSession', { sessionId: id });
    state.sessions.push({ id, cwd: 'C:/home', nextSettings: null });
    await settle();
    await reply('watchSession', { empty: true });
    const outcome = await Promise.race([making.then(() => 'done'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))]);
    t.ok('チップの描き直しが返らなくても、新しい会話の作成は終わる', outcome === 'done' && state.current === id, outcome);
    context.syncTopbar = realTopbar;
  }

  // チップの表示（syncTopbar の草稿の分岐が読む値）: 選んだ順に畳む。エージェントを変えたら、変えた先の既定に戻る
  const view = (...changes) => context.draftView(changes);
  const viewJson = (...changes) => JSON.stringify(view(...changes));
  t.ok('選んだ値が見える', viewJson({ model: 'fast', rememberModel: true }, { effort: 'low' }) === JSON.stringify({ model: 'fast', rememberModel: true, effort: 'low' }));
  t.ok('エージェントを変えたら effort・承認モード・接続先は戻り、モデルは既定になる',
    (v => v.backend === 'codex' && v.model === '' && !('effort' in v) && !('mode' in v) && !('endpoint' in v))(view({ mode: 'auto' }, { effort: 'low' }, { model: 'fast' }, { backend: 'codex', model: '' })));
  t.ok('エージェントを変えた後に選んだ値は残る', view({ backend: 'codex', model: '' }, { model: 'gpt', rememberModel: true }, { mode: 'auto' }).model === 'gpt' && view({ backend: 'codex', model: '' }, { mode: 'auto' }).mode === 'auto');
  t.ok('接続先を変えたらモデルと effort は接続先の既定に戻る', (v => v.endpoint === 'e1' && v.model === '' && !('effort' in v))(view({ model: 'fast' }, { effort: 'low' }, { endpoint: 'e1' })));

  // 別の会話から作るとき、作る前に見えていた選択（base）をチップの元に残す。選んだ値は base より優先し、別のエージェントを選んだら base は使わない
  const base = { backend: 'fake', model: 'fast', effort: 'low', mode: 'auto', endpoint: '', account: 'acc' };
  t.ok('作る前に見えていたモデルが、作っている間も見える（既定へ戻らない）', context.draftView([], base).model === 'fast' && context.draftView([], base).effort === 'low');
  t.ok('base の上に選んだ値は重なる', context.draftView([{ model: 'slow', rememberModel: true }], base).model === 'slow');
  t.ok('同じエージェントを選び直しても base のモデルは残る', context.draftView([{ backend: 'fake' }], base).model === 'fast');
  t.ok('別のエージェントを選んだら base は使わない（その先の既定）', (v => v.backend === 'codex' && !('model' in v) && !('account' in v))(context.draftView([{ backend: 'codex' }], base)));
  t.ok('base が無ければ今までどおり', JSON.stringify(context.draftView([{ model: 'x' }], null)) === JSON.stringify({ model: 'x' }));

  // 同じ項目を続けて選び直したら最後の 1 つだけ流す。項目が違えば選んだ順のまま（モデルを替えてから effort、が効かなくならない）
  state.current = null; state.draft = { status: null, cwd: '', changes: [], created: null };
  context.chooseSettings({ model: 'a', rememberModel: true }); context.chooseSettings({ model: 'b', rememberModel: true });
  context.chooseSettings({ effort: 'low', rememberEffort: true }); context.chooseSettings({ model: 'c', rememberModel: true });
  t.ok('同じ項目の続けての変更は 1 つにまとめ、違う項目は選んだ順', JSON.stringify(state.draft.changes.map(c => c.model ?? c.effort)) === '["b","low","c"]', JSON.stringify(state.draft.changes));

  // まっさらな新規の欄（会話が無い）で選んだ設定は、次に作る会話へ持ち越す（newSession の引数にも載せる）
  state.cwd = 'C:/home';
  state.draft = { status: null, cwd: '', changes: [{ backend: 'codex', model: '' }, { model: 'gpt', rememberModel: true }, { mode: 'auto', rememberMode: true }], created: null };
  const carry = context.startNew();
  await reply('newSession', { sessionId: 'carry' });
  const carryArgs = calls.filter(c => c.command === 'newSession').at(-1).args;
  t.ok('新規の欄で選んだエージェント・モデル・承認モードを newSession に載せる', carryArgs.backend === 'codex' && carryArgs.model === 'gpt' && carryArgs.mode === 'auto' && carryArgs.sourceSessionId === null, JSON.stringify(carryArgs));
  t.ok('できた会話へも覚える印つきで流す', turnSettingsOf('carry').some(a => a.rememberMode === true && a.mode === 'auto') && turnSettingsOf('carry').some(a => a.rememberModel === true && a.model === 'gpt'));
  await reply('watchSession', { empty: true });
  await carry;

  // 作成に失敗したら、やり直しは作っている間に選んだ設定・作業場所を引き継ぐ
  let retry = null;
  context.side.showUndo = (_message, fn) => { retry = fn; };
  state.current = 'carry'; state.cwd = 'C:/home';
  const failing = context.startNew();
  context.applyCwd('D:/retry-dir');
  context.chooseSettings({ model: 'fast', rememberModel: true });
  const originalRequest = calls.filter(c => c.command === 'newSession').at(-1).args;
  await reply('newSession', 'disk full', true);
  await failing;
  t.ok('作成に失敗したら、やり直しを出す', typeof retry === 'function');
  state.current = null;
  const retrying = retry();
  await settle();
  const retryArgs = calls.filter(c => c.command === 'newSession').at(-1).args;
  t.ok('作成の応答を受け取れなかったら同じ要求をやり直す', JSON.stringify(retryArgs) === JSON.stringify(originalRequest));
  await reply('newSession', { sessionId: 'retried' });
  await reply('watchSession', { empty: true });
  await retrying;
  t.ok('作り直した会話へあとから選んだ作業場所とモデルを反映する', turnSettingsOf('retried').some(p => p.cwd === 'D:/retry-dir') && turnSettingsOf('retried').some(p => p.model === 'fast'));
  context.side.showUndo = noop;

  // 予約が一覧の行より先に書けても、行が載ったときに合わせる（読み直しの写しが書く前のものでも、開いた会話のチップが戻らない）
  const cmdBefore = context.cmd;
  context.cmd = (command, args = {}) => command === 'setTurnSettings' ? Promise.resolve({ model: args.model ?? '', effort: '', ...(args.model ? { rememberedModel: true } : {}) }) : cmdBefore(command, args);
  state.cwd = 'C:/home'; state.current = 'retried';
  const snapshot = sessionListSync.beginSnapshot();
  const staging = context.startNew();
  await reply('newSession', { sessionId: 'staged' });
  context.chooseSettings({ model: 'fast', rememberModel: true });
  await settle();
  state.sessions = snapshot.finish(state.sessions.map(row => row.id === 'staged' ? { ...row, nextSettings: null } : row));
  await reply('watchSession', { empty: true });
  await staging;
  t.ok('書く前の写しの行が載っても、予約の結果で合わせる', state.sessions.find(s => s.id === 'staged').nextSettings?.model === 'fast', JSON.stringify(state.sessions.find(s => s.id === 'staged')));
  context.cmd = cmdBefore;

  const switchTo = async (id) => {
    const selection = context.select(id);
    const cached = drafts.get(id);
    await reply('loadSession', cached ? { messages: [], draft: { ...cached } } : { messages: [] });
    await selection;
    await settle();
  };
  const a = { id: 's_wait', cwd: 'C:/home', backend: 'fake', model: '', unsent: true, worktreePending: true };
  const b = { id: 's_other', cwd: 'C:/other', backend: 'fake', model: 'other' };
  state.sessions = [a, b];
  const sends = () => calls.filter(c => c.command === 'sendMessage');
  const slowWaits = [];
  context.slowClient.recordSubmitWait = entry => slowWaits.push(entry);
  await switchTo(a.id);
  let finishSettings, finishSend;
  context.settingsWrites.set(a.id, new Promise(resolve => { finishSettings = resolve; }));
  holdSend = resolve => { finishSend = resolve; };
  prompt.value = 'A の本文';
  const count = sends().length;
  const sendingA = context.submit();
  await settle();
  flushTimers();
  t.ok('設定保存中にもクリック時の本文・設定・worktree の予定で A の送信を受け付ける',
    sends().length === count + 1 && sends().at(-1)?.args.sessionId === a.id
    && sends().at(-1)?.args.prompt === 'A の本文' && sends().at(-1)?.args.settings.worktreePending);
  t.ok('受付の応答待ちも押した瞬間に欄は空・書けて、重複送信を防ぐ（欄の上の一行は出さない）', !prompt.readOnly && prompt.value === '' && $('send').disabled && !$('composerNote').shown);
  await switchTo(b.id);
  prompt.value = 'B の下書き';
  await switchTo(a.id);
  flushTimers();
  t.ok('A に戻ると、受付待ちの間は送信を押せず、欄の上の一行は出ない（吹き出しは会話の中）', $('send').disabled && !$('composerNote').shown && context.conversationWrites.isSending(sends().at(-1).args.messageId));
  prompt.value = '書き直し中';
  context.saveDraftSoon();
  prompt.value = 'A の本文';
  context.saveDraftSoon();
  await switchTo(b.id);
  finishSettings();
  const accepted = sends().at(-1).args;
  finishSend({ id: accepted.messageId, args: accepted, at: new Date().toISOString(), status: 'queued' });
  await sendingA;
  await settle();
  t.ok('B を表示したまま A に一度だけ送信し、同じ本文を書き直した下書きと B の下書き・設定を保つ',
    sends().length === count + 1 && state.current === b.id && prompt.value === 'B の下書き'
    && b.model === 'other' && drafts.get(a.id)?.text === 'A の本文');
  t.ok('受付の時間を記録する', slowWaits.some(w => w.sessionId === a.id && w.outcome === 'sent' && typeof w.wait.sendMs === 'number'));

  const starting = context.startNew();
  await settle();
  prompt.value = '新規作成中の本文';
  const first = context.submit();
  await settle();
  await switchTo(b.id);
  await reply('newSession', { sessionId: 's_created_switch', cwd: 'C:/other', backend: 'fake', model: '' });
  await starting;
  await first;
  t.ok('新規会話を作成中に切り替えても、その会話に一度送る',
    sends().length === count + 2 && sends().at(-1)?.args.sessionId === 's_created_switch'
    && sends().at(-1)?.args.prompt === '新規作成中の本文' && state.current === b.id && prompt.value === 'B の下書き');

  await switchTo(a.id);
  let finishWorktree;
  context.cmd = (command, args) => command === 'worktreeSplit'
    ? new Promise(resolve => { finishWorktree = resolve; })
    : command === 'setTurnSettings' ? Promise.resolve({ cwd: args.cwd, backend: 'fake', model: '', effort: '' })
      : cmdBefore(command, args);
  const remoteDraft = { cwd: '/repo', cwdHost: 'hostbzzzzzzzzzzzzzzq4kuqxt' };
  const requested = splitConversationWorktree({
    ...context, state: { current: null, draft: remoteDraft, cwd: remoteDraft.cwd },
    panels: { startWorktree: input => input },
  });
  t.ok('新しい会話で選んだフォルダーのホストへ作業場所の分割を頼む',
    requested.hostId === remoteDraft.cwdHost && requested.cwd === remoteDraft.cwd);
  const split = splitConversationWorktree(context);
  await switchTo(b.id);
  finishWorktree({ cwd: 'C:/home.pleiad/one' });
  await split;
  t.ok('手動で作った worktree は要求した会話だけに反映する',
    state.sessions.find(row => row.id === a.id).nextSettings?.cwd === 'C:/home.pleiad/one' && !state.sessions.find(row => row.id === a.id).worktreePending && !b.nextSettings, JSON.stringify({ a, b, current: state.current, cwd: state.cwd }));
  context.cmd = cmdBefore;

  // 予定の 1 行と × の役割。既存の wt-compact の部品を使う。
  const notice = new Map();
  const node = id => { if (!notice.has(id)) notice.set(id, new N('div')); return notice.get(id); };
  node('nextSettings').append(new N('b'));
  Object.defineProperty(node('cancelSettings'), 'title', {
    get() { return this.attrs.title; }, set(value) { this.attrs.title = value; },
  });
  const ui = { get conversationRows() { return testRows(this.state); }, state: { current: 'p', sessions: [{ id: 'p', unsent: true, worktreePending: true }] },
    $: node, t: k => k, el: (tag, cls, value) => { const n = new N(tag); n.className = cls ?? ''; if (value) n.textContent = value; return n; },
    transport: { generation: 1, request: async (_command, patch) => { ui.patch = patch; } },
    controls: { paint: noop }, composerWait: { mode: null, release: noop }, syncTopbar: async () => {} };
  const { paintSettingsNotice } = mountMainSessionSettings(ui);
  paintSettingsNotice();
  t.ok('送信前の札は軽い 1 行で、× は元の場所へ戻すと読み上げる',
    node('nextSettings').classList.contains('wt-compact') && node('nextSettings').querySelector('b').textContent === 'worktree.pendingTitle'
    && node('nextSettingsText').textContent.includes('worktree.pendingSame') && node('cancelSettings').attrs.title === 'worktree.pendingCancel'
    && node('cancelSettings').getAttribute('aria-label') === 'worktree.pendingCancel',
    JSON.stringify({ html: node('nextSettings').outerHTML, text: node('nextSettingsText').outerHTML, cancel: node('cancelSettings').outerHTML }));
  node('cancelSettings').onclick();
  await settle();
  t.ok('× はこの会話の worktree 予定だけを外す', ui.patch?.worktreePending === false && !ui.state.sessions[0].worktreePending);

  // ---------------------------------------------------------------- 再起動の後に残った新しい会話の下書きを、起動の欄の用意で空欄に上書きしない
  {
    await switchTo(a.id);
    prompt.value = '';
    await context.startNew({ keepDrawer: true, lazy: true });
    t.ok('起動の欄の用意で新しい会話の欄に移る', state.current === null);
    // 再起動の後: 端末には前の回の '' の下書きが残っていて、欄は空から始まる（web/conversation-startup.mjs の openFallback が startNew を呼ぶ）
    const file = { path: 'note.txt' };
    await context.persistDraft('', { text: '再起動をまたいだ書きかけ', attached: [file], dirty: true, revision: 'before' });
    prompt.value = '';
    await context.saveDraft();
    const saved = () => new Map(JSON.parse(storage.get('pleiad-drafts-v1'))).get('');
    t.ok('読み込み前に保存しても、端末の本文・添付・版は変わらない',
      saved()?.revision === 'before' && saved().text === '再起動をまたいだ書きかけ' && saved().attached[0]?.path === file.path);
    await context.startNew({ keepDrawer: true, lazy: true });
    await settle();
    t.ok('起動で欄を整えても、残っていた下書きを空欄で上書きせず、欄に戻す',
      prompt.value === '再起動をまたいだ書きかけ' && state.attached[0]?.path === file.path, prompt.value);
    await switchTo(a.id);
    await context.startNew({ lazy: true });
    t.ok('前の会話から戻っても本文と添付が戻る', prompt.value === '再起動をまたいだ書きかけ' && state.attached[0]?.path === file.path);
    prompt.value = '';
    state.attached = [];
    context.saveDraftSoon();
    await context.startNew({ lazy: true });
    t.ok('人が消した本文も添付も戻らない', !prompt.value && !state.attached.length && !saved()?.text && !saved()?.attached.length);

    const local = 'hostlocalzzzzzzzzzzuqtvcue';
    const remote = 'hostbzzzzzzzzzzzzzzq4kuqxt';
    const previous = context.mainHostId;
    let host = local;
    context.mainHostId = () => host;
    now += 400;
    prompt.value = '書き始め';
    context.saveDraftSoon();
    host = remote;
    prompt.value += 'と続き';
    context.saveDraftSoon();
    draftTimer.fn();
    prompt.value = '';
    const reopened = mountMainConversationDrafts(context);
    reopened.drafts.selectBlank(host);
    reopened.loadDraft();
    t.ok('送り先が自動で替わった後に書き足すと、新しい送り先で読み直して全文が戻る',
      saved()?.hostId === remote && prompt.value === '書き始めと続き');
    drafts.discard('');
    prompt.value = '切り替え前';
    await context.saveDraft();
    prompt.value = '切り替え直前';
    context.saveDraftSoon();
    host = local;
    context.flushDraft();
    await context.saveDraft();
    t.ok('ワークスペースを切り替える途中の保存では元の送り先を守る',
      saved()?.hostId === remote && saved().text === '切り替え直前');
    drafts.discard('');
    prompt.value = '送り先を選ぶ';
    state.attached = [file];
    await context.saveDraft();
    host = remote;
    context.selectBlankHost(host);
    const follows = () => prompt.value === '送り先を選ぶ' && state.attached[0]?.path === file.path
      && saved()?.hostId === host && saved().text === prompt.value && saved().attached[0]?.path === file.path;
    t.ok('PC 版で送り先を替えると本文と添付もそのホストへ移る', follows());
    host = local;
    await context.startNew({ hostId: host, lazy: true, keepInput: true });
    t.ok('入力を引き継いで新しいホストを開くと保存先も替わる', follows());
    context.plusHost = { status: { hosts: [{ id: local }, { id: remote }] } };
    context.draftHosts = () => context.plusHost.status.hosts ?? [];
    host = remote;
    on.mainHost(host);
    t.ok('ブラウザー版で作業場所を替えても本文と添付を保存先ごと引き継ぐ', follows());
    await switchTo(a.id);
    await context.startNew({ lazy: true });
    t.ok('替えたホストの新規チャットで本文と添付が戻る', follows());
    context.plusHost.status.tenant = { id: 'team' };
    await context.startNew({ lazy: true });
    const book = () => JSON.parse(storage.get('pleiad-blank-drafts-v1'));
    t.ok('窓が組織なら個人の本文と添付を退避して所属を直す',
      book().owner === 'team' && book().parked['']?.text === '送り先を選ぶ' && !prompt.value && !state.attached.length);
    context.plusHost.status.tenant = { id: 'mine', own: true };
    await context.startNew({ lazy: true });
    t.ok('個人に戻ったときだけ元の下書きが戻る', follows());

    drafts.discard('');
    host = 'cloud:new';
    context.plusHost.status = { freshCloud: true, host: { id: host } };
    await context.saveDraft();
    prompt.value = '';
    state.attached = [];
    host = local;
    context.plusHost.status = { hosts: [{ id: host, kind: 'cloud' }] };
    await context.startNew({ lazy: true });
    t.ok('初回のクラウドの仮の宛先が本物に替わっても書きかけが戻る', follows());
    await switchTo(a.id);
    host = remote;
    context.plusHost.status = { hosts: [{ id: host, kind: 'cloud' }] };
    await context.startNew({ lazy: true });
    t.ok('一覧から消えたクラウドの下書きを作り直したクラウドで開ける', follows());
    delete context.draftHosts;
    context.plusHost = null;
    context.mainHostId = previous;
    drafts.discard('');
    prompt.value = 'すぐ作る';
    state.attached = [file];
    await context.saveDraft();
    await switchTo(a.id);
    const immediate = context.startNew();
    await reply('newSession', { sessionId: 'immediate' });
    t.ok('監視の登録を待つ間にも移した下書きが端末に残る',
      new Map(JSON.parse(storage.get('pleiad-drafts-v1'))).get('immediate')?.text === 'すぐ作る');
    await reply('watchSession', { empty: true });
    await immediate;
    t.ok('既存の会話からすぐ作成した会話に本文と添付を移す',
      prompt.value === 'すぐ作る' && drafts.get('immediate')?.text === prompt.value && drafts.get('immediate').attached[0]?.path === file.path);
  }

  {
    const opening = context.select(b.id);
    await settle();
    t.ok('前の会話の履歴を待っている', state.loadingSession === b.id && waiting.some(w => w.command === 'loadSession'));
    await context.startNew({ lazy: true });
    type('履歴を待たずに送る');
    const sending = context.submit();
    await reply('loadSession', { messages: [{ id: 'late', role: 'user', text: '前の会話' }], presents: [] });
    await opening;
    t.ok('前の会話の遅れた履歴を新規チャットに描かない', state.current === null && !state.messages.some(m => m.id === 'late'));
    await reply('newSession', { sessionId: 'after-loading' });
    await reply('watchSession', { empty: true });
    await sending;
    const sent = sends().filter(c => c.args.sessionId === 'after-loading');
    t.ok('履歴待ちから新規チャットへ移っても一度で送れる', sent.length === 1 && sent[0].args.prompt === '履歴を待たずに送る');
  }

  // ---------------------------------------------------------------- 起動で開く新しい会話の欄（lazy）: 開くだけでは会話を作らない
  await switchTo(a.id);
  calls.length = 0;
  prompt.value = '';
  await context.startNew({ keepDrawer: true, lazy: true });
  await settle();
  t.ok('起動で開く新しい会話の欄は会話を作らない（newSession を呼ばず、作成中にもならない）',
    !calls.some(c => c.command === 'newSession') && !waiting.some(w => w.command === 'newSession')
    && state.current === null && context.creatingSession === null, JSON.stringify({ calls: calls.map(c => c.command), current: state.current }));
  t.ok('作らなくても欄は書ける。作成の約束（requestId）はまだ持たない',
    !prompt.disabled && !prompt.readOnly && !state.draft.creationRequest);
  type('最初の字');
  await settle();
  t.ok('字を書いただけでも会話は作らない', !calls.some(c => c.command === 'newSession') && prompt.value === '最初の字');
  const lazyCount = sends().length;
  const lazySend = context.submit();
  await reply('newSession', { sessionId: 's_lazy_first' });
  await reply('watchSession', { empty: true });
  await lazySend;
  t.ok('送信後に新規チャットの下書きが残らない', !drafts.get('')?.text);
  t.ok('最初の送信で初めて会話を作り、その会話へ一度だけ送る',
    calls.filter(c => c.command === 'newSession').length === 1 && sends().length === lazyCount + 1
    && sends().at(-1)?.args.sessionId === 's_lazy_first' && sends().at(-1)?.args.prompt === '最初の字',
    JSON.stringify(calls.map(c => c.command)));

  // ---------------------------------------------------------------- 新しい会話の「子にも許可」の初期値（[]）と送信前の保存順序
  // 1. 何も選ばずに送った新しい会話は、最初の sendMessage より前に sessions.setChildHosts(hosts: []) を保存する
  {
    const setIndex = calls.findIndex(c => c.command === 'invoke' && c.args?.op === 'sessions.setChildHosts' && c.args?.args?.sessionId === 's_lazy_first');
    const sendIndex = calls.findIndex(c => c.command === 'sendMessage' && c.args?.sessionId === 's_lazy_first');
    t.ok('未選択の新規会話は最初の送信前に sessions.setChildHosts(hosts: []) を保存する',
      setIndex >= 0 && sendIndex > setIndex && JSON.stringify(calls[setIndex].args.args.hosts) === '[]',
      JSON.stringify({ setIndex, sendIndex, setArgs: calls[setIndex]?.args }));
  }

  // 2. 最初の送信前に「子にも許可」を選んだ場合、その一覧が最初の sendMessage より前に保存される（保存完了まで sendMessage を待つ）
  {
    await switchTo(a.id);
    calls.length = 0;
    prompt.value = '';
    await context.startNew({ keepDrawer: true, lazy: true });
    await on.openPlace();
    on.childHost('mac', true);
    on.childHost('mini', true);
    t.ok('送信前に選んだ「子にも許可」が draft.childHosts に入る', JSON.stringify(state.draft.childHosts) === '["mac","mini"]');
    type('許可つき最初の送信');
    let finishChildHosts = null;
    let savedArgs = null;
    holdChildHosts = (res, args) => { finishChildHosts = res; savedArgs = args; };
    const sendingChosen = context.submit();
    await reply('newSession', { sessionId: 's_lazy_child_hosts' });
    await reply('watchSession', { empty: true });
    await settle();
    t.ok('sessions.setChildHosts が終わるまでは最初の sendMessage を送らない',
      Boolean(finishChildHosts) && JSON.stringify(savedArgs) === JSON.stringify({ sessionId: 's_lazy_child_hosts', hosts: ['mac', 'mini'] })
      && !calls.some(c => c.command === 'sendMessage' && c.args.sessionId === 's_lazy_child_hosts'),
      JSON.stringify({ savedArgs, sends: calls.filter(c => c.command === 'sendMessage') }));
    finishChildHosts({ sessionId: 's_lazy_child_hosts', hosts: ['mac', 'mini'], changed: true });
    await sendingChosen;
    const sentChosen = calls.filter(c => c.command === 'sendMessage' && c.args.sessionId === 's_lazy_child_hosts');
    t.ok('sessions.setChildHosts が終わったら最初の sendMessage が送られる',
      sentChosen.length === 1 && sentChosen[0].args.prompt === '許可つき最初の送信');
  }

  // 3. 指摘 A: 元の会話（sourceSessionId）から作った新しい会話は、人が選び直さなければ sessions.setChildHosts([]) で上書きしない
  {
    await switchTo(a.id);
    calls.length = 0;
    prompt.value = '';
    const makingInherited = context.startNew();
    await reply('newSession', { sessionId: 's_inherited' });
    await reply('watchSession', { empty: true });
    await makingInherited;
    const newArgs = calls.find(c => c.command === 'newSession')?.args;
    const setCalls = calls.filter(c => c.command === 'invoke' && c.args?.op === 'sessions.setChildHosts' && c.args?.args?.sessionId === 's_inherited');
    t.ok('元の会話（sourceSessionId）から作った未編集の新規会話は sessions.setChildHosts([]) を送らず、サーバーの引き継ぎを保つ',
      newArgs?.sourceSessionId === a.id && setCalls.length === 0,
      JSON.stringify({ newArgs, setCalls }));
  }

  // 4. 指摘 A: 元の会話（sourceSessionId）があっても、作成中に人がポップで選び直せばその一覧を保存する
  {
    await switchTo(a.id);
    calls.length = 0;
    prompt.value = '';
    const makingOverride = context.startNew();
    await on.openPlace();
    on.childHost('mac', true);
    await reply('newSession', { sessionId: 's_inherited_override' });
    await reply('watchSession', { empty: true });
    await makingOverride;
    const setCalls = calls.filter(c => c.command === 'invoke' && c.args?.op === 'sessions.setChildHosts' && c.args?.args?.sessionId === 's_inherited_override');
    t.ok('元の会話があっても、送信前に人が選び直した一覧は sessions.setChildHosts で保存する',
      setCalls.length === 1 && JSON.stringify(setCalls[0].args.args.hosts) === '["mac"]',
      JSON.stringify(setCalls));
  }

  // 5. U-3-2b 後追い d: 別ホストに作る新しい会話では sourceSessionId が落ちるため、draft.childHosts が null でも [] を保存する
  {
    const savedCalls = [];
    let openedHost;
    const prev = {
      setCurrentHost: context.setCurrentHost,
      mainHostId: context.mainHostId,
      sessionHost: context.sessionHost,
      hostOfSession: context.hostOfSession,
      noteSessionHost: context.noteSessionHost,
      applyNewChildHosts: context.applyNewChildHosts,
    };
    context.mainHostId = () => 'hostbzzzzzzzzzzzzzzq4kuqxt';
    context.sessionHost = (sid) => (sid === 'host-b-src' ? 'hostbzzzzzzzzzzzzzzq4kuqxt' : sid === a.id ? 'hostlocalzzzzzzzzzzuqtvcue' : null);
    context.hostOfSession = (sid) => context.sessionHost(sid) ?? 'hostlocalzzzzzzzzzzuqtvcue';
    context.noteSessionHost = noop;
    context.setCurrentHost = host => { openedHost = host; };
    context.applyNewChildHosts = (sid, hosts, opts) => {
      savedCalls.push({ sid, hosts, hostId: opts?.hostId });
      return Promise.resolve();
    };
    try {
      // 5-1. startNew（conversation-writes.mjs）: 元の会話が local で作成先が host-b → draft.childHosts が null でも [] を保存
      await switchTo(a.id);
      calls.length = 0;
      prompt.value = '';
      const cross = context.startNew();
      await reply('newSession', { sessionId: 's_cross_host' });
      await reply('watchSession', { empty: true });
      await cross;
      t.ok('startNew: 元の会話と別のホスト（host-b）で作るときは、draft.childHosts が null でも [] を保存する',
        savedCalls.length === 1 && savedCalls[0].sid === 's_cross_host'
        && JSON.stringify(savedCalls[0].hosts) === '[]' && savedCalls[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt',
        JSON.stringify(savedCalls));

      // 5-2. chat-delivery.mjs（pending.creationRequest の再送パス）: 同様に [] を保存する
      savedCalls.length = 0;
      state.current = null;
      state.draft = { status: null, cwd: state.homeDir, changes: [], childHosts: null, base: null, created: null };
      context.receipts.set(blankKey(context.mainHostId(), PERSONAL), {
        workspaceId: PERSONAL, hostId: context.mainHostId(),
        id: 'm_retry_cross', messageId: 'm_retry_cross', prompt: '再送', settings: { cwd: state.homeDir }, revision: 'rev-cross',
        creationRequest: { requestId: 'req-cross', includeSession: true, sourceSessionId: a.id, hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', cwd: state.homeDir },
      });
      const retrying = context.submit({ retry: true });
      await reply('newSession', { sessionId: 's_retry_cross' });
      await reply('watchSession', { empty: true });
      await retrying;
      t.ok('別のホストで再送した会話を開く', state.current === 's_retry_cross' && openedHost === context.mainHostId());
      t.ok('chat-delivery: 作成やり直し経路でも別ホスト作成なら [] を保存する',
        savedCalls.length === 1 && savedCalls[0].sid === 's_retry_cross'
        && JSON.stringify(savedCalls[0].hosts) === '[]' && savedCalls[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt',
        JSON.stringify(savedCalls));

      // 5-3. 元の会話と作成先が同じホスト（host-b → host-b）なら引き継ぐため保存を飛ばす
      savedCalls.length = 0;
      state.current = null;
      state.draft = { status: null, cwd: state.homeDir, changes: [], childHosts: null, base: null, created: null };
      context.receipts.set(blankKey(context.mainHostId(), PERSONAL), {
        workspaceId: PERSONAL, hostId: context.mainHostId(),
        id: 'm_retry_same', messageId: 'm_retry_same', prompt: '同ホスト再送', settings: { cwd: state.homeDir }, revision: 'rev-same',
        creationRequest: { requestId: 'req-same', includeSession: true, sourceSessionId: 'host-b-src', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', cwd: state.homeDir },
      });
      const retryingSame = context.submit({ retry: true });
      await reply('newSession', { sessionId: 's_retry_same' });
      await reply('watchSession', { empty: true });
      await retryingSame;
      t.ok('元の会話と作成先が同じホスト（host-b）のときは、引き継ぎを保つため保存を飛ばす',
        savedCalls.length === 0, JSON.stringify(savedCalls));
    } finally {
      Object.assign(context, prev);
    }
  }

  // 7. ほかのホスト（host-b）に新しい会話を作る（別の PC から、このホストの Pleiad を使う）。
  //   手元（操作している PC）で選んだエージェント・フォルダーではなく、そのホストのエージェント・ホームで作り、
  //   最初の送信の設定はそのホストのエージェントの一覧で確かめる（本物の createHostRouter と web/host-agents.mjs）
  {
    const prev = {
      cmd: context.cmd, mainHostId: context.mainHostId, sessionHost: context.sessionHost, hostOfSession: context.hostOfSession,
      noteSessionHost: context.noteSessionHost, applyNewChildHosts: context.applyNewChildHosts, hostAgents: context.hostAgents,
      hostConnections: context.hostConnections,
    };
    const hostCalls = [];
    const ready = (id, homeDir) => ({ hostId: id, kind: 'desktop', state: 'ready', generation: 1, ready: { homeDir } });
    const hostB = { ...ready('hostbzzzzzzzzzzzzzzq4kuqxt', '/home/b'), command: async (command, args) => {
      hostCalls.push({ command, args });
      if (command === 'backends') return [{ id: 'codex', label: 'Codex' }];
      if (command === 'prefs') return { backend: 'codex' };
      if (command === 'authStatus') return { supported: true, loggedIn: true };
      return cmd(command, args);
    } };
    hostB.cloud = true;
    const hostConnections = { hostConnection: (id) => (id === 'hostbzzzzzzzzzzzzzzq4kuqxt' ? hostB : ready(id, state.homeDir)) };
    const router = createHostRouter({ localHostId: () => 'hostlocalzzzzzzzzzzuqtvcue', localRequestHost: (command, args) => cmd(command, args), hostConnections });
    context.cmd = router.requestHost;
    context.hostConnections = hostConnections;
    context.mainHostId = () => 'hostbzzzzzzzzzzzzzzq4kuqxt';
    context.sessionHost = (sid) => router.knownHostOfSession(sid);
    context.hostOfSession = (sid) => router.hostOfSession(sid);
    context.noteSessionHost = (sid, hostId) => router.noteSessionHost(sid, hostId);
    context.applyNewChildHosts = () => Promise.resolve();
    context.hostAgents = createHostAgents({ request: (command, args) => router.requestHost(command, args) });
    try {
      await context.hostAgents.load('hostbzzzzzzzzzzzzzzq4kuqxt');
      const fresh = (draft) => {
        state.current = null;
        state.cwd = draft.cwd;
        state.draft = { status: null, childHosts: null, base: null, created: null, ...draft };
        drafts.discard('');
        context.receipts.clear();
        hostCalls.length = 0;
      };

      fresh({ cwd: 'C:/work/local', changes: [{ backend: 'codex', model: 'old-model', endpoint: 'cli' }] });
      context.mainHostId = mainControls.mainHostId;
      drafts.replace('', { text: '選び直す', creationRequest: { requestId: 'saved-local' } });
      prompt.value = '選び直す';
      on.mainHost('hostbzzzzzzzzzzzzzzq4kuqxt');
      t.ok('下書きの本文を残してホストを替え、同じエージェントでも元の設定を持ち込まない',
        prompt.value === '選び直す' && state.draft.cwdHost === 'hostbzzzzzzzzzzzzzzq4kuqxt' && state.draft.cwd !== 'C:/work/local'
        && !state.draft.changes.length && !state.draft.base && !drafts.get('')?.creationRequest, JSON.stringify(state.draft));

      state.sessions.push({ id: 'old-draft', unsent: true, cwd: 'C:/work/local' });
      state.current = 'old-draft';
      context.presetDraftHost = mainControls.presetDraftHost;
      prompt.value = '以前の下書き';
      await on.mainHost('hostbzzzzzzzzzzzzzzq4kuqxt');
      t.ok('作成済みでも未送信なら入力を残して別のホストの新規チャットに移れる',
        !state.current && prompt.value === '以前の下書き' && mainControls.mainHostId() === 'hostbzzzzzzzzzzzzzzq4kuqxt'
        && state.draft.cwd === hostB.ready.homeDir && !state.draft.base, JSON.stringify(state.draft));
      state.sessions.pop();
      delete context.presetDraftHost;

      // 7-1. 手元で選んだエージェント（host-b に無い claude）と手元のフォルダーは持ち込まない
      fresh({ cwd: 'C:/work/local', changes: [{ backend: 'claude', model: 'opus' }] });
      state.draft.creationRequest = { requestId: 'old-local', cwd: state.cwd };
      prompt.value = 'ほかのホストへ';
      const sending = context.submit();
      await reply('newSession', { sessionId: 's_remote_new' });
      await reply('watchSession', { empty: true });
      await sending;
      const created = hostCalls.find(c => c.command === 'newSession')?.args;
      t.ok('ほかのホストに作る会話は、そのホストのホームで作り、手元のフォルダーを送らない',
        created?.cwd === '/home/b', JSON.stringify(created));
      t.ok('そのホストに無いエージェント（手元で選んだもの）とモデルで作らない（そのホストの既定で作る）',
        created && created.backend === undefined && created.model === undefined, JSON.stringify(created));
      t.ok('持ち越す変更からも、そのホストに無いエージェントを外す',
        !state.draft.changes.some(patch => patch.backend === 'claude'), JSON.stringify(state.draft.changes));
      const sent = hostCalls.find(c => c.command === 'sendMessage')?.args;
      t.ok('最初の送信は、そのホストのエージェントの一覧に無いエージェント（手元の fake）を添えない（そのホストの設定で送る）',
        sent?.prompt === 'ほかのホストへ' && sent.settings?.backend !== 'fake'
        && hostCalls.some(c => c.command === 'backends'), JSON.stringify(sent));

      context.mainHostId = () => 'hostbzzzzzzzzzzzzzzq4kuqxt';
      // 7-2. そのホストで選んだフォルダーとエージェントは、そのまま使う
      fresh({ cwd: '/home/b/repo', cwdHost: 'hostbzzzzzzzzzzzzzzq4kuqxt', changes: [{ backend: 'codex', model: 'gpt-5' }] });
      const making = context.startNew();
      await reply('newSession', { sessionId: 's_remote_kept' });
      await reply('watchSession', { empty: true });
      await making;
      const kept = hostCalls.find(c => c.command === 'newSession')?.args;
      t.ok('そのホストで選んだフォルダー・エージェント・モデルで作る',
        kept?.cwd === '/home/b/repo' && kept.backend === 'codex' && kept.model === 'gpt-5', JSON.stringify(kept));

      // 送信直前の表示を使う。宛先に無いエージェント・モデルだけを外す。
      const before = context.composerSelection, peek = context.peekVocab;
      try {
        context.peekVocab = () => ({ models: { available: {} } });
        for (const backend of ['missing', 'codex']) {
          fresh({ cwd: '/home/b', changes: [] });
          context.composerSelection = () => ({ newChat: true, backend, mode: 'default', autoPick: { on: true },
            draft: { mode: 'old', model: 'gone' } });
          prompt.value = '自動で選ぶ';
          const first = context.submit();
          await reply('newSession', { sessionId: 'auto-' + backend, session: { backend: 'codex', mode: 'bypass' } });
          await reply('watchSession', { empty: true });
          await first;
          const settings = hostCalls.find(c => c.command === 'sendMessage')?.args.settings;
          t.ok('自動で選ぶ初回も宛先で使える設定と画面の承認モードで送る ' + backend,
            settings?.backend === 'codex' && settings.model === '' && settings.mode === 'default', JSON.stringify(settings));
        }
        fresh({ cwd: '/home/b', changes: [] });
        prompt.value = '日時を指定';
        const scheduled = context.submit({ at: Date.now() + 60000 });
        await reply('newSession', { sessionId: 'schedule-first', session: { backend: 'codex', mode: 'bypass' } });
        await reply('watchSession', { empty: true });
        await scheduled;
        const scheduledArgs = calls.find(c => c.command === 'sessions.scheduleSend' && c.args.sessionId === 'schedule-first')?.args;
        t.ok('日時指定の初回も画面の承認モードで予約する', scheduledArgs?.mode === 'default', JSON.stringify(scheduledArgs));
      } finally {
        context.composerSelection = before;
        context.peekVocab = peek;
      }

      // 7-3. 手元に作るとき（mainHostId が local）は、今までどおり入力欄のフォルダーと選んだエージェントで作る
      context.mainHostId = () => 'hostlocalzzzzzzzzzzuqtvcue';
      calls.length = 0;
      fresh({ cwd: 'C:/work/local', changes: [{ backend: 'claude', model: 'opus' }] });
      const local = context.startNew();
      await reply('newSession', { sessionId: 's_local_new' });
      await reply('watchSession', { empty: true });
      await local;
      t.ok('作成済みの下書きの要求を次の新規チャットへ持ち越さない', !state.draft.creationRequest);
      const localArgs = calls.find(c => c.command === 'newSession')?.args;
      t.ok('手元に作るときは、入力欄のフォルダーと選んだエージェントのまま（host-agents があっても変えない）',
        localArgs?.cwd === 'C:/work/local' && localArgs.backend === 'claude' && localArgs.model === 'opus' && !hostCalls.length, JSON.stringify(localArgs));
    } finally {
      Object.assign(context, prev);
      state.cwd = '';
    }
  }

  // 止まったクラウドで新しい会話に送る。モデルは既定のまま、エージェントの一覧は会話の作成より後に届く。
  {
    const cloud = { cloud: true, state: 'cloud-stopped', async wake() { this.state = 'ready'; } };
    let finishBackends;
    const backends = new Promise(resolve => { finishBackends = resolve; });
    const hostCalls = [];
    let sendError;
    const router = createHostRouter({
      localHostId: () => 'hostlocalzzzzzzzzzzuqtvcue',
      hostConnections: { hostConnection: () => cloud },
      localRequestHost: (command, args) => {
        hostCalls.push({ command, args, state: cloud.state });
        if (command === 'sendMessage' && sendError) return Promise.reject(sendError);
        return command === 'backends' ? backends : cmd(command, args);
      },
    });
    const previousCmd = context.cmd;
    const previousSelection = context.composerSelection;
    const previousHostPorts = { noteSessionHost: context.noteSessionHost, setCurrentHost: context.setCurrentHost, currentHostId: context.currentHostId };
    context.cmd = router.requestHost;
    context.hostConnections = { hostConnection: () => cloud };
    context.noteSessionHost = (id, hostId) => router.noteSessionHost(id, hostId);
    context.setCurrentHost = (hostId, id) => router.setCurrent(hostId, id);
    context.currentHostId = () => router.currentHostId;
    context.composerSelection = () => ({ ...previousSelection(), backend: state.sessions.find(s => s.id === state.current)?.backend ?? null });
    try {
      state.current = null;
      state.draft = { cwd: state.homeDir, changes: [] };
      prompt.value = '最初の発言';
      const sending = context.submit();
      await settle();
      // 作成の返事より先に ready と、作成前の一覧が届く。
      const previous = { id: 'previous' };
      let listed = false;
      await restoreConversationAtStartup({
        initialAddress: { sessionId: previous.id }, firstSend: context.submittingMessages.has(null),
        currentId: () => state.current, sessions: () => state.sessions, listReady: () => listed,
        openGate: context.openGate, loadThreadIndex: noop, onFirstList: noop,
        refreshList: async () => { state.sessions = [previous]; listed = true; },
        mobile: () => true, chatsVisible: () => true, newest: () => previous,
        select: switchTo, historyFailed: () => false, startFrame: noop,
      });
      t.ok('初回送信中の接続で前の会話を復元せず一覧は受け取る', listed && state.current === null);
      await reply('newSession', { sessionId: 's_cold', session: { backend: 'cloud-agent' } });
      t.ok('作った会話が選ばれ、一覧にも残る', state.current === 's_cold' && state.sessions.some(row => row.id === 's_cold'));
      await reply('watchSession', { empty: true });
      t.ok('起動後にエージェント一覧を待つ間は sendMessage を出さない',
        hostCalls.some(c => c.command === 'backends' && c.state === 'ready') && !hostCalls.some(c => c.command === 'sendMessage'));
      finishBackends([{ id: 'cloud-agent' }]);
      await sending;
      const sent = hostCalls.find(c => c.command === 'sendMessage')?.args;
      t.ok('クラウドのエージェントと既定モデルで最初の発言を送る',
        sent?.prompt === '最初の発言' && sent.settings?.backend === 'cloud-agent'
        && sent.settings.model === '' && sent.settings.worktreePending === false, JSON.stringify(sent));

      for (const backend of [null, 'removed-agent']) {
        const messageId = `retry-${backend}`;
        context.receipts.set('s_cold', { sessionId: 's_cold', messageId, prompt: '元の本文',
          revision: 'retry', settings: { backend, worktreePending: null } });
        await context.submit({ retry: true });
        const retried = hostCalls.filter(c => c.command === 'sendMessage').at(-1)?.args;
        t.ok(`再送は本文と ID を保ち、古いエージェント (${backend}) を置き換える`,
          retried?.messageId === messageId && retried.prompt === '元の本文'
          && retried.settings?.backend === 'cloud-agent' && retried.settings.worktreePending === false, JSON.stringify(retried));
      }
      context.receipts.set('s_cold', { sessionId: 's_cold', messageId: 'lost-reply', prompt: '応答を失った本文',
        revision: 'retry', settings: { backend: null, worktreePending: null } });
      sendError = Object.assign(new Error('reply lost'), { noReply: true });
      await context.submit({ retry: true });
      const beforeRetry = hostCalls.filter(c => c.command === 'backends').length;
      const original = hostCalls.filter(c => c.command === 'sendMessage').at(-1)?.args;
      sendError = undefined;
      await context.submit({ retry: true });
      const repeated = hostCalls.filter(c => c.command === 'sendMessage').at(-1)?.args;
      t.ok('応答を失った発言は、受け付け済みでも同じ発言と判断できるよう送出済みの設定を保つ',
        original?.settings?.backend === 'cloud-agent' && JSON.stringify(original) === JSON.stringify(repeated)
        && beforeRetry === hostCalls.filter(c => c.command === 'backends').length);
    } finally {
      context.cmd = previousCmd;
      context.composerSelection = previousSelection;
      Object.assign(context, previousHostPorts);
      delete context.hostConnections;
    }
  }

  // 6. U-3-2b 後続の後追い 1: 手元の一覧の行から開く会話は、同じ ID を名乗った別のホストへ振らない（本物の createHostRouter）
  {
    const prev = {
      hostOfSession: context.hostOfSession, currentHostId: context.currentHostId, setCurrentHost: context.setCurrentHost,
      noteSessionHost: context.noteSessionHost,
    };
    const routed = [];
    const router = createHostRouter({
      localHostId: () => 'hostlocalzzzzzzzzzzuqtvcue',
      ownHasSession: id => state.sessions.some(row => row.id === id),
      localRequestHost: async (command, args) => { routed.push({ host: 'hostlocalzzzzzzzzzzuqtvcue', command, sessionId: args.sessionId }); return {}; },
      hostConnections: { hostConnection: (id) => ({ hostId: id, kind: 'desktop', state: 'ready', generation: 1,
        command: async (command, args) => { routed.push({ host: id, command, sessionId: args.sessionId }); return {}; } }) },
    });
    context.hostOfSession = (id) => router.hostOfSession(id);
    context.currentHostId = () => router.currentHostId;
    context.setCurrentHost = (hostId, id) => router.setCurrent(hostId, id);
    context.noteSessionHost = (id, hostId) => router.noteSessionHost(id, hostId);
    try {
      // 6-1. 別のホストが 1 度名乗った手元の会話を、一覧の行（hostId 'hostlocalzzzzzzzzzzuqtvcue' を渡す）から開くと手元へ行く
      router.recordEvent('hostbzzzzzzzzzzzzzzq4kuqxt', { type: 'status', sessionId: 's_local_dup' });
      await switchTo(a.id);
      const opening = context.openFromSearch('s_local_dup', null, 'hostlocalzzzzzzzzzzuqtvcue');
      await reply('loadSession', { messages: [] });
      await opening;
      await settle();
      await router.requestHost('sendMessage', { sessionId: 's_local_dup', prompt: 'x' });
      t.ok('別のホストが名乗った手元の会話を、hostId local で開くと手元の会話になり、以後の送信も手元へ行く',
        state.current === 's_local_dup' && router.currentHostId === 'hostlocalzzzzzzzzzzuqtvcue'
        && routed.at(-1)?.host === 'hostlocalzzzzzzzzzzuqtvcue' && routed.at(-1)?.command === 'sendMessage', JSON.stringify({ current: state.current, routed }));

      // 6-2. 2 つのホストが持つ ID を hostId なしで開くと、どちらへも振らず、失敗の一言を出す（黙って何も開かない状態にしない）
      router.recordEvent('hostbzzzzzzzzzzzzzzq4kuqxt', { type: 'status', sessionId: 's_both' });
      router.recordEvent('hostczzzzzzzzzzzzzzbt5w52p', { type: 'status', sessionId: 's_both' });
      for (const [label, open] of [['select', () => context.select('s_both')], ['openConversation', () => context.openConversation('s_both')]]) {
        if (state.current !== a.id) await switchTo(a.id);
        sysNotes.length = 0;
        calls.length = 0;
        routed.length = 0;
        const result = await open().then(() => null, error => error);
        await settle();
        t.ok(`${label}: 2 つのホストが持つ ID を hostId なしで開くと、失敗の一言（historyFailed）を出し、どこも開かない`,
          result === null && sysNotes.length === 1 && sysNotes[0].startsWith('chat.sys.historyFailed')
          && state.current === a.id && !calls.some(c => c.command === 'loadSession'),
          JSON.stringify({ result: String(result), sysNotes, current: state.current, calls: calls.map(c => c.command) }));
      }
      // 別の会話から停止中のクラウドへ移るときも、履歴の取得や起動は送信まで待つ。
      const previous = { resolveConversationTarget: context.resolveConversationTarget, wakeHost: context.wakeHost, revealMessage: context.revealMessage };
      let wakes = 0, revealed;
      context.resolveConversationTarget = () => ({ kind: 'unavailable', state: 'cloud-stopped', hostId: 'coldzzzzzzzzzzzzzzzzzzzzzz' });
      context.wakeHost = async () => { wakes++; };
      context.revealMessage = jump => { revealed = jump; };
      try {
        calls.length = 0;
        sysNotes.length = 0;
        const opened = await context.openConversation('s_cold', { hostId: 'coldzzzzzzzzzzzzzzzzzzzzzz', jump: 'message' });
        t.ok('停止中のクラウドへのリンクで警告や起動をせず空の履歴を表示する',
          opened && state.current === 's_cold' && router.currentHostId === 'coldzzzzzzzzzzzzzzzzzzzzzz' && revealed === 'message'
          && state.messages.length === 0 && !calls.some(c => c.command === 'loadSession') && !wakes && !sysNotes.length, sysNotes);
      } finally { Object.assign(context, previous); }

      // 6-3. ambiguous-id 以外の失敗は握りつぶさない
      context.hostOfSession = () => { throw new Error('boom'); };
      const boom = await context.select('s_boom').then(() => null, error => error);
      t.ok('ambiguous-id 以外の例外は、そのまま呼び出し元へ出る', boom?.message === 'boom');
    } finally {
      Object.assign(context, prev);
    }
  }
  // 作成は届いたが応答を失った。別の所で同じホストを使っていても、送りかけは混ざらない。
  {
    context.readStorage = context.localStorage;
    const reload = () => {
      Object.assign(context, delivery.initDelivery());
      delivery.initSender();
      Object.assign(context, createMainConversationSelection(context));
    };
    const blank = async id => {
      workspace = id;
      changed();
      mountedDrafts.switchBlankDraft(id);
      await context.startNew({ lazy: true });
      calls.length = 0;
    };
    const fail = async text => {
      type(text);
      const sending = context.submit();
      await reply('newSession', 'lost', true);
      await sending;
      return calls.find(c => c.command === 'newSession').args.requestId;
    };
    const outbox = createChatOutbox(ports, noop);
    const paint = id => {
      let painted;
      outbox.paintReceiptRow({
        messageRow: noop, ensureMessageRow: (_, text) => ({ dataset: {}, text }),
        paintUnsentRow: (row, kind, { act, error }) => { painted = { text: row.text, act, kind, error }; },
      }, id, () => context.submit({ retry: true }));
      return painted;
    };
    for (const [reason, flags, kind, code] of [
      ['時間切れ', { noReply: true }, 'unknown', 'noReply'],
      ['切断', { disconnected: true }, 'unknown', 'disconnected'],
      ['作成を拒否', { code: 'WORKSPACE_MISMATCH' }, 'failed', 'WORKSPACE_MISMATCH'],
      ['クラウドが起動できません', { state: 'cloud-stopped' }, 'failed', 'cloud-stopped'],
    ]) {
      reload();
      await blank(null);
      type('private prompt');
      const sending = context.submit();
      await new Promise(resolve => setTimeout(resolve, 5));
      const shared = context.creatingSession;
      await reply('newSession', Object.assign(new Error(reason), flags), true);
      await sending;
      const bubble = paint(null);
      const entry = slowWaits.at(-1);
      t.ok('作成失敗の吹き出しに結果と元の理由が届く ' + reason, bubble?.kind === kind && bubble.error === reason);
      t.ok('最初の送信の記録に作成時間とコードだけを渡す ' + reason, entry.outcome === 'error' && entry.wait.hasNewSession
        && entry.wait.newSessionMs > 0 && entry.errorCode === code && !JSON.stringify(entry).includes(reason)
        && !JSON.stringify(entry).includes('private prompt'), JSON.stringify(entry));
      t.ok('作成を待つ別の呼び出しには例外を渡さない ' + reason, shared && !(await shared));
      await bubble.act.cancel();
    }
    reload();
    await blank(null);
    const originalHost = context.mainHostId;
    const originalName = context.hostNameOf;
    const host = { id: 'hostlocalzzzzzzzzzzuqtvcue' };
    context.hostNameOf = id => id === host.id ? 'テスト用クラウド' : '';
    context.mainHostId = () => host.id;
    context.plusHost = { status: { freshCloud: true, tenant: { id: 'mine', own: true }, host } };
    context.hostConnections = { hostConnection: () => ({ hostId: host.id, cloud: true, state: 'cloud-stopped',
      wake: async () => { await new Promise(resolve => setTimeout(resolve, 5)); return false; } }) };
    type('wake');
    await context.submit();
    const stopped = paint(null);
    const wakeWait = slowWaits.at(-1);
    t.ok('作成前にクラウドが起きなければ吹き出しに失敗を示し、起動待ちも作成時間に含める',
      stopped?.kind === 'failed' && stopped.error === 'テスト用クラウド につなげませんでした（停止中）' && wakeWait.errorCode === 'cloud-stopped'
      && wakeWait.wait.newSessionMs > 0 && !calls.some(c => c.command === 'newSession'), JSON.stringify(wakeWait));
    await stopped?.act.cancel();
    state.current = 's_cold';
    holdSend = resolve => resolve(Promise.reject(failureOf(host.id, 'cloud-stopped', { code: 'CLOUD_STOPPED' })));
    type('second');
    await context.submit();
    const second = paint('s_cold');
    t.ok('既存の会話でもコードだけの接続失敗は初回と同じ文になる',
      second?.kind === 'failed' && second.error === stopped.error, second?.error);
    await second?.act.cancel();
    context.hostNameOf = originalName;
    context.mainHostId = originalHost;
    context.plusHost = null;
    delete context.hostConnections;
    await blank(null);
    const select = context.composerSelection;
    const oldCmd = context.cmd;
    context.cmd = async (command, args, options) => oldCmd(command,
      options?.prepareSend ? await options.prepareSend(args, cmd, true) : args, options);
    context.composerSelection = () => ({ newChat: true, backend: 'fake', mode: 'default', draft: {} });
    await fail('retry mode');
    t.ok('作成時にも画面の承認モードを渡す', calls.find(c => c.command === 'newSession').args.mode === 'default');
    reload();
    const retryMode = paint(null).act.retry();
    type('次の下書き');
    await reply('newSession', { sessionId: 'retry-mode', session: { ...a, id: 'retry-mode', backend: 'fake', mode: 'bypass' } });
    await reply('watchSession', { empty: true });
    await retryMode;
    t.ok('読み込み直した後の再送で、送った会話がそのまま開く', state.current === 'retry-mode', String(state.current));
    t.ok('再送中に書いた文は送らず、開いた会話に残す', prompt.value === '次の下書き' && sends().at(-1)?.args.prompt === 'retry mode');
    t.ok('読み込み直した後の再送も最初の承認モード', sends().at(-1)?.args.settings?.mode === 'default');
    await blank(null);
    await fail('retry after selection');
    state.draft.changes = [{ mode: 'plan', rememberMode: true }];
    const retrySelected = paint(null).act.retry();
    await reply('newSession', { sessionId: 'retry-selected' });
    await reply('watchSession', { empty: true });
    await retrySelected;
    t.ok('再送前に選び直した承認モードは作成と送信の両方に反映する',
      calls.filter(c => c.command === 'newSession').at(-1).args.mode === 'plan' && sends().at(-1)?.args.settings?.mode === 'plan');
    for (const dest of ['別の会話', '別の新規チャット', '別のワークスペース']) {
      await blank(null);
      const original = prompt.value + '移動前の文';
      await fail('移動前の文');
      const retry = paint(null).act.retry();
      await settle();
      if (dest === '別の会話') await switchTo(b.id);
      else await blank(dest === '別の新規チャット' ? null : 'ws-other');
      const expected = prompt.value + '移動先の文';
      type('移動先の文');
      await reply('newSession', { sessionId: 'retried-away' });
      await retry;
      t.ok('再送中に' + dest + 'へ移ったら画面と下書きを保つ',
        state.current === (dest === '別の会話' ? b.id : null) && prompt.value === expected
        && sends().at(-1)?.args.prompt === original);
    }
    await blank(null);
    context.composerSelection = () => ({ newChat: true, followsHost: true, unknownModel: true, backend: 'fake', mode: '', draft: { model: '' } });
    type('host defaults');
    const byHost = context.submit();
    await reply('newSession', { sessionId: 'by-host', session: { backend: 'fake', mode: 'bypass', model: 'host-model', effort: 'high' } });
    await reply('watchSession', { empty: true });
    await byHost;
    const byHostSettings = sends().at(-1)?.args.settings;
    t.ok('ホストに任せるときは作成に mode を載せず、送信のモードは空でモデルとエフォートは会話から引き継ぐ',
      !Object.hasOwn(calls.find(c => c.command === 'newSession').args, 'mode') && byHostSettings?.mode === ''
      && byHostSettings.model === 'host-model' && byHostSettings.effort === 'high',
      JSON.stringify([Object.keys(calls.find(c => c.command === 'newSession').args), byHostSettings]));
    context.composerSelection = select;
    context.cmd = oldCmd;
    await blank(null);
    const requestId = await fail('first A');
    await blank('team');
    t.ok('別のワークスペースの新規欄に前の文を表示しない', !paint(null));
    type('first B');
    const sending = context.submit();
    await reply('newSession', { sessionId: 'created-b' });
    await reply('watchSession', { empty: true });
    await sending;
    t.ok('別のワークスペースの最初の発言はその文だけ届く', sends().length === 1 && sends()[0].args.prompt === 'first B');
    await blank('team');
    await fail('second B');
    reload();
    t.ok('読み直しても組織の送りかけが残る', paint(null)?.text === 'second B');
    await blank(null);
    reload();
    state.sessions = [{ ...a, id: 'created-a', creationRequestId: requestId }];
    await switchTo('created-a');
    const row = paint('created-a');
    t.ok('個人に戻って未送信の行を開くと元の文と再送・取り消しが出る。自動送信しない',
      row?.text === 'first A' && row.act.retry && row.act.cancel && !sends().length);
    await row?.act.retry();
    t.ok('作成済みの会話へ一度だけ再送し、新しい会話を作らない',
      sends().length === 1 && sends()[0].args.sessionId === 'created-a' && sends()[0].args.prompt === 'first A'
      && !calls.some(c => c.command === 'newSession') && !paint('created-a'));
    await blank('team');
    t.ok('個人の再送後も組織の文は残る', paint(null)?.text === 'second B');
    const legacy = { messageId: 'old', sessionId: null, prompt: 'old text', creationRequest: { requestId } };
    storage.set('pleiad-message-receipts', JSON.stringify([['', legacy]]));
    reload();
    t.ok('印のない文は組織に出ない', !paint(null));
    await blank(null);
    context.plusHost = { status: { tenant: { id: 'guest', kind: PERSONAL, own: false } } };
    t.ok('他人の個人ワークスペースでも印のない文は出ない', !paint(null));
    context.plusHost.status.tenant = { id: 'mine', own: true };
    const old = paint(null);
    t.ok('印のない文は個人でコピーと取り消しだけ。作成要求では結び付けない',
      old?.text === legacy.prompt && old.act.copy && old.act.cancel && !old.act.retry && !paint('created-a'));
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let copied;
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { copied = text; } } });
      await old.act.copy();
      t.ok('コピーは本文だけを渡し、作成も送信もしない', copied === legacy.prompt && !calls.some(c => ['newSession', 'sendMessage'].includes(c.command)));
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete navigator.clipboard;
    }
    type('next');
    const next = context.submit();
    await reply('newSession', { sessionId: 'next' });
    await reply('watchSession', { empty: true });
    await next;
    t.ok('印のない文があっても新しい文を送れる', sends().length === 1 && sends()[0].args.prompt === 'next');
    await old?.act.cancel();
    t.ok('取り消した文は残らない', !paint(null));
    await blank(null);
    await fail('mine');
    const scoped = context.receiptFor(null);
    t.ok('ブラウザー版の初回送信はワークスペースとホストを記録する',
      scoped?.workspaceId === 'mine' && scoped.hostId === 'hostlocalzzzzzzzzzzuqtvcue');
    t.ok('ブラウザー版の本人の個人は作成時に null を渡す', scoped.creationRequest.workspaceId === null);
    context.plusHost.status.tenant = { id: 'other' };
    t.ok('ブラウザー版で別のワークスペースを開いても前の文は出ない', !paint(null));
    // 別窓が書いた後に、この窓の古い一覧で上書きしない。
    const other = createConversationDelivery({ storage: context.localStorage, settleSend: noop });
    await blank('other');
    await fail('other');
    t.ok('ブラウザー版の組織は作成時に組織を渡す', context.receiptFor(null).creationRequest.workspaceId === 'other');
    other.settleReceipt(scoped.messageId);
    reload();
    t.ok('別窓で個人の文を片付けても組織の文が残る', paint(null)?.text === 'other');
    context.plusHost.status.tenant = null;
    type('keep');
    await context.submit();
    t.ok('ブラウザー版で所属が読めなければ入力を残す', $('prompt').value === 'keep' && !sends().length);
    context.plusHost = null;
    storage.set('pleiad-message-receipts', JSON.stringify([['', { ...legacy, sessionId: 'old-team' }]]));
    reload();
    await blank(null);
    t.ok('旧版で会話が決まった文は個人の新規欄に出さない', !paint(null));
    await blank('team');
    state.sessions = [{ ...a, id: 'old-team' }];
    await switchTo('old-team');
    const oldTeam = paint('old-team');
    t.ok('旧版で作成要求と会話が残った文はその会話で再送できる', oldTeam?.text === legacy.prompt && oldTeam.act.retry);
    await oldTeam?.act.retry();
    reload();
    t.ok('旧版の文を元の会話へ一度だけ届けて片付ける', sends().length === 1 && sends()[0].args.sessionId === 'old-team'
      && sends()[0].args.prompt === legacy.prompt && sends()[0].args.messageId === legacy.messageId
      && !calls.some(c => c.command === 'newSession') && !paint('old-team'));
    for (const [before, after] of [
      ['loading', 'loading'], ['unavailable', 'unavailable'], ['unreachable', 'unreachable'],
      ['loading', 'ready'], ['ready', 'unreachable'], ['ready', 'switch'], ['team', 'switch'],
    ]) {
      storage.delete('pleiad-message-receipts');
      reload();
      availability = before === 'team' ? 'ready' : before;
      await blank(before === 'team' ? 'team' : null);
      const label = before + ' → ' + after;
      type(label);
      const send = context.submit();
      await settle();
      availability = after === 'switch' ? 'ready' : after;
      if (after === 'switch') workspace = workspace ? null : 'team';
      changed();
      await reply('newSession', { sessionId: label });
      await reply('watchSession', { empty: true });
      await send;
      const creates = calls.filter(c => c.command === 'newSession');
      const expected = before === 'team' ? 'team' : before === 'ready' ? null : undefined;
      t.ok('PC の初回送信は書いた先にだけ会話と本文が届く ' + label,
        creates.length === 1 && creates[0].args.workspaceId === expected
        && sends().length === 1 && sends()[0].args.prompt === label && sends()[0].args.sessionId === label);
    }
    storage.delete('pleiad-message-receipts');
    reload();
    availability = 'unavailable';
    await blank(null);
    const lostId = await fail('offline');
    reload();
    const unconfirmed = context.receiptFor(null);
    t.ok('所属不明の印を保存し、読めない間は新規欄で再送できる', unconfirmed?.workspaceId === 'unknown' && paint(null)?.act.retry);
    availability = 'ready';
    await blank(null);
    const copy = paint(null);
    t.ok('所属が読めた後は個人の新規欄でコピーと取り消しだけ', copy?.text === 'offline' && copy.act.copy && copy.act.cancel && !copy.act.retry);
    type('online');
    const online = context.submit();
    await reply('newSession', { sessionId: 'online' });
    await reply('watchSession', { empty: true });
    await online;
    t.ok('所属不明の文があっても個人の新規送信を止めない', sends().length === 1 && sends()[0].args.prompt === 'online');
    await blank('team');
    state.sessions = [{ ...a, id: 'offline-row', creationRequestId: lostId }, a];
    t.ok('組織の新規欄と無関係な行には所属不明の文を出さない', !paint(null) && !paint(a.id));
    await switchTo('offline-row');
    const offline = paint('offline-row');
    t.ok('所属不明でも作成要求の一致した行で再送できる', offline?.text === 'offline' && offline.act.retry && !sends().length);
    await offline?.act.retry();
    t.ok('所属不明の文は一致した会話へ一度だけ再送する', sends().length === 1 && sends()[0].args.sessionId === 'offline-row'
      && !calls.some(c => c.command === 'newSession') && !paint('offline-row'));
    storage.set('pleiad-message-receipts', JSON.stringify([[blankKey(unconfirmed.hostId, unconfirmed.workspaceId),
      { ...unconfirmed, sessionId: 'offline-row' }]]));
    reload();
    await blank(null);
    t.ok('所属不明でも会話が決まった文はその会話だけに出す', !paint(null) && paint('offline-row')?.act.retry);

    const planned = [];
    context.applyNewChildHosts = async () => {};
    context.schedules = createConversationSchedules({ hostFor: id => id ? context.hostOfSession(id) : context.mainHostId() });
    context.limitOp = async (op, args) => { if (op === 'sessions.scheduleSend') planned.push(args); };
    context.uploadBlockReason = uploadBlockReason;
    reload();
    const sendFirst = async (sessionId, at) => {
      const sending = context.submit(at ? { at } : {});
      await reply('newSession', { sessionId });
      await reply('watchSession', { empty: true });
      await sending;
    };
    for (const browser of [false, true]) for (const otherHost of [false, true]) {
      const label = `${browser ? 'ブラウザー' : 'PC'}・${otherHost ? '別ホスト' : '同じホスト'}`;
      const open = async team => {
        context.mainHostId = () => team && otherHost ? 'hostbzzzzzzzzzzzzzzq4kuqxt' : 'hostlocalzzzzzzzzzzuqtvcue';
        context.sessionHost = context.hostOfSession = context.mainHostId;
        context.plusHost = browser ? { status: { tenant: team ? { id: 'team' } : { id: 'mine', own: true } } } : null;
        await blank(team ? 'team' : null);
      };
      await open(false);
      const at = Date.now() + 600000;
      type('later');
      const id = 'planned-' + planned.length;
      await sendFirst(id, at);
      t.ok(label + '・時刻を決めると作成した会話に予約する', planned.at(-1)?.sessionId === id && planned.at(-1).at === at);
      await open(true);
      t.ok(label + '・組織の新規欄に時刻は残らない', !context.schedules.armed(null));
      type('draft');
      const originalHost = context.mainHostId();
      const uploadingFile = context.attachFiles(['one.txt', 'two.txt'].map(name => ({ name, size: 4, type: 'text/plain' })));
      await open(false);
      const blocked = context.uploadsHere().length;
      uploading.at(-1).res({ path: 'one.txt', kind: 'file' });
      await settle();
      t.ok(label + '・順番待ちの添付も元のホストへ送る', uploading.at(-1).o.hostId === originalHost);
      uploading.at(-1).res({ path: 'two.txt', kind: 'file' });
      await uploadingFile;
      t.ok(label + '・個人の新規欄に組織の添付を出さない', !blocked && !state.attached.length);
      type('now');
      const before = planned.length;
      await sendFirst('now-' + id);
      t.ok(label + '・個人からは予約せずに送る', planned.length === before && sends().length === 1);
      t.ok(label + '・個人からは添付なしで本文だけ送る', sends().length === 1
        && sends()[0].args.prompt === 'now' && !sends()[0].args.attachments?.length);
      // 送信で作られた会話から新規欄へ戻して、再び新規欄同士を切り替える。
      await context.startNew({ lazy: true });
      await open(true);
      t.ok(label + '・組織に戻ると元の文と添付が戻る', prompt.value === 'draft' && state.attached.map(a => a.path).join() === 'one.txt,two.txt');
      prompt.value = '';
      state.attached = [];
      context.saveDraftSoon();
      await open(false);
      const pendingFile = context.attachFiles([{ name: 'pending.txt', size: 1, type: 'text/plain' }]);
      await open(true);
      type('team');
      await sendFirst('team-' + id);
      t.ok(label + '・個人のアップロード中も組織から即時送信できる', sends().length === 1 && sends()[0].args.prompt === 'team');
      uploading.at(-1).res({ path: 'pending.txt', kind: 'file' });
      await pendingFile;
      await context.startNew({ lazy: true });
      await open(false);
      t.ok(label + '・組織で作った会話に引き継がず個人の新規欄に添付だけ戻る',
        !prompt.value && state.attached.length === 1 && state.attached[0].path === 'pending.txt');
      state.attached = [];
      context.saveDraftSoon();
    }

    context.plusHost = null;
    const firstHost = context.mainHostId(), secondHost = 'hostbzzzzzzzzzzzzzzq4kuqxt';
    const bookKey = 'pleiad-blank-drafts-v1';
    const attach = () => context.attachFiles([{ name: 'file.txt', size: 1, type: 'text/plain' }]);
    const chips = new Set();
    context.composerEditor = editor({
      insertAttachment: ({ pid }) => { chips.add(pid); return 'inserted'; },
      hasAttachment: key => chips.has(key.slice(2)), updatePending: noop,
      resolvePending: pid => chips.delete(pid),
      restoreDraft: text => { prompt.value = text; chips.clear(); }, placeAtEnd: noop,
    });
    context.chatAttach.bind(context.composerEditor, prompt);
    context.renderAttached = () => context.chatAttach.placeTail();
    const moving = attach();
    context.mainHostId = () => secondHost;
    t.ok('同じ欄で送り先だけ替えたら札がある間は送信を待つ', chips.size === 1 && Boolean(context.uploadBlockReason()));
    uploading.at(-1).res({ path: 'moving.txt', kind: 'file' });
    await moving;
    t.ok('送り先を替えた欄に届いた添付が入る', !chips.size && state.attached[0]?.path === 'moving.txt' && !context.uploadBlockReason());
    state.attached = [];
    context.saveDraftSoon();
    context.mainHostId = () => firstHost;
    await blank(null);
    const file = attach();
    context.mainHostId = () => secondHost;
    context.selectBlankHost(secondHost);
    context.loadDraft();
    t.ok('同じワークスペースで別ホストの新規欄を開いたら前の添付は送信を止めない', !chips.size && !context.uploadBlockReason());
    await blank('team');
    // 別ホストで書いた本文がすでに預けてある場合。
    const book = JSON.parse(storage.get(bookKey));
    book.parked[''] = { text: 'second', hostId: secondHost, attached: [] };
    storage.set(bookKey, JSON.stringify(book));
    uploading.at(-1).res({ path: 'file.txt', kind: 'file' });
    await file;
    const savedHost = JSON.parse(storage.get(bookKey)).parked[''].hostId;
    await blank(null);
    t.ok('預けてあった別ホストの本文に添付を混ぜず、ホストも変えない',
      prompt.value === 'second' && !state.attached.length && savedHost === secondHost);
    prompt.value = '';
    context.saveDraftSoon();
    context.flushDraft();
    context.mainHostId = () => firstHost;
    context.selectBlankHost(firstHost);
    t.ok('添付を置いたホストに戻ると添付だけを使える', !prompt.value && state.attached[0]?.path === 'file.txt');

    state.attached = [];
    context.saveDraftSoon();
    await blank('team');
    context.plusHost = { status: {} };
    const starting = attach();
    context.plusHost.status.tenant = { id: 'team' };
    const waitingForFile = Boolean(context.uploadBlockReason());
    uploading.at(-1).res({ path: 'starting.txt', kind: 'file' });
    await starting;
    t.ok('起動時に所属が未定の添付は組織が読めても今の欄で待って受け取る',
      waitingForFile && !chips.size && state.attached[0]?.path === 'starting.txt');
    state.attached = [];
    context.saveDraftSoon();

    const status = { tenant: { id: 'team' }, freshCloud: true, host: { id: 'cloud:new' } };
    context.plusHost.status = status;
    context.mainHostId = () => context.plusHost.status.host.id;
    const pair = () => context.attachFiles(['first.txt', 'next.txt'].map(name => ({ name, size: 1, type: 'text/plain' })));
    let finishWake, wakes = 0;
    const waking = { state: 'cloud-stopped', cloud: true, wake: () => new Promise(resolve => { finishWake = resolve; }) };
    context.hostConnections = { hostConnection: () => { wakes++; return waking; } };
    const beforeWake = uploading.length;
    const leaving = pair();
    context.plusHost.status = { ...status, tenant: { id: 'mine', own: true } };
    await blank(null);
    waking.state = 'ready';
    finishWake();
    await settle();
    await leaving;
    t.ok('クラウド起動中に切り替えた先の仮 ID に順番待ちを送らない', wakes === 1 && uploading.length === beforeWake && !context.uploadBlockReason());
    context.uploads.clear();
    context.plusHost.status = status;
    await blank('team');
    const cloud = { state: 'cloud-stopped', cloud: true, async wake() {
      status.host = { id: firstHost };
      status.freshCloud = false;
      cloud.state = 'ready';
    } };
    context.hostConnections = { hostConnection: () => cloud };
    const files = pair();
    await settle();
    t.ok('初回クラウドの実 ID が決まっても両方の札が送信を止める',
      uploading.at(-1).o.hostId === firstHost && chips.size === 2 && context.uploadsHere().length === 2 && Boolean(context.uploadBlockReason()));
    uploading.at(-1).res({ path: 'first.txt', kind: 'file' });
    await settle();
    t.ok('初回クラウドの順番待ちも実 ID へ送る', uploading.at(-1).o.hostId === firstHost && state.attached[0]?.path === 'first.txt');
    context.adoptUploads('cloud-session');
    state.current = 'cloud-session';
    t.ok('初回クラウドで作った会話に残りの札を引き継ぐ', context.uploadsHere()[0]?.owner === state.current && Boolean(context.uploadBlockReason()));
    uploading.at(-1).res({ path: 'next.txt', kind: 'file' });
    await files;
    t.ok('クラウドの会話に両方届くまで待つ', !chips.size && !context.uploadBlockReason() && state.attached.map(a => a.path).join() === 'first.txt,next.txt');
    context.plusHost = null;
    context.mainHostId = () => firstHost;
    await blank(null);
    const failing = attach();
    const pid = context.uploadsHere()[0].id;
    await blank('team');
    const { setItem } = context.storage;
    context.storage.setItem = (key, value) => {
      if (key === bookKey) throw new Error('disk full');
      setItem(key, value);
    };
    uploading.at(-1).res({ path: 'failed.txt', kind: 'file' });
    await failing;
    context.storage.setItem = setItem;
    t.ok('預け先への保存失敗は切り替え先に表示しない', !chips.has(pid) && !context.uploadBlockReason());
    await blank(null);
    const chip = context.chatAttach.editorOptions.pending(pid);
    t.ok('元の欄に戻ると保存に失敗した札に理由が出る', chips.has(pid) && chip?.state === 'failed' && chip.error === 'disk full' && Boolean(context.uploadBlockReason()));
  }
  mainView.dispose();
});
