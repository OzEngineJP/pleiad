// 端末が元のホストから読み、先のホストへ運ぶ。未完の転送はメモリだけに置く。
// 1 回の要求を小さくし、大きな会話でも画面のほかの通信を塞がない。
import { z } from 'zod';
import { t } from './i18n.mjs';
import { channelHasPerson } from './ops/workspace-scope.mjs';
import { newId } from './channels/types.mjs';

const message = z.object({ role: z.enum(['user', 'assistant']), text: z.string(), at: z.union([z.number(), z.string()]).optional() });
const history = z.object({
  workspaceId: z.string().nullable(), title: z.string(),
  channelId: z.string().optional(), botIds: z.array(z.string().regex(/^b_[a-z0-9]+$/)).optional(),
  messages: z.array(message.extend({ at: message.shape.at.catch(undefined), botId: z.string().optional(), postId: z.string().optional(),
    uid: z.string().optional(), taint: z.enum(['web', 'webhook']).optional() })).min(1),
});
const conflict = () => new Error(t('queue.idConflict'));

export function chatHistory(messages, start = 0) {
  // 許す欄だけを写す。sent は追加の指示・添付のパスを含むため使わない。
  return messages.slice(start).filter(m => ['user', 'assistant'].includes(m.role) && !m.kind && !m.internalTaskNotice && m.text)
    .map(m => message.parse({ role: m.role, text: m.text, at: m.at ?? undefined }));
}

export function createHostCarry({ readChat, createChat, requireWorkspaceHost, requireThreadHost }) {
  const transfers = new Map();
  function remember(key, entry) {
    clearTimeout(transfers.get(key)?.timer);
    entry.timer = setTimeout(() => transfers.delete(key), 120_000);
    entry.timer.unref();
    transfers.set(key, entry);
    if (transfers.size > 32) {
      const oldest = transfers.keys().next().value;
      clearTimeout(transfers.get(oldest).timer);
      transfers.delete(oldest);
    }
  }

  return async (ctx, { sessionId, channelId, threadId, requestId, workspaceId, offset, chunk, last }) => {
    if (workspaceId !== ctx.actorWorkspaceId || (channelId && sessionId)) throw conflict();
    const channel = channelId && await ctx.channels.get({ channelId });
    if (channelId) {
      if (!channel || channel.kind === 'direct' || channel.archivedAt || await ctx.channels.workspaceOf(channelId) !== workspaceId) throw conflict();
      await requireThreadHost(workspaceId, channel);
    } else await requireWorkspaceHost(workspaceId);
    const key = JSON.stringify([workspaceId, ctx.actorUid, channelId, threadId, sessionId, requestId]);
    let entry = transfers.get(key);
    if (sessionId || threadId) {
      if (chunk !== undefined || (threadId && !channelId)) throw conflict();
      if (!entry) {
        if (offset) throw conflict();
        const source = channelId ? await ctx.channels.threadHistory(channelId, threadId) : await readChat(sessionId, workspaceId);
        if (!source.messages.length) throw new Error(t('conversations.switchEmpty'));
        entry = { text: JSON.stringify({ ...source, workspaceId, channelId }) };
      }
      remember(key, entry);
      const part = entry.text.slice(offset, offset + 65536);
      return { chunk: part, last: offset + part.length === entry.text.length };
    }
    if (!chunk || offset + chunk.length > 64 * 1024 * 1024) throw new Error(t('session.draftTooLarge'));
    if (entry?.work) return entry.work;
    if (!offset) entry = { parts: [], length: 0 };
    if (entry?.length !== offset) throw conflict();
    entry.parts.push(chunk);
    entry.length += chunk.length;
    remember(key, entry);
    if (!last) return {};
    const data = history.parse(JSON.parse(entry.parts.join('')));
    if (data.workspaceId !== workspaceId || data.channelId !== channelId) throw conflict();
    entry.parts = [];
    entry.work = channelId
      ? importThread(ctx, channel, data, requestId)
      : createChat({ requestId, title: data.title, messages: data.messages.map(m => message.parse(m)) }, workspaceId);
    try { return await entry.work; }
    catch (error) { clearTimeout(entry.timer); transfers.delete(key); throw error; }
  };
}

async function importThread(ctx, channel, { messages, title, botIds }, requestId) {
  const channelId = channel.id;
  const threadId = 'p_' + requestId.replaceAll('-', '');
  if (!botIds?.length || (channel.kind === 'dm' && botIds.some(id => id !== channel.botId)) || !messages.every(m => m.postId)) throw conflict();
  // 発言者は写しの情報。写した人だけは受け側で認証済みの主体から決める。
  const owner = ctx.ownerUid?.();
  const carriedBy = ctx.actorWorkspaceId ? ctx.actorUid || owner : null;
  if (ctx.actorWorkspaceId && !carriedBy) throw conflict();
  const bots = new Set(botIds);
  for (const m of messages) {
    if (m.uid !== undefined && !(ctx.actorWorkspaceId ? channelHasPerson(channel, m.uid) : owner && m.uid === owner)) throw conflict();
    if (m.botId !== undefined && (!bots.has(m.botId) || m.uid !== undefined)) throw conflict();
  }
  const existing = await ctx.channels.threads.get(channelId, threadId);
  if (existing && await ctx.channels.getPost({ channelId, postId: threadId }).catch(() => null)) return { threadId };
  const now = Date.now();
  const posts = messages.map((m, i) => ({
    id: i ? newId('post') : threadId, channelId, threadId: i ? threadId : null,
    ...(!i && carriedBy ? { carriedBy } : {}),
    author: m.botId ? { kind: 'bot', botId: m.botId } : { kind: 'human', ...(m.uid ? { uid: m.uid } : {}) },
    text: m.text, mentions: [], at: Number.isSafeInteger(m.at) && m.at >= 0 && m.at <= now ? m.at : now,
    reactions: {}, proxy: null, copyOf: m.postId, ...(m.taint ? { taint: m.taint } : {}),
  }));
  for (const botId of botIds) {
    if (existing?.sessions?.[botId]) continue;
    const bot = await ctx.bots.get({ botId });
    if (!bot || (bot.workspaceId ?? null) !== ctx.actorWorkspaceId) throw conflict();
    const handoff = {
      messages: messages.map(m => ({ role: m.botId === botId ? 'assistant' : 'user', text: m.text })),
      postCursor: posts.at(-1).id,
    };
    const { sessionId } = await ctx.bots.createSession({ botId, channel, threadId, kind: 'thread', handoff });
    await ctx.channels.threads.update(channelId, threadId, { sessions: { [botId]: sessionId }, ...(title ? { title } : {}) });
  }
  await ctx.channels.publishHistory(channelId, posts);
  return { threadId };
}
