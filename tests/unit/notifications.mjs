import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { watchCurrentWorkspace, workspaceClaim } from '../../web/current-workspace.mjs';
import { createCompletionNotifications, mountNotificationNavigation } from '../../web/notifications.mjs';
import { createCompletionNotices, hasPendingChild } from '../../core/completion-notices.mjs';
import { channelNoticeAddress, channelNoticeId } from '../../web/view-address.mjs';
const { createDesktopNotifications, windowInFront } = createRequire(import.meta.url)('../../desktop/notifications.cjs');
export const name = 'notifications';
export const title = '完了と返事待ちの通知・保留・重複抑止';
// 偽のホストの実 ID（/^[a-z2-7]{26}$/）
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const HOST_C = 'hostczzzzzzzzzzzzzzbt5w52p';
export default async function(t) {
  t.ok('子の実行中と結果配送中は保留し、抑止済みは待たない',
    ['queued', 'running', 'cancelling'].every(status => hasPendingChild([{ status, notification: 'none' }]))
    && ['pending', 'delivering'].every(notification => hasPendingChild([{ status: 'completed', notification }]))
    && hasPendingChild([{ status: 'completed', notification: 'none' }])
    && !hasPendingChild([{ status: 'cancelled', notification: 'suppressed' }]));
  const previous = globalThis.document;
  const { workspaceId } = workspaceClaim();
  globalThis.document = { addEventListener() {} };
  try {
    for (const hostId of [undefined, HOST_B]) {
      const steps = [];
      const state = { status: 'ready', current: 'first', items: [{ id: 'first' }, { id: 'second' }] };
      const off = watchCurrentWorkspace({ getState: () => state, select(id) { steps.push(id); state.current = id; } });
      const request = async (_, args) => { steps.push(args.hostId, args.op); return { workspaceId: 'second' }; };
      try {
        const { notificationNavigation } = mountNotificationNavigation({
          transport: { request }, requestHost: request, narrowView: { matches: false },
          nativeNavigation: { open(target) { steps.push(target.threadId); return true; } },
        });
        await notificationNavigation.open({ channelId: 'channel', threadId: 'thread', hostId });
        t.ok('通知元で所有先を確かめ、切り替えてからスレッドを開く', steps[0] === hostId && steps.slice(1).join() === 'channels.get,second,thread', JSON.stringify(steps));
      } finally { off(); }
    }
  } finally {
    globalThis.document = previous;
    // 監視を外しても選択は残る。次の試験に通知先の組織を持ち越さない。
    watchCurrentWorkspace({ getState: () => ({ status: workspaceId === undefined ? 'loading' : 'ready', current: workspaceId }) })();
  }
  const events = [];
  const busy = { turn: false, preparing: false, child: false, delivery: false, background: false, connected: true };
  const completions = createCompletionNotices({
    busy: () => busy.turn || busy.preparing || busy.child || busy.delivery || busy.background,
    send: event => { if (!busy.connected) return false; events.push(event); return true; },
  });
  busy.child = true;
  completions.finished('parent', 'ok', 10);
  t.ok('子が ACTIVE の間は依頼元の完了を通知しない', events.length === 0);
  busy.child = false; busy.delivery = true;
  completions.changed();
  t.ok('結果配送中も通知を保留する', events.length === 0);
  busy.delivery = false; busy.turn = true;
  completions.changed();
  t.ok('結果を受け取ったターン中は通知しない', events.length === 0);
  busy.turn = false;
  completions.finished('parent', 'ok', 20);
  completions.changed();
  t.ok('結果を受け取ったターンの終わりで最新の完了を一度だけ知らせる', events.length === 1 && events[0].completedAt === 20);
  busy.child = true;
  completions.finished('cancelled', 'ok', 30);
  busy.child = false;
  completions.changed(); completions.changed();
  t.ok('キャンセルで結果が届かなくても落ち着いた時に一度だけ知らせる', events.length === 2 && events[1].sessionId === 'cancelled');
  busy.child = true;
  completions.finished('preparing', 'ok', 35);
  busy.preparing = true; busy.child = false;
  completions.changed('preparing');
  t.ok('新しいターンの準備中に子が終わっても通知しない', events.length === 2);
  busy.preparing = false; busy.turn = true;
  completions.changed('preparing');
  busy.turn = false;
  completions.finished('preparing', 'ok', 36);
  t.ok('新しいターンの終わりに保留分をまとめて一度だけ知らせる', events.length === 3 && events[2].completedAt === 36);
  busy.background = true;
  completions.finished('background', 'ok', 40);
  busy.background = false;
  completions.changed('background'); completions.changed('background');
  t.ok('ターン外のバックグラウンド終了で一度だけ知らせる', events.length === 4 && events[3].completedAt === 40);
  busy.connected = false;
  completions.finished('offline', 'ok', 50);
  busy.connected = true;
  completions.changed();
  t.ok('画面が離れていた完了は接続後に知らせる', events.length === 5 && events[4].sessionId === 'offline');
  completions.finished('bot-thread', 'ok', 60, { bot: 'thread' });
  t.ok('bot の会話の完了は、種類を bot に載せて画面へ渡す（画面が出し分ける）', events.length === 6 && events[5].bot === 'thread' && !('bot' in events[4]));

  const channelPost = { channelId: 'c_dev', threadId: 'p_thread', postId: 'p_reply', title: '依存の更新' };
  const botEvents = [], botReady = [];
  const botCompletions = createCompletionNotices({
    busy: () => busy.child || busy.delivery,
    prepareChannelPost: async (_id, post) => ({ ...post, completedAt: 90 }),
    ready: event => botReady.push(event),
    send: event => busy.connected && Boolean(botEvents.push(event)),
  });
  busy.child = true;
  botCompletions.finished('bot-thread', 'ok', 70, { bot: 'thread', channelPost, startedAt: 20 });
  botCompletions.changed();
  busy.child = false; busy.delivery = true;
  botCompletions.changed();
  t.ok('bot の親は最後の子とその結果の配送を待つ', botReady.length === 0 && botEvents.length === 0);
  busy.connected = false; busy.delivery = false;
  botCompletions.changed(); botCompletions.changed();
  await Promise.resolve();
  busy.connected = true;
  botCompletions.changed(); botCompletions.changed();
  t.ok('最後の子の後、保存した完了時刻と行き先で各通知を一度だけ出す',
    botReady.length === 1 && botEvents.length === 1 && botReady[0].startedAt === 20
    && botEvents[0].completedAt === 90 && botEvents[0].channelPost.postId === channelPost.postId);

  // ルーティンの notify: quietOf が true なら ready・send の出来事に quiet を載せる（届けること自体は止めない）。bot でない会話には聞かない
  const quietEvents = [], quietReady = [], asked = [];
  const quietCompletions = createCompletionNotices({
    busy: () => false,
    prepareChannelPost: async (_id, post) => ({ ...post, completedAt: 95 }),
    quietOf: async (id, info) => { asked.push([id, info.outcome, info.bot, info.channelPost?.postId ?? null]); if (id === 'broken') throw new Error('x'); return id === 'quiet-run'; },
    ready: event => quietReady.push(event),
    send: event => Boolean(quietEvents.push(event)),
  });
  quietCompletions.finished('quiet-run', 'ok', 80, { bot: 'routine', channelPost });
  quietCompletions.finished('loud-run', 'error', 81, { bot: 'routine' });
  quietCompletions.finished('broken', 'ok', 82, { bot: 'routine' });
  quietCompletions.finished('plain', 'ok', 83);
  await new Promise((resolve) => setImmediate(resolve));
  const quietOf = (id) => quietEvents.find((e) => e.sessionId === id);
  t.ok('quietOf: bot の会話だけに聞き（投稿の確定の後）、true なら ready・send に quiet: true。false・失敗なら quiet を載せない',
    asked.length === 3 && !asked.some(([id]) => id === 'plain') && asked.find(([id]) => id === 'quiet-run')[3] === channelPost.postId
    && quietOf('quiet-run')?.quiet === true && quietReady.find((e) => e.sessionId === 'quiet-run')?.quiet === true && quietOf('quiet-run').completedAt === 95
    && quietOf('loud-run') && !('quiet' in quietOf('loud-run')) && quietOf('broken') && !('quiet' in quietOf('broken')) && quietOf('plain') && !('quiet' in quietOf('plain')), JSON.stringify(quietEvents));

  // bot のスレッドで、前のターンの完了 A（子を待って保留）がある間に、次のターンが投稿 B を残して終わる（2026-12-09 の重複）。
  // server の endTurn はターンを手放す前に hold し、投稿の保存（onPostSaved）で finished を渡してから外す。
  // その間に会話が空いた合図（changed）が先に来ても A を出さず、B で置き換えて 1 回だけ知らせる
  const held = { child: false, turn: false };
  const heldPrepared = [], heldReady = [], heldEvents = [];
  const heldCompletions = createCompletionNotices({
    busy: () => held.child || held.turn,
    prepareChannelPost: async (_id, post) => { heldPrepared.push(post.postId); return { ...post, completedAt: post.postId === 'p_a' ? 110 : 130 }; },
    ready: event => heldReady.push(event),
    send: event => Boolean(heldEvents.push(event)),
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const postA = { channelId: 'c_dev', threadId: 'p_thread', postId: 'p_a' };
  const postB = { ...postA, postId: 'p_b' };
  held.child = true;
  heldCompletions.finished('thread', 'ok', 100, { bot: 'thread', channelPost: postA, startedAt: 10 });
  held.turn = true; held.child = false;
  heldCompletions.changed('thread');
  let release = heldCompletions.hold('thread');
  held.turn = false;
  heldCompletions.changed('thread'); heldCompletions.changed();
  await settle();
  t.ok('投稿待ちの印の間は、会話が空いた合図が先に来ても前のターンの完了を出さない', heldReady.length === 0 && heldEvents.length === 0 && heldPrepared.length === 0);
  heldCompletions.finished('thread', 'ok', 120, { bot: 'thread', channelPost: postB, startedAt: 90 });
  release();
  await settle();
  heldCompletions.changed('thread');
  await settle();
  t.ok('投稿の保存の後に外すと、新しい投稿で置き換えて 1 回だけ知らせる（行き先は新しい投稿・始まりは保留していたターン）',
    heldReady.length === 1 && heldEvents.length === 1 && heldReady[0].channelPost.postId === 'p_b' && heldReady[0].startedAt === 10
    && heldEvents[0].completedAt === 130 && heldPrepared.join() === 'p_b', JSON.stringify([heldReady, heldPrepared]));

  // onPostSaved が来ない道（止めた・やり直す・失敗）: 印は bot の後始末の終わりで外れ、保留していた A を 1 回だけ出す。印は残らない
  heldReady.length = 0; heldEvents.length = 0; heldPrepared.length = 0;
  held.child = true;
  heldCompletions.finished('thread', 'ok', 140, { bot: 'thread', channelPost: postA, startedAt: 20 });
  held.child = false;
  release = heldCompletions.hold('thread');
  heldCompletions.changed('thread');
  await settle();
  const whileHeld = heldReady.length;
  release(); release();
  await settle();
  heldCompletions.changed('thread');
  await settle();
  t.ok('投稿の保存の合図が来ずに外しても、保留していた完了を 1 回だけ出す（外すのは何度呼んでも 1 回）',
    whileHeld === 0 && heldReady.length === 1 && heldEvents.length === 1 && heldReady[0].channelPost.postId === 'p_a' && heldPrepared.join() === 'p_a');
  heldCompletions.finished('thread', 'error', 150, { bot: 'thread' });
  t.ok('外した後は印が残らない（次の完了はすぐ知らせる）', heldEvents.length === 2 && heldEvents[1].outcome === 'error');

  // 印を重ねたとき（同じ会話の 2 つのターンの後始末が重なる）は、全部外れるまで出さない
  const stacked = [];
  const stackedCompletions = createCompletionNotices({ busy: () => false, send: event => Boolean(stacked.push(event)) });
  const first = stackedCompletions.hold('chat'), second = stackedCompletions.hold('chat');
  stackedCompletions.finished('chat', 'ok', 160);
  first();
  const afterFirst = stacked.length;
  second();
  t.ok('重ねた印は全部外れてから 1 回だけ知らせる', afterFirst === 0 && stacked.length === 1 && stacked[0].completedAt === 160);

  const sent = [], opened = [];
  let requests = 0, click;
  class BrowserNotice {
    static permission = 'default';
    static requestPermission() { requests++; return Promise.resolve('denied'); }
    constructor(title, options) { this.title = title; this.options = options; sent.push(this); }
    close() { this.closed = true; }
  }
  const host = { Notification: BrowserNotice, focus() { this.focused = true; } };
  const alerts = createCompletionNotifications({ host, openSession: id => opened.push(id) });
  const end = { type: 'completionReady', sessionId: 'a', completedAt: 10 };
  alerts.requestPermission(); alerts.requestPermission();
  t.ok('通知許可はユーザー操作時に一度だけ要求', requests === 1);
  alerts.completed(end);
  t.ok('未許可なら通知しない', sent.length === 0);
  BrowserNotice.permission = 'granted';
  alerts.completed({ ...end, completedAt: 20 }, { title: '調査' });
  t.ok('落ち着いた完了は会話名付きで通知', sent.length === 1 && sent[0].options.body === '調査');
  sent[0].onclick();
  t.ok('クリックで通知を閉じ対象会話を開く', sent[0].closed && host.focused && opened.join() === 'a');
  alerts.completed({ ...end, completedAt: 20 });
  alerts.completed({ ...end, completedAt: 30 }, null, true);
  alerts.completed({ type: 'turnEnd', outcome: 'ok', sessionId: 'a', completedAt: 40 });
  t.ok('重複・履歴再生・通常の turnEnd は通知しない', sent.length === 1);
  alerts.completed({ ...end, sessionId: 'b', completedAt: 20 });
  alerts.completed({ ...end, completedAt: 60 });
  t.ok('他の会話と次の完了はそれぞれ通知', sent.length === 3);
  alerts.completed({ ...end, sessionId: 'd', completedAt: 70 }, { title: '子', delegation: { parentSessionId: 'a' } });
  t.ok('委譲された子の会話の完了は通知しない', sent.length === 3);
  const wait = { type: 'permission', kind: 'question', id: 'wait-1', sessionId: 'child', notifyReply: true, conversationTitle: '子の調査' };
  alerts.waiting(wait, null, true);
  alerts.waiting(wait);
  alerts.waiting(wait);
  t.ok('子の質問は再生せず初回だけ会話名付きで通知', sent.length === 4 && sent[3].options.body === '子の調査');
  sent[3].onclick();
  t.ok('返事待ち通知から子の会話を開く', opened.at(-1) === 'child');
  alerts.waiting({ ...wait, id: 'wait-2', kind: 'tool' });
  t.ok('次の承認は別の待ちとして通知', sent.length === 5);
  const native = [];
  const desktop = createCompletionNotifications({ host: { Notification: BrowserNotice, plyDesktop: {
    notifyCompletion: n => { native.push(n); return Promise.resolve(true); },
    onNotificationClick: fn => { click = fn; },
  } }, openSession: id => opened.push(id) });
  desktop.requestPermission(); desktop.completed(end); desktop.waiting(wait); click('native');
  t.ok('デスクトップ版はブラウザー許可を要求せず両通知をネイティブへ渡す', native.length === 2 && sent.length === 5 && requests === 1 && opened.at(-1) === 'native');
  let viewing = true;
  const channelAlerts = createCompletionNotifications({
    host, openSession: target => opened.push(channelNoticeAddress(target)),
    isViewing: address => viewing && address === channelNoticeId({ channelId: channelPost.channelId, threadId: channelPost.threadId }),
  });
  const previousNoticeCount = sent.length;
  channelAlerts.completed(botEvents[0]);
  viewing = false;
  channelAlerts.completed(botEvents[0]);
  t.ok('表示したままのスレッドでは PC 通知を抑え、離れても出し直さない', sent.length === previousNoticeCount);
  channelAlerts.completed({ ...botEvents[0], completedAt: 100 });
  sent.at(-1).onclick();
  t.ok('離れていればチャットと同じ題とスレッドの名前で通知し、押すと返信を開く',
    sent.length === previousNoticeCount + 1 && sent.at(-1).title === sent[0].title
    && sent.at(-1).options.body === channelPost.title && opened.at(-1)?.postId === channelPost.postId);
  const replyPost = { ...channelPost, excerpt: '依存を更新しました', actor: { kind: 'bot', name: 'Owl' } };
  channelAlerts.completed({ ...botEvents[0], channelPost: replyPost, completedAt: 101 });
  t.ok('bot の返信の完了は「bot 名: 投稿の書き出し」を題に、スレッドの名前を本文に出す。タグはスレッドで同じ',
    sent.at(-1).title === 'Owl：依存を更新しました' && sent.at(-1).options.body === channelPost.title
    && sent.at(-1).options.tag === 'ply:channel:c_dev:p_thread:', JSON.stringify(sent.at(-1)));
  channelAlerts.completed({ ...botEvents[0], channelPost: { ...replyPost, postId: 'p_reply2', excerpt: '直しました' }, completedAt: 102 });
  t.ok('同じスレッドの次の返信も同じタグで出る（ブラウザーが古い通知を置き換える）',
    sent.at(-1).options.tag === 'ply:channel:c_dev:p_thread:' && sent.at(-1).title === 'Owl：直しました');
  const botSession = { title: 'bot の作業', bot: { kind: 'thread', channelId: 'c_bot', threadId: 't_bot' } };
  channelAlerts.completed({ type: 'completionReady', sessionId: 's_bot', outcome: 'error', bot: 'thread', completedAt: 110 }, botSession);
  sent.at(-1).onclick();
  t.ok('投稿先の無い bot の失敗は、会話の bot 情報からスレッドへ向ける',
    opened.at(-1)?.channelId === 'c_bot' && opened.at(-1)?.threadId === 't_bot' && !opened.at(-1)?.postId);
  // ルーティンの実行（bot.kind: routine）も、bot のスレッドと同じ規則: 投稿が残った成功は出す・黙った成功は出さない・失敗は出す
  const routinePost = { channelId: 'c_ops', threadId: 'p_run', postId: 'p_summary', title: '今日のタスク' };
  const routineSession = { title: 'マネージャー', bot: { kind: 'routine', channelId: 'c_ops', threadId: 'p_run' } };
  const beforeRoutine = sent.length;
  channelAlerts.completed({ type: 'completionReady', sessionId: 's_run1', outcome: 'ok', bot: 'routine', completedAt: 120, channelPost: routinePost }, routineSession);
  sent.at(-1).onclick();
  t.ok('ルーティンが投稿を残して成功したら、PC に出し、押すとその実行のスレッドの投稿を開く',
    sent.length === beforeRoutine + 1 && sent.at(-1).options.body === routinePost.title
    && opened.at(-1)?.channelId === 'c_ops' && opened.at(-1)?.threadId === 'p_run' && opened.at(-1)?.postId === 'p_summary');
  channelAlerts.completed({ type: 'completionReady', sessionId: 's_run2', outcome: 'ok', bot: 'routine', completedAt: 130 },
    { ...routineSession, bot: { ...routineSession.bot, threadId: 'p_run2' } });
  t.ok('ルーティンが何も投稿せずに成功したら（投稿の行き先が無い）、PC に出さない', sent.length === beforeRoutine + 1);
  channelAlerts.completed({ type: 'completionReady', sessionId: 's_run3', outcome: 'error', bot: 'routine', completedAt: 140 },
    { ...routineSession, bot: { ...routineSession.bot, threadId: 'p_run3' } });
  t.ok('ルーティンの失敗は今までどおり PC に出る', sent.length === beforeRoutine + 2 && sent.at(-1).title !== sent[0].title);
  channelAlerts.completed({ type: 'completionReady', sessionId: 's_run4', outcome: 'error', bot: 'routine', completedAt: 150, quiet: true },
    { ...routineSession, bot: { ...routineSession.bot, threadId: 'p_run4' } });
  t.ok('ルーティンの通知の設定で止めた完了（quiet）は、失敗でも PC に出さない', sent.length === beforeRoutine + 2);
  channelAlerts.waiting({ type: 'permission', kind: 'tool', id: 'wait-bot', sessionId: 's_bot', notifyReply: true }, botSession);
  sent.at(-1).onclick();
  t.ok('bot の承認待ちも内部の会話でなくスレッドへ向ける', opened.at(-1)?.channelId === 'c_bot' && opened.at(-1)?.threadId === 't_bot');
  let unsupported = false, fail = false;
  const notices = [], calls = [];
  class NativeNotice extends EventEmitter {
    static isSupported() { return !unsupported; }
    constructor(options) { super(); this.options = options; notices.push(this); }
    show() { if (fail) throw Error('unavailable'); this.shown = true; }
    close() { this.closed = true; this.emit('close'); }
  }
  const notify = createDesktopNotifications({ Notification: NativeNotice, icon: 'icon.png', getWindow: () => ({
    isDestroyed: () => false, isMinimized: () => true,
    restore: () => calls.push('restore'), show: () => calls.push('show'), focus: () => calls.push('focus'),
    webContents: { send: (...args) => calls.push(args.join(':')) },
  }) });
  t.ok('OS通知を発行できる', notify(native[0]) && notices[0].shown);
  t.ok('ネイティブ側も重複を抑止', !notify(native[0]) && notices.length === 1);
  t.ok('返事待ちは完了と別に通知する', notify(native[1]) && notices.length === 2);
  t.ok('同じ承認のネイティブ通知も一度だけ', !notify(native[1]) && notices.length === 2);
  notices[0].emit('click');
  t.ok('最小化を解除して正しい会話へ戻す', calls.join() === 'restore,show,focus,pleiad:notification-click:a');
  calls.length = 0;
  t.ok('hostId 付きの通知も出る', notify({ ...native[0], completedAt: 20, hostId: HOST_B }));
  notices.at(-1).emit('click');
  t.ok('複数のホストの画面の通知は、押すと会話の id とホストの id の両方が画面に届く', calls.join() === `restore,show,focus,pleiad:notification-click:a:${HOST_B}`, calls.join());
  const collapse = 'channel:c_dev:p_thread';
  notify({ sessionId: `${collapse}:p1`, completedAt: 21, body: 'スレッド', title: 'Owl：1 件目', collapse });
  const firstReply = notices.at(-1);
  notify({ sessionId: `${collapse}:p2`, completedAt: 22, body: 'スレッド', title: 'Owl：2 件目', collapse });
  t.ok('ネイティブでも同じスレッドの返信は古い通知を閉じて置き換える', firstReply.closed && notices.at(-1).options.title === 'Owl：2 件目');
  unsupported = true;
  t.ok('OS未対応は安全に無視', !notify({ ...native[0], completedAt: 30 }));
  unsupported = false; fail = true;
  t.ok('OSエラーは会話処理に伝播させない', !notify({ ...native[0], completedAt: 30 }));
  t.ok('不正な通知データは受け付けない', !notify({}) && !notify(null));

  // 端末の追加の承認待ち: 「見ている」は窓が実際に前面で見えているときだけ。
  // 裏で起動して一度も前に出ていない窓は、画面の hasFocus も本体の isFocused も true になるので、デスクトップ版は本体が OS の前面の窓で決める
  const device = { id: 'req-1', name: 'Pixel' };
  const toNative = [];
  const desktopDevice = createCompletionNotifications({ host: { plyDesktop: { notifyCompletion: n => { toNative.push(n); return Promise.resolve(true); } } },
    openSession: () => {}, isFocused: () => true });
  desktopDevice.deviceWaiting(device);
  t.ok('デスクトップ版は画面の hasFocus で端末の承認待ちを止めず、本体へ渡す', toNative.length === 1 && toNative[0].kind === 'device');
  // 複数のホストの画面: 通知に hostId が載り、押したときの行き先にも渡る（hostId が無ければ今までどおり）
  {
    const sentToNative = [], opened2 = []; let clickListener = null;
    const j2 = (v) => JSON.stringify(v);
    const hostDesktop = { plyDesktop: { notifyCompletion: n => { sentToNative.push(n); return Promise.resolve(true); }, onNotificationClick: l => { clickListener = l; return () => {}; } } };
    const forHost = createCompletionNotifications({ host: hostDesktop, hostId: HOST_B, openSession: (id, opts) => opened2.push([id, opts?.hostId ?? null]) });
    forHost.deviceWaiting(device);
    t.ok('hostId を持つ画面は、通知に hostId を載せる', sentToNative.at(-1)?.hostId === HOST_B);
    clickListener('s9', HOST_C);clickListener('s9', null);
    t.ok('押したときは、通知のホスト（無ければ自分のホスト）で開く', j2(opened2) === j2([['s9', HOST_C], ['s9', HOST_B]]), j2(opened2));
    const plainHost = createCompletionNotifications({ host: hostDesktop, openSession: (id, opts) => opened2.push([id, opts?.hostId ?? null]) });
    plainHost.deviceWaiting(device);
    t.ok('hostId を持たない画面は今までどおり（通知に hostId を載せず、行き先にも付けない）', !('hostId' in sentToNative.at(-1)));
    clickListener('s9'); plainHost.openTarget('s7');
    t.ok('hostId なしの行き先は id だけ', opened2.at(-1)[1] === null);
  }
  const shownInBrowser = [];
  class TabNotice { static permission = 'granted'; constructor(title) { shownInBrowser.push(title); } }
  createCompletionNotifications({ host: { Notification: TabNotice }, openSession: () => {}, isFocused: () => true }).deviceWaiting(device);
  t.ok('ブラウザーでは、タブを見ている間は出さない（今まで通り）', shownInBrowser.length === 0);
  let inFront = true;
  const deviceNotices = [];
  class DeviceNotice extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); deviceNotices.push(options); }
    show() {}
  }
  const notifyDevice = createDesktopNotifications({ Notification: DeviceNotice, icon: 'icon.png', getWindow: () => null, isInFront: () => inFront });
  t.ok('窓が前面で見えている間は、端末の承認待ちを出さない', !notifyDevice(toNative[0]) && deviceNotices.length === 0);
  inFront = false;
  t.ok('窓が前面でなければ出す', notifyDevice(toNative[0]) && deviceNotices.length === 1);
  inFront = true;
  t.ok('前面の判定は端末の承認待ちだけに効く（完了は今まで通り）', notifyDevice({ sessionId: 'b', completedAt: 1, body: 'x' }) && deviceNotices.length === 2);

  const win = (o = {}) => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
    getNativeWindowHandle: () => { const b = Buffer.alloc(8); b.writeBigUInt64LE(100n); return b; }, ...o });
  t.ok('isFocused でも、OS の前面がほかの窓なら前面ではない（裏で起動した窓）', typeof windowInFront === 'function' && !windowInFront(win(), () => 200));
  t.ok('OS の前面がこの窓なら前面', windowInFront?.(win(), () => 100) === true);
  t.ok('前面の窓を読めない OS では isFocused まで', windowInFront?.(win(), null) === true);
  t.ok('最小化・隠れた・フォーカスの無い窓は前面ではない', [{ isMinimized: () => true }, { isVisible: () => false }, { isFocused: () => false }]
    .every(o => windowInFront?.(win(o), () => 100) === false) && windowInFront?.(null) === false);

  // 画面へ前面の変化を送る（desktop/window-front.cjs）。基準は windowInFront と同じ
  const { watchWindowFront, FRONT_CHANGED } = createRequire(import.meta.url)('../../desktop/window-front.cjs');
  class FakeWindow extends EventEmitter {
    constructor() { super(); this.sent = []; this.state = { visible: true, minimized: false, focused: true, destroyed: false }; this.fg = 100;
      this.webContents = Object.assign(new EventEmitter(), { send: (channel, value) => this.sent.push([channel, value]) }); }
    isDestroyed() { return this.state.destroyed; } isVisible() { return this.state.visible; } isMinimized() { return this.state.minimized; } isFocused() { return this.state.focused; }
    getNativeWindowHandle() { const b = Buffer.alloc(8); b.writeBigUInt64LE(100n); return b; }
  }
  const fw = new FakeWindow();
  const watch = watchWindowFront(fw, { foreground: () => fw.fg, pollMs: 0 });
  t.ok('window-front: 前面なら get は true（まだ何も送らない）', watch.get() === true && fw.sent.length === 0);
  fw.state.focused = false; fw.emit('blur');
  t.ok('window-front: blur で前面でなくなり、すぐ false を送る', watch.get() === false && fw.sent.at(-1)?.[0] === FRONT_CHANGED && fw.sent.at(-1)[1] === false);
  fw.emit('blur');
  t.ok('window-front: 変わらなければ送り直さない', fw.sent.length === 1);
  fw.state.focused = true; fw.fg = 200; fw.emit('focus');
  t.ok('window-front: focus でも OS の前面が別の窓なら前面ではない（裏で起動した窓）', watch.get() === false && fw.sent.length === 1);
  fw.fg = 100; fw.emit('focus');
  t.ok('window-front: 前面に戻れば true を送る', watch.get() === true && fw.sent.at(-1)[1] === true);
  fw.state.minimized = true; fw.emit('minimize');
  t.ok('window-front: 最小化で false を送る', fw.sent.at(-1)[1] === false);
  fw.state.minimized = false; fw.emit('restore');
  t.ok('window-front: 復元で true を送る', fw.sent.at(-1)[1] === true);
  const sentBefore = fw.sent.length;
  fw.webContents.emit('did-finish-load');
  t.ok('window-front: 読み込み直した画面へは、今の値を送り直す', fw.sent.length === sentBefore + 1 && fw.sent.at(-1)[1] === true);
  let tick = null;
  const fw2 = new FakeWindow();
  const polled = watchWindowFront(fw2, { foreground: () => fw2.fg, pollMs: 1000, setTimer: fn => { tick = fn; return { unref() {} }; }, clearTimer: () => {} });
  fw2.fg = 300; tick();
  t.ok('window-front: 別のアプリが前に出た変化は、確認の間隔でも拾う', fw2.sent.at(-1)?.[1] === false && polled.get() === false);
  polled.dispose();
  t.ok('window-front: 終わった後は false', polled.get() === false);
}
