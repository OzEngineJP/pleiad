// 組織のクラウドのホストが止まっている間、web/ から呼ぶ操作（op）をどう扱うかの分類。この表が唯一の持ち主で、
//   - 止まっていても読めるか（停止中の読み取り）  → canReadStoppedOp（web/stopped-cloud-read.mjs）
//   - 送ると起こしてから届けるか                  → wakesStopped（web/host-router.mjs の送り）
//   - 止まっている間は使えない（画面に出す文言）  → stoppedUnavailable（失敗に messageKey を付ける）
// を決める。web/ が呼ぶ op は、必ずこの 3 つのどれか 1 つに入れる（tests/unit/stopped-op-policy.mjs が、web/ の中の op の名前を
// 全部拾って落とす）。分類を忘れた op は、黙って失敗する代わりに CI で落ちる。
// web/ の生のファイルは core/ を読めない（印 risk は実行時に見えない）ので、印との突き合わせも同じ試験でする。
//   - 読み取り（read）に入れられるのは risk が read の op だけ
//   - 書く op（write・guarded・human-only）は、起こす（wake）か、使えない（unavailable）のどちらか
//
// 分け方の既定（迷ったらこう分けた。理由は docs/decisions にまとめず、ここに置く）
//   起こす       : 人が押した書き込み全部と、人が開いた画面の読み取り（ToDo・メモリ・通話のページ・メッセージ本文）
//   使えない     : 画面が裏で回す読み取り・更新（一覧の読み直し・通知の数・既読・下書き）は起こさない。起こすと、開いているだけで
//                  止まったクラウドが起きてしまう。裏の更新は「起動すると反映されます」、人が開く画面は「起動すると使えます」を出す
//   検索         : 打つたびに呼ぶので起こさない（サイドバーの検索は、止まったホストを「届いていない」と数える）

// 停止中でも、止まったクラウドの stopped-read から読める（読み方は web/stopped-cloud-read.mjs の stoppedOps）
const READ = [
  'channels.list', 'channels.get', 'channels.read', 'channels.people',
  'bots.list', 'statuses.list', 'statuses.renames',
];

// 送ると起こしてから届ける（人が押した書き込みと、人が開いた画面の読み取り）
const WAKE = [
  // チャンネル・投稿
  'channels.post', 'channels.resend', 'channels.branchThread', 'channels.update', 'channels.create', 'channels.direct',
  'channels.archive', 'channels.delete', 'channels.deleteChannel', 'channels.edit', 'channels.react', 'channels.schedulePost',
  'channels.setThreadPlace', 'channels.setThreadStatus', 'channels.setThreadTitle', 'channels.organizeThreads',
  'channels.nextActions', 'channels.withdrawPending', 'channels.deliveries',
  // bot・脳
  'bots.create', 'bots.update', 'bots.delete', 'bots.routing', 'bots.setMode', 'bots.setRouting', 'bots.wake',
  'brain.pause', 'brain.wakeCancel',
  // 会話
  'sessions.cancelSchedule', 'sessions.compact', 'sessions.scheduleSend', 'sessions.sendScheduledNow', 'sessions.setChildHosts',
  'sessions.messageBody',
  // ToDo（書き込みと、ToDo の画面を開く読み取り）
  'todos.add', 'todos.remove', 'todos.update', 'todoLists.create', 'todoBoards.create',
  'todoLists.catalog', 'todoBoards.catalog', 'todoBoards.read', 'todoBoards.targets',
  // メモリ・ルーティン・ステータス
  'memory.edit', 'memory.forget', 'memory.learnNow', 'memory.sortUndo', 'memory.unforget',
  'memory.list', 'memory.lastChanges', 'memory.learnStatus',
  'routines.create', 'routines.update', 'routines.pause', 'routines.resume', 'routines.run', 'routines.delete', 'routines.rotateSecret',
  'statuses.rename',
  // 通話（入る・呼ぶ・ページ）
  'call.join', 'call.invite', 'call.bot.add', 'call.bot.remove', 'call.setPagesPolicy', 'call.pagesPolicy',
  'callPages.save', 'callPages.info', 'call.transcript', 'call.ended',
  // 通知を消す・設定・接続先・鍵
  'notifications.dismiss',
  'settings.set', 'settings.reset', 'compatEndpoints.recheck', 'apiKeys.check',
  'accounts.login', 'accounts.cancel', 'accounts.setConnectors', 'accounts.refreshConnectors',
  'secrets.save', 'secrets.import', 'secrets.setUses', 'secrets.delete',
  'mcp.save', 'mcp.rename', 'mcp.delete',
  'context.savePleiadSkill', 'context.setPleiadSkill', 'context.deletePleiadSkill', 'context.repairDocAgents',
  'browser.useProfile',
  'plus.syncSetEnabled', 'plus.syncNow', 'plus.hostReregister', 'plus.syncApprove', 'plus.syncDeny', 'plus.syncAcceptRestart',
  'plus.syncRecoveryStop',
];

// 止まっている間は使えない。値は画面に出す文言の鍵（web/locales/*/ui.json）
const UNAVAILABLE = {
  // 人が開く画面: 起動すると使える
  'stopped.unavailable': [
    'accounts.list', 'apiKeys.list', 'app.cliSetup', 'bots.enabled', 'browser.chromeWindows', 'browser.listProfiles',
    'context.pleiadSkills', 'delegation.hostView', 'delegation.status', 'delegation.usageRefresh', 'git.changes', 'git.worktree',
    'plus.syncStatus', 'routines.get', 'routines.list', 'secrets.list', 'secrets.answerRequest', 'settings.get',
    'sessions.childHosts', 'sessions.get', 'sessions.schedules', 'sessions.sentMessages', 'sessions.subagentPage', 'sessions.subagents',
    'voice.status', 'workspace.get', 'channels.search', 'sessions.search', 'channels.stopThread', 'shell.skip',
    'browser.cancelDownload', 'call.leave', 'call.cancel', 'call.decline',
  ],
  // 画面が裏で回す読み取り・更新: 起動すると反映される（起こさない）
  'stopped.background': [
    'app.reportSlow', 'channels.markRead', 'channels.pending', 'channels.threads', 'channels.wakePreview', 'drafts.load', 'drafts.save',
    'notifications.count', 'notifications.list', 'notifications.markRead', 'notifications.waits',
    'call.bot.list', 'call.candidates', 'call.pending', 'call.rooms', 'call.snapshot', 'call.signal', 'call.state',
  ],
  // bot のページ・停止中の案内（既存の文言）
  'composer.place.cloudWake': ['bots.get', 'brain.view'],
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

/** op の分類（{ kind: 'read' | 'wake' | 'unavailable', messageKey? }）。分類の無い op は undefined */
export function stoppedPolicyOf(op) { return table.get(op); }
/** 分類の全体（試験用）: [op, 分類] */
export function stoppedPolicyEntries() { return [...table]; }
/** 止まっていても読める op（stopped-read が答える） */
export function readsWhileStopped(op) { return table.get(op)?.kind === 'read'; }
/** 送ると、止まったクラウドを起こしてから届ける op */
export function wakesStopped(op) { return table.get(op)?.kind === 'wake'; }
/** 止まっている間は使えない op の、画面に出す文言の鍵（それ以外は null） */
export function stoppedUnavailableKey(op) {
  const entry = table.get(op);
  return entry?.kind === 'unavailable' ? entry.messageKey : null;
}
