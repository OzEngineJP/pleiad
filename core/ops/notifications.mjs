// notifications.*: 通知の一覧（受信箱）。通知ボタンの面が読む・既読にする。
// 載せる種類・上限・既読の整合は core/notifications.mjs。handler は `ctx.notifications`（core/server.mjs の opsDeps）を呼ぶ。
// 画面・AI・CLI が同じ本体を通る。書くのは既読の印だけ（通知そのものは出来事から core が作る）。
import { z } from 'zod';
import { defineOp } from './registry.mjs';
import { createReadMarks } from '../read-marks.mjs';
import { channelFilter, viewerUid } from './channels.mjs';
import { REPORT_CATEGORIES } from '../notifications.mjs';

const D = (id, key) => `agent:ops.notifications.${id}.${key}`;

// 受信箱は、主体のワークスペースの通知だけを見る・既読にする（人にも AI にも。チャンネルを指す行はチャンネルの持ち主、会話だけを指す行は会話の持ち主、
// どちらも指さない行＝同期・リモートの端末の待ちは host の行なのでどこでも）。関所の部品が無い呼び出し（試験の最小の ctx）は絞らない
const inboxOf = (ctx) => (ctx.workspaceScope?.notifications ? ctx.workspaceScope.notifications(ctx.notifications) : ctx.notifications);

/**
 * 既読の入口（core/read-marks.mjs）を、呼び出し元に見えるものへ狭めて作る。通知の行・脇の印・チャットの一覧の未読は、指す先の既読の位置ひとつで決まる。
 * 会話の既読はホストに 1 つ（sessions.markRead と同じ）、チャンネルの既読は画面を見ている人（メンバーならその人の表。channels.markRead と同じ）
 */
const readMarksOf = (ctx) => createReadMarks({
  inbox: ctx.notifications,
  visibleInbox: inboxOf(ctx),
  sessions: ctx.sessions?.list ? ctx.sessions : null,
  markSessionRead: ctx.conversations?.markRead ? (id, at) => ctx.conversations.markRead(id, at) : null,
  channels: ctx.channels ?? null,
  channelVisible: channelFilter(ctx),
  uid: viewerUid(ctx),
});

/** 読む前に、未読の行を指す先の既読の位置に揃える（前の版の食い違いも読むときに直す）。揃えに失敗しても一覧は返す */
async function reconciled(ctx) {
  if (typeof ctx.notifications?.markChannel !== 'function') return;
  try { await readMarksOf(ctx).reconcile(); } catch (e) { console.error('  notifications: reconciling read marks failed:', String(e?.message ?? e)); }
}

const target = z.object({
  sessionId: z.string().optional(), uuid: z.string().optional(),
  channelId: z.string().optional(), threadId: z.string().optional(), postId: z.string().optional(), settings: z.string().optional(),
});
const item = z.object({
  id: z.string(), seq: z.number().int(), kind: z.enum(['wait', 'failed', 'done', 'mention', 'call', 'report']), at: z.number(), unread: z.boolean(),
  // 無人の実行の問題報告だけ（kind: 'report'）。種類と、ルーティンの実行から出たときのその実行
  problem: z.enum(REPORT_CATEGORIES).optional(), routineId: z.string().optional(), runId: z.string().optional(),
  resolvedAt: z.number().optional(), outcome: z.string().optional(), target,
  actor: z.object({ kind: z.string(), name: z.string(), icon: z.string().optional() }).optional(),
  ask: z.string().optional(), title: z.string().optional(), channelName: z.string().optional(), threadTitle: z.string().optional(),
  // 接続先のログイン切れの行（kind: 'failed'）。1 接続先に 1 行にまとめる
  login: z.object({ backend: z.string(), account: z.string(), name: z.string(), stopped: z.number().optional(), switchedTo: z.string().optional(), reloggedIn: z.boolean().optional(), at: z.number().optional() }).optional(),
  // あなた待ちの行だけ（core/notifications.mjs の waitInfo）。入力欄の上の一覧・脇の ◆・通知の画面の「あなた待ち」が同じ元から作る
  wait: z.object({
    sharedId: z.string().optional(),
    ask: z.enum(['approval', 'form', 'text']),
    place: z.object({ kind: z.enum(['chat', 'dm', 'thread', 'channel', 'settings']), id: z.string() }),
    askedIn: z.string().optional(),
    source: z.union([z.object({ card: z.string() }), z.object({ todo: z.object({ scope: z.object({ kind: z.string(), id: z.string() }).nullable(), id: z.string() }) })]),
    resolvedAt: z.number().optional(),
    outcome: z.enum(['answered', 'approved', 'rejected', 'dismissed', 'cancelled']).optional(),
    answeredIn: z.string().optional(),
  }).optional(),
});
const counts = {
  unread: z.number().int(), waiting: z.number().int(),
  shared: z.array(z.object({ id: z.string(), sharedId: z.string(), unread: z.boolean() })).optional(),
};

