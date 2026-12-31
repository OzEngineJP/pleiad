// 止まったホストの読み取りで外へ出す項目の絞り込み（1 か所だけ）。
// 秘密や大きなデータ（bot の persona・folders・iconImage・account・endpoint、チャンネルの cwd・memo・people・createdBy、
// 投稿の大きな presents）を落とす。新しい項目が bot・チャンネルに増えても、この表に足さない限り外へ出ない。

export const READ_TEXT = 100_000;
export const READ_RESULT_TEXT = 20_000;

/** 停止中読み取りで外へ出す bot の項目（cloud-storage.py の BOT_KEYS・test_cloud_storage.py の BOT_SHOWN と同じ） */
export const BOT_SHOWN_KEYS = Object.freeze([
  'id', 'name', 'icon', 'color', 'backend', 'plain', 'createdAt',
]);

/** 停止中読み取りで外へ出すチャンネルの項目（cloud-storage.py の CHANNEL_KEYS・test_cloud_storage.py の CHANNEL_SHOWN と同じ） */
export const CHANNEL_SHOWN_KEYS = Object.freeze([
  'id', 'kind', 'name', 'purpose', 'home', 'botId', 'workspaceId', 'createdAt', 'archivedAt', 'lastPostAt', 'notify',
]);

/** 停止中の一覧には指示・トリガ・実行先の情報を渡さない。 */
export function sanitizeRoutineRow({ id, name, botId, channelId, paused, nextAt, last }) {
  return { id, name, botId, channelId, paused, nextAt, ...(last && { last: { state: last.state, at: last.at } }) };
}

export function clipped(value, max) {
  return typeof value === 'string' && value.length > max ? value.slice(0, max) : value;
}

/** bot の 1 行から、停止中に見せてよい項目だけを残す */
export function sanitizeBotRow(bot) {
  if (!bot || typeof bot !== 'object') return null;
  const row = {};
  for (const key of BOT_SHOWN_KEYS) {
    if (Object.hasOwn(bot, key) && bot[key] !== undefined) row[key] = bot[key];
  }
  return row;
}

/** チャンネルの 1 行から、停止中に見せてよい項目だけを残す（direct は forViewer 済みの peerUid・viewerUid・最小の people を保つ） */
export function sanitizeChannelRow(channel) {
  if (!channel || typeof channel !== 'object') return null;
  const row = {};
  for (const key of CHANNEL_SHOWN_KEYS) {
    if (Object.hasOwn(channel, key) && channel[key] !== undefined) row[key] = channel[key];
  }
  if (Array.isArray(channel.members)) {
    row.members = channel.members.filter((m) => typeof m === 'string');
  }
  if (channel.kind === 'direct') {
    const people = [];
    for (const person of Array.isArray(channel.people) ? channel.people : []) {
      if (!person || typeof person !== 'object' || typeof person.uid !== 'string') continue;
      const entry = { uid: person.uid };
      if (typeof person.name === 'string') entry.name = person.name;
      people.push(entry);
    }
    row.people = people;
    if (typeof channel.viewerUid === 'string') row.viewerUid = channel.viewerUid;
    if (typeof channel.peerUid === 'string') row.peerUid = channel.peerUid;
  }
  return row;
}

/** チャンネルの投稿 1 件の本文を切り詰め、大きな presents を省く（presentsOmitted: true） */
export function sanitizePost(post) {
  if (!post || typeof post !== 'object') return post;
  const { presents } = post;
  const keys = ['id', 'channelId', 'threadId', 'author', 'text', 'mentions', 'at', 'state', 'turn', 'failure',
    'notice', 'attachments', 'reactions', 'taint', 'routine', 'proxy', 'to', 'clientId', 'answerTo', 'editedAt', 'completedAt', 'deletedAt',
    'failedWithBody', 'callEnd', 'branchOf', 'carriedBy'];
  const out = Object.fromEntries(keys.filter(key => Object.hasOwn(post, key)).map(key => [key, post[key]]));
  if (typeof out.text === 'string') out.text = clipped(out.text, READ_TEXT);
  if (Array.isArray(presents) ? presents.length > 0 : Boolean(presents)) {
    out.presentsOmitted = true;
  }
  return out;
}

// 起きている時の行が持つ、本文とツール呼び出しのほかの欄（core/system-messages.mjs・history.mjs の prepareMessages・shell-runs.mjs・send-schedule.mjs）
const CHAT_ROW_KEYS = Object.freeze([
  'backend', 'kind', 'groupUuid', 'lastUuid',
  'tag', 'innerKind', 'body', 'hidden', 'reason', 'history', 'channel', 'threadId', 'postId', 'from', 'sentAt',
  'command', 'output', 'stdout', 'stderr', 'exitCode', 'pending', 'running', 'skip', 'kept', 'stopped', 'timedOut', 'truncated', 'runId',
  'sentByHuman', 'sentByHandoff', 'sentByResume', 'internalTaskNotice', 'scheduledFor',
]);
const SENDER_KEYS = Object.freeze(['by', 'via', 'sessionId', 'title', 'backend', 'botId', 'name', 'icon']);

/** チャット履歴 1 行の本文・ツール結果を切り詰める */
export function sanitizeChatMessage(message) {
  if (!message || typeof message !== 'object') return message;
  const { role, uuid, text, at, ts, toolCalls } = message;
  const out = { role, uuid: uuid ?? null, text: text ?? '', at: at ?? ts ?? null, ts: ts ?? at ?? null };
  for (const key of CHAT_ROW_KEYS) if (message[key] !== undefined) out[key] = clipped(message[key], READ_TEXT);
  if (message.sentBy && typeof message.sentBy === 'object') {
    out.sentBy = Object.fromEntries(SENDER_KEYS.filter(key => message.sentBy[key] !== undefined).map(key => [key, message.sentBy[key]]));
  }
  if (Array.isArray(toolCalls)) out.toolCalls = toolCalls;
  if (typeof out.text === 'string') out.text = clipped(out.text, READ_TEXT);
  if (Array.isArray(out.toolCalls)) {
    out.toolCalls = out.toolCalls.map((call) => {
      if (!call || typeof call !== 'object') return call;
      const { id, name, input, result, isError } = call;
      const next = { id, name, input, result, isError };
      if (typeof next.result === 'string') {
        next.result = clipped(next.result, READ_RESULT_TEXT);
      } else if (next.result && typeof next.result === 'object' && typeof next.result.text === 'string') {
        next.result = { ...next.result, text: clipped(next.result.text, READ_RESULT_TEXT) };
      }
      return next;
    });
  }
  return out;
}

/** channels.people の答えを停止中の形に整える（canRemove は常に false） */
export function sanitizePeopleAnswer(answer, { includeRoster = false } = {}) {
  if (!answer || typeof answer !== 'object') return answer;
  if (!includeRoster) {
    if (!answer.enabled) {
      return { state: 'ready', enabled: false, people: [], viewerUid: null };
    }
    return {
      state: 'ready',
      enabled: true,
      people: (Array.isArray(answer.people) ? answer.people : []).map((person) => ({
        uid: person.uid,
        addedBy: typeof person.addedBy === 'string' ? person.addedBy : null,
        addedAt: Number.isFinite(person.addedAt) ? person.addedAt : 0,
      })),
      viewerUid: typeof answer.viewerUid === 'string' ? answer.viewerUid : null,
    };
  }
  return { ...answer, canRemove: false };
}
