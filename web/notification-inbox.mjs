import { t } from './i18n.mjs';
import { relTime } from './dom.mjs';
import { requestTodoReveal } from './todo-reveal.mjs';
// 通知ボタンと通知の一覧（承認済み 2026-10-06。docs/design-system.md「通知の一覧」）。
// 脇の頭（ロゴの右）のベル → 浮く面（広い幅はポップ、700px 以下は下からのシート）。サーバーの notifications.*（core/ops/notifications.mjs）を読む。
//
//   ベル … 未読があれば右上に件数。あなた待ちが（未読で）あれば ◆ を前に付ける。件数はベルの名前（aria-label）にも入れる
//   面   … 絞り込み（すべて | あなた待ち | @あなた）と［すべて既読］。行 = 左に未読の青い丸・種類の記号（◆ あなた待ち・✕ 失敗・✓ 完了・@ メンション・電話 通話の始まり）・
//          1 行目に何が起きたか・2 行目に場所と時刻。決着したあなた待ちは ◇ と「承認済み」などを弱く出す。空は「新しい通知はありません」
//   行を押す／Enter … 面を閉じ、通知先（会話とその発言、またはチャンネル・スレッド・投稿）を開く（open(target)。着いた発言・投稿の強調は開く側）
//   キー … ベルで Enter → 面（一覧に焦点）、↑↓ で行、Home / End、Enter で飛ぶ、Esc で閉じてベルへ戻る。面の外を押しても閉じる
//
// 件数は notificationsChanged（{ unread, waiting }）で動かす。一覧は開いたときと、開いている間の変化で読み直す（件数だけのときは読まない）。
// 文の組み立て（describeNotification）と件数の印（badgeState）は DOM を持たない関数で、tests/unit/notification-inbox-ui.mjs が見る。

const COUNT_CAP = 99;

// i18n-dynamic: inbox.line.
// i18n-dynamic: inbox.outcome.
// i18n-dynamic: inbox.filter.
/** 通知 1 件の見せ方。titleOf(sessionId) は今の会話の題（無ければ控えの題）
 * @param {import('./ui/data/notification-inbox.mjs').InboxItem} n
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {(sessionId: string) => string} titleOf
 */
export function describeNotification(n, t, titleOf = () => '') {
  const live = n.target?.sessionId ? titleOf(n.target.sessionId) : '';
  const title = live || n.title || '';
  const name = n.actor?.name || '';
  const open = n.kind === 'wait' && n.resolvedAt == null;
  // 新しい PC が同期の鍵を待っている（承認は鍵を持つ PC の設定 › 設定同期で）
  if (n.kind === 'wait' && n.ask === 'syncApproval') {
    const count = Number.isFinite(n.count) ? n.count : 1;
    const line = count === 1 && n.title ? t('inbox.line.syncApproval.named', { name: n.title }) : t('inbox.line.syncApproval.plain', { count });
    return { icon: 'wait', line, place: t('inbox.place.sync'), outcome: '', open: true };
  }
  // ほかの PC が同期のリセットを頼んでいる（止めるのは今の鍵を持つ PC の設定 › 設定同期で）
  if (n.kind === 'wait' && n.ask === 'syncRecovery') {
    const line = n.title ? t('inbox.line.syncRecovery.named', { name: n.title }) : t('inbox.line.syncRecovery.plain');
    return { icon: 'wait', line, place: t('inbox.place.sync'), outcome: '', open: true };
  }
  // ほかの PC が前の鍵では確かめられない新しい鍵で始め直した（受け取るかは設定 › 設定同期で選ぶ）
  if (n.kind === 'wait' && n.ask === 'syncRestarted') {
    const line = n.title ? t('inbox.line.syncRestarted.named', { name: n.title }) : t('inbox.line.syncRestarted.plain');
    return { icon: 'wait', line, place: t('inbox.place.sync'), outcome: '', open: true };
  }
  // 夜の記憶の整理が止まった（title は理由。直すのは設定 › bot で、記憶に使うエージェントを選び直す）
  if (n.kind === 'wait' && n.ask === 'memoryHalt') {
    const line = n.title ? t('inbox.line.memoryHalt.named', { reason: n.title }) : t('inbox.line.memoryHalt.plain');
    return { icon: 'wait', line, place: t('inbox.place.memory'), outcome: '', open: true };
  }
  let line;
  // ToDo の人の返事待ち: 1 行目は項目の題をそのまま出す（題は core/notification-sources.mjs の syncTodoWaits が入れる）
  if (n.kind === 'wait' && n.ask === 'todo') line = n.todoTitle || t('inbox.line.todo.plain');
  else if (n.kind === 'wait') {
    const what = ['question', 'chrome', 'command', 'device'].includes(n.ask) ? n.ask : 'approval';
    // 端末の追加の許可待ちは、待っている端末の名前を出す（題に入れてある）
    const who = what === 'device' ? title : name;
    line = t(`inbox.line.${what}.${who ? 'named' : 'plain'}.${open ? 'open' : 'closed'}`, { name: who });
  } else if (n.kind === 'failed') {
    line = name ? t('inbox.line.failed.named', { name }) : title ? t('inbox.line.failed.titled', { title }) : t('inbox.line.failed.plain');
  } else if (n.kind === 'call') {
    // チャンネルの通話が始まった（C6）。押すとそのチャンネルを開く（頭の電話から入れる）
    line = t('inbox.line.call');
  } else if (n.kind === 'done') {
    if (n.target?.channelId && n.target.channelId !== 'home') line = t('notify.completed');
    else line = title ? t('inbox.line.done.titled', { title }) : t('inbox.line.done.plain');
  } else {
    line = name ? t('inbox.line.mention.named', { name }) : t('inbox.line.mention.plain');
  }
  // 場所: チャンネルのスレッドは「#チャンネル › スレッドの題」、一時チャット（会話・bot に話しかけたスレッド）は「一時チャット › 題」
  let place = '';
  if (n.target?.channelId && n.home) place = t('inbox.place.chat', { title: n.threadTitle || t('session.untitled') });
  else if (n.target?.channelId) {
    place = n.channelName
      ? (n.threadTitle ? t('inbox.place.thread', { channel: n.channelName, thread: n.threadTitle }) : t('inbox.place.channel', { channel: n.channelName }))
      : (n.threadTitle || '');
  } else if (n.target?.sessionId) place = t('inbox.place.chat', { title: title || t('session.untitled') });
  else if (n.target?.settings === 'remote') place = t('inbox.place.remote');
  // Chrome の操作待ちが済んだことは「承認済み」と言わない（承認ではない）。「…待っていました」だけで足りる。戻らないコマンドの決着も同じ
  const outcome = n.kind === 'wait' && n.outcome && !(n.ask === 'chrome' && n.outcome === 'allowed') && n.ask !== 'command' ? t(`inbox.outcome.${n.outcome}`) : '';
  const icon = n.kind === 'wait' ? (open ? 'wait' : 'closed') : n.kind;
  return { icon, line, place, outcome, open };
}

