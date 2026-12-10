// Claude Agent SDK のメッセージ形 -> 正規化イベント / NormalizedMessage への変換。
//
// **SDK を import しない**。ここは純粋な関数だけを置く。
// 理由が2つある:
//   1. 「Anthropic の API ストリーム型を知っているのはここだけ」という境界を目に見える形にする。
//      claude.mjs は query() を回すだけ、web は正規化イベントしか知らない。
//   2. LLM もサーバも要らない unit テスト（tests/unit/claude-normalize.mjs）から直接呼べる。
//      既存の unit テストは「core/ を読み込まない」ことで SDK を避けていたので、
//      SDK を引き込むとその方針を壊す。
//
// 正規化イベントの一覧は docs/specs/host.md。
import { MAX_RESULT_CHARS, cutText, keepsFullResult } from "./shared.mjs";
import { t } from "../i18n.mjs";
import { ZERO_COST, resultCost, usageTotals, claudeUsageDelta } from "./claude-cost-state.mjs";
import { computerResult, computerToolInput, isComputerTool } from "./computer-delivery.mjs";
import { cleanSuggestion } from "../prompt-suggestions.mjs";
import { claudeLimitScope } from "../limit-resume.mjs";
import { normalizeLegacyToolName } from "../legacy-names.mjs";

// 履歴のツール結果の切り詰め（fullResults なら切らない）
const cutResult = (raw, full) => !full && raw.length > MAX_RESULT_CHARS
  ? { text: cutText(raw, MAX_RESULT_CHARS, t("claude.truncated")), truncated: true }
  : { text: raw, truncated: false };

/** tool_result の content は string か [{type:"text"}] で来る。文字列に均す */
export function resultText(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(resultText).filter(Boolean).join("\n");
  if (c && typeof c === "object" && typeof c.text === "string") return c.text;
  return "";
}

// A Bash result can acknowledge launch while the process is still alive.
// 起動の知らせは結果の文の頭にある。出力の途中に同じ文字があるだけ（ファイルを cat・grep した結果など）では background にしない（残ると 5 分で「止まっている」と通知が出る）
function backgroundCommandResult(result, content) {
  const id = result?.backgroundTaskId
    ?? resultText(content).match(/^\s*(?:Command|Task) running in background with ID:\s*([\w-]+)/i)?.[1];
  return id ? { commandBackground: true, nativeTaskId: String(id) } : {};
}

/** A headless slash command can finish without a compaction boundary or assistant reply. */
export function createClaudeCompactDiagnostic() {
  let output = '', boundary = false, answer = false;
  return {
    observe(m) {
      if (m?.type === 'system' && m.subtype === 'compact_boundary') boundary = true;
      else if (m?.type === 'system' && m.subtype === 'local_command_output' && typeof m.content === 'string') {
        const raw = m.content.trim();
        const reason = (raw.match(/^<local-command-stdout>([\s\S]*?)<\/local-command-stdout>$/)?.[1] ?? raw).trim();
        if (reason.startsWith('/compact ') && reason.length <= 500) output = reason;
      } else if (m?.type === 'assistant' || (m?.type === 'stream_event' && m.event?.delta?.type === 'text_delta')) answer = true;
    },
    reason() { return !boundary && !answer ? output : ''; },
  };
}

/**
 * SDK メッセージ1件 -> 正規化イベントの配列（0件以上）。
 *
 * `session` イベントはここでは作らない。session_id の追跡は runTurn 側の仕事
 * （1ターンに1回でよく、メッセージ単位の変換とは粒度が違う）。
 *
 * ライブのツール結果は切らない。履歴（transcriptToMessages）は表示に要らない分を
 * 保存の時点で切るが、ライブは v1 が生の SDK メッセージを素通ししていたので、
 * 同じ見た目を保つためにそのまま流す。
 */
/**
 * costBase はターン開始時点の累計（transcript の最後の cost-state。claude-cost-state.mjs）。
 * result の累計からこれを引いて、そのターンの分を usage にする。null は「開始時点が分からない」で、数値を null にする
 * computerIds はターンの間持ち回す Set。pleiad_computer の tool_use の id を覚え、その tool_result だけ印の行を読む
 * （docs/specs/desktop.md「印の行」。画像は image ブロックからではなく印から作る）
 */
/**
 * 失敗の文面がログインの期限切れ（401）か。SDK の印（authFailed）が届かずに例外だけが来たときの控え
 * （`Claude Code returned an error result: Failed to authenticate. API Error: 401 OAuth access token has expired. …`）。
 */
export function isClaudeAuthError(message) {
  return /authentication_failed|access token has expired|failed to authenticate|\bAPI Error:? 401\b/i.test(String(message ?? ''));
}

/**
 * 失敗の文面が「選んだモデルを API が断った」（404。`There's an issue with the selected model (…). It may not exist or you may not have access to it.`）か。
 * 例外だけが届いたときの控え。
 */
export function isClaudeModelError(message) {
  return /issue with the selected model|model.{0,60}(?:may not exist|not found|does not exist)|API Error:? 404.{0,200}model/i.test(String(message ?? ''));
}

/**
 * 互換の接続先（Nexus など）が使用量・課金の枠の不足を 402 で返した印か。API エラーの合成の assistant 行
 * （`isApiErrorMessage`・`apiErrorStatus: 402`・`apiErrorType: 'billing_error'`）と、result の `api_error_status: 402`。
 * 429 と同じ「同じ委譲先ではもう続けられない」上限として扱う。401/403・404・5xx・混雑の一時エラーは含めない
 */
function isBillingLimit(m) {
  if (m.type === 'result') return m.is_error === true && m.api_error_status === 402;
  if (m.type !== 'assistant') return false;
  const status = m.apiErrorStatus ?? m.api_error_status;
  return m.error === 'billing_error' || m.apiErrorType === 'billing_error' || (m.isApiErrorMessage === true && status === 402);
}

