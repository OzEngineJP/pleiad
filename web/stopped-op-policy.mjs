// 組織のクラウドのホストが止まっている間、web/ から呼ぶ操作（op）をどう扱うかの分類。この表が唯一の持ち主で、
//   - 止まっていても読めるか（停止中の読み取り）  → canReadStoppedOp（web/stopped-cloud-read.mjs）
//   - 送ると起こしてから届けるか                  → wakesStopped（web/host-router.mjs の送り）
//   - 止まっている間は使えない（画面に出す文言）  → stoppedUnavailableKey（失敗に messageKey を付ける）
// を決める。分類は印（defineOp の risk）で決まるところは印に任せ、印で決まらない所だけこの表に書く。
//   - 書く op（write・guarded・human-only）: 既定は「起こして届ける」。表に書くのは「使えない」にするものだけ
//   - 読む op（read）: 人が開く読み取りか裏の読み取りかは印で決まらないので、全部この表に書く（読める・起こす・使えない）
// 読む op の載せ忘れは tests/lint-stopped-ops.mjs（tests/unit/stopped-op-policy.mjs）が、registry の画面の op と突き合わせて落とす。
// web/ の生のファイルは core/ を読めない（印は実行時に見えない）ので、表に無い op は「書く op」とみなして起こす。
// それが読む op でないことを、同じ試験が保つ。
//
// 分け方の既定（迷ったらこう分けた。理由は docs/decisions にまとめず、ここに置く）
//   起こす       : 人が押した書き込み全部と、人が開いた画面の読み取り（ToDo・メモリ・通話のページ・メッセージ本文）
//   使えない     : 画面が裏で回す読み取り・更新（一覧の読み直し・通知の数・既読・下書き）は起こさない。起こすと、開いているだけで
//                  止まったクラウドが起きてしまう。裏の更新は「起動すると反映されます」、人が開く画面は「起動すると使えます」を出す。
//                  止める・取り消す操作も使えない（止まっていれば、止める相手がいない）
//   検索         : 打つたびに呼ぶので起こさない（サイドバーの検索は、止まったホストを「届いていない」と数える）

// 停止中でも、止まったクラウドの stopped-read から読める（読み方は web/stopped-cloud-read.mjs の stoppedOps）
const READ = [
  'channels.list', 'channels.get', 'channels.read', 'channels.people',
  'bots.list', 'statuses.list', 'statuses.renames',
];

// 人が開く画面の読み取りは起こしてから読む（書く op は表に書かなくても起こす）
const WAKE = [
  'channels.deliveries', 'sessions.messageBody',
  // ToDo・メモリ
  'todos.list', 'todoLists.list', 'todoLists.catalog', 'todoBoards.catalog', 'todoBoards.read', 'todoBoards.targets',
  'memory.list', 'memory.lastChanges', 'memory.learnStatus', 'memory.coreFit',
  // 通話のページ
  'call.pagesPolicy', 'callPages.info', 'call.transcript', 'call.ended',
];

// 止まっている間は使えない。値は画面に出す文言の鍵（web/locales/*/ui.json）
const UNAVAILABLE = {
  // 人が開く画面・止める操作: 起動すると使える
  'stopped.unavailable': [
    'accounts.list', 'apiKeys.list', 'app.cliSetup', 'bots.enabled', 'browser.chromeWindows', 'browser.listProfiles',
    'context.pleiadSkills', 'delegation.hostView', 'delegation.status', 'delegation.usageRefresh', 'git.changes', 'git.worktree',
    'plus.syncStatus', 'routines.get', 'routines.list', 'secrets.list', 'secrets.answerRequest', 'settings.get',
    'sessions.childHosts', 'sessions.get', 'sessions.schedules', 'sessions.sentMessages', 'sessions.subagentPage', 'sessions.subagents',
    'voice.status', 'workspace.get', 'channels.search', 'sessions.search', 'channels.stopThread', 'shell.skip',
    'browser.cancelDownload', 'call.leave', 'call.cancel', 'call.decline',
    'sessions.read', 'sessions.suggestTitle', 'sessions.listMessages', 'sessions.lineage', 'sessions.readSubagent',
    'workspace.search', 'workspace.readPage', 'workspace.queryDatabase',
    'agents.list', 'agents.models', 'agents.modes', 'agents.efforts', 'settings.list', 'settings.schema',
    'delegation.instructions', 'delegation.routing', 'worktrees.check',
    'hooks.scan', 'hooks.read', 'hooks.session', 'hooks.list', 'hooks.readPly', 'hooks.unifyPreview', 'hooks.matrix',
    'mcp.nativeList', 'mcp.nativeRead', 'mcp.list', 'mcp.read',
    'context.settings', 'context.mcpMatrix', 'context.docMatrix', 'context.scopes', 'context.plyInstructions', 'context.session',
    'context.diff', 'context.scan', 'context.skills', 'context.agentMcp', 'context.nativeInstructions', 'context.findings',
    'endpoints.list', 'git.diff', 'git.history', 'git.commit', 'git.worktrees', 'git.prs', 'files.listDirs', 'memory.search',
    // 止める・取り消す（止まっていれば、止める相手がいない）
    'sessions.abort', 'sessions.cancelCompaction', 'delegation.taskCancel', 'computer.stop', 'shell.stop',
    'sessions.stopBackground', 'browser.chromeStop', 'attachments.cancelImport',
  ],
  // 画面が裏で回す読み取り・更新: 起動すると反映される（起こさない）
  'stopped.background': [
    'app.reportSlow', 'channels.markRead', 'channels.pending', 'channels.threads', 'channels.wakePreview', 'drafts.load', 'drafts.save',
    'notifications.count', 'notifications.list', 'notifications.markRead', 'notifications.waits',
    'call.bot.list', 'call.candidates', 'call.pending', 'call.rooms', 'call.snapshot', 'call.signal', 'call.state',
    'sessions.markRead',
    'app.status', 'app.running', 'sessions.roots', 'sessions.list', 'sessions.background', 'sessions.changes',
    'plus.status', 'remote.status', 'notify.status', 'git.status', 'browser.chromeStatus', 'browser.listDownloads',
    'delegation.tasks', 'delegation.usage', 'agents.authStatus', 'mcp.authStatus', 'memory.sortStatus', 'brain.wakeList',
    'todos.checkLinks', 'todoLists.checkLinks', 'workspace.listWorkspaces',
  ],
  // bot のページ・停止中の案内（既存の文言）
  'composer.place.cloudWake': ['bots.get', 'brain.view'],
};

