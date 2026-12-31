import { t } from './i18n.mjs';
import { relTime } from './dom.mjs';
import { requestTodoReveal } from './todo-reveal.mjs';
import { placeLabel } from './workspace-hosts.mjs';
// 通知の画面（承認済み 2026-10-06 の一覧を、左のアイコンの列の 1 画面へ昇格）。
// 左の列のアイコン「通知」→ 左に一覧（検索・絞り込み・未読のみ・すべて既読）、右に通知先（会話・スレッド・承認）の 2 面。
// サーバーの notifications.*（core/ops/notifications.mjs）を読む。未読の元は core/read-marks.mjs の 1 つで、この画面は未読を数えない。
//
//   行 … 左に未読の青い丸・1 行目の頭に種類の記号（◆ あなた待ち・✕ 失敗・✓ 完了・@ メンション・電話 通話の始まり・! 無人の実行の問題報告）・1 行目に何が起きたか・
//        2 行目に場所と「決着 · 時刻」。決着したあなた待ちは ◇ と「承認済み」などを弱く出す
//   行を押す／Enter … 既読にして、通知先を右の面に開く（open(target)）。左の一覧は残る。狭い幅は一覧を閉じて通知先を見せる
//   印 … 左のアイコンの列と、狭い幅の ≡ に、あなた待ち（◆）か未読（青い丸）。件数は出さない
//
// 件数は notificationsChanged（{ unread, waiting }）で動かす。一覧は画面が出ている間だけ読む（web/ui/data/notification-inbox.mjs）。
// 文の組み立て（describeNotification）は DOM を持たない関数で、tests/unit/notification-inbox-ui.mjs が見る。

// i18n-dynamic: inbox.line.
// i18n-dynamic: inbox.outcome.
// i18n-dynamic: inbox.report.
// i18n-dynamic: inbox.filter.
/** 通知 1 件の見せ方。titleOf(sessionId) は今の会話の題（無ければ控えの題）。
 * ほかのホストの行（n.hostId）は、場所の頭にそのホストの名前を付ける（一覧の行と同じ「ホスト名 / 場所」）。hostNameOf を渡さなければ付けない
 * @param {import('./ui/data/notification-inbox.mjs').InboxItem & { hostId?: string }} n
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {(sessionId: string) => string} titleOf
 * @param {(hostId: string) => string | null | undefined} [hostNameOf]
 */
export function describeNotification(n, t, titleOf = () => '', hostNameOf = () => null) {
  const description = describeOwn(n, t, titleOf);
  const hostName = n.hostId ? hostNameOf(n.hostId) : null;
  if (!hostName) return description;
  return { ...description, place: description.place ? placeLabel({ hostName, folderName: description.place }) : hostName };
}

