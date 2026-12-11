// チャンネルの通話の始まりの通知（C6。core/notification-sources.mjs の callStarted・kind 'call'）。
// 始めた人を除くチャンネルの people に 1 人 1 行・通知の 3 段（off は載せない）・オーナーのベルの数え方・既読の元を 1 つに（core/read-marks.mjs）・
// 前の版が知らない種類の行を読んだときの動きを確かめる。受信箱は本物（SQLite）、チャンネルは偽物。LLM もネットワークも使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePeople } from '../../core/channels/types.mjs';
import { createNotifications, NOTIFICATION_KINDS } from '../../core/notifications.mjs';
import { createNotificationSources } from '../../core/notification-sources.mjs';
import { createReadMarks } from '../../core/read-marks.mjs';
import { notificationOps } from '../../core/ops/notifications.mjs';
import { openData } from '../../core/data-schema.mjs';
import { notificationTable } from '../../core/db.mjs';
import { describeNotification } from '../../web/notification-inbox.mjs';

export const name = 'notification-call';
export const title = '通話の始まりの通知: 始めた人を除く 1 人 1 行・通知の 3 段・オーナーのベル・既読の元・前の版の読み方';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OWNER = 'u_owner';
const MEMBER = 'u_hanako';
const LOUD = 'u_all';
const QUIET = 'u_off';

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-notification-call-'));
  const closers = [];
  try {
    let clock = 100_000;
    const dir = path.join(tmp, 'notify');
    const inbox = createNotifications({ dataDir: dir, now: () => clock });
    closers.push(() => inbox.close());
    const channel = { id: 'c_call', kind: 'channel', name: 'dev', createdAt: 0, people: normalizePeople([{ uid: MEMBER, addedAt: 1 }, { uid: LOUD, addedAt: 1, notify: 'all' }, { uid: QUIET, addedAt: 1, notify: 'off' }]) };
    const gone = { id: 'c_gone', kind: 'channel', name: 'old', createdAt: 0, archivedAt: 5, people: normalizePeople([{ uid: MEMBER, addedAt: 1 }]) };
    const byId = new Map([[channel.id, channel], [gone.id, gone]]);
    const svc = { get: async ({ channelId }) => byId.get(channelId) ?? null, getPost: async () => null };
    const sources = createNotificationSources({ inbox, store: { get: async () => null }, channels: () => svc, ownerUid: () => OWNER });
    const forPerson = (uid) => inbox.list({ recipientUid: uid }).items.filter((x) => x.kind === 'call');
    const ownerCalls = () => inbox.list().items.filter((x) => x.kind === 'call');

    // ---- 種類と ops の形
    t.ok('kind call は受信箱の種類にある', NOTIFICATION_KINDS.includes('call'));
    const listOp = notificationOps.find((op) => op.id === 'notifications.list');
    const parsed = listOp.output.safeParse({ items: [{ id: 'n_1', seq: 1, kind: 'call', at: 1, unread: true, target: { channelId: 'c_call' } }], hasMore: false, unread: 1, waiting: 0 });
    t.ok('notifications.list の出力は kind call の行を通す', parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues));

    // ---- メンバーが始めた: オーナーと all・mentions の人に 1 行、始めた本人と off の人には載せない
    const at1 = (clock += 10);
    await sources.callStarted({ channelId: channel.id, uid: MEMBER, at: at1 });
    t.ok('始めた本人には載せない', forPerson(MEMBER).length === 0);
    t.ok('all の人に 1 行（投稿一覧を指す。スレッドは持たない）', forPerson(LOUD).length === 1 && forPerson(LOUD)[0].target.channelId === channel.id && !forPerson(LOUD)[0].target.threadId);
    t.ok('off の人には載せない', forPerson(QUIET).length === 0);
    const own = ownerCalls();
    t.ok('オーナーのベルに 1 行（受け手を持たない行。場所はチャンネルの名前）', own.length === 1 && own[0].channelName === 'dev', JSON.stringify(own));
    t.ok('ほかの人宛ての通話の行はオーナーの一覧・数に出さない', ownerCalls().length === 1 && inbox.counts().unread === 1);
    t.ok('受け手の数え方: all の人 1・off の人 0', inbox.counts(LOUD).unread === 1 && inbox.counts(QUIET).unread === 0);
    t.ok('@あなた の絞り込みには通話の行を入れない', !inbox.list({ filter: 'mention' }).items.some((x) => x.kind === 'call'));

    // 同じ始まり（同じ時刻）を何度渡しても 1 人 1 行
    await sources.callStarted({ channelId: channel.id, uid: MEMBER, at: at1 });
    t.ok('同じ始まりは 1 人 1 行（dedupe）', forPerson(LOUD).length === 1 && ownerCalls().length === 1);

    // mentions（既定）の人にも載せる: オーナーが始めた回で見る
    const at2 = (clock += 10);
    await sources.callStarted({ channelId: channel.id, uid: OWNER, at: at2 });
    t.ok('オーナーが始めた回: mentions（既定）の人にも載せる', forPerson(MEMBER).length === 1);
    t.ok('オーナーが始めた回: オーナーには載せない（uid がオーナー）', ownerCalls().length === 1);
    // Plus でないホスト（席の uid が無い = オーナー）
    const at3 = (clock += 10);
    await sources.callStarted({ channelId: channel.id, uid: null, at: at3 });
    t.ok('uid の無い始まり（オーナー）もオーナーには載せない', ownerCalls().length === 1 && forPerson(LOUD).length === 3);

    // 片付けた・無いチャンネルは何も足さない
    const before = inbox.list({ recipientUid: MEMBER }).items.length;
    t.ok('片付けたチャンネルの通話は載せない', (await sources.callStarted({ channelId: gone.id, uid: OWNER, at: (clock += 10) })).length === 0);
    t.ok('無いチャンネルの通話は載せない', (await sources.callStarted({ channelId: 'c_none', uid: OWNER, at: (clock += 10) })).length === 0 && inbox.list({ recipientUid: MEMBER }).items.length === before);

    // ---- 既読: 人の既読はその人の行だけ・オーナーの投稿一覧の既読はオーナーの行だけ
    await sources.personRead({ uid: LOUD, channelId: channel.id, threadId: null, readAt: clock });
    t.ok('personRead: その人の通話の行だけ既読にする', inbox.counts(LOUD).unread === 0 && inbox.counts(MEMBER).unread === 2 && ownerCalls()[0].unread);
    await sources.observe({ type: 'channelRead', channelId: channel.id, readAt: clock });
    t.ok('channelRead（オーナーの投稿一覧の既読）はオーナーの行を既読にし、ほかの人の行は残す', !ownerCalls()[0].unread && inbox.counts(MEMBER).unread === 2);

    // ---- 既読の元を 1 つに（#816）: 行を既読にすると指す先（投稿一覧）が進み、読むときは投稿一覧の位置に揃う
    const at4 = (clock += 10);
    await sources.callStarted({ channelId: channel.id, uid: MEMBER, at: at4 });
    const row4 = ownerCalls().find((x) => x.at === at4);
    const marks = [];
    let readPos = 0;
    const channels = {
      markRead: async (args) => { marks.push(args); },
      markAllRead: async () => {},
      readPosition: async ({ channelId, threadId }) => (channelId === channel.id && !threadId ? readPos : 0),
    };
    const readMarks = createReadMarks({ inbox, channels, now: () => clock });
    await readMarks.markNotifications({ ids: [row4.id] });
    t.ok('通話の行を既読にすると、指す先の投稿一覧（スレッド無し）を行の時刻まで進める',
      marks.length === 1 && marks[0].channelId === channel.id && !('threadId' in marks[0]) && marks[0].at === at4, JSON.stringify(marks));
    const at5 = (clock += 10);
    await sources.callStarted({ channelId: channel.id, uid: MEMBER, at: at5 });
    t.ok('読む前は未読', ownerCalls().find((x) => x.at === at5).unread);
    readPos = at5;
    await readMarks.reconcile();
    t.ok('読むとき: 投稿一覧の既読の位置まで来た通話の行は既読に揃う', !ownerCalls().find((x) => x.at === at5).unread);

    // ---- 画面の見せ方と、前の版の読み方
    const tk = (key) => key;
    const shown = describeNotification({ kind: 'call', at: 1, unread: true, target: { channelId: channel.id }, channelName: 'dev' }, tk);
    t.ok('今の版: 通話の行は「通話が始まりました」・電話の記号・#チャンネルの場所', shown.line === 'inbox.line.call' && shown.icon === 'call' && shown.place === 'inbox.place.channel', JSON.stringify(shown));
    for (const lang of ['ja', 'en']) {
      const ui = JSON.parse(await fs.readFile(path.join(ROOT, 'web', 'locales', lang, 'ui.json'), 'utf8'));
      const find = (o, keys) => keys.reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
      const value = find(ui, ['inbox', 'line', 'call']) ?? find(ui, ['ui', 'inbox', 'line', 'call']);
      t.ok(`${lang}: inbox.line.call の文がある`, typeof value === 'string' && value.length > 0);
    }
    // 前の版は知らない種類を @ の行の文で出す（describeNotification の最後の枝。記号は種類の名前のまま = 出ない）
    const unknown = describeNotification({ kind: 'later_kind', at: 1, unread: true, target: { channelId: channel.id }, channelName: 'dev' }, tk);
    t.ok('知らない種類の行は @ の行の文で出す（前の版が kind call を読んだときと同じ枝）', unknown.line === 'inbox.line.mention.plain' && unknown.icon === 'later_kind');

    // 前の版の受信箱は種類を確かめずに読む（add だけが確かめる）。知らない種類の行も一覧・数に入る
    inbox.close();
    closers.length = 0;
    const handle = openData(dir);
    try {
      const table = notificationTable(handle.db);
      table.insert({ id: 'n_future', dedupeKey: 'future:1', kind: 'later_kind', at: clock, data: {} });
      const listed = table.list({ kinds: null, before: null, limit: 100, recipientUid: null });
      t.ok('受信箱の表は知らない種類の行も一覧に返す（前の版が kind call を読んでも落ちない）', listed.some((r) => r.kind === 'later_kind') && listed.some((r) => r.kind === 'call'));
      // 前の版のオーナーの絞り込みは kind = 'mention' だけを受け手で外していた。下げると、ほかの人宛ての通話の行がオーナーのベルに出る（受け入れた食い違い）
      const others = "SELECT count(*) AS n FROM notifications WHERE kind = 'call' AND json_extract(data, '$.recipientUid') IS NOT NULL";
      const oldOwner = " AND NOT (kind = 'mention' AND json_extract(data, '$.recipientUid') IS NOT NULL)";
      const leaked = handle.db.prepare(`${others}${oldOwner}`).get().n;
      const nowOwner = table.list({ kinds: ['call'], before: null, limit: 100, recipientUid: null }).length;
      t.ok('前の版の絞り込み（mention だけ）では、ほかの人宛ての通話の行がオーナーに見える・今の版では見えない', leaked > 0 && nowOwner === ownerCallCount(handle.db), `leaked=${leaked} nowOwner=${nowOwner}`);
    } finally { handle.release(); }
  } finally {
    for (const close of closers.reverse()) { try { close(); } catch { /* 片付けの失敗は試験の結果にしない */ } }
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/** オーナーの通話の行（受け手を持たない行）の数 */
function ownerCallCount(db) {
  return db.prepare("SELECT count(*) AS n FROM notifications WHERE kind = 'call' AND json_extract(data, '$.recipientUid') IS NULL").get().n;
}
