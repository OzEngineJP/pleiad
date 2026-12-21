// Copilot CLI の子エージェント（task ツールが起こす子）の読み出し。
//
// ACP は子の会話を公開しないが、CLI が会話ごとに書く <COPILOT_HOME>/session-state/<sessionId>/events.jsonl に、
// 子の出来事が agentId 付きで残る（1.0.129 実測）。
//   subagent.started   { toolCallId, agentDisplayName, model, ... }   envelope.agentId が子の id、toolCallId が親の task ツールの呼び出し
//   subagent.completed { toolCallId, durationMs, totalToolCalls, ... }
//   user.message / assistant.message / tool.execution_complete   子の発言・ツールも同じ envelope.agentId で並ぶ
// 書き込み中でも読めるよう、ファイルの大きさ・更新時刻が変わっていれば読み直す（読み取りだけ。CLI の置き場へは書かない）。
// 一覧・実行中の一覧・カード検索は子の数だけ呼ぶので、親の記録は 1 回だけ読んで子の id で引ける索引にし、同じ版の間は共有する。
import fs from 'node:fs';
import path from 'node:path';
import { copilotHome } from './copilot-internal.mjs';

/** home は COPILOT_HOME。アカウントの会話はそのアカウントの置き場、無ければ既定（~/.copilot） */
const homeOf = (home) => home || copilotHome();

const eventsFile = (home, sessionId) => path.join(homeOf(home), 'session-state', String(sessionId ?? ''), 'events.jsonl');

const agentOf = (event) => (typeof event?.agentId === 'string' && event.agentId ? event.agentId : null);

const EMPTY = Object.freeze({ order: [], byAgent: new Map(), toolDone: new Map() });

/**
 * 会話の記録（出来事の行。読めない行・無いファイルは飛ばす）と、子の id で引ける索引:
 *   order … subagent.started の子の id（起きた順）/ byAgent … 子ごとの出来事 /
 *   toolDone … toolCallId ごとの最初の tool.execution_complete
 */
function buildIndex(raw) {
  const order = new Set(), byAgent = new Map(), toolDone = new Map();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; /* 書きかけの最終行 */ }
    if (!event || typeof event !== 'object') continue;
    const aid = agentOf(event);
    if (aid) {
      if (!byAgent.has(aid)) byAgent.set(aid, []);
      byAgent.get(aid).push(event);
      if (event.type === 'subagent.started') order.add(aid);
    }
    if (event.type === 'tool.execution_complete' && typeof event.data?.toolCallId === 'string' && !toolDone.has(event.data.toolCallId)) toolDone.set(event.data.toolCallId, event);
  }
  return { order, byAgent, toolDone };
}

const CACHE_MAX = 8;
/** ファイル → { size, mtimeMs, index: Promise }。同じ版の間は、同時の呼び出しも含めて 1 回の読み込みを共有する */
const indexes = new Map();

async function readIndex(home, sessionId) {
  const sid = String(sessionId ?? '').trim();
  if (!sid || /[\\/]/.test(sid) || sid === '.' || sid === '..') return EMPTY;
  const file = eventsFile(home, sid);
  let stat;
  try { stat = await fs.promises.stat(file); } catch { indexes.delete(file); return EMPTY; }
  const hit = indexes.get(file);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
    indexes.delete(file); indexes.set(file, hit);   // 最近使った順
    return hit.index;
  }
  const entry = { size: stat.size, mtimeMs: stat.mtimeMs, index: null };
  // 読めなかった版は残さない（次の呼び出しで読み直す）
  entry.index = fs.promises.readFile(file, 'utf8').then(buildIndex, () => { if (indexes.get(file) === entry) indexes.delete(file); return EMPTY; });
  indexes.delete(file);
  indexes.set(file, entry);
  while (indexes.size > CACHE_MAX) indexes.delete(indexes.keys().next().value);
  return entry.index;
}

/** 子の id（新しく起きた順） */
export async function listCopilotSubagents({ home, sessionId } = {}) {
  return [...(await readIndex(home, sessionId)).order].reverse();
}

