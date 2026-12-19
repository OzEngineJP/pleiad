// Copilot CLI の ACP の session/update と session/load の再生を、Pleiad の共通の会話の形
// （{ uuid, role, text, thinking?, toolCalls? }）へ写す。写し方は devin-normalize.mjs・grok-normalize.mjs と同じ。
import crypto from 'node:crypto';
import { MAX_RESULT_CHARS, cutText } from './shared.mjs';
import { normalizeLegacyToolName } from '../legacy-names.mjs';
import { computerResult, computerFailed, acpComputerText } from './computer-delivery.mjs';

const contentText = value => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(contentText).join('\n');
  if (value?.type === 'text') return String(value.text ?? '');
  if (value?.content) return contentText(value.content);
  return '';
};
const inputOf = value => value && typeof value === 'object' ? value : value == null ? {} : { value };

export function createCopilotMapper(sessionId, emit = () => {}, { messageNamespace = null } = {}) {
  const messages = [], tools = new Map(), toolStates = new Map();
  let emitTurn = emit;
  let current = null, expectedEcho = null, echo = '', live = false, turn = null;
  // 役が替わって作った行の数（uuid の番号）と、いまの行がその発言を何件目に分けたものか。分けた行は番号を進めない
  let logical = 0, piece = 1, rowEnded = false;
  // 送ったが回の中ではまだ置けない途中送信（Copilot の _session/steering は injected の合図だけを返す。{ text }）
  const pendingUsers = [];
  const injectedKeys = new Map();   // key -> 置いた user 行の uuid（同じ差し込みを二重に置かない）
  // 1 つの返答は「考えた内容・本文」の行と「道具」の行に分けて持つ（grok-normalize と同じ）
  function row(role, part = null) {
    const prev = current;
    const split = role === 'assistant' && prev?.role === 'assistant' && (part === 'text' ? prev.toolCalls?.length
      : part === 'thinking' ? prev.text || prev.toolCalls?.length : part === 'tool' ? prev.text : false);
    if (prev?.role === role && !split) return prev;
    if (split) { closeRow(); piece++; } else { logical++; piece = 1; }
    const at = `${logical - 1}${piece > 1 ? `:${piece}` : ''}`;
    const uuid = `${sessionId}:${messageNamespace ? `${messageNamespace}:` : ''}${role}:${at}`;
    current = live
      ? { uuid, liveUuid: `${sessionId}:${turn}:${role}:${at}`, role, text: '', at: null }
      : { uuid, role, text: '', at: null, positional: true };
    messages.push(current);
    rowEnded = false;
    return current;
  }
  function send(event) { if (live) emitTurn({ ...event, sessionId }); }
  function closeRow() {
    if (rowEnded || current?.role !== 'assistant') return;
    rowEnded = true;
    send({ type: 'text.end', uuid: current.uuid, ...(current.liveUuid ? { liveUuid: current.liveUuid } : {}) });
  }
  function flushQueued() {
    while (pendingUsers.length) {
      const entry = pendingUsers.shift();
      current = null;
      const message = row('user');
      message.text = entry.text;
      entry.nativeId = message.liveUuid ?? message.uuid;
    }
  }
  function accept(update) {
    const kind = update?.sessionUpdate;
    if (kind === 'usage_update') {
      const used = Number(update.used), size = Number(update.size);
      if (live && Number.isFinite(used) && Number.isFinite(size) && size > 0) send({ type: 'contextWindow', usedTokens: used, windowTokens: size });
      return;
    }
    if (kind === 'user_message_chunk') {
      const text = contentText(update.content);
      if (live && expectedEcho !== null && !current?.thinking && !current?.toolCalls?.length && current?.role === 'user') {
        echo += text;
        if (expectedEcho.startsWith(echo)) { if (echo === expectedEcho) expectedEcho = null; return; }
        // 送った文と違う入力が返ってきたら、届いた文を残す（黙って落とさない）
        current.text = current.sent = echo; expectedEcho = null; return;
      }
      const message = row('user');
      message.text += text;
      if (typeof message.sent === 'string') message.sent += text;
    } else if (kind === 'agent_message_chunk') {
      expectedEcho = null;
      flushQueued();
      const text = contentText(update.content), message = row('assistant', text ? 'text' : null);
      message.text += text;
      if (text) send({ type: 'text.delta', text });
    } else if (kind === 'agent_thought_chunk') {
      expectedEcho = null;
      flushQueued();
      const text = contentText(update.content), message = row('assistant', text ? 'thinking' : null);
      if (!message.thinking) send({ type: 'thinking.start' });
      message.thinking = (message.thinking ?? '') + text;
      if (text) send({ type: 'thinking.delta', text });
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      flushQueued();
      const id = update.toolCallId;
      if (typeof id !== 'string' || !id) return;
      const state = toolStates.get(id) ?? { toolCallId: id };
      for (const key of ['title', 'name', 'kind', 'status', 'rawInput', 'rawOutput', 'content', 'locations']) {
        if (update[key] != null) state[key] = structuredClone(update[key]);
      }
      toolStates.set(id, state);
      let call = tools.get(id);
      if (!call) {
        const message = row('assistant', 'tool');
        call = { id, name: normalizeLegacyToolName(String(state.title ?? state.name ?? state.kind ?? 'tool')), input: inputOf(state.rawInput), result: null };
        const first = !message.toolCalls?.length;
        (message.toolCalls ??= []).push(call); tools.set(id, call);
        if (first) { rowEnded = true; send({ type: 'text.end', uuid: message.uuid, ...(message.liveUuid ? { liveUuid: message.liveUuid } : {}) }); }
        // ACP の kind: 'execute' はシェルのコマンド（名前は自由な題なので、名前では見分けられない。core/shell-tools.mjs）
        send({ type: 'tool.start', id, name: call.name, input: call.input, ...(state.kind === 'execute' ? { shell: true } : {}) });
      }
      call.name = normalizeLegacyToolName(String(state.title ?? state.name ?? state.kind ?? 'tool'));
      call.input = inputOf(state.rawInput);
      if (['completed', 'failed', 'cancelled'].includes(state.status)) {
        const raw = contentText(state.content) || contentText(state.rawOutput)
          || (state.rawOutput != null ? JSON.stringify(state.rawOutput) : '');
        const cut = text => ({ text: cutText(text, MAX_RESULT_CHARS, '\n…'), truncated: text.length > MAX_RESULT_CHARS });
        const computerTool = /(?:pleiad|ply)_computer/.test(call.name) || /(?:pleiad|ply)_computer/.test(String(state.rawInput?.tool_name ?? '')); // legacy-name-ok
        const result = computerTool ? computerResult(acpComputerText(raw), cut) : cut(raw);
        result.isError = state.status !== 'completed' || computerFailed(result.computer);
        const changed = JSON.stringify(call.result) !== JSON.stringify(result);
        call.result = result;
        if (changed) send({ type: 'tool.result', id, ...result });
      }
    }
  }
  return {
    accept,
    setEmit: emit => { emitTurn = emit; },
    getToolCall: id => toolStates.has(id) ? structuredClone(toolStates.get(id)) : null,
    /**
     * sent は送る全文（Pleiad の指示を前に足したもの）。shown は人が書いた分（先頭のメモと `!` の結果を含む）で、行の text にする
     */
    beginTurn(sent, shown = sent) {
      current = null; live = true; turn = crypto.randomUUID();
      Object.assign(row('user'), { text: shown, sent });
      expectedEcho = sent; echo = '';
      return current.liveUuid ?? current.uuid;
    },
    /** 走っているターンへの途中送信（_session/steering が injected を返した時点で置く）。戻り値は置いた行の nativeId */
    injectUser(text, key = null) {
      if (key && injectedKeys.has(key)) return injectedKeys.get(key);
      current = null;
      const message = row('user');
      message.text = String(text);
      const nativeId = message.liveUuid ?? message.uuid;
      if (key) injectedKeys.set(key, nativeId);
      return nativeId;
    },
    /** 途中送信を積む（次の出力の直前に user 行にする）。戻り値はまだ置いていない分の取り消し */
    queueUser(text) {
      const entry = { text: String(text) };
      pendingUsers.push(entry);
      const withdraw = () => { const i = pendingUsers.indexOf(entry); if (i >= 0) pendingUsers.splice(i, 1); };
      Object.defineProperty(withdraw, 'nativeId', { get: () => entry.nativeId });
      return withdraw;
    },
    finish() {
      closeRow();
      while (pendingUsers.length) {
        const entry = pendingUsers.shift();
        current = null;
        const message = row('user');
        message.text = entry.text;
        entry.nativeId = message.liveUuid ?? message.uuid;
      }
      live = false;
    },
    messages: () => structuredClone(messages),
  };
}
