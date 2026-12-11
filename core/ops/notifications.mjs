// notifications.*: 通知の一覧（受信箱）。通知ボタンの面が読む・既読にする。
// 載せる種類・上限・既読の整合は core/notifications.mjs。handler は `ctx.notifications`（core/server.mjs の opsDeps）を呼ぶ。
// 画面・AI・CLI が同じ本体を通る。書くのは既読の印だけ（通知そのものは出来事から core が作る）。
import { z } from 'zod';
import { defineOp } from './registry.mjs';
import { createReadMarks } from '../read-marks.mjs';
import { channelFilter, viewerUid } from './channels.mjs';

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
  channelId: z.string().optional(), threadId: z.string().optional(), postId: z.string().optional(),
});
const item = z.object({
  id: z.string(), seq: z.number().int(), kind: z.enum(['wait', 'failed', 'done', 'mention', 'call']), at: z.number(), unread: z.boolean(),
  resolvedAt: z.number().optional(), outcome: z.string().optional(), target,
  actor: z.object({ kind: z.string(), name: z.string(), icon: z.string().optional() }).optional(),
  ask: z.string().optional(), title: z.string().optional(), channelName: z.string().optional(), threadTitle: z.string().optional(),
});
const counts = { unread: z.number().int(), waiting: z.number().int() };

export const notificationOps = [
  defineOp({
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
    handler: async (ctx, args) => { await reconciled(ctx); return inboxOf(ctx).list(args); },
  }),

  defineOp({
    id: 'notifications.count',
    summary: 'agent:ops.notifications.count.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object(counts),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['notifications', 'count'] } },
    handler: async (ctx) => { await reconciled(ctx); return inboxOf(ctx).counts(); },
  }),

  defineOp({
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
