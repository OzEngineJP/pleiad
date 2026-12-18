// ログイン切れだと分かる表示（承認済みモック temporary/mockups/login-expired.html の 1〜7）。
// サーバー: 接続先ごとの受信箱の行（止まった返事の数・切り替えた先・ログインし直したら既読で「ログインし直しました」）・
// スレッドごとの失敗の行を出さない・OS の通知の合図（止まったものがあるときだけ 1 回）・スレッドの状態（failedLoginExpired）。
// 画面: 受信箱の文・チャットとコネクターの失敗の文面・スレッドの失敗の投稿の判定。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNotifications } from '../../core/notifications.mjs';
import { createNotificationSources } from '../../core/notification-sources.mjs';
import { applyThreadPatch, emptyThread } from '../../core/channels/threads.mjs';
import { describeNotification, notificationTarget } from '../../web/notification-inbox.mjs';
import { connectorsFailKey, connectorsFailMessage } from '../../web/connectors-fail.mjs';
import { authFailureMessage } from '../../web/auth-expired.mjs';
import { loginExpiredOf } from '../../web/channels/login-expired.mjs';
import { t, setLanguage } from '../../web/i18n.mjs';
import { createCompletionNotifications } from '../../web/notifications.mjs';

export const name = 'login-expired-display';
export const title = 'ログイン切れの表示: 受信箱の接続先ごとの 1 行（件数・切り替えた先・ログインし直しました）・OS 通知の合図・失敗の文面・スレッドの状態';

