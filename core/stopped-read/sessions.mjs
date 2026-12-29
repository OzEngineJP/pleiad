// 止まったホストの会話一覧（listSessions）と会話履歴（loadSession）の読み取り専用実装。
// pleiad-agent の snapshot.json（/agent/.pleiad-agent/sessions/<nativeId>/）と
// Pleiad 本体の conversations/<id>.json の両方を読む。ディスクへは一切書かない。
import path from 'node:path';
import { backend as pleiadAgent, historyMessages, readAgentHistory } from '../backends/pleiad-agent.mjs';
import { sessionFilePath, coveredRowIds, mergeMessages, presentedRows } from '../conversations.mjs';
import { contentLength, isCompressed, unpackSync } from '../conversation-file.mjs';
import { applyRewindMark, nativeUuid } from '../rewind.mjs';
import { transcriptRows } from '../history.mjs';
import { decorateRows } from '../load-session.mjs';
import { createShellRuns } from '../shell-runs.mjs';
import { READ_FILE_CAP, READ_INDEX_CAP, ReadTooLargeError, inspectFileSafeSync, readBufferOptionalSync } from './safe-fs.mjs';
import { sanitizeChatMessage } from './sanitize.mjs';

export const READ_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
export const AGENT_SESSION_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;
export const READ_LIMIT = 200;

const ENCRYPTION_MAGIC = Buffer.from('PLEIADEA', 'ascii');
// 行を整える関数だけを使う（コマンドは走らせないので、保存先も知らせ先も持たない）
const shellRuns = createShellRuns({ store: null, emit() {} });
// 起きているホストが行を整えるのに読む会話の値
const ROW_FIELDS = ['taskNotices', 'relayed', 'deliveries', 'scheduledSends', 'shellExits', 'shellKept', 'shellPending'];
const READ_SESSION_FIELDS = [
  'backend', 'title', 'status', 'statusChangedAt', 'completedAt', 'parent',
  'mode', 'model', 'effort', 'cwd', 'unsent', 'bot', 'lastModified', 'readAt',
];

/** 末尾から limit 件を before（非負整数インデックス、無ければ末尾）の手前から切り出す */
export function paged(rows, limit, before) {
  const end = before === undefined || before === null ? rows.length : Math.min(before, rows.length);
  const start = Math.max(0, end - limit);
  return {
    rows: rows.slice(start, end),
    nextBefore: start > 0 ? start : null,
    total: rows.length,
  };
}

/** 個人の置き場への入口はホストのオーナーだけ。会話ごとの所属は本体の conversationScope が判定する。 */
export const mayReadWorkspace = who => who.workspaceId !== null || who.owner;

function isEncryptedPrefix(buf) {
  return Boolean(buf) && buf.length >= ENCRYPTION_MAGIC.length && buf.subarray(0, ENCRYPTION_MAGIC.length).equals(ENCRYPTION_MAGIC);
}

function isEncryptedEventLog(buf) {
  if (!buf || !buf.length) return false;
  const text = buf.toString('utf8');
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('{')) return false;
    if (/^[A-Za-z0-9+/=]+$/.test(line) && line.length > 8) {
      try {
        if (isEncryptedPrefix(Buffer.from(line, 'base64'))) return true;
      } catch { /* 非 base64 */ }
    }
    return false;
  }
  return false;
}

