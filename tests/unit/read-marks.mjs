// 既読の入口（core/read-marks.mjs）: 通知の行を既読にすると指す先（会話・投稿一覧・スレッド）も進む・すべて既読は行の無い未読も消す・
// 読むときに行を指す先の位置へ揃える（移し替えのコードを持たない）。あわせて、画面や core が未読を自分の決め方で持たないことを、ソースから確かめる。
// 受信箱・チャンネル・会話は偽物。LLM もネットワークも使わない。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadMarks } from '../../core/read-marks.mjs';

export const name = 'read-marks';
export const title = '既読の入口: 通知 → 指す先・すべて既読・読むときの揃え・未読の決め方を 1 つに保つ';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function fakeInbox(rows) {
  const unread = () => rows.filter((r) => r.readAt == null);
  const pub = (r) => ({ id: r.id, seq: r.seq, kind: r.kind, at: r.at, unread: r.readAt == null, target: { ...r.target } });
  return {
    rows,
    list({ before = null, limit = 50 } = {}) {
      const sorted = [...rows].sort((a, b) => b.seq - a.seq).filter((r) => before == null || r.seq < before);
      return { items: sorted.slice(0, limit).map(pub), hasMore: sorted.length > limit, unread: unread().length, waiting: 0 };
    },
    counts: () => ({ unread: unread().length, waiting: 0 }),
    markRead({ ids = [] } = {}) { let n = 0; for (const r of rows) if (ids.includes(r.id) && r.readAt == null) { r.readAt = 1; n++; } return { changed: n }; },
    // core/notifications.mjs の markSession と同じく、既定では完了・失敗だけ（あなた待ちは決着で既読になる）
    markSession(sessionId, upTo, kinds = ['done', 'failed']) { let n = 0; for (const r of rows) if (r.readAt == null && kinds.includes(r.kind) && r.target.sessionId === sessionId && !r.target.channelId && r.at <= upTo) { r.readAt = 1; n++; } return n; },
    markChannel(channelId, upTo, threadId) {
      let n = 0;
      for (const r of rows) {
        const rootMention = r.kind === 'mention' && r.target.postId === r.target.threadId;
        const inPlace = threadId ? r.target.threadId === threadId : (!r.target.threadId || rootMention);
        if (r.readAt == null && r.target.channelId === channelId && inPlace && r.at <= upTo) { r.readAt = 1; n++; }
      }
      return n;
    },
  };
}

const row = (seq, kind, at, target) => ({ id: `n${seq}`, seq, kind, at, target, readAt: null });