const LE = { backend: 'claude', account: 'acct_a', name: 'private' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function (tt) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'login-expired-'));
  let clock = new Date(2026, 11, 17, 15, 0, 0).getTime();
  const now = () => clock;
  const events = [];
  const inbox = createNotifications({ dataDir: dir, emit: (e) => events.push(e), now });
  const osNotices = [];
  const meta = { s1: { bot: { kind: 'thread', channelId: 'c1', threadId: 't1', botId: 'b1' } } };
  const sources = createNotificationSources({
    inbox,
    store: { get: async (id) => meta[id] ?? null },
    titleOf: async () => '',
    channels: () => ({ get: async () => null, getPost: async () => null, read: async () => null, readPosition: async () => null }),
    accountName: async (backend, account) => (account === 'acct_b' ? '仕事' : account || backend),
    onLoginExpired: (login) => osNotices.push(login),
  });
  try {
    // ---- 1. 接続先ごとに 1 行。止まった返事の数・切り替えた先
    const post = (id, notice, at = clock) => ({ id, channelId: 'c1', threadId: 't1', at, deletedAt: null, mentions: [], notice });
    await sources.observe({ type: 'channelPost', op: 'edit', post: post('p1', { kind: 'loginExpired', botId: 'b1', loginExpired: LE }) });
    let rows = inbox.list({ filter: 'done' }).items;
    tt.ok('止まった返事は接続先ごとに 1 行（完了・失敗の絞り込みに入る failed）・未読・タイトルは接続先の名前',
      rows.length === 1 && rows[0].kind === 'failed' && rows[0].unread === true && rows[0].login?.name === 'private' && rows[0].login?.stopped === 1
      && rows[0].title === 'private' && rows[0].target.settings === 'conn:claude:acct_a', JSON.stringify(rows[0]));
    clock += 1000;
    await sources.observe({ type: 'channelPost', op: 'edit', post: post('p2', { kind: 'loginExpired', botId: 'b1', loginExpired: LE }) });
    await sources.observe({ type: 'channelPost', op: 'edit', post: post('p2', { kind: 'loginExpired', botId: 'b1', loginExpired: LE }) });
    rows = inbox.list({ filter: 'done' }).items;
    tt.ok('同じ接続先で別のスレッドが止まると同じ行の件数が増える（同じ投稿の編集では二重に数えない）',
      rows.length === 1 && rows[0].login.stopped === 2 && rows[0].login.at === clock - 1000, JSON.stringify(rows[0]?.login));
    // 切り替えて続けた回は切り替えた先を控える（止まった数には足さない）
    await sources.observe({ type: 'channelPost', op: 'add', post: post('p3', { kind: 'limitSwitched', botId: 'b1', reason: 'login_expired', loginExpired: LE, to: { backend: 'claude', account: 'acct_b' } }) });
    rows = inbox.list({ filter: 'done' }).items;
    tt.ok('切り替えて続けた回は、切り替えた先の接続先の名前を控える（件数は止まったまま）',
      rows.length === 1 && rows[0].login.switchedTo === '仕事' && rows[0].login.stopped === 2, JSON.stringify(rows[0]?.login));

    // ---- 2. スレッドごとの「返事が失敗しました」は載せない（ログイン切れの bot の失敗）
    const perThread = await sources.completion({ sessionId: 's1', outcome: 'error', completedAt: clock, loginExpired: LE });
    tt.ok('ログイン切れで止まった bot の失敗は、スレッドごとの失敗の行を載せない', perThread === null && inbox.list({ filter: 'done' }).items.length === 1);
    const plain = await sources.completion({ sessionId: 's1', outcome: 'error', completedAt: clock + 1 });
    tt.ok('ログイン切れでない失敗は、今までどおりスレッドごとの失敗の行になる', plain && plain.kind === 'failed' && inbox.list({ filter: 'done' }).items.length === 2);

    // ---- 3. OS の通知の合図: 止まったものがあるときだけ 1 回（切り替えただけ・件数が増えただけでは出さない）
    await wait(750);
    tt.ok('OS の通知の合図は、止まった件数がまとまってから 1 回だけ出る（最新の件数）',
      osNotices.length === 1 && osNotices[0].stopped === 2 && osNotices[0].name === 'private', JSON.stringify(osNotices));
    await sources.observe({ type: 'channelPost', op: 'edit', post: post('p4', { kind: 'loginExpired', botId: 'b1', loginExpired: LE }) });
    await wait(750);
    tt.ok('同じ接続先の同じ出来事では、ログインし直すまで OS の通知の合図を出し直さない', osNotices.length === 1);
    // 切り替えただけの接続先は OS の通知を出さない（受信箱の 1 行だけ）
    const LE2 = { backend: 'claude', account: 'acct_c', name: 'other' };
    await sources.observe({ type: 'channelPost', op: 'add', post: post('p5', { kind: 'limitSwitched', botId: 'b1', reason: 'login_expired', loginExpired: LE2, to: { backend: 'claude', account: 'acct_b' } }) });
    await wait(750);
    tt.ok('切り替えて続けられただけの接続先は OS の通知を出さない（受信箱の行は出る）',
      osNotices.length === 1 && inbox.list({ filter: 'done' }).items.some((r) => r.login?.account === 'acct_c' && r.login?.switchedTo === '仕事'));

    // ---- 4. ログインし直したら既読になり、reloggedIn が立つ。次に切れたら新しい未読の行
    clock += 5000;
    const relogged = await sources.loginRelogged({ backend: 'claude', account: 'acct_a' });
    const after = inbox.list({ filter: 'done' }).items.find((r) => r.login?.account === 'acct_a');
    tt.ok('ログインし直すと行は既読になり、reloggedIn が立つ（件数は 0）', relogged === 1 && after.unread === false && after.login.reloggedIn === true && !after.login.stopped, JSON.stringify(after?.login));
    clock += 1000;
    await sources.observe({ type: 'channelPost', op: 'edit', post: post('p6', { kind: 'loginExpired', botId: 'b1', loginExpired: LE }) });
    const again = inbox.list({ filter: 'done' }).items.filter((r) => r.login?.account === 'acct_a');
    tt.ok('同じ接続先がまた切れたら、新しい未読の行になる（前の行は「ログインし直しました」のまま残る）',
      again.length === 2 && again.some((r) => r.login?.reloggedIn === true) && again.some((r) => r.unread && r.login?.stopped === 1));
    await wait(750);
    tt.ok('次の出来事では、また 1 回だけ OS の通知の合図が出る', osNotices.length === 2 && osNotices[1].stopped === 1, JSON.stringify(osNotices));

    // ---- 5. 受信箱の文（日本語・英語）
    await setLanguage('ja');
    const row = { kind: 'failed', unread: true, target: { settings: 'conn:claude:acct_a' }, login: { backend: 'claude', account: 'acct_a', name: 'private', stopped: 3, at: 1 } };
    const ja = describeNotification(row, t);
    tt.ok('受信箱の行（日本語）: 1 行目「private のログインが切れました」・2 行目「3 件の返事が止まっています」・印は注意の三角',
      ja.line === 'private のログインが切れました' && ja.place === '3 件の返事が止まっています' && ja.icon === 'warn' && ja.open === false, JSON.stringify(ja));
    tt.ok('受信箱の行: 切り替えた先・ログインし直した後・押すと開く先（設定 › 接続先のカード）',
      describeNotification({ kind: 'failed', login: { ...row.login, stopped: undefined, switchedTo: '仕事' } }, t).place === '仕事 に切り替えて続けています'
      && describeNotification({ kind: 'failed', login: { ...row.login, reloggedIn: true } }, t).place === 'ログインし直しました'
      && notificationTarget(row)?.settings === 'conn:claude:acct_a');
    await setLanguage('en');
    const en = describeNotification(row, t);
    tt.ok('受信箱の行（英語）: 件数は複数形', en.line === 'The sign-in for private has expired' && en.place === '3 replies have stopped', JSON.stringify(en));
    await setLanguage('ja');

    // ---- 6. チャット・コネクター・スレッドの文面
    tt.ok('コネクターで止まった発言: 以前ログインしていた（params.expired）なら「接続先「private」のログインが切れています。」と［ログインし直す］',
      connectorsFailKey({ kind: 'ownDirLogin', params: { expired: true } }) === 'ownDirLoginExpired'
      && connectorsFailMessage({ kind: 'ownDirLogin', params: { expired: true } }, 'private') === '接続先「private」のログインが切れています。'
      && connectorsFailKey({ kind: 'ownDirLogin', params: {} }) === 'ownDirLogin');
    tt.ok('チャットの開き直した中断の行: 「Claude Code（private）のログインが切れています。」（CLI のメールでも同じ形）',
      authFailureMessage({ mode: 'connectorsLogin', accountId: 'acct_a', name: 'private' }, { agent: 'Claude Code' }) === 'Claude Code（private）のログインが切れています。'
      && authFailureMessage({ mode: 'cli', email: 'user@example.com' }, { agent: 'Claude Code' }) === 'Claude Code（user@example.com）のログインが切れています。');
    const failedPost = { state: 'failed', turn: { botId: 'b1' }, failure: 'x', notice: { kind: 'loginExpired', loginExpired: LE } };
    tt.ok('スレッドの失敗の投稿: ログイン切れの記録がある投稿だけをログイン切れの行にする',
      JSON.stringify(loginExpiredOf(failedPost)) === JSON.stringify(LE) && loginExpiredOf({ ...failedPost, notice: undefined }) === null
      && loginExpiredOf({ ...failedPost, failedWithBody: true }) === null);

    // ---- 7. スレッドの状態（足元の札を「ログイン切れ」にする）
    const th = applyThreadPatch(emptyThread('c1', 't1', 1), { state: 'failed', failedLoginExpired: LE }, 2);
    const cleared = applyThreadPatch(th, { state: 'idle', failedLoginExpired: null }, 3);
    tt.ok('スレッドの状態に failedLoginExpired（切れた接続先）を持てる。null で外れる',
      JSON.stringify(th.failedLoginExpired) === JSON.stringify(LE) && cleared.failedLoginExpired === undefined);

    // ---- 8. OS の通知（この PC）: 止まったものがあるときだけ 1 回・同じ出来事では出し直さない・押すと設定 › 接続先
    {
      const shown = [];
      const opened = [];
      class FakeNotification {
        static permission = 'granted';
        constructor(title, options) { this.title = title; this.options = options; shown.push(this); }
        close() {}
      }
      const host = { Notification: FakeNotification, focus() {} };
      const n = createCompletionNotifications({ host, openSession: () => {}, openSettings: (page) => opened.push(page) });
      n.loginExpired({ type: 'loginExpired', login: { backend: 'claude', account: 'acct_a', name: 'private', stopped: 3, at: 1000 } });
      tt.ok('OS の通知: 止まったものがあるときだけ、接続先ごとに 1 回「private のログインが切れました」「3 件の返事が止まっています」',
        shown.length === 1 && shown[0].title === 'private のログインが切れました' && shown[0].options.body === '3 件の返事が止まっています', JSON.stringify(shown.map((x) => [x.title, x.options])));
      shown[0].options && shown[0].onclick?.();
      tt.ok('OS の通知を押すと 設定 › 接続先 の private のカード（conn:claude:acct_a）を開く', opened[0] === 'conn:claude:acct_a', JSON.stringify(opened));
      n.loginExpired({ type: 'loginExpired', login: { backend: 'claude', account: 'acct_a', name: 'private', stopped: 4, at: 1000 } });
      n.loginExpired({ type: 'loginExpired', login: { backend: 'claude', account: 'acct_b', name: 'other', at: 2000, switchedTo: '仕事' } });
      tt.ok('OS の通知: 同じ出来事では出し直さず、切り替えただけ（stopped なし）の接続先は出さない', shown.length === 1);
      n.loginExpired({ type: 'loginExpired', login: { backend: 'claude', account: 'acct_a', name: 'private', stopped: 1, at: 3000 } });
      tt.ok('OS の通知: 別の出来事（時刻が違う）ならまた 1 回出る', shown.length === 2 && shown[1].options.body === '1 件の返事が止まっています', JSON.stringify(shown[1]?.options));
    }
  } finally {
    inbox.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