/** DB の全会話から、閲覧者のワークスペースのチャット一覧を組む（bot 会話・未送信は除く） */
export function readSessionsList(st, who) {
  const { db, entries } = st;
  if (!db) return [];
  if (!mayReadWorkspace(who)) return [];
  const visible = st.sessionAccess(who.workspaceId);
  const fields = new Map();
  const marks = READ_SESSION_FIELDS.map(() => '?').join(',');
  for (const row of db.prepare(
    `SELECT session_id, field, value FROM session_fields WHERE field IN (${marks})`,
  ).iterate(...READ_SESSION_FIELDS)) {
    try {
      let entry = fields.get(row.session_id);
      if (!entry) fields.set(row.session_id, entry = {});
      entry[row.field] = JSON.parse(row.value);
    } catch { continue; }
  }
  const rows = [];
  for (const { session_id: sessionId } of db.prepare('SELECT session_id FROM sessions ORDER BY seq').iterate()) {
    const conv = Object.hasOwn(entries, sessionId) ? entries[sessionId] : null;
    const extra = fields.get(sessionId) ?? {};
    if (!visible(sessionId) || extra.bot || extra.unsent) continue;
    const title = extra.title;
    rows.push({
      id: sessionId,
      backend: extra.backend || conv?.backend || null,
      title: typeof title === 'string' && title ? title : '(no title)',
      status: extra.status ?? null,
      statusChangedAt: extra.statusChangedAt ?? null,
      completedAt: extra.completedAt ?? null,
      parent: extra.parent ?? null,
      mode: extra.mode || 'default',
      model: extra.model || '',
      effort: extra.effort || '',
      cwd: extra.cwd ?? null,
      unsent: false,
      bot: null,
      lastModified: extra.lastModified ?? null,
      readAt: extra.readAt ?? null,
    });
  }
  const stampOf = (row) => (typeof row.lastModified === 'number' && Number.isFinite(row.lastModified) ? row.lastModified : 0);
  rows.sort((a, b) => (stampOf(b) - stampOf(a)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return rows;
}

function readStoredConversationFile(dataDir, sessionId, record) {
  const file = sessionFilePath(sessionId, path.join(dataDir, 'conversations'));
  const buf = readBufferOptionalSync(dataDir, file, READ_FILE_CAP);
  if (buf !== null) {
    if (isEncryptedPrefix(buf)) return { encrypted: true };
    let data;
    try {
      // 上限は展開した後の大きさにも掛ける（メモリの少ないコンテナで読む）
      if (isCompressed(buf) && contentLength(buf) > READ_FILE_CAP) throw new ReadTooLargeError();
      data = JSON.parse(unpackSync(buf).toString('utf8'));
    } catch (e) {
      if (e instanceof ReadTooLargeError) throw e;
      return { corrupt: true, messages: [] };
    }
    return { corrupt: false, messages: Array.isArray(data?.messages) ? data.messages : [] };
  }
  if (Array.isArray(record?.messages)) {
    return { corrupt: false, messages: record.messages };
  }
  return { corrupt: false, messages: [] };
}

async function readNativePleiadAgentMessages({ agentDir, nativeId }) {
  if (!agentDir) return { status: 'missing' };
  const sessionDir = path.join(agentDir, '.pleiad-agent', 'sessions', nativeId);
  const snapshotPath = path.join(sessionDir, 'snapshot.json');
  const snapshotInfo = inspectFileSafeSync(agentDir, snapshotPath, READ_FILE_CAP);
  if (!snapshotInfo) return { status: 'missing' };
  if (isEncryptedPrefix(snapshotInfo.head)) return { status: 'encrypted' };

  const metaPath = path.join(sessionDir, 'meta.json');
  const metaInfo = inspectFileSafeSync(agentDir, metaPath, READ_INDEX_CAP);
  const eventsPath = path.join(sessionDir, 'events.jsonl');
  const eventsInfo = inspectFileSafeSync(agentDir, eventsPath, READ_FILE_CAP);
  if (eventsInfo && isEncryptedEventLog(eventsInfo.head)) return { status: 'encrypted' };

  // meta.json があり pleiad-agent の history モジュールがあれば、本物の readHistory で events.jsonl の追記分も合わせて読む
  if (metaInfo) {
    try {
      const result = await readAgentHistory(nativeId, agentDir);
      if (result) return { status: 'ok', messages: historyMessages(result.messages) };
    } catch { /* 不完全なイベントログなら保存済みの本文だけを読む */ }
  }

  const rawBuf = readBufferOptionalSync(agentDir, snapshotPath, READ_FILE_CAP);
  if (!rawBuf) return { status: 'missing' };
  if (isEncryptedPrefix(rawBuf)) return { status: 'encrypted' };
  let parsed;
  try { parsed = JSON.parse(rawBuf.toString('utf8')); }
  catch { return { status: 'corrupt' }; }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.messages)) {
    return { status: 'corrupt' };
  }
  return { status: 'ok', messages: historyMessages(parsed.messages) };
}

/** 起きているホストの loadSession と同じ順で行を整えてから切り出す（番号も total も、整えた後の行で数える） */
async function historyPage({ sessionId, sidecar, backend, locale, hide }, messages, limit, before) {
  // 秘密の値は切り詰める前に伏せる（切れ目で値の前半が残らないように）。ツール結果は presentedRows が、残りは sanitize が切る。
  // 本文をここで伏せると、本文のハッシュで結ぶ送り主などの印が外れるので、ここではツール結果だけ
  const rowsToShow = structuredClone(messages);
  for (const row of rowsToShow) for (const call of row.toolCalls ?? []) if (call.result) call.result = hide(call.result);
  const { messages: prepared } = await transcriptRows(sessionId, presentedRows(rowsToShow, { locale }), sidecar);
  const decorated = decorateRows(sessionId, prepared, sidecar, { backend: backend === pleiadAgent.id ? pleiadAgent : null, shellRuns });
  const { rows, total, nextBefore } = paged(decorated, limit, before);
  return { state: 'ready', messages: rows.map(row => sanitizeChatMessage(hide(row))), total, nextBefore };
}