/**
 * ベルの印。waiting は開いているあなた待ちの数（サーバーの開いた待ちの一覧。入力欄の上の数と同じ元）。
 * 待ちがあれば ◆ とその数、無ければ未読の数（docs/design-system.md「あなた待ちの一覧」。モックの 08）
 */
export function badgeState({ unread = 0, waiting = 0 } = {}, t) {
  const n = Math.max(0, unread | 0);
  const w = Math.max(0, waiting | 0);
  const wait = w > 0;
  const shown = wait ? w : n;
  const text = shown > COUNT_CAP ? `${COUNT_CAP}+` : shown ? String(shown) : '';
  const label = wait ? (n ? t('inbox.bellWait', { n, w }) : t('inbox.bellWaiting', { w })) : !n ? t('inbox.bell') : t('inbox.bellUnread', { n });
  return { text, wait, label, show: Boolean(n || wait) };
}

/**
 * 行を押したときに開く先。同期の通知は設定 › 設定同期の面。
 * bot の完了・失敗は、返事のあるスレッド・DM（channelId・threadId・postId）を開く。
 */
export function notificationTarget(n) {
  const target = n?.target ?? {};
  if ((n?.kind === 'done' || n?.kind === 'failed') && target.channelId && target.channelId !== 'home') {
    const { sessionId, uuid, ...place } = target;
    return place;
  }
  return target;
}

export function mountClientNotificationInbox({
  uiStore, conversationSupport, openNotificationTarget, $, state, narrowView,
  createNotificationInbox, mountNotificationInbox,
}) {
  // 通知ボタンと通知の一覧（承認済み 2026-10-06。web/notification-inbox.mjs）。件数は notificationsChanged、一覧は notifications.list
  // ToDo の返事待ちの行は、会話・スレッドを開き終えたら、開いた先の ToDo にその項目を見せてもらう（web/todo-reveal.mjs）
  const openTarget = (target, notice) => {
    const opened = openNotificationTarget(target);
    const todo = notice?.ask === 'todo' ? notice.todo : null;
    if (todo?.id) void Promise.resolve(opened).then(ok => {
      if (ok) requestTodoReveal({ itemId: todo.id, scope: todo.scope ?? null, sessionId: target?.sessionId ?? null });
    });
    return opened;
  };
  const notificationInbox = createNotificationInbox({ store: uiStore,
    invoke: conversationSupport.invoke, openTarget });
  mountNotificationInbox({
    store: uiStore, actions: notificationInbox, bell: $('notifBell'), t, relTime,
    titleOf: id => { const title = state.sessions.find(s => s.id === id)?.title; return title && title !== '(no title)' ? title : ''; },
    narrow: narrowView, anchor: () => $('sidebar'),
  });

  return {
    notificationInbox,
  };
}