/** ホストを問わない見せ方 */
function describeOwn(n, t, titleOf) {
  const live = !n.hostId && n.target?.sessionId ? titleOf(n.target.sessionId) : '';
  const title = live || n.title || '';
  const name = n.actor?.name || '';
  const open = n.kind === 'wait' && n.resolvedAt == null;
  // 新しい PC が同期の鍵を待っている（承認は鍵を持つ PC の設定 › Pleiad Plus で）
  if (n.kind === 'wait' && n.ask === 'syncApproval') {
    const count = Number.isFinite(n.count) ? n.count : 1;
    const line = count === 1 && n.title ? t('inbox.line.syncApproval.named', { name: n.title }) : t('inbox.line.syncApproval.plain', { count });
    return { icon: 'wait', line, place: t('inbox.place.sync'), outcome: '', open: true };
  }
  // ほかの PC が同期のリセットを頼んでいる（止めるのは今の鍵を持つ PC の設定 › Pleiad Plus で）
  if (n.kind === 'wait' && n.ask === 'syncRecovery') {
    const line = n.title ? t('inbox.line.syncRecovery.named', { name: n.title }) : t('inbox.line.syncRecovery.plain');
    return { icon: 'wait', line, place: t('inbox.place.sync'), outcome: '', open: true };
  }
  // ほかの PC が前の鍵では確かめられない新しい鍵で始め直した（受け取るかは設定 › Pleiad Plus で選ぶ）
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
  } else if (n.kind === 'failed' && n.login) {
    // 接続先のログイン切れ（1 接続先に 1 行）。1 行目は「〇〇 のログインが切れました」、2 行目に止まった件数・切り替えた先・ログインし直したか
    line = t(n.login.verification ? 'inbox.line.loginExpired.verificationTitle' : 'inbox.line.loginExpired.title', { name: n.login.name || '' });
    const sub = n.login.reloggedIn ? t('inbox.line.loginExpired.reloggedIn')
      : n.login.stopped > 0 ? t('inbox.line.loginExpired.stopped', { count: n.login.stopped })
      : n.login.switchedTo ? t('inbox.line.loginExpired.switched', { name: n.login.switchedTo }) : '';
    return { icon: 'warn', line, place: sub, outcome: '', open: false };
  } else if (n.kind === 'failed') {
    line = name ? t('inbox.line.failed.named', { name }) : title ? t('inbox.line.failed.titled', { title }) : t('inbox.line.failed.plain');
  } else if (n.kind === 'report') {
    // 無人の実行が種類付きで残した問題（notifications.report）。題は報告の一言、同じ問題の繰り返しは回数を添える
    const category = t(`inbox.report.${n.problem || 'other'}`);
    line = Number.isFinite(n.count) && n.count > 1
      ? t('inbox.line.report.many', { category, title: n.title || '', count: n.count })
      : t('inbox.line.report.once', { category, title: n.title || '' });
  } else if (n.kind === 'call') {
    // チャンネルの通話が始まった（C6）。押すとそのチャンネルを開く（頭の電話から入れる）
    line = n.event === 'missed' ? t('channels:call.history.missed', { name: n.from?.name ?? '' }) : t('inbox.line.call');
  } else if (n.kind === 'done') {
    if (n.reply) line = t('inbox.line.reply', { name, excerpt: n.excerpt ?? '' });
    else if (n.target?.channelId && n.target.channelId !== 'home') line = t('notify.completed');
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
  const icon = n.kind === 'wait' ? (open ? 'wait' : 'closed') : n.kind === 'done' && n.reply ? 'reply' : n.kind;
  return { icon, line, place, outcome, open };
}

/**
 * 行を押したときに開く先。同期の通知は設定 › Pleiad Plusの面。
 * bot の完了・失敗は、返事のあるスレッド・DM（channelId・threadId・postId）を開く。
 */
export function notificationTarget(n) {
  const target = n?.target ?? {};
  if (n?.kind === 'call' && n.event === 'missed' && n.room?.kind === 'channel' && target.postId) {
    return { ...target, threadId: target.postId };
  }
  if ((n?.kind === 'done' || n?.kind === 'failed' || n?.kind === 'report') && target.channelId && target.channelId !== 'home') {
    const { sessionId, uuid, ...place } = target;
    return place;
  }
  return target;
}

export function mountClientNotificationInbox({
  uiStore, invoke, openNotificationTarget, state, narrowView,
  createNotificationInbox, registerNotificationArea, hosts, invokeOn, hostName, conversationRows,
}) {
  // 通知の画面（web/ui/data/notification-inbox.mjs が件数と一覧、web/ui/conversation-support/NotificationList.tsx が左の一覧）
  // ToDo の返事待ちの行は、会話・スレッドを開き終えたら、開いた先の ToDo にその項目を見せてもらう（web/todo-reveal.mjs）
  const openTarget = (target, notice, options) => {
    const opened = openNotificationTarget(target, options);
    const todo = notice?.ask === 'todo' ? notice.todo : null;
    if (todo?.id) void Promise.resolve(opened).then(ok => {
      if (ok) requestTodoReveal({ itemId: todo.id, scope: todo.scope ?? null, sessionId: target?.sessionId ?? null });
    });
    return opened;
  };
  const notificationInbox = createNotificationInbox({ store: uiStore,
    invoke, openTarget, narrow: () => narrowView.matches, hosts, invokeOn });
  registerNotificationArea({
    store: uiStore, actions: notificationInbox, t, relTime, hostName,
    titleOf: id => { const title = conversationRows.find(id, '')?.title; return title && title !== '(no title)' ? title : ''; },
  });

  return {
    notificationInbox,
  };
}
