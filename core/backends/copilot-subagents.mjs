// Copilot CLI の子エージェント（task ツールが起こす子）の読み出し。
//
// ACP は子の会話を公開しないが、CLI が会話ごとに書く <COPILOT_HOME>/session-state/<sessionId>/events.jsonl に、
// 子の出来事が agentId 付きで残る（1.0.129 実測）。
//   subagent.started   { toolCallId, agentDisplayName, model, ... }   envelope.agentId が子の id、toolCallId が親の task ツールの呼び出し
//   subagent.completed { toolCallId, durationMs, totalToolCalls, ... }
//   user.message / assistant.message / tool.execution_complete   子の発言・ツールも同じ envelope.agentId で並ぶ
// 書き込み中でも読めるよう、毎回ファイルを読み直す（読み取りだけ。CLI の置き場へは書かない）。
import fs from 'node:fs';
import path from 'node:path';
import { copilotHome } from './copilot-internal.mjs';

/** home は COPILOT_HOME。アカウントの会話はそのアカウントの置き場、無ければ既定（~/.copilot） */
const homeOf = (home) => home || copilotHome();

const eventsFile = (home, sessionId) => path.join(homeOf(home), 'session-state', String(sessionId ?? ''), 'events.jsonl');

/** 会話の記録を行ごとの出来事にする。読めない行・無いファイルは飛ばす */
async function readEvents(home, sessionId) {
  const sid = String(sessionId ?? '').trim();
  if (!sid || /[\\/]/.test(sid) || sid === '.' || sid === '..') return [];
  let raw;
  try { raw = await fs.promises.readFile(eventsFile(home, sid), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { const event = JSON.parse(line); if (event && typeof event === 'object') out.push(event); } catch { /* 書きかけの最終行 */ }
  }
  return out;
}

const agentOf = (event) => (typeof event?.agentId === 'string' && event.agentId ? event.agentId : null);

/** 子の id（新しく起きた順） */
export async function listCopilotSubagents({ home, sessionId } = {}) {
  const seen = new Set();
  for (const event of await readEvents(home, sessionId)) {
    if (event.type === 'subagent.started' && agentOf(event)) seen.add(agentOf(event));
  }
  return [...seen].reverse();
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
  const events = await readEvents(home, sessionId);
  const results = new Map();
  for (const event of events) {
    if (event.type === 'tool.execution_complete' && agentOf(event) === aid && typeof event.data?.toolCallId === 'string') results.set(event.data.toolCallId, resultOf(event));
  }
  const out = [];
  for (const event of events) {
    if (agentOf(event) !== aid) continue;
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
  for (const event of await readEvents(home, sessionId)) {
    if (event.type === 'subagent.started' && agentOf(event) === aid && typeof event.data?.toolCallId === 'string') return event.data.toolCallId;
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
  const events = await readEvents(home, sessionId);
  for (const event of events) {
    if (agentOf(event) !== aid) continue;
    if (event.type === 'subagent.started') { started = event.timestamp ?? null; toolCallId = event.data?.toolCallId ?? null; }
    else if (event.type === 'subagent.completed') { ended = 'completed'; endedAt = event.timestamp ?? null; }
  }
  if (!started) return null;
  if (!ended && toolCallId) {
    const done = events.find(event => event.type === 'tool.execution_complete' && event.data?.toolCallId === toolCallId);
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