/** 402 の本文の `It resets on December 4, 2026 at 9:29 PM UTC` から解除の時刻（epoch ms）を読む。読めなければ null */
function billingResetsAt(m) {
  const body = typeof m.result === 'string' ? m.result
    : (Array.isArray(m.message?.content) ? m.message.content.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n') : '');
  const found = /resets? (?:on|at)\s+([A-Z][a-z]+ \d{1,2}, \d{4}) at (\d{1,2}:\d{2} [AP]M(?: UTC)?)/.exec(body);
  if (!found) return null;
  const at = Date.parse(`${found[1]} ${found[2]}${/UTC/.test(found[2]) ? '' : ' UTC'}`);
  return Number.isFinite(at) ? at : null;
}

export function normalizeSdkMessage(m, { costBase = ZERO_COST, computerIds = null } = {}) {
  const out = [];
  if (!m || typeof m !== "object") return out;

  // ---- サブエージェント側のメッセージ（parent_tool_use_id 付き）は本流に出さない。
  // SDK は子の発言とツール結果も本流と同じ流れで渡してくる。ここで落とさないと、子の Bash や Read の
  // カードが main の会話に積まれ、履歴（transcriptToMessages は落とす）を読み直すと消える。
  // 子の中身は「サブエージェント N」の画面（listSubagents / getSubagentMessages）で見る
  if ((m.type === "assistant" || m.type === "user" || m.type === "stream_event") && m.parent_tool_use_id) return out;

  // 使用量の上限。止まったと数えるのは、Claude Code が実際に断ったときだけ:
  //   assistant の error: 'rate_limit'（transcript の行は quotaLimits を持つが、ライブの行は持たない）と、
  //   result の is_error・api_error_status: 429。どちらも `limit`（失敗の印。claude.mjs が失敗の turnResult を limited にする）。
  // SDK の rate_limit_event は「枠が埋まった」という知らせで、追加の使用量（従量課金）が有効なら Claude Code はそのまま走り続ける。
  // 止まった印にはせず、解除時刻と枠だけを `limitInfo` で渡す（実際に止まったとき、失敗に添えて見せるため）
  if (m.type === 'rate_limit_event' || (m.type === 'assistant' && m.error === 'rate_limit')
    || (m.type === 'result' && m.is_error === true && m.api_error_status === 429)) {
    const quota = m.rate_limit_info ?? m.quotaLimits ?? m.rateLimitInfo ?? m;
    if (m.type !== 'rate_limit_event' || quota.status === 'rejected') {
      const raw = quota.resetsAt ?? quota.resets_at;
      const number = Number(raw);
      const resetsAt = Number.isFinite(number) && number > 0 ? (number < 1e12 ? number * 1000 : number) : Date.parse(raw);
      const window = quota.rateLimitType ?? quota.rate_limit_type ?? null;
      const scope = claudeLimitScope(window);
      out.push({ type: m.type === 'rate_limit_event' ? 'limitInfo' : 'limit', resetsAt: Number.isFinite(resetsAt) ? resetsAt : null, window,
        ...(scope ? { scope } : {}) });
    }
    if (m.type === 'rate_limit_event') return out;
  }

  // 互換の接続先の使用量・課金の枠の不足（402 / billing_error）。429 と同じ `limit`（解除の時刻は本文から読めたときだけ）
  if ((m.type === 'assistant' || m.type === 'result') && isBillingLimit(m)) out.push({ type: 'limit', resetsAt: billingResetsAt(m), window: null });

  // ログインの期限切れ（401）。SDK は assistant の error: 'authentication_failed' と、result の is_error・api_error_status: 401 で知らせる。
  // 印（authFailed）は claude.mjs が受け取り、失敗の turnResult に kind: 'auth' を付ける（画面へは流さない。'limit' と同じ扱い）
  if (m.type === 'assistant' && m.error === 'authentication_failed') out.push({ type: 'authFailed' });
  if (m.type === 'result' && m.is_error === true && m.api_error_status === 401)
    out.push({ type: 'authFailed', ...(typeof m.result === 'string' && m.result ? { message: m.result } : {}) });

  // 選んだモデルを API が断った（404）。result の is_error・api_error_status: 404。印（modelRejected）は claude.mjs が受け取り、
  // 失敗の turnResult に kind: 'model' を付ける（401 の authFailed と同じ形）。subtype は success のままなので、印が無いと成功に見える
  if (m.type === 'result' && m.is_error === true && m.api_error_status === 404)
    out.push({ type: 'modelRejected', ...(typeof m.result === 'string' && m.result ? { message: m.result } : {}) });

  // 次の発言の候補（promptSuggestions。core/prompt-suggestions.mjs）。1 行に整えて使えるものだけ
  if (m.type === 'prompt_suggestion') {
    const text = cleanSuggestion(m.suggestion);
    return text ? [{ type: 'promptSuggestion', text }] : [];
  }

  if (m.type === 'tool_progress') return [{ type: 'task.activity' },
    { type: 'task.command', id: m.tool_use_id, nativeTaskId: m.task_id }];
  if (m.type === 'system' && ['task_started', 'task_updated', 'task_notification'].includes(m.subtype)) {
    const p = m.patch ?? m;
    return [{ type: 'task.command', id: m.tool_use_id, nativeTaskId: m.task_id,
      ...(m.subtype === 'task_started' ? { processStarted: true } : {}),
      state: m.subtype === 'task_notification' ? m.status
        : ['completed', 'failed', 'stopped', 'killed'].includes(p.status) ? p.status : p.is_backgrounded ? 'background' : p.status }];
  }

  // ---- 部分メッセージ（includePartialMessages: true でだけ来る）
  if (m.type === "stream_event") {
    const ev = m.event;
    const d = ev?.delta;

    if (ev?.type === "content_block_start" && ev.content_block?.type === "thinking") {
      out.push({ type: "thinking.start" });
      out.push({ type: "activity", state: "thinking" });
      return out;
    }

    if (d?.type === "thinking_delta") {
      // このモデルの thinking ブロックは署名だけで平文が入らない（2026-08 時点）。
      // 中身が来たときだけ text を載せ、来ないときは estimatedTokens だけが手がかりになる。
      const e = { type: "thinking.delta" };
      if (typeof d.thinking === "string" && d.thinking) e.text = d.thinking;
      if (typeof d.estimated_tokens === "number") e.estimatedTokens = d.estimated_tokens;
      out.push(e);
      return out;
    }

    if (d?.type === "text_delta" && typeof d.text === "string") {
      out.push({ type: "text.delta", text: d.text });
    }
    return out;
  }

  // ---- 確定した assistant メッセージ。ここで本文の追記は終わる
  if (m.type === "assistant") {
    // 確定した発言の id。走っている最中でも「ここから分岐」の起点にできる
    // apiError: API が断った合成の発言（`API Error: …`）。仕事の成果ではないので、server は「仕事を始めた」に数えない
    out.push({ type: "text.end", ...(m.uuid ? { uuid: String(m.uuid) } : {}), ...(m.isApiErrorMessage === true ? { apiError: true } : {}) });
    for (const b of m.message?.content ?? []) {
      if (b?.type !== "tool_use" || !b.name) continue;
      const name = normalizeLegacyToolName(String(b.name));
      const input = b.input && typeof b.input === "object" ? b.input : {};
      const computer = isComputerTool(name);
      if (computer && b.id) computerIds?.add(String(b.id));
      out.push({
        type: "tool.start",
        id: b.id ? String(b.id) : null,
        name,
        input: computer ? computerToolInput(name, input) : input,
        ...(name === 'Bash' || name === 'PowerShell' ? { shellStartEvents: true } : {}),
      });
    }
    return out;
  }

  // ---- ツールの戻り。user メッセージに tool_result として乗ってくる
  if (m.type === "user") {
    for (const b of m.message?.content ?? []) {
      if (b?.type !== "tool_result" || !b.tool_use_id) continue;
      if (computerIds?.has(String(b.tool_use_id))) {
        computerIds.delete(String(b.tool_use_id));
        out.push({ type: "tool.result", id: String(b.tool_use_id), ...computerResult(resultText(b.content), raw => cutResult(raw, true)), isError: Boolean(b.is_error) });
        continue;
      }
      out.push({
        type: "tool.result",
        id: String(b.tool_use_id),
        text: resultText(b.content),
        isError: Boolean(b.is_error),
        truncated: false,
        ...backgroundCommandResult(m.tool_use_result, b.content),
      });
    }
    return out;
  }

  // ---- CLI が出す権威ある稼働状態。推測より、こちらを優先する
  if (m.type === "system" && m.subtype === "status") {
    if (m.status === "compacting") {
      out.push({ type: "activity", state: "compacting" });
      out.push({ type: "compaction", phase: "start", trigger: "auto" });
    }
    if (m.compact_result === "failed") out.push({ type: "compaction", phase: "failed", trigger: "auto", reason: String(m.compact_error ?? "") });
    if (m.compact_result === "success") out.push({ type: "compaction", phase: "complete", trigger: "auto" });
    else if (m.status === "requesting") out.push({ type: "activity", state: "thinking" });
    return out;
  }

  if (m.type === "system" && m.subtype === "compact_boundary") {
    const meta = m.compact_metadata ?? {};
    out.push({ type: "compaction", phase: "complete", trigger: meta.trigger === "manual" ? "manual" : "auto",
      nativeId: m.uuid ?? null, beforeTokens: Number.isFinite(meta.pre_tokens) ? meta.pre_tokens : null,
      afterTokens: Number.isFinite(meta.post_tokens) ? meta.post_tokens : null });
    return out;
  }

  // ---- hooks の発火（includeHookEvents）。出力（stdout / stderr / output）は秘密を含みうるので持ち出さない。
  // 識別は hook_id と、CLI が付ける名前（「PreToolUse:Bash」= イベントと matcher）・イベントだけ（docs/specs/host.md「Hooks」）。
  // 通知は設定ファイルの hooks の分だけ届き、Pleiad 自身の SDK のコールバック（PreCompact / PostCompact）は届かない（実機で確認。2026-09-27）
  if (m.type === "system" && (m.subtype === "hook_started" || m.subtype === "hook_response")) {
    out.push({ type: "hookRun", phase: m.subtype === "hook_started" ? "started" : "response", hookId: String(m.hook_id ?? ""),
      name: String(m.hook_name ?? ""), event: String(m.hook_event ?? ""),
      ...(m.subtype === "hook_response" ? { outcome: ["success", "error", "cancelled"].includes(m.outcome) ? m.outcome : "error",
        ...(Number.isInteger(m.exit_code) ? { exitCode: m.exit_code } : {}) } : {}) });
    return out;
  }

  // 安全装置でモデルが替わった / 替え先が無く止まった。サブエージェントだけの切り替え（scope: local）は主の会話に関係しない
  if (m.type === "system" && (m.subtype === "model_refusal_fallback" || m.subtype === "model_refusal_no_fallback")) {
    if (m.scope === "local") return out;
    const switched = m.subtype === "model_refusal_fallback";
    const category = m.api_refusal_category ?? m.category;
    out.push({ type: "modelSwitch", phase: switched ? "switched" : "stopped",
      from: String(m.original_model ?? ""), ...(switched && m.fallback_model ? { to: String(m.fallback_model) } : {}),
      ...(typeof category === "string" && category ? { category } : {}),
      ...(typeof m.content === "string" && m.content ? { notice: m.content } : {}),
      ...(m.uuid ? { nativeId: String(m.uuid) } : {}) });
    return out;
  }

  if (m.type === "system" && m.subtype === "session_state_changed") {
    if (m.state === "requires_action") out.push({ type: "activity", state: "waiting" });
    else if (m.state === "running") out.push({ type: "activity", state: "running" });
    return out;
  }

  if (m.type === "result") {
    // total_cost_usd / modelUsage は会話の累計（CLI が resume で cost-state を読み戻す）。開始時点を引いてターンの分にする。
    // 後から直せるように、会話のネイティブ id と開始・終了の累計も付ける（core/usage.mjs が記録に残す）
    const end = resultCost(m);
    const delta = end ? claudeUsageDelta(end, costBase) : null;
    if (end) out.push({ type: 'usage', ...delta,
      ...(typeof m.session_id === 'string' && m.session_id ? { nativeSessionId: m.session_id } : {}),
      cumulativeStart: costBase ? usageTotals(costBase) : null, cumulativeEnd: usageTotals(end) });
    const ok = m.subtype === "success";
    out.push({
      type: "turnResult",
      outcome: ok ? "ok" : "error",
      turns: m.num_turns ?? null,
      costUsd: delta?.costUsd ?? null,
      ...(ok ? {} : { error: String(m.subtype ?? "error") }),
    });
  }

  return out;
}

/** getSessionMessages({ includeSystemMessages: true }) の境界を表示用に読む。 */
export function claudeCompactionsFromHistory(rows) {
  return rows.flatMap(row => {
    const body = row?.message && typeof row.message === 'object' ? row.message : {};
    const source = body.subtype === 'compact_boundary' ? body : row;
    if (row?.type !== 'system' || source?.subtype !== 'compact_boundary' || !row.uuid) return [];
    const meta = source.compact_metadata ?? {};
    return [{ id: `native:${row.uuid}`, nativeId: row.uuid, phase: 'complete',
      trigger: meta.trigger === 'manual' ? 'manual' : 'auto',
      at: Date.parse(row.timestamp ?? body.timestamp ?? '') || Date.now(),
      ...(Number.isFinite(meta.pre_tokens) ? { beforeTokens: meta.pre_tokens } : {}),
      ...(Number.isFinite(meta.post_tokens) ? { afterTokens: meta.post_tokens } : {}) }];
  });
}

/**
 * transcript の本文から、getSessionMessages が落とす印を拾う（core/system-messages.mjs の classifySystemMessages に渡す）。
 * - compactions: 圧縮の区切り（`system:compact_boundary` の行）。uuid・trigger・前後のトークン数と、要約の本文
 * - summaries: 圧縮の要約の行（`isCompactSummary: true`）の uuid -> 区切りの uuid。要約の親は区切りか、
 *   `attachment`（日付など）を挟んだ区切り
 * - outputs: コマンド・`!` モードの出力の行の uuid -> 親（コマンド・シェルの行）の uuid
 *
 * SDK 0.3.258 の `getSessionMessages({ includeSystemMessages: true })` は system 行を `message: null` で返し、
 * subtype も compact_metadata も落とすので、区切りはここから読む（claudeCompactionsFromHistory は読めないときの控え）。
 * 本文やツール結果の大きい行は、印になる文字列を含むときだけ parse する。
 */
export function transcriptSystemMarks(text) {
  const collector = systemMarkCollector();
  if (typeof text === 'string') for (const line of text.split('\n')) {
    if (!['"compact_boundary"', '"model_refusal_fallback"', '"isCompactSummary":true', '<command-name>', '<command-message>', '<bash-input>', '<local-command-std', '<bash-std', '"type":"attachment"'].some(s => line.includes(s))) continue;
    let row;
    try { row = JSON.parse(line); } catch {}
    collector.add(line, row);
  }
  return collector.finish();
}

function systemMarkCollector() {
  // summaries・outputs・compactions は add 時の行ではなく finish のたびに組み直す
  // （差分読みの途中経過でも同じ写しを返すため。modelSwitches は写しを返す）
  // 安全装置でモデルが替わった行（system:model_refusal_fallback）。transcript の行は camelCase
  const modelSwitches = [];
  const needs =['"compact_boundary"', '"isCompactSummary":true', "<local-command-std", "<bash-std"];
  let enabled = false;
  const parentOf = new Map();
  const boundaries = new Map();
  const heads = new Set();
  const summaryRows = [];
  const outputRows = [];
  const userText = (row) => {
    const c = row.message?.content;
    if (typeof c === "string") return c;
    return Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("") : "";
  };
  const add = (line, row) => {
    if (needs.some(s => line.includes(s))) enabled = true;
    const boundary = line.includes('"compact_boundary"');
    const summary = line.includes('"isCompactSummary":true');
    const mark = line.includes("<command-name>") || line.includes("<command-message>") || line.includes("<bash-input>")
      || line.includes("<local-command-std") || line.includes("<bash-std");
    const attachment = line.includes('"type":"attachment"');
    if (line.includes('"model_refusal_fallback"') && row && typeof row === "object" && row.type === "system"
      && row.subtype === "model_refusal_fallback" && !row.isSidechain && row.scope !== "local") {
      const category = row.apiRefusalCategory ?? row.api_refusal_category;
      modelSwitches.push({ uuid: typeof row.uuid === "string" ? row.uuid : null, at: Date.parse(row.timestamp ?? "") || 0,
        from: String(row.originalModel ?? row.original_model ?? ""), to: String(row.fallbackModel ?? row.fallback_model ?? ""),
        ...(typeof category === "string" && category ? { category } : {}),
        ...(typeof row.content === "string" && row.content ? { notice: row.content } : {}) });
    }
    if (!boundary && !summary && !mark && !attachment) return;
    if (!row || typeof row !== "object" || typeof row.uuid !== "string" || row.isSidechain) return;
    parentOf.set(row.uuid, row.parentUuid ?? null);
    // finish に要るフィールドだけ持つ（コマンド出力・要約の本文の行は大きい）
    if (row.type === "system" && row.subtype === "compact_boundary") {
      boundaries.set(row.uuid, { timestamp: row.timestamp, compactMetadata: row.compactMetadata ?? row.compact_metadata });
      return;
    }
    if (row.type !== "user" || row.isMeta) return;
    if (row.isCompactSummary === true) { summaryRows.push({ uuid: row.uuid, parentUuid: row.parentUuid, text: userText(row) }); return; }
    const body = userText(row).trimStart();
    if (body.startsWith("<command-name>") || body.startsWith("<command-message>") || body.startsWith("<bash-input>")) heads.add(row.uuid);
    else if (body.startsWith("<local-command-std") || body.startsWith("<bash-std")) outputRows.push({ uuid: row.uuid, parentUuid: row.parentUuid });
  };
  const finish = () => {
    const summaries = new Map();
    const outputs = new Map();
    const compactions = [];
    modelSwitches.sort((a, b) => a.at - b.at);
    if (!enabled) return { summaries, outputs, compactions, modelSwitches: [...modelSwitches] };
    for (const row of outputRows) if (heads.has(row.parentUuid)) outputs.set(row.uuid, row.parentUuid);
    const summaryOf = new Map();
    for (const row of summaryRows) {
      // 親を 3 歩まで遡って区切りを探す（間に attachment:date などが挟まる。2026-09-28 実測）
      let cursor = row.parentUuid ?? null;
      for (let hops = 0; cursor && !boundaries.has(cursor) && hops < 3; hops++) cursor = parentOf.get(cursor) ?? null;
      const boundaryId = cursor && boundaries.has(cursor) ? cursor : null;
      summaries.set(row.uuid, boundaryId);
      if (boundaryId && !summaryOf.has(boundaryId)) summaryOf.set(boundaryId, row.text.trim());
    }
    for (const [uuid, row] of boundaries) {
      const meta = row.compactMetadata ?? {};
      const before = meta.preTokens ?? meta.pre_tokens;
      const after = meta.postTokens ?? meta.post_tokens;
      compactions.push({ id: `native:${uuid}`, nativeId: uuid, phase: "complete",
        trigger: meta.trigger === "manual" ? "manual" : "auto",
        at: Date.parse(row.timestamp ?? "") || 0,
        ...(Number.isFinite(before) ? { beforeTokens: before } : {}),
        ...(Number.isFinite(after) ? { afterTokens: after } : {}),
        ...(summaryOf.has(uuid) ? { summary: summaryOf.get(uuid) } : {}) });
    }
    compactions.sort((a, b) => a.at - b.at);
    return { summaries, outputs, compactions, modelSwitches: [...modelSwitches] };
  };
  return { add, finish };
}

// ------------------------------------------------------------------ 履歴

/**
 * assistant / user のエントリから表示に必要な最小形だけを取り出す。
 * 実際の JSONL では content は次の形になる（実データで確認済み）:
 *   user      … string（CLI 由来の発言）
 *                / [{type:"text"}]（SDK 由来の発言。CLI 側では出ない形）
 *                / [{type:"tool_result"}]（ツールの戻り。発言ではない）
 *   assistant … [{type:"text"}] / [{type:"thinking"}] / [{type:"tool_use"}]
 * 1つの API メッセージがブロックごとに別エントリへ分かれて並ぶ。
 *
 * user の判定を「string かどうか」でやると SDK 由来のセッションで発言が全部消える。
 * **text ブロックを含むかどうか**で見る。
 *
 * tool_result は発言ではないので messages には出さないが、**捨てもしない**。
 * results として返し、呼び出し側が tool_use_id で tool_use に紐づける。
 */
function extract(entry, fullResults = false) {
  const content = entry?.message?.content;

  // 表示用ではない注入メッセージ（システムが差し込む注意書きなど）は出さない
  if (entry?.isMeta) return null;

  if (entry.type === "user") {
    // 裏の subagent の完了通知。CLI が main を再開させるために user として積む（origin: task-notification）。
    // 人の発言ではない。getSessionMessages は origin を落とすので中身で見分ける
    if (typeof content === "string" && content.trimStart().startsWith("<task-notification>")) return null;
    if (typeof content === "string") return content.trim() ? { text: content } : null;
    if (!Array.isArray(content)) return null;

    let text = "";
    const results = [];
    for (const block of content) {
      // VS Code が人の発言に足す文脈（開いているファイル・選択）。人の本文とは別の text ブロックで入るので、ブロックごと外す。
      // 行は origin: human なので行では分けられない
      if (block?.type === "text" && typeof block.text === "string" && /^\s*<ide_(opened_file|selection)>/.test(block.text)) continue;
      if (block?.type === "text" && typeof block.text === "string") text += block.text;
      else if (block?.type === "tool_result" && block.tool_use_id) {
        const raw = resultText(block.content);
        results.push({
          id: String(block.tool_use_id),
          ...cutResult(raw, fullResults),
          isError: Boolean(block.is_error),
          // ツールが終わった時刻（この user エントリの timestamp）。紐づけたところで endAt になる
          at: entry.timestamp ?? null,
          // pleiad_computer の結果は、tool_use と紐づけたところで印の行を読み直す（transcriptToMessages）
          raw,
        });
      }
    }
    if (!text.trim() && !results.length) return null;
    return { text: text.trim() ? text : "", results };
  }

  if (entry.type !== "assistant" || !Array.isArray(content)) return null;

  let text = "";
  let thinking = "";
  const toolCalls = [];
  for (const block of content) {
    if (block?.type === "text" && typeof block.text === "string") text += block.text;
    // 名前だけでは何をしたか分からない。input も一緒に返す（web 側が1行に要約する）
    else if (block?.type === "tool_use" && block.name) {
      const name = normalizeLegacyToolName(String(block.name));
      const input = block.input && typeof block.input === "object" ? block.input : {};
      toolCalls.push({
        id: block.id ? String(block.id) : null,
        name,
        input: isComputerTool(name) ? computerToolInput(name, input) : input,
        // ツールが始まった時刻（この assistant エントリの timestamp。ISO。行の右端の時刻に使う）
        at: entry.timestamp ?? null,
        result: null,
      });
    }
    // thinking は本文と分けて返す。host 側で折りたたんで見せる。
    else if (block?.type === "thinking" && typeof block.thinking === "string") thinking += block.thinking;
  }
  if (!text && !thinking && toolCalls.length === 0) return null;
  return {
    text,
    thinking: thinking || null,
    // tools は名前だけの旧形。後方互換のため残す
    tools: toolCalls.length ? toolCalls.map((c) => c.name) : null,
    toolCalls: toolCalls.length ? toolCalls : null,
  };
}

/**
 * Claude Code の transcript エントリ配列 -> NormalizedMessage[]。
 *   { role, text, uuid, at, thinking?, tools?, toolCalls?: [{id,name,input,result}] }
 *
 * @param entries getSessionMessages / getSubagentMessages が返す生のエントリ
 * @param includeNested サブエージェント側のメッセージ（parent_tool_use_id 付き）も含めるか。
 *        本流の会話では落とすが、サブエージェントの会話を読むときはそれしか無い。
 */
export function transcriptToMessages(entries, { includeNested = false, fullResults = false, followUps = null } = {}) {
  const messages = [];
  // tool_use_id -> toolCall。結果は後続の user エントリに来るので、後から書き戻す
  const calls = new Map();

  for (const entry of entries ?? []) {
    if (!includeNested && entry?.parent_tool_use_id) continue;

    const got = extract(entry, fullResults);
    if (!got) continue;

    // 結果を先に畳み込む。messages に積んだ toolCall と同じオブジェクトなので、そのまま反映される
    for (const r of got.results ?? []) {
      const call = calls.get(r.id);
      if (!call) continue;
      call.result = isComputerTool(call.name)
        ? { ...computerResult(r.raw, raw => cutResult(raw, fullResults)), isError: r.isError }
        : keepsFullResult(call.name) ? { ...cutResult(r.raw, true), isError: r.isError }
        : { text: r.text, isError: r.isError, truncated: r.truncated };
      // 終わった時刻は、tool_result を積んだ user エントリの timestamp（無ければ付けない）
      if (r.at != null) call.endAt = r.at;
    }
    for (const c of got.toolCalls ?? []) if (c.id) calls.set(c.id, c);

    // tool_result だけのエントリは発言ではない。紐づけたら捨てる
    if (!got.text && !got.thinking && !got.toolCalls) continue;

    const role = entry.type === "user" ? "user" : "assistant";
    const at = entry.timestamp ?? null;

    // ツール呼び出しは1ブロック1エントリで並ぶ。連続する分は1件にまとめる
    const last = messages[messages.length - 1];
    if (got.toolCalls && !got.text && !got.thinking && last && last.role === "assistant" && !last.text && last.toolCalls) {
      last.tools.push(...got.tools);
      last.toolCalls.push(...got.toolCalls);
      last.at = at ?? last.at;
      continue;
    }

    const msg = { role, text: got.text, uuid: entry.uuid, at };
    // 答えたモデル（サブエージェントの一覧に出す）。CLI が作った合成の行（<synthetic>）はモデルではない
    const model = role === "assistant" ? entry.message?.model : null;
    if (model && model !== "<synthetic>") msg.model = model;
    if (got.thinking) msg.thinking = got.thinking;
    if (got.tools) msg.tools = got.tools;
    if (got.toolCalls) msg.toolCalls = got.toolCalls;
    // Stop フックに止められて書いた、中身の仕事をしていない続き（stopHookFollowUps）。委譲の結果はこれを飛ばす
    if (role === "assistant" && followUps?.has(entry.uuid)) msg.stopHookFollowUp = true;
    messages.push(msg);
  }

  return messages;
}

// Stop フックの続きで使っても「中身の仕事をした」とみなさないツール（調べる・読む・Skill を読み込む・予定を書くだけ）。
// これ以外（Edit / Write / Bash / PowerShell / MCP の書き込み / サブエージェントなど）を 1 回でも呼んだ続きは中身のある仕事として扱う。
// Bash は読むだけのこともあるが、変更したかを見分けられないので、仕事をした側に倒す（結果が今までどおり最後の返答になる）
const LOOKUP_TOOLS = new Set([
  "ToolSearch", "Skill", "Read", "Grep", "Glob", "LS", "TodoWrite", "WebSearch", "WebFetch",
  "ListMcpResourcesTool", "ReadMcpResourceTool",
  "mcp__pleiad_context__load_skill", "mcp__pleiad_context__instructions_for_path", "mcp__pleiad_context__mcp_resources", "mcp__pleiad_context__mcp_prompts", "mcp__pleiad_context__mcp_search",
]);

/**
 * Stop フックに止められて（exit 2・decision: block）main が続けた分のうち、中身の仕事をしていない assistant 行の uuid。
 *
 * Stop フックが止めると、CLI は同じターンの中で main を続けさせる。transcript には
 * `{ type: "system", subtype: "stop_hook_summary", hookErrors: [フックの出力…], preventedContinuation: false }` と
 * フックの出力を運ぶ isMeta の user（"Stop hook feedback: …"）が残り、その後に続きの assistant 行が並ぶ。
 * どちらも getSessionMessages には出ない（system は中身が落ち、isMeta は返らない。2026-09-27 実測、SDK 0.3.258 / CLI 2.1.282）ので、
 * transcript の本文から拾う。区切りは文面ではなく、この行の形（subtype と hookErrors）で見る。
 *
 * 続きは、次の人の発言・途中送信（queued_command）・裏の作業の完了通知（task-notification）の行までとする。
 * その続きで呼んだツールが全部 LOOKUP_TOOLS なら、続きの assistant 行を全部返す（委譲の結果に使わない）。
 * 2026-09-27、委譲の子が報告を書いた後に、ナレッジの棚卸しを促す Stop フックで ToolSearch と load_skill を呼び
 * 「ナレッジ化対象なし」と書いて終わり、その一言が依頼元への結果になった（docs/specs/host.md「子の結果」）。
 *
 * 大きい transcript を毎回全部 parse しないよう、止めた stop_hook_summary が最初に出る行から後だけを読む。
 */
export function stopHookFollowUps(text) {
  const collector = followUpCollector();
  const first = typeof text === 'string' ? text.indexOf('"hookErrors":["') : -1;
  if (first >= 0) for (const line of text.slice(text.lastIndexOf('\n', first) + 1).split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch {}
    collector.add(line, row);
  }
  return collector.finish();
}

const isQueuedCommandRow = (row) => row?.type === 'attachment' && typeof row.uuid === 'string'
  && row.attachment?.type === 'queued_command' && typeof row.attachment.prompt === 'string';

// ---- 差分読みで保持する「蒸留」形----
// 大きい行をまるごと保持するとヒープが transcript なみに育つので、SDK の選別（getSessionMessages）が
// 実際に読むフィールドだけに縮めて持ち、返り値に載った行は行のバイト位置から読み直して message を戻す。
// SDK が読むのは、構造のフィールド（uuid・parentUuid・type・isSidechain・teamName・isMeta・
// compactMetadata・attachment・origin・timestamp など）と、message の id / role / stop_reason /
// content（中断印や <local-command-…> タグの startsWith、各ブロックの type・id・tool_use_id・is_error）だけ。
// startsWith は最長で約 330 字なので、先頭 DISTILLED_PREFIX 字を残せば結果は変わらない。
export const SLIM_LINE_BYTES = 1024;   // これを超える行は蒸留する
const SLIM_ROW_EST_BYTES = 8192;        // 保持量の見積もりで 1 行に数える上限（蒸留形の実測はもっと小さい）
const DISTILLED_PREFIX = 1024;
// 蒸留した形の印。enumerable なので spread や Object.assign で写るが、JSON には出ない。
// SDK が行や message を組み直した版では hydrate の目印（同じ message オブジェクト）が外れるので、
// 返り値にこの印が残っていたら安全網（蒸留なしの読み直し）に落とす
export const SLIM_MARK = Symbol('claude-slim');
const marked = (o) => { o[SLIM_MARK] = true; return o; };
const distillText = (s) => (s.length <= DISTILLED_PREFIX ? s : s.slice(0, DISTILLED_PREFIX));
const distillBlock = (b) => {
  if (typeof b !== "object" || b === null) return b;
  if (b.type === "text") return marked({ type: "text", text: typeof b.text === "string" ? distillText(b.text) : b.text });
  if (b.type === "tool_result") return marked({ type: "tool_result", tool_use_id: b.tool_use_id, is_error: b.is_error,
    content: typeof b.content === "string" ? distillText(b.content) : null });
  // name と thinking の頭は、読み直さずに数える要約（subagentSummary）が発言の数を変えないように残す
  if (b.type === "tool_use") return marked({ type: "tool_use", id: b.id, name: b.name });
  if (b.type === "thinking") return marked({ type: "thinking", thinking: typeof b.thinking === "string" ? distillText(b.thinking) : b.thinking });
  return marked({ type: b.type });
};
const distillMessage = (m) => {
  if (typeof m !== "object" || m === null) return m;
  return marked({ role: m.role, id: m.id, model: m.model, stop_reason: m.stop_reason,
    content: typeof m.content === "string" ? distillText(m.content)
      : Array.isArray(m.content) ? m.content.map(distillBlock) : m.content });
};
// queued_command だけは SDK が中身（prompt・source_uuid・delivery_id など）を読むので丸ごと残す
const distillAttachment = (a) => {
  if (typeof a !== "object" || a === null) return a;
  return a.type === "queued_command" ? a : { type: a.type };
};
// SDK の選別・返り値が触らない大きいフィールド（message 本文・toolUseResult・progress の data など）は落とす
const slimEntry = (row) => ({
  ...row,
  message: distillMessage(row.message),
  attachment: distillAttachment(row.attachment),
  toolUseResult: undefined, data: undefined, content: undefined,
  snapshot: undefined, summary: undefined, result: undefined,
});

/**
 * transcript の行を 1 行ずつ受け取る解釈器。追加分だけを後から足せるよう状態を持つ。
 * 最後の改行で終わっていない行（書きかけの末尾）は feedTail に渡す。
 * feedTail の行がまだ伸びた（行の続きが後から来た）ときは、unfeedTail で取り消してから
 * 完結した形で feed / feedTail し直す。JSON として読めた末尾（tailParsed）は取り消せない
 * （entries・collectors に載る）。その行は書き手が完結させた行なので、後に来るのは改行か別の行だけ。
 *
 * feed / feedTail にファイル内のバイト位置（offset・byteLen）を渡すと、大きい行は蒸留形にして持ち、
 * 蒸留した message → {offset, len} を slimIndex に残す。渡さない読み方（parseSessionTranscript など
 * 文字列だけの入口）では蒸留しない（呼び出し後に捨てるので縮める意味がない）。
 */
export function createSessionParser() {
  const entries = [], rows = [];
  const marks = systemMarkCollector(), followUps = followUpCollector();
  const slimIndex = new Map();   // 蒸留した message -> {offset, len}
  let candidates = 0, valid = 0, version = null, lineNumber = 0, keptBytes = 0;
  let tail = '', tailRow, tailCandidates = 0, tailValid = 0, tailKept = 0;
  const slim = (row, offset, byteLen) => {
    if (typeof row !== "object" || row === null || Array.isArray(row)) return row;
    if (offset == null || byteLen == null || byteLen <= SLIM_LINE_BYTES) return row;
    const s = slimEntry(row);
    if (typeof s.message === "object" && s.message !== null) slimIndex.set(s.message, { offset, len: byteLen });
    return s;
  };
  const feed = (line, offset, byteLen) => {
    let row;
    try { row = JSON.parse(line); } catch {}
    if (row) entries.push(slim(row, offset, byteLen));
    if (byteLen != null) keptBytes += Math.min(byteLen, SLIM_ROW_EST_BYTES);
    if (lineNumber++ < 20 && version === null && typeof row?.version === 'string') version = row.version;
    marks.add(line, row);
    followUps.add(line, row);
    if (line.includes('"attachment"')) {
      if (row?.type === 'attachment' && row.uuid) rows.push(row);
      if (line.includes('queued_command')) {
        candidates++;
        if (isQueuedCommandRow(row)) valid++;
      }
    }
    return row;
  };
  return {
    feed,
    feedTail(line, offset, byteLen) {
      tail = line;
      tailKept = byteLen != null ? Math.min(byteLen, SLIM_ROW_EST_BYTES) : 0;
      tailRow = feed(line, offset, byteLen);
      tailCandidates = 0;
      tailValid = 0;
      if (line.includes('"attachment"') && line.includes('queued_command')) {
        tailCandidates = 1;
        if (isQueuedCommandRow(tailRow)) tailValid = 1;
      }
    },
    // 取り消せるのは読めなかった末尾だけ。行番号と queued_command の数えだけ戻す
    // （壊れた行は entries・rows・collectors の行の記録に載っていない。印だけは完結した行でも立つので戻さない）
    unfeedTail() {
      lineNumber -= 1;
      candidates -= tailCandidates;
      valid -= tailValid;
      keptBytes -= tailKept;
    },
    get tail() { return tail; },
    get tailParsed() { return tailRow !== undefined; },
    get kept() { return keptBytes; },
    slimIndex,
    // finish は読むたびに呼ぶ。rows・marks・followUps は呼び出しごとの写し
    finish() {
      return { entries, rows: candidates ? rows.slice() : [], marks: marks.finish(), followUps: followUps.finish(),
        version, invalidQueued: candidates > 0 && candidates !== valid };
    },
  };
}

/** 1 回の行走査・JSON 解析を SDK と extras で共有する。本文は戻り値に残さない。 */
export function parseSessionTranscript(text) {
  const parser = createSessionParser();
  // split の配列と大きい行の文字列を保持しない。
  for (let at = 0; at <= text.length;) {
    const end = text.indexOf('\n', at);
    if (end < 0) { parser.feedTail(text.slice(at)); break; }
    parser.feed(text.slice(at, end));
    at = end + 1;
  }
  return parser.finish();
}

function followUpCollector() {
  const out = new Set();
  let started = false;
  const segments = [];
  let segment = null;
  const add = (line, row) => {
    if (line.includes('"hookErrors":["')) started = true;
    if (!started) return;
    if (!row || typeof row !== "object" || row.isSidechain) return;
    if (row.type === "system" && row.subtype === "stop_hook_summary") {
      if (Array.isArray(row.hookErrors) && row.hookErrors.length && row.preventedContinuation !== true) {
        segment = { uuids: [], tools: [] };
        segments.push(segment);
      }
      return;
    }
    if (row.type === "attachment") {
      if (row.attachment?.type === "queued_command") segment = null;
      return;
    }
    if (row.type === "user") {
      if (row.isMeta) return;
      const content = row.message?.content;
      const onlyResults = Array.isArray(content) && content.length > 0 && content.every((b) => b?.type === "tool_result");
      if (!onlyResults) segment = null;
      return;
    }
    if (row.type === "assistant" && segment && row.uuid) {
      segment.uuids.push(row.uuid);
      for (const b of Array.isArray(row.message?.content) ? row.message.content : []) {
        if (b?.type === "tool_use" && b.name) segment.tools.push(String(b.name));
      }
    }
  };
  const finish = () => {
    for (const s of segments) {
      if (s.tools.every((name) => LOOKUP_TOOLS.has(normalizeLegacyToolName(name)))) for (const uuid of s.uuids) out.add(uuid);
    }
    return out;
  };
  return { add, finish };
}

/**
 * 途中送信（差し込まれた発言）を transcript の並びへ差し戻す。
 *
 * 走っているターンの区切りに折り込まれた発言は、transcript に**普通の user 行としては残らない**。
 * `{ type:'attachment', attachment:{ type:'queued_command', prompt, commandMode:'prompt' } }` として
 * 残り、getSessionMessages はこれを返さない（includeSystemMessages を付けても返らない。2026-09 実測）。
 * 拾わないと、ライブでは差し込んだ位置に見えていた発言が、開き直すと会話から消える。
 *
 * 置く場所は時刻では決められない（timestamp は push した時刻で、直前の行より古いことがある）。
 * 親子（parentUuid）の鎖が本当の並びなので、鎖を遡って **getSessionMessages に出ている最初の祖先**を
 * 見つけ、その直後へ差す。間に挟まっているのは CLI が足す attachment 行（環境・トークン数など）。
 *
 * 折り込まれずにターンが終わった発言は dequeue されて普通の user 行になる（＝ここには来ない）ので、
 * 同じ発言が二重に並ぶことはない（実測。両方が残る形は観測していない）。
 *
 * 新しい CLI・SDK（実測 2026-10、SDK 0.3.288）は、折り込まれた発言を getSessionMessages が user エントリとして返す。
 * attachment の uuid か source_uuid（流し込んだ user メッセージの uuid）が entries にあれば、もう並んでいるので足さない
 * （足すと開き直した会話で、差し込んだ発言が 2 行並ぶ。手元の transcript の折り込み 334 件のうち 236 件がこの形だった）。
 *
 * @param entries getSessionMessages が返すエントリ。この並びが正
 * @param rows transcript の attachment 行（uuid / parentUuid / attachment を持つもの）
 * @returns 差し戻した新しい配列。差すものが無ければ entries をそのまま返す
 */
export function mergeQueuedCommands(entries, rows) {
  const list = Array.isArray(entries) ? entries : [];
  const queued = (Array.isArray(rows) ? rows : []).filter((r) =>
    r?.type === "attachment" && r.uuid
    && r.attachment?.type === "queued_command"
    // commandMode が 'prompt' 以外（スラッシュコマンドなど）は発言として出さない
    && r.attachment.commandMode === "prompt"
    && typeof r.attachment.prompt === "string" && r.attachment.prompt.trim());
  if (!queued.length) return list;

  const known = new Set(list.map((e) => e?.uuid).filter(Boolean));
  const missing = queued.filter((r) => !known.has(r.uuid) && !known.has(r.attachment.source_uuid));
  if (!missing.length) return list;

  const parentOf = new Map();
  for (const r of rows) if (r?.uuid) parentOf.set(r.uuid, r.parentUuid ?? null);

  // 祖先の uuid -> その直後に差す行（同じ区切りに 2 件以上が折り込まれることがある）
  const after = new Map();
  for (const row of missing) {
    let cursor = row.parentUuid ?? null;
    // 鎖が壊れている（祖先が見つからない）分は黙って落とす。今までどおり履歴から消えるだけで、
    // 見当違いの場所へ差すより害が小さい
    for (let hops = 0; cursor && !known.has(cursor) && hops < 500; hops++) cursor = parentOf.get(cursor) ?? null;
    if (!cursor || !known.has(cursor)) continue;
    if (!after.has(cursor)) after.set(cursor, []);
    after.get(cursor).push(row);
  }
  if (!after.size) return list;

  const asUser = (row) => ({
    type: "user", uuid: row.uuid, timestamp: row.timestamp ?? null,
    message: { role: "user", content: row.attachment.prompt },
  });
  const merged = [];
  for (const entry of list) {
    merged.push(entry);
    for (const row of after.get(entry?.uuid) ?? []) merged.push(asUser(row));
  }
  return merged;
}

/** 書きかけの末尾を除き、サブエージェントのメッセージ行の最低限の形を調べる。 */
export function invalidSubagentTranscript(text) {
  let messages = 0;
  const lines = String(text ?? '').split('\n');
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); }
    catch { if (i < lines.length - 1) return true; else continue; }
    if (row?.type !== 'user' && row?.type !== 'assistant') continue;
    messages++;
    if (typeof row.uuid !== 'string' || !row.message || typeof row.message !== 'object') return true;
  }
  return messages === 0 && String(text ?? '').includes('"message"');
}