const textOf = (value) => (typeof value === 'string' ? value : '');
const inputOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const resultOf = (event) => {
  const result = event?.data?.result;
  if (typeof result?.content === 'string') return result.content;
  if (typeof result?.detailedContent === 'string') return result.detailedContent;
  if (event?.data?.success === false) return textOf(event.data?.error?.message) || null;
  return null;
};

/** 子の発言とツール呼び出し（古い順）。形は Devin・Grok と同じ { uuid, role, text, toolCalls? } */
export async function getCopilotSubagentMessages({ home, sessionId, agentId, limit } = {}) {
  const aid = String(agentId ?? '').trim();
  if (!aid) return [];
  const events = (await readIndex(home, sessionId)).byAgent.get(aid) ?? [];
  const results = new Map();
  for (const event of events) {
    if (event.type === 'tool.execution_complete' && typeof event.data?.toolCallId === 'string') results.set(event.data.toolCallId, resultOf(event));
  }
  const out = [];
  for (const event of events) {
    const uuid = `${sessionId}:${aid}:${event.id ?? out.length}`;
    const at = typeof event.timestamp === 'string' ? event.timestamp : undefined;
    if (event.type === 'user.message') {
      const text = textOf(event.data?.content);
      if (text.trim()) out.push({ uuid, role: 'user', text, ...(at ? { at } : {}) });
    } else if (event.type === 'assistant.message') {
      const text = textOf(event.data?.content);
      const toolCalls = (Array.isArray(event.data?.toolRequests) ? event.data.toolRequests : [])
        .filter(call => typeof call?.toolCallId === 'string' && call.toolCallId)
        .map(call => ({ id: call.toolCallId, name: textOf(call.name) || 'tool', input: inputOf(call.arguments), result: results.get(call.toolCallId) ?? null }));
      if (!text.trim() && !toolCalls.length) continue;
      out.push({ uuid, role: 'assistant', text, ...(toolCalls.length ? { toolCalls } : {}), ...(at ? { at } : {}),
        ...(typeof event.data?.model === 'string' && event.data.model ? { model: event.data.model } : {}) });
    }
  }
  return Number.isInteger(limit) && limit > 0 ? out.slice(-limit) : out;
}

/** 子を起こした親の task ツールの呼び出しの id（subagent.started の toolCallId。ACP の toolCallId と同じ） */
export async function getCopilotSubagentOrigin({ home, sessionId, agentId } = {}) {
  const aid = String(agentId ?? '').trim();
  if (!aid) return null;
  for (const event of (await readIndex(home, sessionId)).byAgent.get(aid) ?? []) {
    if (event.type === 'subagent.started' && typeof event.data?.toolCallId === 'string') return event.data.toolCallId;
  }
  return null;
}

/**
 * 子の状態 { status, startedAt, endedAt }。completed の出来事があれば completed、
 * 親の task ツールが失敗で終わっていれば failed、どちらも無ければ running。子が無ければ null
 */
export async function getCopilotSubagentState({ home, sessionId, agentId } = {}) {
  const aid = String(agentId ?? '').trim();
  if (!aid) return null;
  let started = null, ended = null, endedAt = null, toolCallId = null, failed = false;
  const index = await readIndex(home, sessionId);
  for (const event of index.byAgent.get(aid) ?? []) {
    if (event.type === 'subagent.started') { started = event.timestamp ?? null; toolCallId = event.data?.toolCallId ?? null; }
    else if (event.type === 'subagent.completed') { ended = 'completed'; endedAt = event.timestamp ?? null; }
  }
  if (!started) return null;
  if (!ended && toolCallId) {
    const done = index.toolDone.get(toolCallId);
    if (done) { failed = done.data?.success === false; ended = failed ? 'failed' : 'completed'; endedAt = done.timestamp ?? null; }
  }
  return { status: ended ?? 'running', startedAt: started, endedAt: ended ? endedAt : null };
}

/** 実行中一覧の要約 { messages, said, lastAt, model }（全文を返さずに数える） */
export async function getCopilotSubagentSummary({ home, sessionId, agentId } = {}) {
  const messages = await getCopilotSubagentMessages({ home, sessionId, agentId });
  if (!messages.length) return null;
  return { messages: messages.length, said: messages.map(m => m.text).find(Boolean) ?? null, lastAt: messages.at(-1)?.at ?? null,
    model: messages.findLast(m => m.model)?.model ?? null };
}
