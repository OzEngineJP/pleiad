// 既読の入口（core/read-marks.mjs）: 通知の行を既読にすると指す先（会話・投稿一覧・スレッド）も進む・すべて既読は行の無い未読も消す・
// 読み込み時の既読位置の同期と、画面での未読判定も確かめる。
// 受信箱・チャンネル・会話は偽物。LLM もネットワークも使わない。
import { notificationOps } from '../../core/ops/notifications.mjs';
import { isUnreadCompletion } from '../../web/unread.mjs';
import { createReadMarks } from '../../core/read-marks.mjs';

export const name = 'read-marks';
export const title = '既読の入口: 通知 → 指す先・すべて既読・読むときの揃え・未読の決め方を 1 つに保つ';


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
      row(7, 'mention', 200, { channelId: 'c2', threadId: 'r4', postId: 'r4' }),
      row(8, 'mention', 200, { channelId: 'c2', threadId: 'r5', postId: 'r5' }),
    ]);
    const positions = { 'c1:r1': 250, 'c1:r2': 400, 'c2:': 160, 'c2:r4': 210 };
    const marks = createReadMarks({
      inbox,
      sessions: { list: async () => [{ id: 's1', completedAt: 100, readAt: 100 }, { id: 's2', completedAt: 300, readAt: 100 }] },
      channels: { readPosition: async ({ channelId, threadId }) => positions[`${channelId}:${threadId ?? ''}`] ?? 0 },
    });
    const n = await marks.reconcile();
    const unreadIds = inbox.rows.filter((r) => r.readAt == null).map((r) => r.id).sort().join();
    t.ok('会話・スレッド・投稿一覧が既に行の時刻まで読まれていれば、行を既読に揃える（届いていない行・あなた待ちは残す）',
      n === 4 && unreadIds === 'n2,n4,n6,n8', `${n} ${unreadIds}`);
  }

  {
    const inbox = fakeInbox([row(1, 'mention', 100, { channelId: 'c1', threadId: 'r1', postId: 'r1' })]);
    let ownerFeedAt = 0, memberThreadAt = 0;
    const marks = createReadMarks({
      inbox, uid: 'u_member',
      channels: { readPosition: async ({ uid, threadId }) => {
        if (uid !== 'u_member') return threadId ? 150 : ownerFeedAt;
        return threadId === 'r1' ? memberThreadAt : 0;
      } },
    });
    t.ok('オーナーだけがスレッドを読んでもメンバー宛ての最初の投稿へのメンションは未読',
      await marks.reconcile() === 0 && inbox.counts().unread === 1);
    ownerFeedAt = 150;
    t.ok('オーナーが投稿一覧を読んだ後もメンバーの通知は未読', await marks.reconcile() === 0 && inbox.counts().unread === 1);
    memberThreadAt = 100;
    t.ok('メンバー本人がスレッドを読むと最初の投稿へのメンションも既読',
      await marks.reconcile() === 1 && inbox.counts().unread === 0);
  }

  const inbox = fakeInbox([row(1, 'done', 100, { sessionId: 'a' }), row(2, 'done', 200, { sessionId: 'b' })]);
  const reads = new Map();
  const markRead = notificationOps.find(op => op.id === 'notifications.markRead');
  const result = await markRead.handler({
    notifications: inbox,
    conversations: { markRead(id, at) { reads.set(id, at); inbox.markSession(id, at); } },
  }, { ids: ['n1'] });
  t.ok('通知を選んで既読にすると、対象の会話だけ既読になる',
    result.changed === 1 && result.unread === 1 && reads.get('a') === 100 && !reads.has('b'));
  t.ok('既読時刻より後の完了だけを未読にする',
    !isUnreadCompletion(100, reads.get('a')) && isUnreadCompletion(101, reads.get('a')) && isUnreadCompletion(200, reads.get('b')));
}