/** queued_command の attachment が期待する形で読めたか。 */
export function invalidQueuedCommandTranscript(text) {
  let candidates = 0, valid = 0;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"attachment"') || !line.includes('queued_command')) continue;
    candidates++;
    try {
      const row = JSON.parse(line);
      if (row?.type === 'attachment' && typeof row.uuid === 'string' && row.attachment?.type === 'queued_command' && typeof row.attachment.prompt === 'string') valid++;
    } catch {}
  }
  return candidates > 0 && valid !== candidates;
}

/**
 * サブエージェントの transcript（`<sessionId>/subagents/agent-<id>.jsonl` の中身）を、
 * SDK の getSubagentMessages と同じ形のエントリ列にする。
 *
 * SDK（0.3.258）の getSubagentMessages は user / assistant の行だけを拾ってから parentUuid の鎖を遡る。
 * CLI（2.1.27x）は鎖の間に attachment 行（hook_success・total_tokens_reminder など）を挟むので、
 * 鎖が最初の 1 歩で切れ、**いつも最後の 1 件しか返らない**（2026-09-18 実測。6 本中 6 本で 1 件）。
 * ここでは全部の行で鎖を繋ぎ、その上の user / assistant だけを返す。
 *
 * @param text transcript の中身
 * @param toolUseId 生んだ委譲ツールの id（meta.json の toolUseId）。各エントリの parent_tool_use_id に載せる
 * @param limit 返す上限。超えたら最初の 1 件（依頼文）と末尾を残す。走っている子の「いま」が見えるように
 */
