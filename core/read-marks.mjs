// 既読の入口。「未読か」の元は、指す先の既読の位置だけにする（通知の行・脇の印・チャットの一覧が、それぞれの決め方を持たない）:
//   会話           … 会話の readAt（completedAt > readAt が未読。core/store.mjs の markRead・web/unread.mjs の isUnreadCompletion）
//   投稿一覧・スレッド … チャンネルの既読（core/channels/service.mjs の readPosition・markRead。オーナーは index.json の reads と
//                     channel_threads.read_at、ほかの人は reads-by.mjs）。脇の印は list の unread・threadIndex の unread
//   通知の行        … 指す先（会話・投稿一覧・スレッド）がある行は、その先の既読の位置が行の時刻（at）に届いていれば既読。行の readAt はその写し。
//                     指す先の無い行（同期・端末のあなた待ちなど）と、あなた待ち・メンションのように先の未読の印に出ない行だけが、自分の readAt を持つ
//
// 向き:
//   指す先を開いた → 通知の行: 今までどおり。会話は core/server.mjs の markReads → inbox.markSession、presence → inbox.viewSession、
//     投稿一覧・スレッドは channelRead（人ごとは personRead）→ core/notification-sources.mjs → inbox.markChannel
//   通知の行を既読にした → 指す先: markNotifications が先に指す先を行の時刻まで進め（会話・投稿一覧・スレッド）、上の写しで行が揃う。
//     all（「すべて既読」）は、行の無い未読（通知を出さないスレッドの返信・DM・チャットの完了）も含め、見えるものの未読をすべて今まで進める
//   前の版で行だけ・先だけ既読にした食い違い: 読むとき（reconcile。notifications.list・count の前）に、指す先の位置から行を揃える。移し替えのコードは持たない
//
//   createReadMarks(ports) → { markNotifications({ ids?, all? }): Promise<{ changed }>, reconcile(): Promise<number> }
//   ports:
//     inbox          … 元の受信箱（core/notifications.mjs。list・markRead・markSession・markChannel）
//     visibleInbox   … 呼び出し元に見える行だけの受信箱（core/ops/workspace-scope.mjs の narrowNotifications。無ければ inbox）
//     sessions       … { list(): Promise<{ id, completedAt?, readAt? }[]> }（呼び出し元に見える会話。チャットの一覧の元）
//     markSessionRead(sessionId, at) … 会話の既読を at まで（completedAt に丸める）。core/server.mjs の conversations.markRead
//     channels       … チャンネルの本体（markRead・markAllRead・readPosition）。bot の機能が無ければ null
//     channelVisible … threadIndex の visible と同じ形（呼び出し元に見えるチャンネルか）。省けば全部
//     uid            … オーナー以外の人（チャンネルの既読をその人の表で照合・更新する）。省けばオーナー
//     now            … 時計（試験用）
// 呼ぶ所: core/ops/notifications.mjs（notifications.markRead・list・count）。通知の画面を左のメニューの独立した画面にしても、この 2 つを呼べばよい
import { isUnreadCompletion } from '../web/unread.mjs';

/** 指す先の未読の印に出る通知の種類（会話の完了・失敗。投稿一覧・スレッドの行は種類を問わない） */
const SESSION_KINDS = new Set(['done', 'failed']);
const PAGE = 100;

/**
 * 行の既読を決める所（投稿一覧かスレッドか）。根の投稿への @ は投稿一覧の印（list の mentions）に出るので、投稿一覧で見る
 * （core/db.mjs の markChannel も、投稿一覧の既読でこの行を既読にする）
 */
const channelPlace = ({ kind, target }) => ({
  channelId: target.channelId,
  threadId: target.threadId && !(kind === 'mention' && target.postId === target.threadId) ? target.threadId : null,
});

