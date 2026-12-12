// 止まっているクラウドのホストを起こさずに、Plus の stopped-read から一覧と履歴を読む写し方。
// 画面の部品は実行中のホストと同じ命令を使い、ここで stopped-read の形に寄せる。

const RESTORING = new Set(['restoring', 'restore_failed']);
const EMPTY_REASONS = new Set(['not_found', 'unsupported_backend', 'encrypted', 'too_large']);

function stoppedFailure(message, code = 'stopped-read') {
  return Object.assign(new Error(message), { code, state: 'cloud-stopped' });
}

/** Plus のブラウザーの窓口のパス（PC 版は core の plusCloudStoppedRead が同じ API 側のパスへ読み替える） */
export function stoppedCloudPath({ tenantId, hostId = null, kind, params = {} }) {
  const base = `/cloud-host/${encodeURIComponent(tenantId)}${hostId ? `/shared/${encodeURIComponent(hostId)}` : ''}/stopped/${kind}`;
  const query = new URLSearchParams();
  for (const key of ['sessionId', 'channelId', 'threadId', 'limit', 'offset', 'before']) {
    if (params[key] !== undefined && params[key] !== null && params[key] !== '') query.set(key, String(params[key]));
  }
  const text = query.toString();
  return text ? `${base}?${text}` : base;
}

function emptyPage(kind) {
  if (kind === 'lists') return { sessions: [], channels: [], moreSessions: 0, moreChannels: 0 };
  if (kind === 'chat') return { messages: [], total: 0, nextBefore: null };
  return { posts: [], total: 0, nextBefore: null };
}

function pause(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * stopped-read の読み手。read(hostId, kind, params) は Plus の返り値の本文を返す。
 * restoring / restore_failed は loading のままに見せるため、ここで retryAfter 後に読み直す。
 */
export function createStoppedCloudAccess({ read, wait = pause }) {
  const chatTotals = new Map();   // `${hostId}\0${sessionId}` -> total（older のカーソルを窓の番号へ写す）

  async function ready(hostId, kind, params = {}) {
    for (;;) {
      const body = await read(hostId, kind, params);
      if (RESTORING.has(body?.state)) {
        await wait(Math.max(1, Number(body.retryAfter) || 1) * 1000);
        continue;
      }
      if (body?.state !== 'ready') throw stoppedFailure(`cloud host is ${body?.state ?? 'unavailable'}`, 'host-not-stopped');
      if (EMPTY_REASONS.has(body.reason)) return emptyPage(kind);
      return body;
    }
  }

  async function readLists(hostId) {
    return ready(hostId, 'lists', { limit: 50 });
  }

  async function readChat(hostId, args = {}) {
    const key = `${hostId}\0${args.sessionId}`;
    if (args.older && typeof args.older === 'object') {
      const older = args.older;
      const totalBefore = chatTotals.get(key);
      const cursor = Number.isInteger(totalBefore) ? Math.max(0, totalBefore - older.before) : older.before;
      const page = await ready(hostId, 'chat', { sessionId: args.sessionId, limit: older.count ?? 50, before: cursor });
      const messages = Array.isArray(page.messages) ? page.messages : [];
      const total = Number.isInteger(page.total) ? page.total : totalBefore ?? 0;
      chatTotals.set(key, total);
      const until = Math.max(0, total - cursor);
      return {
        older: true, messages, presents: [],
        base: Math.max(0, until - messages.length), presentBase: 0,
        until: older.before, presentUntil: older.presentBefore ?? 0, total,
      };
    }
    const limit = Number.isInteger(args.tail) && args.tail > 0 ? args.tail : 50;
    const page = await ready(hostId, 'chat', { sessionId: args.sessionId, limit });
    const messages = Array.isArray(page.messages) ? page.messages : [];
    const total = Number.isInteger(page.total) ? page.total : messages.length;
    chatTotals.set(key, total);
    return {
      messages, presents: [], compactions: [], rebuilds: [],
      base: Math.max(0, total - messages.length), total,
      presentBase: 0, presentTotal: 0,
    };
  }

  async function command(hostId, name, args = {}) {
    if (name === 'invoke') return request(hostId, args.op, args.args ?? {});
    // 止まっている間は流れてくる出来事が無い。見張りは何もせずに終える
    if (name === 'watchSession' || name === 'unwatchSession') return null;
    if (name === 'listSessions') return (await readLists(hostId)).sessions ?? [];
    if (name === 'loadSession') return readChat(hostId, args);
    throw stoppedFailure(`${name} is not readable from a stopped cloud host`, 'unsupported-stopped-read');
  }

  async function request(hostId, op, args = {}) {
    if (op === 'channels.list') {
      const lists = await readLists(hostId);
      return { channels: lists.channels ?? [] };
    }
    if (op === 'channels.get') {
      const lists = await readLists(hostId);
      return (lists.channels ?? []).find(channel => channel?.id === args.channelId) ?? null;
    }
    if (op === 'channels.read') {
      const page = await ready(hostId, 'channel', {
        channelId: args.channelId,
        ...(args.threadId ? { threadId: args.threadId } : {}),
        ...(args.limit ? { limit: args.limit } : {}),
        ...(args.before !== undefined && args.before !== null ? { before: args.before } : {}),
      });
      return { posts: page.posts ?? [], total: page.total ?? 0, nextBefore: page.nextBefore ?? null };
    }
    // stopped-read はチャンネルの一覧を返すが、bot と状態の名簿は返さない。読めないことにして一覧全体を落とさない
    if (op === 'bots.list') return { bots: [] };
    if (op === 'statuses.list') return [];
    if (op === 'statuses.renames') return { renames: [] };
    throw stoppedFailure(`${op} is not readable from a stopped cloud host`, 'unsupported-stopped-read');
  }

  return { command, request, read: ready };
}