/**
 * サブエージェントの transcript の解釈器。追加分だけを後から足せるよう状態を持つ。
 * 書きかけの末尾は feedTail。解釈できなかった末尾は状態に残らないので unfeedTail は何もしない。
 */
export function createSubagentParser() {
  const rows = new Map();
  const slimIndex = new Map();   // 蒸留した message -> {offset, len}（createSessionParser と同じ仕組み）
  let leaf = null, tail = '', tailRow, keptBytes = 0, tailKept = 0;
  // 版の検出（transcriptVersion: 先頭 20 行の最初の row.version）と形の検査
  // （invalidSubagentTranscript と同じ判定）を feed に畳み込み、全部読みで本文の文字列を作らない
  let version = null, lineNumber = 0, messages = 0, sawMessageField = false, shapeInvalid = false;
  const feed = (line, offset, byteLen, tailLine = false) => {
    const n = lineNumber++;
    if (!line.trim()) return;
    if (line.includes('"message"')) sawMessageField = true;
    let row;
    try { row = JSON.parse(line); } catch { if (!tailLine) shapeInvalid = true; return; }   // 書きかけの最後の行など
    if (n < 20 && version === null && typeof row?.version === 'string') version = row.version;
    if (row?.type === "user" || row?.type === "assistant") {
      messages++;
      if (typeof row.uuid !== 'string' || !row.message || typeof row.message !== 'object') shapeInvalid = true;
    }
    if (typeof row?.uuid !== "string") return;
    if (byteLen != null) keptBytes += Math.min(byteLen, SLIM_ROW_EST_BYTES);
    let stored = row;
    if (offset != null && byteLen != null && byteLen > SLIM_LINE_BYTES) {
      stored = slimEntry(row);
      if (typeof stored.message === "object" && stored.message !== null) slimIndex.set(stored.message, { offset, len: byteLen });
    }
    rows.set(row.uuid, stored);
    if (row.type === "user" || row.type === "assistant") leaf = stored;
    return row;
  };
  return {
    feed,
    feedTail(line, offset, byteLen) {
      tail = line;
      const before = keptBytes;
      tailRow = feed(line, offset, byteLen, true);
      tailKept = keptBytes - before;
    },
    unfeedTail() { keptBytes -= tailKept; lineNumber -= 1; },
    get tail() { return tail; },
    get tailParsed() { return tailRow !== undefined; },
    get kept() { return keptBytes; },
    get version() { return version; },
    get invalid() { return shapeInvalid || (messages === 0 && sawMessageField); },
    slimIndex,
    finish({ toolUseId = null, limit = 0 } = {}) {
      const chain = [];
      const seen = new Set();
      for (let row = leaf; row && !seen.has(row.uuid); row = row.parentUuid ? rows.get(row.parentUuid) : null) {
        seen.add(row.uuid);
        if (row.type === "user" || row.type === "assistant") chain.push(row);
      }
      chain.reverse();
      const kept = limit > 0 && chain.length > limit ? [chain[0], ...chain.slice(chain.length - (limit - 1))] : chain;
      return kept.map((row) => ({
        type: row.type,
        uuid: row.uuid,
        session_id: row.sessionId,
        message: row.message,
        parent_tool_use_id: toolUseId ?? null,
        timestamp: row.timestamp,
      }));
    },
  };
}

export function subagentEntries(text, options = {}) {
  const parser = createSubagentParser();
  for (const line of String(text ?? "").split("\n")) parser.feed(line);
  return parser.finish(options);
}
