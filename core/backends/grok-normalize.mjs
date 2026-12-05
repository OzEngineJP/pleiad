// ACP replay and live updates use the same normalized transcript shape as the
// existing backends: { uuid, role, text, thinking?, toolCalls? }.
// 写し方は devin-normalize.mjs と同じ（ACP の sessionUpdate の形は共通）。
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
// Grok が途中送信（_x.ai/interject）を履歴に残すときの包み（session/load の再生でだけ返る。実測 1.0.62）
const INTERJECTION = /The user sent a message while you were working:\n<user_query>\n([\s\S]*?)\n<\/user_query>\nIf the user is asking for a response, address the user first\. After replying, complete any unfinished tasks from previous turns\./g;
/** 本文の末尾に続く包みを外す。{ head: 包みの前の本文, parts: 包みの中身 }。末尾が包みで終わらなければ null */
function splitInterjections(text) {
  const found = [...text.matchAll(INTERJECTION)];
  let end = text.length;
  const parts = [];
  for (let i = found.length - 1; i >= 0 && found[i].index + found[i][0].length === end; i--) {
    parts.unshift(found[i][1]); end = found[i].index;
  }
  return parts.length ? { head: text.slice(0, end), parts } : null;
}

export function createGrokMapper(sessionId, emit = () => {}, { windowTokens = null, messageNamespace = null } = {}) {
  const messages = [], tools = new Map(), toolStates = new Map();
  let emitTurn = emit;
  let current = null, expectedEcho = null, echo = '', live = false, turn = null;
  // 役が替わって作った行の数（uuid の番号）と、いまの行がその発言を何件目に分けたものか。分けた行は番号を進めない（既存の会話の uuid を変えない）
  let logical = 0, piece = 1, rowEnded = false;
  // uuid は位置から作る（ホスト記録の無いネイティブの会話は、この uuid のまま再開・再起動の後も同じ行を指す）。
  // ただし圧縮で位置がずれると別の発言に当たるので、ホスト記録に重ねるときは使わない（core/conversations.mjs の mergeMessages）。
  // 再生（session/load）の行には positional の印を付け、順序と中身で当てさせる。ライブの行には、ターンごとの乱数の入った liveUuid を付ける
  // 送ったが回の中ではまだ置けない途中送信（エコーが来ないので自分で行を作る。{ text }）と、直近に届いた回の区切り
  const pendingUsers = [];
  const injectedKeys = new Map();   // interjectionId -> 置いた user 行の uuid（通知の重複で二重に置かない）
  let turnBoundary = false;
  let usageTotals = {}, measuredUsage = false;
  const usagePrompts = new Set();
  function recordUsage(update) {
    if (!live) return;
    if (typeof update.prompt_id === 'string') {
      if (usagePrompts.has(update.prompt_id)) return;
      usagePrompts.add(update.prompt_id);
    }
    const raw = update.usage && typeof update.usage === 'object' ? update.usage : {};
    const count = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
    const completeUsage = raw.usageIsIncomplete !== true;
    const completeCost = completeUsage && raw.costIsPartial !== true;
    const ticks = completeCost ? count(raw.costUsdTicks) : null;
    const next = { inputTokens: completeUsage ? count(raw.inputTokens) : null, outputTokens: completeUsage ? count(raw.outputTokens) : null,
      cachedTokens: completeUsage ? count(raw.cachedReadTokens) : null, costUsd: ticks == null ? null : ticks / 1e10 };
    for (const [key, value] of Object.entries(next)) {
      usageTotals[key] = value == null || (measuredUsage && usageTotals[key] == null) ? null : (usageTotals[key] ?? 0) + value;
    }
    measuredUsage = true;
    send({ type: 'usage', ...usageTotals });
  }
  // queued の回の出力が始まる直前に、送った順に user 行を 1 つ置く。
  // 送った時点ではなくターンの境界で置くので、流れている元の行（user の echo・assistant の本文）を分断しない
  function flushQueued() {
    if (turnBoundary && pendingUsers.length) {
      const entry = pendingUsers.shift();
      current = null;
      const message = row('user');
      message.text = entry.text;
      entry.nativeId = message.liveUuid ?? message.uuid;
      turnBoundary = false;
    }
  }
  // 再生の途中送信は Grok の包み（INTERJECTION）に入って返り、続けて送った分は 1 行につながる。
  // 包みを外して 1 通ずつ別の user 行にする（ライブで置いた行と同じ本文にし、記録に重ねたとき二重に出さない）。
  // 包みの前の本文（返答の前に届いた分が続いたターンの発言）はその行に残す
  function unwrapInterjections(message) {
    const split = splitInterjections(message.text);
    if (!split) return;
    const [head, ...parts] = split.head ? [split.head, ...split.parts] : split.parts;
    message.text = head;
    for (const part of parts) { current = null; row('user').text = part; }
    current = null;
  }
  // 1 つの返答は Claude と同じく「考えた内容・本文」の行と「道具」の行に分けて持つ（本文の後に道具が来たら分ける。道具の後の本文・考えた内容も分ける）。
  // 履歴の画面は 1 行を「考えた内容 → 道具 → 本文」の順に描くので、分けないと道具が本文の上に移る。part は今来たものの種類（text / thinking / tool）
  function row(role, part = null) {
    const prev = current;
    const split = role === 'assistant' && prev?.role === 'assistant' && (part === 'text' ? prev.toolCalls?.length
      : part === 'thinking' ? prev.text || prev.toolCalls?.length : part === 'tool' ? prev.text : false);
    if (prev?.role === role && !split) return prev;
    if (split) { closeRow(); piece++; } else { logical++; piece = 1; }
    // 1 件目の番号は今までのまま、2 件目以降にだけ印を足す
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
  // 行を閉じる（uuid 付きの text.end）。Claude が発言ごとに出すのと同じ。道具の行は作るときに出すので、二度は出さない
  function closeRow() {
    if (rowEnded || current?.role !== 'assistant') return;
    rowEnded = true;
    send({ type: 'text.end', uuid: current.uuid, ...(current.liveUuid ? { liveUuid: current.liveUuid } : {}) });
  }
  function accept(update) {
    const kind = update?.sessionUpdate;
    if (kind === 'usage_update') {
      // used/size は文脈の占有、cost はセッションの費用（形は Devin と同じ）
      const used = Number(update.used), size = Number(update.size);
      if (live && Number.isFinite(used) && Number.isFinite(size) && size > 0) send({ type: 'contextWindow', usedTokens: used, windowTokens: size });
      // usage_update cost is session-wide; turn_completed provides this turn's bill.
      return;
    }
    // Grok のターンの終わり（_x.ai/session_notification で届く）。usage はターンのモデル呼び出しの合計（課金の量）で、
    // 呼び出しが 2 回なら文脈の占有のほぼ 2 倍になる（2026-10-19 実機）。文脈の量としては出さない
    if (kind === 'turn_completed') {
      recordUsage(update);
      turnBoundary = true;
      return;
    }
    if (kind === 'auto_compact_started') {
      send({ type: 'compaction', phase: 'start', trigger: 'auto', beforeTokens: update.tokens_used,
        windowTokens: update.context_window, reason: update.reason });
      return;
    }
    if (kind === 'auto_compact_completed') {
      send({ type: 'compaction', phase: 'complete', trigger: 'auto', beforeTokens: update.tokens_before,
        afterTokens: update.tokens_after, summary: update.summary_preview });
      return;
    }
    if (kind === 'auto_compact_failed') {
      send({ type: 'compaction', phase: 'failed', trigger: 'auto', reason: update.error });
      return;
    }
    if (kind === 'auto_compact_cancelled') {
      send({ type: 'compaction', phase: 'aborted', trigger: 'auto', reason: update.reason });
      return;
    }
    // Grok のフックの実行（_x.ai/session_notification で届く）
    if (kind === 'hook_run_started') { send({ type: 'hookRun', phase: 'started' }); return; }
    if (kind === 'hook_execution') { send({ type: 'hookRun', phase: 'response' }); return; }
    if (kind === 'user_message_chunk') {
      const text = contentText(update.content);
      if (live && expectedEcho !== null && !current?.thinking && !current?.toolCalls?.length && current?.role === 'user') {
        echo += text;
        if (expectedEcho.startsWith(echo)) { if (echo === expectedEcho) expectedEcho = null; return; }
        // Preserve unexpected delivered input rather than silently losing it.
        current.text = current.sent = echo; expectedEcho = null; return;
      }
      // 返答の前に届いた途中送信は同じ行に続く。再生でも同じ行に続くので、送った全文にも足す（記録の照合のハッシュ）
      const message = row('user');
      message.text += text;
      if (typeof message.sent === 'string') message.sent += text;
      if (!live) unwrapInterjections(message);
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
        // 道具の行の id を、最初の道具の前に知らせる（Claude は道具だけの発言ごとに、本文の無い text.end を出す）。続く道具は同じ行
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
     * sent は送る全文（Pleiad の指示を前に足したもの）。エコーの照合にだけ使う。shown は人が書いた分（先頭のメモと `!` の結果を含む）で、
     * 行の text にする。sent は行に持たせ、記録は全文のハッシュだけを残して、再生の全文を原文に戻すのに使う
     */
    beginTurn(sent, shown = sent) {
      current = null; live = true; turn = crypto.randomUUID();
      usageTotals = {}; measuredUsage = false; usagePrompts.clear();
      Object.assign(row('user'), { text: shown, sent });
      expectedEcho = sent; echo = ''; turnBoundary = false;
      return current.liveUuid ?? current.uuid;
    },
    // Grok は途中送信を user_message_chunk でエコーしない（実測 1.0.62）。
    // 書いた直後に pendingUsers に積み、次の回の出力が始まる直前に user 行として置く（flushQueued）。
    // 戻り値はまだ置いていない分の取り消し（確実に届かなかった早期の拒否で acp-steer が呼ぶ）
    queueUser(text) {
      const entry = { text: String(text) };
      pendingUsers.push(entry);
      const withdraw = () => { const i = pendingUsers.indexOf(entry); if (i >= 0) pendingUsers.splice(i, 1); };
      Object.defineProperty(withdraw, 'nativeId', { get: () => entry.nativeId });
      return withdraw;
    },
    /**
     * `_x.ai/session/interjection` の通知（ターン内への差し込みが session の流れに入った合図）。
     * 通知が届いた位置へ user 行を作り、履歴と対応付ける実際の uuid を返す（delivered の nativeId に使う）。
     * 受理時に queueUser で積んだ自分の分はここで置くので、取りこぼしの保険（finish の末尾置き）から外す。
     */
    injectUser(text, key = null) {
      if (key && injectedKeys.has(key)) return injectedKeys.get(key);
      current = null;
      const message = row('user');
      message.text = String(text);
      const nativeId = message.liveUuid ?? message.uuid;
      if (key) injectedKeys.set(key, nativeId);
      return nativeId;
    },
    finish() {
      closeRow();
      // 送ったのに回られず残った分（中断・既読不明）は、送った順に末尾へ置いて無くさない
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