function executionMessageIds(record, backend) {
  const fork = record?.forkIds;
  const inherited = fork && fork.nativeId === record.nativeId
    ? new Map(Object.entries(fork.messages ?? {}).map(([raw, visible]) => [visible, raw]))
    : null;
  return (uuid) => nativeUuid(uuid, backend, record?.nativeId) ?? inherited?.get(uuid) ?? null;
}

/**
 * 1 会話の履歴を読む（kind: 'chat'・command: 'loadSession' の本体）。
 * pleiad-agent の snapshot.json（+ events.jsonl）と Pleiad の conversations/<id>.json の両方を読み、
 * メモリ上で重ね合わせてページングする。暗号化・大きすぎ・保存なし等は理由つきで返す。
 */
export async function readSessionHistory({ st, dataDir, agentDir, who, sessionId, limit = 50, before = null, hide }) {
  const { db } = st;
  if (!db || !mayReadWorkspace(who)) {
    return { state: 'ready', reason: 'not_found' };
  }
  const known = db.prepare('SELECT 1 AS found FROM sessions WHERE session_id = ?').get(sessionId);
  if (!known) return { state: 'ready', reason: 'not_found' };

  const names = ['bot', 'unsent', 'backend', 'rewind', ...ROW_FIELDS];
  const fieldRows = db.prepare(
    `SELECT field, value FROM session_fields WHERE session_id = ? AND field IN (${names.map(() => '?').join(',')})`,
  ).all(sessionId, ...names);
  const fields = {};
  for (const row of fieldRows) {
    try { fields[row.field] = JSON.parse(row.value); } catch { /* 壊れた欄は無視 */ }
  }
  const record = Object.hasOwn(st.entries, sessionId) ? st.entries[sessionId] : null;
  if (!st.sessionAccess(who.workspaceId)(sessionId) || fields.bot) {
    return { state: 'ready', reason: 'not_found' };
  }

  const backend = fields.backend || record?.backend || null;
  let stored;
  try {
    stored = readStoredConversationFile(dataDir, sessionId, record);
  } catch (e) {
    if (e instanceof ReadTooLargeError) return { state: 'ready', reason: 'too_large' };
    throw e;
  }

  if (stored.encrypted) return { state: 'ready', reason: 'encrypted' };
  const nativeId = record?.nativeId ?? null;
  const page = rows => historyPage({ sessionId, sidecar: fields, backend, locale: who.locale, hide }, rows, limit, before);

  if (backend !== pleiadAgent.id) {
    // pleiad-agent 以外でも、nativeId が無く conversations/<id>.json に本文が保存されていれば読める
    if (!nativeId && stored.messages.length > 0) {
      return page(stored.messages);
    }
    return { state: 'ready', reason: 'unsupported_backend' };
  }

  // nativeId が無い場合: conversations/<id>.json に本文があればそれを返し、無ければ未送信の空チャット
  if (nativeId === null) {
    if (stored.corrupt) return { state: 'ready', reason: 'no_snapshot' };
    return page(stored.messages);
  }

  let nativeResult;
  if (typeof nativeId !== 'string' || !AGENT_SESSION_ID.test(nativeId)) {
    nativeResult = { status: 'missing' };
  } else {
    try {
      nativeResult = await readNativePleiadAgentMessages({ agentDir, nativeId });
    } catch (e) {
      if (e instanceof ReadTooLargeError) return { state: 'ready', reason: 'too_large' };
      throw e;
    }
  }

  if (nativeResult.status === 'encrypted') {
    return { state: 'ready', reason: 'encrypted' };
  }

  if (nativeResult.status !== 'ok') {
    // ネイティブのスナップショットが無くても、conversations/<id>.json に保存された履歴があればそれを返す
    if (!stored.corrupt && stored.messages.length > 0) {
      return page(stored.messages);
    }
    return { state: 'ready', reason: 'no_snapshot' };
  }

  const mark = fields.rewind && fields.rewind.backend === backend && fields.rewind.nativeId === nativeId
    ? fields.rewind
    : null;
  const recent = applyRewindMark(nativeResult.messages, mark);

  // 起きているホストと同じく、写しが空でも重ねる（行の backend と uuid はここで付く）。メモリ上だけで、レコードにもディスクにも書かない
  const draft = {
    ...(record ?? {}),
    nativeId,
    base: Number.isInteger(record?.base) ? record.base : 0,
    messages: structuredClone(stored.messages),
  };
  if (recent.length > 0) mergeMessages(draft, recent, backend);
  let shown = draft.messages;
  if (recent.length > 0) {
    const dropped = coveredRowIds(shown, recent, executionMessageIds(draft, backend));
    if (dropped.size) shown = shown.filter((m) => !dropped.has(m.uuid));
  }

  return page(shown);
}