export function createReadMarks({ inbox, visibleInbox = inbox, sessions = null, markSessionRead = null, channels = null, channelVisible, uid, now = Date.now }) {
  const person = typeof uid === 'string' && uid ? uid : undefined;
  const warn = (what, e) => console.error(`  read-marks: ${what} failed:`, String(e?.message ?? e));

  /** 見える受信箱の未読の行を全部（新しい順） */
  async function unreadRows(box) {
    const rows = [];
    let before = null;
    for (;;) {
      const page = await box.list({ filter: 'all', before, limit: PAGE });
      for (const row of page.items) if (row.unread) rows.push(row);
      before = page.items.at(-1)?.seq ?? null;
      if (!page.hasMore || before == null) return rows;
    }
  }

  /** 行が指す先の既読を、行の時刻（at を超えない）まで進める。先が無い・消えたものは何もしない（行は呼び出し側が既読にする） */
  async function advanceTarget(row, at) {
    const { sessionId, channelId } = row.target ?? {};
    const upTo = Math.min(row.at, at);
    if (channelId && channels) {
      const { threadId } = channelPlace(row);
      try { await channels.markRead({ channelId, ...(threadId ? { threadId } : {}), at: upTo, ...(person ? { uid: person } : {}) }); }
      catch (e) { if (e?.code !== 'CHANNEL_NOT_FOUND' && e?.code !== 'POST_NOT_FOUND') warn('marking the channel a notification points to', e); }
    }
    if (sessionId && markSessionRead && SESSION_KINDS.has(row.kind)) {
      try { await markSessionRead(sessionId, upTo); } catch (e) { warn('marking the conversation a notification points to', e); }
    }
  }

  /** 見える会話のうち、未読の完了（チャットの一覧の印）をすべて完了まで進める */
  async function markAllSessions() {
    if (!sessions?.list || !markSessionRead) return;
    for (const s of (await sessions.list()) ?? []) {
      if (!isUnreadCompletion(s?.completedAt, s?.readAt ?? 0)) continue;
      try { await markSessionRead(s.id, s.completedAt); } catch (e) { warn('marking a conversation read', e); }
    }
  }

  return {
    /**
     * 通知の行を既読にする（ids か all）。先に指す先（会話・投稿一覧・スレッド）を進め、残った行（指す先の無い行・あなた待ち）を既読にする。
     * all は、見えるチャンネルの投稿一覧・スレッドと見える会話の未読も、通知の行の有無を問わずすべて今まで進める（脇・チャットの一覧の印が消える）
     */
    async markNotifications({ ids = null, all = false } = {}) {
      const at = now();
      const named = new Set(Array.isArray(ids) ? ids : []);
      const rows = (await unreadRows(visibleInbox)).filter((r) => all || named.has(r.id));
      for (const row of rows) await advanceTarget(row, at);
      if (all) {
        if (channels?.markAllRead) {
          try { await channels.markAllRead({ at, ...(person ? { uid: person } : {}), ...(channelVisible ? { visible: channelVisible } : {}) }); }
          catch (e) { warn('marking every channel read', e); }
        }
        await markAllSessions();
      }
      const left = rows.filter((r) => r.unread).map((r) => r.id);
      if (left.length) await visibleInbox.markRead({ ids: left });
      return { changed: rows.length };
    },

    /**
     * 未読の通知の行を、指す先の既読の位置に揃える（読むときの判定。前の版の食い違いもここで直る）。揃えた行の数を返す。
     * 会話の行は会話の readAt、チャンネルの行は受け手本人の readPosition（uid を省けばオーナー）で見る
     */
    async reconcile() {
      const rows = (await unreadRows(inbox)).filter((r) => r.target?.channelId || (r.target?.sessionId && SESSION_KINDS.has(r.kind)));
      if (!rows.length) return 0;
      let n = 0;
      const seen = new Set();
      let readOf = null;
      async function reconcileChannel(channelId, threadId) {
        const key = `c\n${channelId}\n${threadId ?? ''}`;
        if (seen.has(key) || !channels?.readPosition) return;
        seen.add(key);
        const pos = await channels.readPosition({ channelId, ...(threadId ? { threadId } : {}), ...(person ? { uid: person } : {}) });
        if (Number.isFinite(pos) && pos > 0) n += inbox.markChannel(channelId, pos, threadId) ?? 0;
      }
      for (const row of rows) {
        const { sessionId, channelId, threadId } = row.target;
        try {
          if (channelId) {
            const place = channelPlace(row);
            await reconcileChannel(channelId, place.threadId);
            // 最初の投稿への @ は、そのスレッドを読んでも既読になる。
            if (threadId && !place.threadId) await reconcileChannel(channelId, threadId);
          } else {
            if (seen.has(sessionId)) continue;
            seen.add(sessionId);
            if (!sessions?.list) continue;
            readOf ??= new Map(((await sessions.list()) ?? []).map((s) => [s.id, s.readAt]));
            const pos = readOf.get(sessionId);
            if (Number.isFinite(pos) && pos > 0) n += inbox.markSession(sessionId, pos) ?? 0;
          }
        } catch (e) {
          if (e?.code !== 'CHANNEL_NOT_FOUND') warn('reconciling notification rows', e);
        }
      }
      return n;
    },
  };
}