// 同じ op を「裏で回す形」と「人が押す・開く形」で呼び分けるもの。裏の形（引数で見分ける）だけ起こさない。
// 人が押す形（uid つきで DM を開く・候補を採る・修復でない改名）は、表に無い書く op と同じく起こしてから届ける。
// 読む op は、人が開く形が WAKE に入っているものだけ。裏の形は起こさず、パネルを開いたときの読み取りは今までどおり起こす。
//   op                     裏の形（when が true）
//   channels.direct        uid なし = 開いたときの候補の一覧（DM は開かない）
//   channels.nextActions   consumeId なし = スレッドを開いたときの次の候補の読み直し
//   statuses.rename        repair: true = 届かなかったホストへの旧名の修復
//   todos.list             countsOnly: true = パネルを閉じたまま件数だけ読む形（開けば全件を読む）
//   todoLists.list         countsOnly: true = 同上（独立の ToDo リスト）
// field は見分けに使う引数の名前（lint が、その op の入力にあることを registry と突き合わせる）
const BACKGROUND_FORMS = {
  'channels.direct': { field: 'uid', when: (args) => !args?.uid },
  'channels.nextActions': { field: 'consumeId', when: (args) => !args?.consumeId },
  'statuses.rename': { field: 'repair', when: (args) => args?.repair === true },
  'todos.list': { field: 'countsOnly', when: (args) => args?.countsOnly === true },
  'todoLists.list': { field: 'countsOnly', when: (args) => args?.countsOnly === true },
};

const table = new Map();
const put = (op, entry) => {
  if (table.has(op)) throw new Error(`stopped-op-policy: ${op} is classified twice`);
  table.set(op, entry);
};
for (const op of READ) put(op, { kind: 'read' });
for (const op of WAKE) put(op, { kind: 'wake' });
for (const [messageKey, ops] of Object.entries(UNAVAILABLE)) for (const op of ops) put(op, { kind: 'unavailable', messageKey });
// 文言の鍵は組み立てずに、上の表に書いたものだけを使う（lint-i18n が使用済みとみなす）
// i18n-dynamic: stopped.

/** 表に書いた op の分類（{ kind: 'read' | 'wake' | 'unavailable', messageKey? }）。表に無い op は undefined（書く op 扱い） */
export function stoppedPolicyOf(op) { return table.get(op); }
/** 表の全体（試験用）: [op, 分類] */
export function stoppedPolicyEntries() { return [...table]; }
/** 止まっていても読める op（stopped-read が答える） */
export function readsWhileStopped(op) { return table.get(op)?.kind === 'read'; }
/** 書く op の裏の形の一覧（試験用）: [op, { field, when }] */
export function backgroundFormEntries() { return Object.entries(BACKGROUND_FORMS); }
const isBackgroundForm = (op, args) => BACKGROUND_FORMS[op]?.when(args) === true;
/** 送ると、止まったクラウドを起こしてから届ける op（表に無い op は書く op とみなして起こす。裏の形は起こさない） */
export function wakesStopped(op, args) {
  if (isBackgroundForm(op, args)) return false;
  const entry = table.get(op);
  return entry ? entry.kind === 'wake' : true;
}
/** 止まっている間は使えない op の、画面に出す文言の鍵（それ以外は null） */
export function stoppedUnavailableKey(op, args) {
  if (isBackgroundForm(op, args)) return 'stopped.background';
  const entry = table.get(op);
  return entry?.kind === 'unavailable' ? entry.messageKey : null;
}