// 一覧を閉じている間や検索中も、同じ待ちを一度だけ数える。呼び出した人に見える待ちに限る。
async function withSharedWaits(inbox, result) {
  if (!result.waiting || !inbox.waits) return result;
  const shared = (await inbox.waits()).items.filter(row => row.wait?.sharedId)
    .map(row => ({ id: row.id, sharedId: row.wait.sharedId, unread: row.unread }));
  return shared.length ? { ...result, shared } : result;
}

export const notificationOps = [
  defineOp({
    whenStopped: 'background',
    id: 'notifications.list',
    summary: 'agent:ops.notifications.list.summary',
    risk: 'read',
    input: z.object({
      filter: z.enum(['all', 'wait', 'mention', 'done']).optional().describe(D('list', 'filter')),
      unread: z.boolean().optional().describe(D('list', 'unread')),
      q: z.string().max(120).optional().describe(D('list', 'q')),
      before: z.number().int().positive().optional().describe(D('list', 'before')),
      limit: z.number().int().min(1).max(100).optional().describe(D('list', 'limit')),
    }),
    output: z.object({ items: z.array(item), hasMore: z.boolean(), ...counts }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['notifications', 'list'] } },
    handler: async (ctx, args) => { await reconciled(ctx); const inbox = inboxOf(ctx); return withSharedWaits(inbox, await inbox.list(args)); },
  }),

  defineOp({
    whenStopped: 'background',
    id: 'notifications.count',
    summary: 'agent:ops.notifications.count.summary',
    risk: 'read',
    paging: { fixed: 'Current counts and all shared pending waits visible to the caller, needed together to deduplicate across hosts' },
    input: z.object({}),
    output: z.object(counts),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['notifications', 'count'] } },
    handler: async (ctx) => { await reconciled(ctx); const inbox = inboxOf(ctx); return withSharedWaits(inbox, await inbox.counts()); },
  }),

  // 決着していないあなた待ちの全部（入力欄の上の「あなた待ち」・脇の ◆・ToDo の ◆・通知の画面の「あなた待ち」の 1 つの元）。
  // 画面は notificationsChanged を受けたら読み直す。waiting は items の数（notifications.count の waiting と同じ数え方）
  defineOp({
    whenStopped: 'background',
    id: 'notifications.waits',
    summary: 'agent:ops.notifications.waits.summary',
    risk: 'read',
    input: z.object({
      known: z.array(z.string().min(1).max(64)).max(100).optional().describe(D('waits', 'known')),
    }),
    output: z.object({
      items: z.array(item), waiting: z.number().int(),
      settled: z.array(z.object({ id: z.string(), outcome: z.enum(['answered', 'approved', 'rejected', 'dismissed', 'cancelled']).optional() })).optional(),
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['notifications', 'waits'] } },
    handler: async (ctx, { known } = {}) => {
      const inbox = inboxOf(ctx);
      const { items, waiting } = await inbox.waits();
      if (!known?.length) return { items, waiting };
      const open = new Set(items.map((r) => r.id));
      const gone = known.filter((id) => !open.has(id));
      const rows = gone.length && inbox.settled ? await inbox.settled(gone) : [];
      return { items, waiting, settled: rows.map((r) => ({ id: r.id, ...(r.wait?.outcome ? { outcome: r.wait.outcome } : {}) })) };
    },
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'notifications.dismiss',
    summary: 'agent:ops.notifications.dismiss.summary',
    risk: 'write',
    riskReason: 'Takes a text question (a to-do item waiting for your reply) off the waiting list without answering it, and clears that item\'s waiting-for-reply flag. Approval and form cards are not affected (they go away only when answered on the card). Nothing is deleted',
    input: z.object({
      id: z.string().min(1).max(64).describe(D('dismiss', 'id')),
    }),
    output: z.object({ dismissed: z.boolean() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['notifications', 'dismiss'] } },
    handler: async (ctx, { id }) => ({ dismissed: Boolean(await inboxOf(ctx).dismiss?.(id)) }),
  }),

  // 無人の実行（ルーティン・ボット・委譲された子）が、環境や道具の問題に当たったことを種類付きで受信箱に残す。
  // 同じ問題（同じ種類・同じ要約・同じ実行か会話）の繰り返しは 1 行にまとめ、回数だけ増やす。ルーティンの実行中なら、その実行の投稿（スレッド）に結ぶ
  defineOp({
    id: 'notifications.report',
    summary: 'agent:ops.notifications.report.summary',
    risk: 'write',
    riskReason: 'Adds one line to your notification inbox (or raises the count on the line for the same problem). It changes nothing else: no conversation, post or setting is touched, and nothing is sent outside the app',
    input: z.object({
      category: z.enum(REPORT_CATEGORIES).describe(D('report', 'category')),
      summary: z.string().min(1).max(500).describe(D('report', 'summary')),
    }),
    output: z.object({ id: z.string(), count: z.number().int(), merged: z.boolean() }),
    surfaces: { ui: false, mcp: 'catalog', cli: { path: ['notifications', 'report'] } },
    handler: async (ctx, { category, summary }) => {
      const sessionId = ctx.principal?.by === 'agent' ? ctx.actor?.sessionId ?? null : null;
      const run = sessionId ? ctx.routines?.runOf?.(sessionId) ?? null : null;
      const row = await inboxOf(ctx).report({
        category, summary, sessionId,
        scope: run?.runId ?? sessionId,
        ...(run ? { channelId: run.channelId, threadId: run.postId, routineId: run.routineId, runId: run.runId } : {}),
      });
      const count = Number.isFinite(row?.count) ? row.count : 1;
      return { id: row?.id ?? '', count, merged: count > 1 };
    },
  }),

  defineOp({
    whenStopped: 'background',
    id: 'notifications.markRead',
    summary: 'agent:ops.notifications.markRead.summary',
    risk: 'write',
    riskReason: 'Marks notifications as read (by id, or all of them), together with the read position of what they point to (the conversation, channel feed or thread), so the bell, the sidebar dots and the chat list agree. With all, every unread conversation, channel and thread you can see is marked read. It never deletes a notification, a post or a conversation, and read marks never go back',
    input: z.object({
      ids: z.array(z.string().min(1)).max(200).optional().describe(D('markRead', 'ids')),
      all: z.boolean().optional().describe(D('markRead', 'all')),
    }),
    output: z.object({ changed: z.number().int(), ...counts }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['notifications', 'mark-read'] } },
    handler: async (ctx, args) => {
      const { changed } = await readMarksOf(ctx).markNotifications(args);
      return { changed, ...(await inboxOf(ctx).counts()) };
    },
  }),
];