async function sourceFiles(dir, out = []) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) await sourceFiles(p, out);
    else if (/\.(mjs|js|ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

export default async function (t) {
  // ---- 通知の行（ids）を既読にすると、指す先も行の時刻まで進む
  {
    const inbox = fakeInbox([
      row(1, 'done', 100, { sessionId: 's1' }),
      row(2, 'done', 200, { channelId: 'c1', threadId: 'r1', postId: 'p1', sessionId: 'bot1' }),
      row(3, 'mention', 300, { channelId: 'c1', threadId: 'r2', postId: 'r2' }),
      row(4, 'wait', 400, { sessionId: 's2' }),
    ]);
    const channelCalls = [], sessionCalls = [];
    const marks = createReadMarks({
      inbox, now: () => 1000, uid: 'member-1',
      markSessionRead: async (id, at) => { sessionCalls.push([id, at]); inbox.markSession(id, at); },
      channels: { markRead: async (a) => { channelCalls.push(a); inbox.markChannel(a.channelId, a.at, a.threadId); return { readAt: a.at }; } },
    });
    const res = await marks.markNotifications({ ids: ['n1', 'n2', 'n3', 'n4'] });
    t.ok('会話の完了の通知を既読にすると、その会話の既読が完了まで進む', sessionCalls.some(([id, at]) => id === 's1' && at === 100), JSON.stringify(sessionCalls));
    t.ok('スレッドの通知を既読にすると、そのスレッドの既読が行の時刻まで進む（メンバーはその人の既読）',
      channelCalls.some((c) => c.channelId === 'c1' && c.threadId === 'r1' && c.at === 200 && c.uid === 'member-1'), JSON.stringify(channelCalls));
    t.ok('根の投稿への @ は投稿一覧の既読を進める（脇の @ の印は投稿一覧のもの）',
      channelCalls.some((c) => c.channelId === 'c1' && c.threadId === undefined && c.at === 300), JSON.stringify(channelCalls));
    t.ok('あなた待ちは会話の既読を動かさず、行だけ既読になる', !sessionCalls.some(([id]) => id === 's2') && inbox.rows.every((r) => r.readAt != null));
    t.ok('changed は既読にした行の数', res.changed === 4, JSON.stringify(res));
  }

  // ---- すべて既読: 行の無い未読（見えるチャンネル・スレッド・会話）も消す
  {
    const inbox = fakeInbox([row(1, 'done', 100, { sessionId: 's1' })]);
    const sessionCalls = [];
    let allArgs = null;
    const visible = () => true;
    const marks = createReadMarks({
      inbox, now: () => 5000, channelVisible: visible,
      sessions: { list: async () => [{ id: 's1', completedAt: 100, readAt: 0 }, { id: 's2', completedAt: 900, readAt: 100 }, { id: 's3', completedAt: 50, readAt: 50 }, { id: 's4' }] },
      markSessionRead: async (id, at) => { sessionCalls.push([id, at]); inbox.markSession(id, at); },
      channels: { markRead: async () => ({}), markAllRead: async (a) => { allArgs = a; return { marked: 0 }; } },
    });
    await marks.markNotifications({ all: true });
    t.ok('すべて既読は、見えるチャンネルの投稿一覧・スレッドを今まで進める（見える範囲・時刻を渡す）', allArgs?.at === 5000 && allArgs.visible === visible && !('uid' in allArgs), JSON.stringify(allArgs));
    t.ok('すべて既読は、通知の行の無い会話の未読の完了も完了まで進める（既読・完了の無い会話は触らない）',
      sessionCalls.some(([id, at]) => id === 's1' && at === 100) && sessionCalls.some(([id, at]) => id === 's2' && at === 900)
      && !sessionCalls.some(([id]) => id === 's3' || id === 's4'), JSON.stringify(sessionCalls));
    t.ok('すべて既読の後、行も既読', inbox.counts().unread === 0);
  }

  // ---- 読むときの揃え（reconcile）: 指す先が既に読まれている行だけ既読にする。移し替えは無い
  {
    const inbox = fakeInbox([
      row(1, 'done', 100, { sessionId: 's1' }),
      row(2, 'done', 300, { sessionId: 's2' }),
      row(3, 'failed', 200, { channelId: 'c1', threadId: 'r1', postId: 'p1' }),
      row(4, 'done', 500, { channelId: 'c1', threadId: 'r2', postId: 'p2' }),
      row(5, 'mention', 150, { channelId: 'c2', threadId: 'r3', postId: 'r3' }),
      row(6, 'wait', 10, { sessionId: 's1' }),
    ]);
    const positions = { 'c1:r1': 250, 'c1:r2': 400, 'c2:': 160 };
    const marks = createReadMarks({
      inbox,
      sessions: { list: async () => [{ id: 's1', completedAt: 100, readAt: 100 }, { id: 's2', completedAt: 300, readAt: 100 }] },
      channels: { readPosition: async ({ channelId, threadId }) => positions[`${channelId}:${threadId ?? ''}`] ?? 0 },
    });
    const n = await marks.reconcile();
    const unreadIds = inbox.rows.filter((r) => r.readAt == null).map((r) => r.id).sort().join();
    t.ok('会話・スレッド・投稿一覧が既に行の時刻まで読まれていれば、行を既読に揃える（届いていない行・あなた待ちは残す）',
      n === 3 && unreadIds === 'n2,n4,n6', `${n} ${unreadIds}`);
  }

  // ---- 未読の決め方を 1 つに保つ（ソースの検査）
  {
    const files = [...await sourceFiles(path.join(ROOT, 'core')), ...await sourceFiles(path.join(ROOT, 'web'))];
    // 完了と既読を直に比べてよい所（未読の元）。画面は web/unread.mjs の isUnreadCompletion・サーバーの unread の欄を使う
    const allowed = new Set(['web/unread.mjs', 'core/store.mjs', 'core/session-list-window.mjs', 'core/notification-sources.mjs']);
    const compare = /completedAt\s*>=?\s*[^;\n]*\breadAt\b|\breadAt\s*[<>]=?\s*[^;\n]*completedAt/;
    const offenders = [];
    const markers = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file).replaceAll('\\', '/');
      const text = await fs.readFile(file, 'utf8');
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return;
        if (!allowed.has(rel) && compare.test(line)) offenders.push(`${rel}:${i + 1}`);
        // 受信箱の行の既読を直に書くのは、受信箱・関所・既読の入口だけ（通知を既読にして指す先を置き去りにしない）
        if (/\.markIds\(|\.markAll\(/.test(line) && !['core/notifications.mjs', 'core/db.mjs'].includes(rel)) markers.push(`${rel}:${i + 1}`);
      });
    }
    t.ok('完了と既読を直に比べて未読を決めるのは、未読の元の所だけ（画面・ほかの core は isUnreadCompletion・unread の欄を使う）', offenders.length === 0, offenders.join(' '));
    t.ok('受信箱の行を直に既読にする書き方は受信箱の中だけ', markers.length === 0, markers.join(' '));
    const op = await fs.readFile(path.join(ROOT, 'core/ops/notifications.mjs'), 'utf8');
    t.ok('notifications.markRead は既読の入口（markNotifications）を通る（行だけを既読にしない）',
      /markNotifications\(args\)/.test(op) && !/inbox\.markRead\(args\)/.test(op));
  }
}
