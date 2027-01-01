// `codex app-server` の身代わり。stdio で JSON-RPC 2.0（改行区切り）を話す。
//
// 本物の codex は 300MB の実行ファイルで、起動に数秒かかり、ログインとネットワークを要る。
// テストで測りたいのは **core/backends/codex.mjs の写し替え**（通知 -> 正規化イベント、
// 承認の decision、履歴の畳み方）なので、プロトコルの形だけを真似た台本を返す。
//
// method 名・フィールド名・enum は codex app-server の JSON Schema から取っている
// （temporary/codex-schema/。ClientRequest / ServerRequest / ServerNotification）。
//
// 使い方: PLEIAD_CODEX_BIN="node tests/lib/fake-codex.mjs" で codex.mjs から起動される。
// 引数の "app-server" は無視する。
import process from "node:process";
import path from "node:path";
import { splitLeadingNotes } from "../../core/system-messages.mjs";
import { lines as rl, jsonl, policyRejection, spawnRejection } from "./codex-rollout.mjs";

const NL = String.fromCharCode(10);
// FAKE_CODEX_UNIQUE_IDS=1: item id をターンごとに変える（本物はそう。既定はターンをまたいで同じ id を使い回す古い作り）
const UNIQUE_IDS = process.env.FAKE_CODEX_UNIQUE_IDS === "1";
const itemIds = (turnId) => UNIQUE_IDS
  ? { user: `it_u_${turnId}`, reasoning: `it_r_${turnId}`, message: `it_m_${turnId}`, command: `it_c_${turnId}` }
  : { user: "it_u1", reasoning: "it_r1", message: "it_m1", command: "it_c1" };
// FAKE_CODEX_LEGACY=1: 以前に作った legacy のスレッドのふり（thread/revert を断る。codex-cli 0.156.1 の実測）
const LEGACY = process.env.FAKE_CODEX_LEGACY === "1";
// 履歴のページ読み（thread/turns/list・thread/items/list。codex-cli 0.160.0 の paginated のスレッド）。
// FAKE_CODEX_PAGING=off: ページ読みを知らない版のふり（method を知らないと撥ねる。スレッドは paginated のまま）
const PAGING = process.env.FAKE_CODEX_PAGING !== "off";
// 画像を作るターン（"images:<枚数>"）の 1 枚の base64 の大きさ（本物は 1 枚 1.6 MB ほど）
const IMAGE_BYTES = Number(process.env.FAKE_CODEX_IMAGE_BYTES ?? 1_600_000);

const send = (frame) => {
  if (STATE_DIR && frame.method === 'turn/completed') {
    const thread = threads.get(frame.params?.threadId);
    if (thread?.loaded) persist(thread);
  }
  process.stdout.write(JSON.stringify(frame) + NL);
};
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// **Thread / Turn の時刻は秒**（本物の codex がそう返す。スキーマは int64 としか言わない）。
// startedAtMs のように名前に Ms が付くものだけミリ秒。
const secs = () => Math.floor(Date.now() / 1000);

/** JSON-RPC のエラーコードを添えて撥ねる。コードの違いで呼び出し側の扱いが変わる（-32600 = 受け付けない） */
class RpcError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

let nextServerId = 0;
let initialized = false;
const serverPending = new Map();   // server -> client request の応答待ち

/** server -> client の request を出して応答を待つ（承認・質問）。 */
function ask(method, params) {
  const id = `s${++nextServerId}`;
  return new Promise((resolve, reject) => {
    serverPending.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

// ---- 状態（プロセスの寿命だけ持てばよい）
let clientName = null;       // initialize の clientInfo.name。本物は始めたアプリの名前として行の originator に残す
const threads = new Map();   // threadId -> { id, name, cwd, createdAt, updatedAt, forkedFromId, turns }
let seq = 0;
// method ごとの呼ばれた回数（fake/stats）。キャッシュが効いているかを測る
const calls = new Map();
// 古い版のふり（fake/config）。parentFilter: "ignore" = thread/list が parentThreadId を知らずに無視する
let parentFilter = "support";
const ACCOUNT_MODE = process.env.FAKE_CODEX_ACCOUNTS === '1';
const AUTH_PATH = ACCOUNT_MODE ? path.join(process.env.CODEX_HOME, 'auth.json') : null;
const authSeed = AUTH_PATH && fs.existsSync(AUTH_PATH) ? JSON.parse(fs.readFileSync(AUTH_PATH, 'utf8')) : null;
const account = { loggedIn: ACCOUNT_MODE ? Boolean(authSeed) : true, email: authSeed?.fake?.email ?? "tester@example.invalid", planType: "pro",
  identity: authSeed?.fake?.identity ?? (ACCOUNT_MODE ? path.basename(process.env.CODEX_HOME) : 'default'), usedPercent: authSeed?.fake?.usedPercent ?? 12 };
let loginBehavior = 'success', rateFailure = false, readFailure = false, unsubscribeFailure = false;

function makeThread({ cwd, forkedFromId = null, turns = [], parentThreadId = null, spawn = null }) {
  const id = STATE_DIR ? `th_${process.pid}_${++seq}` : `th_${++seq}`;
  const now = secs();
  const t = { id, originator: clientName, name: null, cwd: cwd ?? null, createdAt: now, updatedAt: now, forkedFromId, turns, parentThreadId, spawn };
  threads.set(id, t);
  return t;
}

/** Thread をそのまま返す（スキーマの必須フィールドは埋める）。 */
function wire(t, includeTurns) {
  return {
    id: t.id,
    sessionId: t.id,
    cliVersion: "fake",
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    cwd: t.cwd,
    ephemeral: false,
    modelProvider: t.recordedProvider ?? "openai",
    preview: "fake thread",
    projectId: null,
    // サブエージェントの子は source.subAgent.thread_spawn と parentThreadId を持つ（実機の thread/list の行と同じ）
    source: t.spawn ? { subAgent: { thread_spawn: t.spawn } } : "cli",
    originator: t.originator,
    status: "idle",
    name: t.name,
    forkedFromId: t.forkedFromId,
    // parentThreadId を知らない古い版は、このフィールド自体を返さない
    ...(parentFilter === "ignore" ? {} : { parentThreadId: t.parentThreadId }),
    ...(t.spawn ? { agentNickname: t.spawn.agent_nickname, agentRole: t.spawn.agent_role } : {}),
    turns: includeTurns ? t.turns : [],
    // 本物は 0.156 以降に作った会話を paginated で持つ（legacy の会話は thread/revert を断る）
    historyMode: LEGACY ? "legacy" : "paginated",
    // rollout の置き場（[UNSTABLE] Thread.path）。FAKE_CODEX_ROLLOUT_DIR があるときだけ
    path: t.path ?? null,
  };
}

// ---- rollout（FAKE_CODEX_ROLLOUT_DIR）。本物と同じく、最初のターンで初めてファイルができる
const writeRollout = (t, rows) => {
  if (!t.path) return;
  if (!fs.existsSync(t.path)) fs.appendFileSync(t.path, jsonl([{ timestamp: new Date().toISOString(), type: 'session_meta', payload: { cli_version: '0.156.1' } }]));
  fs.appendFileSync(t.path, jsonl(rows));
};

/**
 * 実行前に拒否されるターン（承認なしのモード。承認は求めない）。拒否はアイテムにならず、通知にも thread/read にも出ない。
 * rollout にだけ残る（codex-cli 0.156.1 の形。tests/lib/codex-rollout.mjs）。
 *   reject        code mode の exec の拒否（秘密を含むコマンド）+ wait に出たプロセス作成の失敗 + 引用されただけの文
 *   reject-direct exec_command を直接呼んで拒否
 *   reject-ask    同じ call id の承認を求めてから拒否（approvalRequested）
 *   reject-late   出力とターンの終わりの行を turn/completed の後に書く（書き込みの遅れ）
 */
async function runRejectTurn(t, turnId, text) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const kind = text.split(/\s/)[0];
  const n = ++seq;
  const script = `Remove-Item -LiteralPath 'C:\\work\\tmp\\cache-${n}.bin' -Force`;
  const head = [rl.taskStarted(turnId), rl.userMessage(turnId, text)];
  let body = [], late = [];
  if (kind === "reject-direct") {
    body = [rl.directCall(turnId, `call_direct_${n}`, script), rl.directOutput(turnId, `call_direct_${n}`, policyRejection(script))];
  } else if (kind === "reject-ask") {
    try {
      await ask("item/commandExecution/requestApproval", {
        threadId: t.id, turnId, itemId: `call_ask_${n}`, command: script, cwd: t.cwd ?? ".",
        startedAtMs: Date.now(), approvalId: null, reason: "テスト用の承認",
      });
    } catch { /* 答えによらず拒否する */ }
    body = [rl.codeCall(turnId, `call_ask_${n}`, script), rl.codeOutput(turnId, `call_ask_${n}`, policyRejection(script))];
  } else if (kind === "reject-late") {
    body = [rl.codeCall(turnId, `call_late_${n}`, script)];
    late = [rl.codeOutput(turnId, `call_late_${n}`, policyRejection(script))];
  } else {
    const secret = 'Stop-Process -Id 4242; curl.exe -H "Authorization: Bearer fake-token-0123456789" "https://user:pass@example.invalid/x?token=abc&q=1"';
    body = [
      rl.codeCall(turnId, `call_code_${n}`, secret), rl.codeOutput(turnId, `call_code_${n}`, policyRejection(secret)),
      rl.waitCall(turnId, `call_wait_${n}`), rl.waitOutput(turnId, `call_wait_${n}`, spawnRejection()),
      rl.codeCall(turnId, `call_quote_${n}`, "gh issue view 24"), rl.quotedOutput(turnId, `call_quote_${n}`, policyRejection("Remove-Item x")),
    ];
  }
  const reply = `拒否された: ${kind}`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_m1", delta: reply });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: { id: "it_m1", type: "agentMessage", text: reply } });
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(),
    items: [{ id: `it_u${n}`, type: "userMessage", content: [{ type: "text", text }] }, { id: "it_m1", type: "agentMessage", text: reply }] });
  t.updatedAt = secs();
  const tail = [rl.assistant(turnId, reply), rl.taskComplete(turnId)];
  if (late.length) {
    writeRollout(t, [...head, ...body]);
    setTimeout(() => writeRollout(t, [...late, ...tail]), 150);
  } else writeRollout(t, [...head, ...body, ...tail]);
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
}

/** 親の turn に残る subAgentActivity（rollout と thread/read の形。kind=started の id は spawn の call id） */
const activityItem = (id, kind, child, agentPath) =>
  ({ id, type: "subAgentActivity", kind, agentThreadId: child.id, agentPath });

// ---- 1ターンの台本 ---------------------------------------------------------
//
//   本文の delta を数回
//   -> commandExecution を item/started -> requestApproval -> item/completed
//   -> turn/completed
//
// 承認を拒否されたら status: "declined" のまま完了させる（本物と同じ形）。
async function runTurn(t, turnId, text) {
  const ids = itemIds(turnId);
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  emitHookRuns(t, turnId);

  // 思考（要約）。thinking.start / thinking.delta に写るはず
  notify("item/reasoning/summaryTextDelta", {
    threadId: t.id, turnId, itemId: ids.reasoning, summaryIndex: 0, delta: "考えている",
  });

  const body = `了解: ${text}`;
  for (const chunk of body.match(/[\s\S]{1,4}/g) ?? []) {
    notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: ids.message, delta: chunk });
    await wait(1);
  }

  // ---- ツール（承認あり）
  const itemId = ids.command;
  const started = {
    id: itemId, type: "commandExecution", command: "echo hi", commandActions: [],
    cwd: t.cwd ?? ".", status: "inProgress",
  };
  notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item: started });

  let decision = "decline";
  try {
    const res = await ask("item/commandExecution/requestApproval", {
      threadId: t.id, turnId, itemId, command: "echo hi", cwd: t.cwd ?? ".",
      startedAtMs: Date.now(), approvalId: null, kind: "command", reason: "テスト用の承認",
    });
    decision = typeof res?.decision === "string" ? res.decision : "decline";
  } catch {
    decision = "decline";
  }

  const allowed = decision === "accept" || decision === "acceptForSession";
  const done = {
    ...started,
    status: allowed ? "completed" : "declined",
    aggregatedOutput: allowed ? "hi" : "",
    exitCode: allowed ? 0 : null,
    durationMs: 1,
  };
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: done });

  notify("item/completed", {
    threadId: t.id, turnId, completedAtMs: Date.now(),
    item: { id: ids.message, type: "agentMessage", text: body },
  });

  notify("thread/tokenUsage/updated", {
    threadId: t.id, turnId,
    tokenUsage: {
      last: { cachedInputTokens: 0, inputTokens: text === 'large-context' ? 159995 : 10, outputTokens: 5,
        reasoningOutputTokens: 2, totalTokens: text === 'large-context' ? 160000 : 15 },
      total: { cachedInputTokens: 0, inputTokens: 10, outputTokens: 5, reasoningOutputTokens: 2, totalTokens: 15 },
      modelContextWindow: 200000,
    },
  });

  writeRollout(t, [rl.taskStarted(turnId), rl.userMessage(turnId, text), rl.assistant(turnId, body), rl.taskComplete(turnId)]);

  // 履歴に残す。thread/read {includeTurns:true} で読み直せることを測るため
  t.turns.push({
    id: turnId,
    status: "completed",
    startedAt: secs(),
    completedAt: secs(),
    items: [
      // FAKE_CODEX_UNIQUE_IDS=1: 履歴の item id をターンごとに変える（本物はそう。巻き戻しは item id からターンを引く）
      { id: ids.user, type: "userMessage", content: [{ type: "text", text }] },
      { id: ids.reasoning, type: "reasoning", summary: ["考えている"], content: [] },
      done,
      { id: ids.message, type: "agentMessage", text: body },
      // A boundary created outside Pleiad has no notification or sidecar entry.
      ...(text === 'compact-history' ? [{ id: `history_${turnId}`, type: 'contextCompaction' }] : []),
    ],
  });
  t.updatedAt = secs();

  notify("turn/completed", {
    threadId: t.id,
    turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() },
  });
}

/**
 * 画像を作るターン（"images:<枚数>"。本文のどこにあってもよい）。本物の imageGeneration と同じく、result に base64、savedPath に保存先を持つ。
 * 1 枚 IMAGE_BYTES の base64 なので、14 枚で thread/read { includeTurns: true } の応答は 22 MB を超え、保持役の 1 行の上限（16 MiB）で捨てられる
 */
async function runImagesTurn(t, turnId, text) {
  const count = Number(/images:(\d+)/.exec(text)[1]);
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const user = { id: `it_u_${turnId}`, type: "userMessage", content: [{ type: "text", text }] };
  const items = [user];
  const chunk = "iVBORw0KGgoAAAANSUhEUgAA";
  const data = chunk.repeat(Math.ceil(IMAGE_BYTES / chunk.length)).slice(0, IMAGE_BYTES);
  for (let i = 0; i < count; i++) {
    const id = `ig_${turnId}_${i}`;
    notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item: { id, type: "imageGeneration", status: "inProgress", revisedPrompt: null, result: "" } });
    const savedPath = path.join(process.env.FAKE_CODEX_IMAGE_DIR ?? path.join(t.cwd ?? ".", "generated_images"), `${id}.png`);
    const item = { id, type: "imageGeneration", status: "completed", revisedPrompt: `picture ${i + 1}`, result: data, savedPath };
    notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item });
    items.push(item);
    await wait(1);
  }
  const body = `images:${count} を作りました`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: `it_m_${turnId}`, delta: body });
  const message = { id: `it_m_${turnId}`, type: "agentMessage", text: body };
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: message });
  items.push(message);
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items });
  t.updatedAt = secs();
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
}

/**
 * 長い会話のターン（"bulk:<アイテム数>x<1 件の出力のバイト数>"）。本物の長い委譲の子（1 ターンに 1,700 件・6 MB。2026-12 の実測）と同じく、
 * 1 つのターンにコマンドとその後の返答を交互に並べる。流れの通知は最後の返答だけ（履歴の読みの量を測る。tests/unit/server-codex-tail-read.mjs）
 */
async function runBulkTurn(t, turnId, text) {
  const [count, size] = /bulk:(\d+)x(\d+)/.exec(text).slice(1).map(Number);
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const items = [{ id: `it_u_${turnId}`, type: "userMessage", content: [{ type: "text", text }] }];
  const output = "o".repeat(size);
  for (let step = 1; items.length < count - 1; step++) {
    items.push({ id: `bc_${turnId}_${step}`, type: "commandExecution", command: `step ${step}`, commandActions: [], cwd: t.cwd ?? ".",
      status: "completed", aggregatedOutput: output, exitCode: 0, durationMs: 1 });
    if (items.length < count - 1) items.push({ id: `bm_${turnId}_${step}`, type: "agentMessage", text: `step ${step} done` });
  }
  const message = { id: `it_m_${turnId}`, type: "agentMessage", text: `bulk:${count} を終えました` };
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: message.id, delta: message.text });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: message });
  items.push(message);
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items });
  t.updatedAt = secs();
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
}

/** ページ読みの位置（本物は不透明な文字列。ここでは並びの添字） */
function page(rows, params, fallbackLimit) {
  const dir = params?.sortDirection === "desc" ? "desc" : "asc";
  const ordered = dir === "desc" ? [...rows].reverse() : rows;
  const start = params?.cursor == null ? 0 : Number(params.cursor);
  if (!Number.isInteger(start) || start < 0) throw new RpcError(`invalid cursor: ${params.cursor}`, -32600);
  const limit = Number.isInteger(params?.limit) && params.limit > 0 ? params.limit : fallbackLimit;
  const end = Math.min(ordered.length, start + limit);
  return { data: ordered.slice(start, end), nextCursor: end < ordered.length ? String(end) : null, backwardsCursor: null };
}

/** 中断されるまで終わらないターン。abort（turn/interrupt）と途中送信（turn/steer）を測る。 */
const slowTurns = new Map();   // turnId -> { threadId, resolve, record }

async function runSlowTurn(t, turnId, text) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  // 最初のプロンプトも userMessage アイテムとして同じ turn に入る。**clientId は null**
  // （途中送信と見分けるのはここ。Pleiad はこれで誤って「渡った」を出さないことを確かめる）
  const first = { id: `it_u${++seq}`, type: "userMessage", clientId: null, content: [{ type: "text", text: String(text ?? "") }] };
  // 走っている間は履歴（thread/read）に出さない。中断で終わるだけのターンを、
  // 分岐（thread/fork）が「保存済みの履歴」として拾ってしまわないようにする。
  // 途中送信が入ったときだけ、その turn ごと履歴に載せる（turn/steer）
  const record = { id: turnId, status: "inProgress", startedAt: secs(), items: [first] };
  notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item: first });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: first });
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_s1", delta: "待つ" });
  await new Promise((resolve) => slowTurns.set(turnId, { threadId: t.id, resolve, record }));
  record.status = "interrupted";
  record.completedAt = secs();
  notify("turn/completed", {
    threadId: t.id,
    turn: { id: turnId, items: [], status: "interrupted", startedAt: record.startedAt, completedAt: record.completedAt },
  });
}

/**
 * ゲート（PLEIAD_FAKE_GATE_DIR のファイル。tests/lib/fake-gate.mjs と同じ置き場）が現れるまで待つ。ツールが走っている最中を、時間でなくテストの合図で作る。
 * 置き場が無ければ待たない
 */
async function gate(name) {
  const dir = process.env.PLEIAD_FAKE_GATE_DIR;
  if (!dir) return;
  const file = path.join(dir, name);
  while (!fs.existsSync(file)) await wait(20);
}

/**
 * ツールが走っている最中のターン（"gate:<名前>"。ゲートが開くまでツールが終わらない。承認は求めない）。
 * 本文 "start" → commandExecution の item/started → （ゲート）→ item/completed → 本文 "end <ゲートの名前>" → turn/completed。保持役の付け直しの確かめに使う
 */
async function runGateTurn(t, turnId, text) {
  const name = text.slice("gate:".length).split(/\s/)[0];
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const body = `end ${name}`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_m1", delta: "start " });
  const started = { id: `it_g${++seq}`, type: "commandExecution", command: "build", commandActions: [], cwd: t.cwd ?? ".", status: "inProgress" };
  notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item: started });
  await gate(name);
  record({ method: "gate-done", gate: name, threadId: t.id });
  const done = { ...started, status: "completed", aggregatedOutput: "built", exitCode: 0, durationMs: 1 };
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: done });
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_m1", delta: body });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: { id: "it_m1", type: "agentMessage", text: `start ${body}` } });
  notify("thread/tokenUsage/updated", { threadId: t.id, turnId, tokenUsage: {
    last: { cachedInputTokens: 0, inputTokens: 10, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 },
    total: { cachedInputTokens: 0, inputTokens: 10, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 }, modelContextWindow: 200000 } });
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items: [
    { id: `it_u${++seq}`, type: "userMessage", content: [{ type: "text", text }] }, done, { id: "it_m1", type: "agentMessage", text: `start ${body}` }] });
  t.updatedAt = secs();
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
  record({ method: "gate-completed", gate: name, threadId: t.id });
}

/**
 * 裏の端末（unified_exec）を 1 本起こして、ターンは終わる（"bgterm"）。端末は走ったまま（thread/backgroundTerminals/list に載る）。
 * thread/backgroundTerminals/terminate で止めると、端末を起こしたターンの turnId のまま item/completed（failed）が届く（codex-cli 0.160.0 の実測）
 */
const terminals = new Map();   // itemId -> { threadId, turnId, itemId, processId, command, cwd }
async function runBgTermTurn(t, turnId, text) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const processId = String(40000 + ++seq);
  const item = { id: `it_bg${seq}`, type: "commandExecution", command: "npm run dev", commandActions: [], cwd: t.cwd ?? ".", status: "inProgress", processId, source: "unifiedExecStartup" };
  terminals.set(item.id, { threadId: t.id, turnId, itemId: item.id, processId, command: item.command, cwd: item.cwd });
  notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item });
  const body = `端末を起こした: ${text}`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_m1", delta: body });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: { id: "it_m1", type: "agentMessage", text: body } });
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items: [{ id: "it_m1", type: "agentMessage", text: body }] });
  t.updatedAt = secs();
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
}

/** 質問（item/tool/requestUserInput）を出すターン。回答を本文にして返す。 */
async function runQuestionTurn(t, turnId) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  let answered = "(無回答)";
  try {
    const res = await ask("item/tool/requestUserInput", {
      threadId: t.id, turnId, itemId: "it_q1", isBlocking: true,
      questions: [{
        id: "q1", header: "選択", question: "どれにする？",
        options: [{ label: "A", description: "一つ目" }, { label: "B", description: "二つ目" }],
      }],
    });
    answered = (res?.answers?.q1?.answers ?? []).join(",") || "(無回答)";
  } catch { /* 応答が取れなければ無回答のまま */ }

  const body = `回答: ${answered}`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_m1", delta: body });
  notify("item/completed", {
    threadId: t.id, turnId, completedAtMs: Date.now(),
    item: { id: "it_m1", type: "agentMessage", text: body },
  });
  t.turns.push({
    id: turnId, status: "completed", startedAt: secs(), completedAt: secs(),
    items: [{ id: "it_m1", type: "agentMessage", text: body }],
  });
  notify("turn/completed", {
    threadId: t.id, turn: { id: turnId, items: [], status: "completed" },
  });
}

/**
 * サブエージェントを 1 本起こすターン（multi_agent v2 の形）。
 * 子は自分の threadId で item/* を流し、承認も子の threadId で求める。
 * Pleiad はそれを親の会話の承認カードとして出し、子の本文・ツールは親に混ぜないはず。
 */
async function runSubagentTurn(t, turnId, { slow = false } = {}) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const spawn = {
    parent_thread_id: t.id, depth: 1, agent_path: "/root/csv_fixture_research",
    agent_nickname: "Planck", agent_role: null,
  };
  const child = makeThread({ cwd: t.cwd, forkedFromId: t.id, parentThreadId: t.id, spawn });
  const parentItems = [];
  // 親の turn は走っている間から thread/read に出す（items は届いた順に積む）
  const record = { id: turnId, status: "inProgress", startedAt: secs(), items: parentItems };
  t.turns.push(record);
  notify("item/started", {
    threadId: t.id, turnId, startedAtMs: Date.now(),
    item: {
      id: "it_spawn", type: "collabAgentToolCall", tool: "spawnAgent", status: "inProgress",
      senderThreadId: t.id, receiverThreadIds: [], prompt: "CSV を調べて", model: null,
      reasoningEffort: null, agentsStates: {},
    },
  });
  notify("thread/started", {
    thread: {
      ...wire(child, false), forkedFromId: t.id, parentThreadId: t.id,
      agentNickname: "Planck", agentRole: null, source: { subAgent: { thread_spawn: spawn } },
    },
  });
  const started0 = activityItem(`call_act_${child.id}`, "started", child, spawn.agent_path);
  notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item: started0 });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: started0 });
  parentItems.push(started0);
  const childTurn = `tn_${++seq}`;
  // 子には userMessage が無い（依頼文は親から注入され、item にならない。実機の子スレッドと同じ）
  const childRecord = { id: childTurn, status: "inProgress", startedAt: secs(), items: [
    { id: "it_ca", type: "agentMessage", text: "受け取った" },
  ] };
  child.turns.push(childRecord);
  notify("turn/started", { threadId: child.id, turn: { id: childTurn, items: [], status: "inProgress" } });
  notify("item/agentMessage/delta", { threadId: child.id, turnId: childTurn, itemId: "it_cm", delta: "子の本文" });
  const started = {
    id: "it_cc", type: "commandExecution", command: "npm test", commandActions: [],
    cwd: t.cwd ?? ".", status: "inProgress",
  };
  notify("item/started", { threadId: child.id, turnId: childTurn, startedAtMs: Date.now(), item: started });

  let decision = "decline";
  try {
    const res = await ask("item/commandExecution/requestApproval", {
      threadId: child.id, turnId: childTurn, itemId: "it_cc", command: "npm test", cwd: t.cwd ?? ".",
      startedAtMs: Date.now(), approvalId: null, reason: "子の承認",
    });
    decision = typeof res?.decision === "string" ? res.decision : "decline";
  } catch (err) {
    decision = `error: ${String(err?.message ?? err)}`;
  }
  const childDone = { ...started, status: "completed", aggregatedOutput: "ok", exitCode: 0, durationMs: 1 };
  notify("item/completed", {
    threadId: child.id, turnId: childTurn, completedAtMs: Date.now(), item: childDone,
  });
  childRecord.items.push(childDone, { id: "it_cm", type: "agentMessage", text: "子の本文" },
    { id: "it_cr", type: "agentMessage", text: "報告: ok" });
  child.updatedAt = secs();

  if (slow) {
    // 子は走ったまま、親のターンは中断されるまで終わらない（実行中一覧を測る）
    await new Promise((resolve) => slowTurns.set(turnId, { threadId: t.id, resolve, record }));
    const stopped = activityItem(`subagent-interrupted-${child.id}`, "interrupted", child, spawn.agent_path);
    notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: stopped });
    parentItems.push(stopped);
    childRecord.status = "interrupted";
    record.status = "interrupted";
    record.completedAt = secs();
    notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "interrupted" } });
    return;
  }

  childRecord.status = "completed";
  childRecord.completedAt = secs();
  notify("turn/completed", { threadId: child.id, turn: { id: childTurn, items: [], status: "completed" } });
  const spawnDone = {
    id: "it_spawn", type: "collabAgentToolCall", tool: "spawnAgent", status: "completed",
    senderThreadId: t.id, receiverThreadIds: [child.id], prompt: "CSV を調べて", model: null,
    reasoningEffort: null, agentsStates: { [child.id]: { status: "completed", message: null } },
  };
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: spawnDone });
  parentItems.unshift(spawnDone);
  const finished = activityItem(`subagent-completed-${child.id}`, "completed", child, spawn.agent_path);
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: finished });
  parentItems.push(finished);

  const body = `子の承認: ${decision}`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: "it_m1", delta: body });
  notify("item/completed", {
    threadId: t.id, turnId, completedAtMs: Date.now(),
    item: { id: "it_m1", type: "agentMessage", text: body },
  });
  parentItems.push({ id: "it_m1", type: "agentMessage", text: body });
  record.status = "completed";
  record.completedAt = secs();
  t.updatedAt = secs();
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed" } });
}

/**
 * 通知を出さずに、サブエージェントの記録だけを持つ親を作る（fake/seedSubagents）。
 * Pleiad が実行時に何も見ていない親（再起動の後・別のクライアントで走った会話）を、親の items から読めるかを測る。
 *   activity:   subAgentActivity started -> completed -> interacted（届けただけ。完了のまま）（gpt-6-astra の形）
 *   collab:     collabAgentToolCall(spawnAgent) だけ。agentsStates が errored
 *   stopped:    subAgentActivity started -> interrupted
 *   grandchild: activity の子が生んだ孫（親の直接の子ではない）
 */
function seedSubagents(cwd) {
  const parent = makeThread({ cwd });
  const spawnOf = (name) => ({ parent_thread_id: parent.id, depth: 1, agent_path: `/root/${name}`, agent_nickname: null, agent_role: null });
  const child = (name) => makeThread({ cwd, forkedFromId: parent.id, parentThreadId: parent.id, spawn: spawnOf(name),
    turns: [{ id: `tn_${++seq}`, status: "completed", startedAt: secs() - 50, completedAt: secs() - 40,
      items: [{ id: `it_${++seq}`, type: "agentMessage", text: `${name} の報告` }] }] });
  const activity = child("song_audit");
  const collab = child("lyrics_audit");
  const stopped = child("review_request");
  activity.createdAt = secs() - 60;
  activity.updatedAt = secs() - 30;
  const grandchild = makeThread({ cwd, forkedFromId: activity.id, parentThreadId: activity.id,
    spawn: { parent_thread_id: activity.id, depth: 2, agent_path: "/root/song_audit/deep", agent_nickname: null, agent_role: null } });
  parent.turns.push({
    id: `tn_${++seq}`, status: "completed", startedAt: secs() - 100, completedAt: secs() - 10,
    items: [
      { id: "it_su", type: "userMessage", content: [{ type: "text", text: "三つ調べて" }] },
      activityItem("call_seed_activity", "started", activity, "/root/song_audit"),
      { id: "call_seed_collab", type: "collabAgentToolCall", tool: "spawnAgent", status: "completed",
        senderThreadId: parent.id, receiverThreadIds: [collab.id], prompt: "歌詞を監査して", model: null,
        reasoningEffort: null, agentsStates: { [collab.id]: { status: "errored", message: "boom" } } },
      activityItem("call_seed_stopped", "started", stopped, "/root/review_request"),
      activityItem(`subagent-completed-${activity.id}`, "completed", activity, "/root/song_audit"),
      activityItem(`subagent-interacted-${activity.id}`, "interacted", activity, "/root/song_audit"),
      activityItem(`subagent-interrupted-${stopped.id}`, "interrupted", stopped, "/root/review_request"),
      { id: "it_sm", type: "agentMessage", text: "終わった" },
    ],
  });
  return { parent: parent.id, activity: activity.id, collab: collab.id, stopped: stopped.id, grandchild: grandchild.id };
}

// ---- ディスパッチ -----------------------------------------------------------

// ---- hooks（Hooks を Pleiad がそろえる会話）
// 起動の -c hooks=<表>（本物では source: sessionFlags・sourcePath "<session-flags>/config.toml"）。プローブが hash を取るのに使う
import { parse as tomlParse } from "smol-toml";
import crypto from "node:crypto";
const LAUNCH_HOOKS = (() => {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === '-c' && argv[i + 1].startsWith('hooks=')) {
    try { return tomlParse(`hooks = ${argv[i + 1].slice(6)}`).hooks; } catch { return null; }
  }
  return null;
})();
const snake = s => s.replace(/[A-Z]/g, (c, i) => (i ? '_' : '') + c.toLowerCase());
const FLAGS_PATH = process.platform === 'win32' ? 'C:\\<session-flags>\\config.toml' : '/<session-flags>/config.toml';
// 定義の hash（本物の計算は分からないので、同じ定義なら同じ値になる形だけ真似る）
const hookHash = (event, g, h) => `sha256:${crypto.createHash('sha256').update(JSON.stringify([event, g.matcher ?? null, h])).digest('hex')}`;
function rowsOf(map, file, source, trust) {
  return Object.entries(map ?? {}).filter(([k, v]) => k !== 'state' && Array.isArray(v)).flatMap(([event, groups]) => groups.flatMap((g, gi) => (g.hooks ?? []).map((h, hi) => ({
    key: `${file}:${snake(event)}:${gi}:${hi}`, eventName: event[0].toLowerCase() + event.slice(1), handlerType: 'command', command: h.command,
    matcher: g.matcher ?? null, sourcePath: file, source, enabled: true, isManaged: false, currentHash: hookHash(event, g, h), trustStatus: trust }))));
}
/** ユーザー（CODEX_HOME/hooks.json）とプロジェクト（<cwd>/.codex/hooks.json）の定義。信頼状態は FAKE_CODEX_HOOK_TRUST（既定 untrusted） */
function nativeHooks(cwd) {
  const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).hooks ?? {}; } catch { return {}; } };
  const trust = process.env.FAKE_CODEX_HOOK_TRUST || 'untrusted';
  const user = process.env.CODEX_HOME ? path.join(process.env.CODEX_HOME, 'hooks.json') : null;
  const project = cwd ? path.join(cwd, '.codex', 'hooks.json') : null;
  return [...(user ? rowsOf(read(user), user, 'user', trust) : []), ...(project ? rowsOf(read(project), project, 'project', trust) : []),
    ...(LAUNCH_HOOKS ? rowsOf(LAUNCH_HOOKS, FLAGS_PATH, 'sessionFlags', 'untrusted') : [])];
}
/**
 * ターンの始めに、走るはずの hooks の hook/started・hook/completed を出す（コマンドは動かさない）。
 * ネイティブ: 信頼済み（FAKE_CODEX_HOOK_TRUST=trusted）で state の enabled:false でないもの。
 * thread の config の hooks: state の trusted_hash が定義の hash と同じもの（source: sessionFlags）
 */
function emitHookRuns(t, turnId) {
  const state = t.hooksConfig?.state ?? {};
  const native = nativeHooks(t.cwd).filter(h => h.source !== 'sessionFlags');
  const mine = t.hooksConfig ? rowsOf(t.hooksConfig, FLAGS_PATH, 'sessionFlags', 'untrusted') : [];
  const runs = [...native.filter(h => h.trustStatus === 'trusted' && state[h.key]?.enabled !== false),
    ...mine.filter(h => state[h.key]?.trusted_hash === h.currentHash && state[h.key]?.enabled !== false)];
  for (const h of runs) {
    const run = { id: `hr_${++seq}`, eventName: h.eventName, source: h.source, sourcePath: h.sourcePath, handlerType: 'command', executionMode: 'sync', scope: 'turn',
      displayOrder: 0, entries: [], startedAt: Date.now() };
    notify('hook/started', { threadId: t.id, turnId, run: { ...run, status: 'running' } });
    notify('hook/completed', { threadId: t.id, turnId, run: { ...run, status: 'completed', durationMs: 5, completedAt: Date.now() } });
  }
}

// 接続先（modelProvider）の扱いを本物に寄せる（スパイク 2026-09-23）: ロード済みのスレッドへの thread/resume は
// modelProvider・config を無視し、thread/unsubscribe の後の resume なら新しい接続先が効く。
// FAKE_CODEX_LOG があれば、そのファイルへ 1 行 JSON で記録する（テストが「どの接続先・鍵・モデルでターンが走ったか」を見る）
import fs from "node:fs";
const LOG = process.env.FAKE_CODEX_LOG;
const record = (entry) => { if (LOG) fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, ...(ACCOUNT_MODE ? { home: process.env.CODEX_HOME, sqliteHome: process.env.CODEX_SQLITE_HOME } : {}), ...entry }) + NL); };
// サーバーを替えて再開するテストだけ、履歴と生きている writer を別プロセスと共有する。
const STATE_DIR = process.env.FAKE_CODEX_STATE_DIR;
const statePath = id => path.join(STATE_DIR, `${id}.json`);
const writerPath = id => path.join(STATE_DIR, `${id}.writer`);
const persist = t => { if (STATE_DIR && !t.ephemeral) fs.writeFileSync(statePath(t.id), JSON.stringify(t)); };
function readThread(id) {
  let t = threads.get(id);
  if (STATE_DIR && !t?.loaded && fs.existsSync(statePath(id))) {
    t = { ...JSON.parse(fs.readFileSync(statePath(id), 'utf8')), loaded: false };
    threads.set(id, t);
  }
  return t;
}
function claimWriter(t) {
  if (!STATE_DIR || t.ephemeral) return;
  let owner;
  try { owner = Number(fs.readFileSync(writerPath(t.id), 'utf8')); } catch {}
  if (owner && owner !== process.pid) {
    let alive = false;
    try { process.kill(owner, 0); alive = true; } catch {}
    if (alive) throw new RpcError(`thread ${t.id} already has an active writer`, -32600);
  }
  fs.writeFileSync(writerPath(t.id), String(process.pid));
}
// FAKE_CODEX_STRICT_PROVIDER=1: 本物（codex-cli 0.169）の再開の検査を写す。会話は作ったときの provider id を記録し、
// ロードされていない会話の thread/resume は、記録と同じ id で、その id の定義（model_providers.<id>）つきでないと断る。
// FAKE_CODEX_CONTROL のファイルに `record-prefix:<旧>><新>` があれば、記録する id の接頭辞を替える（別の版で作った会話のふり。例: record-prefix:ply_>pleiad_）
const STRICT_PROVIDER = process.env.FAKE_CODEX_STRICT_PROVIDER === '1';
function recordProvider(t, params) {
  if (!STRICT_PROVIDER) return;
  const id = params?.modelProvider ?? 'openai';
  let control = '';
  try { control = process.env.FAKE_CODEX_CONTROL ? fs.readFileSync(process.env.FAKE_CODEX_CONTROL, 'utf8') : ''; } catch {}
  const m = /record-prefix:(\S+?)>(\S+)/.exec(control);
  t.recordedProvider = m && id.startsWith(m[1]) ? m[2] + id.slice(m[1].length) : id;
}
function checkProviderOnResume(t, params) {
  if (!STRICT_PROVIDER || t.loaded) return;
  const recorded = t.recordedProvider ?? 'openai';
  const asked = params?.modelProvider ?? 'openai';
  // 本物（codex-cli 0.169 の実測）は、記録された id の定義が config に無ければ「no longer configured」を先に返し、
  // 定義があって modelProvider が違うときに「Cannot change」を返す
  if (recorded !== 'openai' && !params?.config?.[`model_providers.${recorded}`]) {
    throw new RpcError(`This chat uses model provider “${recorded}”, which is no longer configured. Restore this provider’s configuration to continue.`, -32600);
  }
  if (asked !== recorded) throw new RpcError(`Cannot change this thread's model provider from \`${recorded}\` to \`${asked}\` on resume`, -32600);
}
// FAKE_CODEX_CONTROL のファイルに `reject-model-catalog` があれば、モデルの一覧（model_catalog_json）を読めない版のふりをする
// （本物は thread/start・thread/resume の設定の読み込みで落ちる。codex-cli 0.177.3 の実測の文面）
function checkModelCatalog(method, params) {
  const catalog = params?.config?.model_catalog_json;
  let control = '';
  try { control = process.env.FAKE_CODEX_CONTROL ? fs.readFileSync(process.env.FAKE_CODEX_CONTROL, 'utf8') : ''; } catch {}
  if (!catalog || !control.includes('reject-model-catalog')) return;
  record({ method: 'catalog-rejected', of: method, catalog });
  throw new RpcError(`failed to load configuration: failed to parse model_catalog_json path \`${catalog}\` as JSON: missing field \`display_name\` at line 1 column 39`, -32600);
}
function applyProvider(t, params) {
  if (t.loaded) return;
  claimWriter(t);
  t.loaded = true;
  // hooks の config（Hooks を Pleiad がそろえる会話）も読み込んだときのものだけが効く（ロード済みの resume では変わらない）
  t.hooksConfig = params?.config?.hooks ?? null;
  const id = params?.modelProvider ?? "openai";
  const def = params?.config?.[`model_providers.${id}`] ?? null;
  t.provider = { id, baseUrl: def?.base_url ?? null, bearer: def?.experimental_bearer_token ?? null, headers: def?.http_headers ?? null,
    contextWindow: params?.config?.model_context_window ?? null, modelCatalog: params?.config?.model_catalog_json ?? null, webSearch: params?.config?.web_search ?? null };
  // developerInstructions も読み込んだときのものだけが効く（ロード済みの resume では変わらない）
  t.developerInstructions = params?.developerInstructions ?? null;
  // pleiad_computer の MCP と、同梱の computer use を切る上書きも同じ
  t.computer = params?.config?.["mcp_servers.pleiad_computer"] ?? null;
  // pleiad_agents（委譲）の MCP。"agents:<JSON>" のターンが呼ぶ
  t.agents = params?.config?.["mcp_servers.pleiad_agents"] ?? null;
  t.bundledComputerUse = Object.fromEntries(Object.entries(params?.config ?? {}).filter(([k]) => /computer[-_]use/.test(k)));
}

/**
 * "computer:<JSON>" と "agents:<JSON>" のターン（{ name, arguments } か、その配列）。
 * thread/start で登録された動的ツールは依頼元に呼び出しを頼み、それ以外は MCP へ直接送る。
 */
async function runComputerTurn(t, turnId, text, { prefix = "computer:", server = "pleiad_computer", target = t.computer } = {}) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  const items = [];
  for (const [i, call] of [].concat(JSON.parse(text.slice(prefix.length))).entries()) {
    const tool = `${server}__${call.name}`;
    const dynamic = t.dynamicTools?.some(d => d.type === "function" && d.name === tool);
    const base = { id: `mcp_${turnId}_${i}`, arguments: call.arguments ?? {}, status: "inProgress" };
    const item = dynamic
      ? { ...base, type: "dynamicToolCall", tool, contentItems: null, success: null }
      : { ...base, type: "mcpToolCall", server, tool: call.name, result: null, error: null };
    notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item });
    let done;
    if (dynamic) {
      record({ method: "item/tool/call", threadId: t.id, tool });
      const { success, contentItems } = await ask("item/tool/call", {
        threadId: t.id, turnId, callId: item.id, tool, arguments: item.arguments,
      }).catch(err => ({ success: false, contentItems: [{ type: "inputText", text: err.message }] }));
      done = { ...item, success, contentItems, status: success ? "completed" : "failed" };
    } else if (!target?.url) done = { ...item, status: "failed", error: { message: `${server} is not configured` } };
    else {
      const response = await fetch(target.url, { method: "POST", headers: { ...(target.http_headers ?? {}), "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name: call.name, arguments: call.arguments ?? {} } }) });
      const body = await response.json().catch(() => null);
      done = body?.result ? { ...item, status: "completed", result: body.result } : { ...item, status: "failed", error: { message: `HTTP ${response.status}` } };
    }
    items.push(done);
    notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: done });
  }
  const reply = `${prefix}${items.length}`;
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: `it_c_${turnId}`, delta: reply });
  const message = { id: `it_c_${turnId}`, type: "agentMessage", text: reply };
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: message });
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items: [{ id: `u_${turnId}`, type: "userMessage", content: [{ type: "text", text }] }, ...items, message] });
  t.updatedAt = secs();
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
}

/** "compact-loop": 窓（知らないモデルの 258,400）を知らせてから、1 ターンの中で自動圧縮が 2 回続く（圧縮の空回り） */
async function runCompactLoopTurn(t, turnId, text) {
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  notify("thread/tokenUsage/updated", { threadId: t.id, turnId, tokenUsage: {
    last: { cachedInputTokens: 0, inputTokens: 130000, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 130005 }, modelContextWindow: 258400 } });
  for (let i = 0; i < 2; i++) {
    const item = { id: `compact_${++seq}`, type: "contextCompaction" };
    notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item });
    await wait(100);
    notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item });
    await wait(100);
  }
  endTurn(t, turnId, text, "compacted twice");
}

/** 依頼元への要求を 1 つ出し、返事（result か error）を記録へ残す（FAKE_CODEX_LOG の method: "reply"） */
async function askAndRecord(method, params, extra = {}) {
  record({ method, ...extra });
  const reply = await ask(method, params).then(result => ({ result }), error => ({ error: error.message }));
  record({ method: "reply", request: method, ...extra, ...reply });
  return reply;
}

/** 本文 reply を出してターンを閉じる（履歴に残す） */
function endTurn(t, turnId, text, reply, items = []) {
  const message = { id: `it_r_${turnId}`, type: "agentMessage", text: reply };
  notify("item/agentMessage/delta", { threadId: t.id, turnId, itemId: message.id, delta: reply });
  notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: message });
  t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items: [{ id: `u_${turnId}`, type: "userMessage", content: [{ type: "text", text }] }, ...items, message] });
  t.updatedAt = secs();
  persist(t);
  notify("turn/completed", { threadId: t.id, turn: { id: turnId, items: [], status: "completed", startedAt: secs(), completedAt: secs() } });
}

/**
 * "dyn:<JSON { gate?, tag?, calls: [{ tool, arguments }] }>"（tag は記録を引くための札。thread の id はテストから引けないことがある）: 動的ツールの呼び出し（item/tool/call）を、ゲートが開いてから依頼元に頼む。
 * 登録済みかは見ない（知らない道具の返事も確かめる）。保持役の付け直しの確かめに使う
 */
async function runDynTurn(t, turnId, text) {
  const { gate: name, tag, calls: list } = JSON.parse(text.slice("dyn:".length));
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  if (name) await gate(name);
  const items = [];
  for (const [i, call] of list.entries()) {
    const item = { id: `dyn_${turnId}_${i}`, type: "dynamicToolCall", tool: call.tool, arguments: call.arguments ?? {}, status: "inProgress", contentItems: null, success: null };
    notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item });
    const reply = await askAndRecord("item/tool/call", { threadId: t.id, turnId, callId: item.id, tool: item.tool, arguments: item.arguments }, { threadId: t.id, tool: call.tool, ...(tag ? { tag } : {}) });
    const success = reply.result?.success === true;
    const done = { ...item, success, contentItems: reply.result?.contentItems ?? [], status: success ? "completed" : "failed" };
    items.push(done);
    notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: done });
  }
  endTurn(t, turnId, text, `dyn:${items.length}`, items);
}

/** "requests:<JSON [{ method, params, child? }]>": app-server から依頼元への要求を順に出す。child はサブエージェントの子のスレッドから */
async function runRequestsTurn(t, turnId, text) {
  const list = JSON.parse(text.slice("requests:".length));
  notify("turn/started", { threadId: t.id, turn: { id: turnId, items: [], status: "inProgress" } });
  let child = null;
  for (const [i, request] of list.entries()) {
    if (request.child && !child) {
      child = makeThread({ cwd: t.cwd, parentThreadId: t.id, spawn: { parent_thread_id: t.id, depth: 1, agent_nickname: "Planck", agent_role: "default" } });
      notify("thread/started", { thread: wire(child, false) });
    }
    const threadId = request.child ? child.id : t.id;
    await askAndRecord(request.method, { ...request.params, threadId, turnId, itemId: `req_${turnId}_${i}` }, { threadId: t.id, child: Boolean(request.child) });
  }
  endTurn(t, turnId, text, `requests:${list.length}`);
}

async function handle(method, params) {
  calls.set(method, (calls.get(method) ?? 0) + 1);
  if (ACCOUNT_MODE) record({ method });
  switch (method) {
    // ---- テスト用の口（本物には無い）
    case "fake/stats": return Object.fromEntries(calls);
    case "fake/config":
      if (params?.parentFilter) parentFilter = params.parentFilter;
      if (params?.loginBehavior) loginBehavior = params.loginBehavior;
      if (params?.rateFailure != null) rateFailure = params.rateFailure;
      if (params?.readFailure != null) readFailure = params.readFailure;
      if (params?.unsubscribeFailure != null) unsubscribeFailure = params.unsubscribeFailure;
      return {};
    case 'fake/env': return { home: process.env.CODEX_HOME, sqliteHome: process.env.CODEX_SQLITE_HOME,
      apiKey: Boolean(process.env.OPENAI_API_KEY), args: process.argv.slice(2), config: fs.readFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), 'utf8') };
    case "fake/seedSubagents": return seedSubagents(params?.cwd ?? null);

    case "initialize":
      record({ method, args: process.argv.slice(2) });
      // 本物は 2 回目の initialize に Already initialized を返すだけ（codex-cli 0.160.0。接続は無事）
      if (initialized) throw new RpcError("Already initialized", -32600);
      initialized = true;
      clientName = params?.clientInfo?.name ?? null;
      return { userAgent: "fake-codex/0.0.0" };

    case "thread/start": {
      checkModelCatalog(method, params);
      const t = makeThread({ cwd: params?.cwd });
      t.dynamicTools = params?.dynamicTools ?? [];
      t.plyConfig = params?.config?.['mcp_servers.ply'];
      t.ephemeral = Boolean(params?.ephemeral);
      t.model = params?.model;
      if (process.env.FAKE_CODEX_ROLLOUT_DIR && !t.ephemeral) t.path = path.join(process.env.FAKE_CODEX_ROLLOUT_DIR, `rollout-${t.id}.jsonl`);
      applyProvider(t, params);
      recordProvider(t, params);
      record({ method, threadId: t.id, modelProvider: params?.modelProvider ?? null, model: params?.model ?? null, ephemeral: t.ephemeral, config: params?.config ?? null });
      return {
        thread: wire(t, false),
        approvalPolicy: params?.approvalPolicy ?? "untrusted",
        approvalsReviewer: "user",
        cwd: t.cwd,
        model: params?.model || "fake-model-1",
        modelProvider: "openai",
        sandbox: { type: "workspaceWrite" },
      };
    }

    case "thread/resume": {
      const t = readThread(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      checkProviderOnResume(t, params);
      checkModelCatalog(method, params);
      if (params?.model) t.model = params.model;
      applyProvider(t, params);
      record({ method, threadId: t.id, modelProvider: params?.modelProvider ?? null, model: params?.model ?? null, hooks: Boolean(params?.config?.hooks), excludeTurns: params?.excludeTurns === true, config: params?.config ?? null });
      return {
        // 本物は excludeTurns が無ければ会話の中身（turns）ごと返す
        thread: wire(t, params?.excludeTurns !== true),
        approvalPolicy: params?.approvalPolicy ?? "untrusted",
        approvalsReviewer: "user",
        cwd: t.cwd,
        model: "fake-model-1",
        // 実際に効いている接続先（本物もロード済みなら前の provider を返す）
        modelProvider: t.provider?.id ?? "openai",
        sandbox: { type: "workspaceWrite" },
      };
    }

    case "thread/compact/start": {
      const t = threads.get(params?.threadId);
      if (!t) throw new Error(`Unknown threadId: ${params?.threadId}`);
      const item = { id: `compact_${++seq}`, type: "contextCompaction" };
      const turnId = `compact_turn_${seq}`;
      record({ method, threadId: t.id });
      const control = process.env.FAKE_CODEX_CONTROL ? fs.readFileSync(process.env.FAKE_CODEX_CONTROL, 'utf8') : '';
      if (control.includes('compact-fail')) throw new RpcError('compaction failed', -32000);
      notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item });
      await wait(50);
      notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item });
      notify("thread/compacted", { threadId: t.id, turnId });
      notify("thread/tokenUsage/updated", { threadId: t.id, turnId,
        tokenUsage: { last: { cachedInputTokens: 0, inputTokens: 18000, outputTokens: 3000,
          reasoningOutputTokens: 0, totalTokens: 21000 }, modelContextWindow: 200000 } });
      t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items: [item] });
      return {};
    }

    case "turn/start": {
      const t = threads.get(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      if (params?.cwd) t.cwd = params.cwd;
      const turnId = `tn_${++seq}`;
      const text = (params?.input ?? []).filter((i) => i?.type === "text").map((i) => i.text).join("");
      const bareText = splitLeadingNotes([{ role: "user", text }]).find((message) => message.role === "user")?.text ?? "";
      // folded: `!` のターンが閉じる前に来た。本物はこの発言を `!` のターンに入れ、返答しないまま閉じる（codex-cli 0.156.1）
      record({ method, threadId: t.id, provider: t.provider ?? null, model: t.model ?? null, effort: params?.effort ?? null, ephemeral: Boolean(t.ephemeral), developerInstructions: t.developerInstructions ?? null, input: text, hooks: t.hooksConfig ?? null,
        computer: t.computer ? { ...t.computer, http_headers: Object.keys(t.computer.http_headers ?? {}) } : null, bundledComputerUse: t.bundledComputerUse ?? {}, ...(t.shellTurn ? { folded: true } : {}) });
      if (t.ephemeral && process.env.FAKE_CODEX_CHECK_TITLE === "1") {
        if (t.model != null || params?.effort !== "low") {
          throw new Error("Title generation must use the default model with low effort");
        }
        // titlePrompt は async（exported backend の wrapper）。await し忘れると [object Promise] が指示文に混ざる
        if (!text.includes("次のやり取りの内容を表す短い日本語のタイトル（20文字以内）") || text.includes("[object Promise]")) {
          throw new Error("Title generation must receive the resolved codex title instruction");
        }
      }
      // 応答を返してから走る。本物も turn/start の応答と通知は別々に来る
      const script = text === "hit usage limit" ? Promise.resolve().then(() => notify("turn/completed", {
        threadId: t.id, turn: { id: turnId, items: [], status: "failed", error: { message: "You've hit your usage limit" } },
      }))
        : text.startsWith("slow") ? runSlowTurn(t, turnId, text)
        // fail-turn: 上限でも認証でもない失敗で、ターンを failed で閉じる（共通の契約のエラーの試験。tests/unit/backend-common.mjs）
        : text.startsWith("fail-turn") ? Promise.resolve().then(() => notify("turn/completed", {
          threadId: t.id, turn: { id: turnId, items: [], status: "failed", error: { message: "fake codex failure" } },
        }))
        : text.startsWith("question") ? runQuestionTurn(t, turnId)
        : text.startsWith("subagent-slow") ? runSubagentTurn(t, turnId, { slow: true })
        : text.startsWith("subagent") ? runSubagentTurn(t, turnId)
        : text.startsWith("gate:") ? runGateTurn(t, turnId, text)
        : bareText.startsWith("compact-loop") ? runCompactLoopTurn(t, turnId, bareText)
        : text.startsWith("bgterm") ? runBgTermTurn(t, turnId, text)
        : text.startsWith("reject") ? runRejectTurn(t, turnId, text)
        : text.startsWith("computer:") ? runComputerTurn(t, turnId, text)
        // 道具の呼び出し・各種の要求（先頭の知らせの包みを外した本文で見る）
        : bareText.startsWith("dyn:") ? runDynTurn(t, turnId, bareText)
        : bareText.startsWith("requests:") ? runRequestsTurn(t, turnId, bareText)
        // bot の会話は、先頭の文脈の包みを外した本文で見る
        : bareText.startsWith("agents:") ? runComputerTurn(t, turnId, bareText, { prefix: "agents:", server: "pleiad_agents", target: t.agents })
        : /images:\d+/.test(text) ? runImagesTurn(t, turnId, text)
        : /^bulk:\d+x\d+/.test(text) ? runBulkTurn(t, turnId, text)
        : runTurn(t, turnId, text);
      script.catch((err) => notify("error", {
        threadId: t.id, turnId, willRetry: false, error: { message: String(err?.message ?? err) },
      }));
      return { turn: { id: turnId, items: [], status: "inProgress" } };
    }

    case 'turn/steer': {
      const slow = slowTurns.get(params?.expectedTurnId);
      // 走っているターンが無い・turnId が食い違うのは**プロトコル上の拒否**。本物は -32600 を返し、
      // Pleiad はそれを見て「受理できなかった」（送信待ちへ戻す）と判断する
      if (!slow || slow.threadId !== params?.threadId) throw new RpcError('No matching active turn', -32600);
      const t = threads.get(slow.threadId);
      const text = params.input.map(i => i.text).join('');
      // 走っている turn の中へそのまま入る（別のターンにはならない）。clientUserMessageId は
      // clientId としてそのまま返る
      const item = { id: `steer_${++seq}`, type: 'userMessage',
        clientId: params?.clientUserMessageId ?? null, content: [{ type: 'text', text }] };
      slow.record.items.push(item);
      if (!t.turns.includes(slow.record)) t.turns.push(slow.record);
      // 本物は走っているツールが終わった直後に通知が来る。受理の応答を先に返し、少し置いてから出す
      setTimeout(() => {
        notify('item/started', { threadId: t.id, turnId: params.expectedTurnId, startedAtMs: Date.now(), item });
        notify('item/completed', { threadId: t.id, turnId: params.expectedTurnId, completedAtMs: Date.now(), item });
      }, 20);
      return { turnId: params.expectedTurnId };
    }
    // 入力欄の `!`（codex-cli 0.156.1 の ThreadShellCommandParams: { threadId, command, timeoutMs }、応答は {}）。
    // 結果は source: userShell の commandExecution として、応答の後に通知で流す。本物がターンで包むかは未確認なので、turn/started・completed も出す。
    // "slow" を含むコマンドは turn/interrupt まで終わらない。"fail" を含むと exit 1
    case "thread/shellCommand": {
      const t = threads.get(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      if (typeof params?.command !== "string") throw new RpcError("command is required", -32602);
      record({ method, threadId: t.id, command: params.command, timeoutMs: params.timeoutMs ?? null });
      const turnId = `sh_${++seq}`;
      // 本物（codex-cli 0.156.1）はシェルに包んで POSIX 式にクォートした形を command に入れる
      const wrapped = `/bin/bash -lc '${params.command.replace(/'/g, "'\\''")}'`;
      const item = { id: `ush_${++seq}`, type: "commandExecution", command: wrapped, cwd: t.cwd, source: "userShell", status: "inProgress", commandActions: [] };
      setTimeout(async () => {
        notify("turn/started", { threadId: t.id, turn: { id: turnId, status: "inProgress", items: [] } });
        t.shellTurn = turnId;
        notify("item/started", { threadId: t.id, turnId, startedAtMs: Date.now(), item });
        notify("item/commandExecution/outputDelta", { threadId: t.id, turnId, itemId: item.id, delta: "fake out\n" });
        let interrupted = false;
        if (params.command.includes("slow")) await new Promise((resolve) => slowTurns.set(turnId, { threadId: t.id, resolve: () => { interrupted = true; resolve(); } }));
        // 止めた分は本物と同じく exitCode -1・定型の文で閉じる
        const done = { ...item, status: interrupted || params.command.includes("fail") ? "failed" : "completed", exitCode: interrupted ? -1 : params.command.includes("fail") ? 1 : 0,
          aggregatedOutput: interrupted ? "command aborted by user" : "fake out\n", durationMs: interrupted ? 0 : 3 };
        t.turns.push({ id: turnId, status: "completed", startedAt: secs(), completedAt: secs(), items: [done] });
        notify("item/completed", { threadId: t.id, turnId, completedAtMs: Date.now(), item: done });
        // lag: 本物と同じく、item が閉じてから少し遅れてターンが閉じる（既定 300ms。lag=<ms> で遅い PC の遅れを作る）
        if (params.command.includes("lag")) await new Promise((resolve) => setTimeout(resolve, Number(/lag=(\d+)/.exec(params.command)?.[1] ?? 300)));
        t.shellTurn = null;
        notify("turn/completed", { threadId: t.id, turn: { id: turnId, status: interrupted ? "interrupted" : "completed", items: [] } });
      }, 10);
      return {};
    }
    case "turn/interrupt": {
      const slow = slowTurns.get(params?.turnId);
      if (slow) { slowTurns.delete(params.turnId); slow.resolve(); }
      return {};
    }

    case "fake/hooks": return { launch: LAUNCH_HOOKS };
    // 裏の端末の一覧と停止（codex-cli 0.160.0。要素は { itemId, processId, command, cwd, osPid, cpuPercent, rssKb }）
    case "thread/backgroundTerminals/list":
      return { data: [...terminals.values()].filter((x) => x.threadId === params?.threadId)
        .map(({ itemId, processId, command, cwd }) => ({ itemId, processId, command, cwd, osPid: null, cpuPercent: null, rssKb: null })), nextCursor: null };
    case "thread/backgroundTerminals/terminate": {
      const hit = [...terminals.values()].find((x) => x.threadId === params?.threadId && x.processId === String(params?.processId));
      if (!hit) return { terminated: false };
      terminals.delete(hit.itemId);
      setTimeout(() => notify("item/completed", { threadId: hit.threadId, turnId: hit.turnId, completedAtMs: Date.now(),
        item: { id: hit.itemId, type: "commandExecution", command: hit.command, commandActions: [], cwd: hit.cwd, status: "failed", processId: hit.processId, source: "unifiedExecStartup", aggregatedOutput: "", exitCode: null } }), 20);
      return { terminated: true };
    }
    case "thread/unsubscribe": {
      if (unsubscribeFailure) throw new RpcError('thread is busy', -32000);
      const gone = threads.get(params?.threadId);
      // FAKE_CODEX_CONTROL のファイルに sticky があれば、外したと答えてもロードしたまま（接続先の変更を無視する本物の場面の再現）。
      // unsubscribe-fail があれば失敗を返す
      const control = process.env.FAKE_CODEX_CONTROL ? (() => { try { return fs.readFileSync(process.env.FAKE_CODEX_CONTROL, "utf8"); } catch { return ""; } })() : "";
      if (control.includes("unsubscribe-fail")) throw new RpcError("thread is busy", -32000);
      const release = () => {
        if (!gone || control.includes('sticky')) return;
        gone.loaded = false;
        if (STATE_DIR && fs.existsSync(writerPath(gone.id)) && Number(fs.readFileSync(writerPath(gone.id), 'utf8')) === process.pid) fs.unlinkSync(writerPath(gone.id));
      };
      if (!ACCOUNT_MODE) release();
      record({ method, threadId: params?.threadId });
      if (gone?.ephemeral) threads.delete(params.threadId);
      if (ACCOUNT_MODE && !control.includes('sticky')) setTimeout(() => { release(); notify('thread/closed', { threadId: params.threadId }); }, 15);
      return { status: "unsubscribed" };
    }

    case "thread/list": {
      if (ACCOUNT_MODE && STATE_DIR) for (const name of fs.readdirSync(STATE_DIR)) if (name.endsWith('.json')) readThread(name.slice(0, -5));
      const dir = params?.sortDirection === "asc" ? 1 : -1;
      // 既定（sourceKinds 無し）は対話の会話だけ。サブエージェントの子は parentThreadId を付けたときだけ返る
      // （実機で確認）。古い版は parentThreadId を知らずに無視し、普通の一覧を返す
      const parent = parentFilter === "ignore" ? null : params?.parentThreadId ?? null;
      // 使い捨て（ephemeral）のスレッドは一覧に出さない（実機で確認。2026-10-15。タイトル・次の発言の候補が使う）
      const data = [...threads.values()]
        .filter((t) => !t.ephemeral && (parent ? t.parentThreadId === parent : !t.parentThreadId))
        .sort((a, b) => dir * (a.updatedAt - b.updatedAt))
        .map((t) => wire(t, false));
      // Already sorted by updatedAt; page() must not reverse it again.
      return page(data, { ...params, sortDirection: 'asc' }, 100);
    }

    case "thread/read": {
      const t = readThread(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      const thread = wire(t, Boolean(params?.includeTurns));
      // FAKE_CODEX_CONTROL に thread-read-no-provider があれば、記録された provider を返さない（modelProvider を知らない版のふり）
      if ((() => { try { return fs.readFileSync(process.env.FAKE_CODEX_CONTROL, 'utf8').includes('thread-read-no-provider'); } catch { return false; } })()) delete thread.modelProvider;
      record({ method, threadId: t.id, includeTurns: Boolean(params?.includeTurns), bytes: JSON.stringify(thread).length });
      return { thread };
    }

    // ターンの並び（itemsView: notLoaded はアイテムを載せない）。走っている間のターンは thread/read と同じく出さない
    case "thread/turns/list": {
      if (!PAGING) throw new RpcError("Invalid request: unknown variant `thread/turns/list`", -32600);
      const t = readThread(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      const view = params?.itemsView ?? "summary";
      const out = page(t.turns, params, 25);
      const result = { ...out, data: out.data.map((turn) => ({ ...turn, itemsView: view, items: view === "notLoaded" ? [] : turn.items })) };
      // bytes: 返した答えの大きさ（履歴の読みの量を測る）
      record({ method, threadId: t.id, itemsView: view, limit: params?.limit ?? null, sortDirection: params?.sortDirection ?? "asc", bytes: JSON.stringify(result).length });
      return result;
    }

    case "thread/items/list": {
      if (!PAGING) throw new RpcError("Invalid request: unknown variant `thread/items/list`", -32600);
      const t = readThread(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      const rows = t.turns.filter((turn) => !params?.turnId || turn.id === params.turnId)
        .flatMap((turn) => (turn.items ?? []).map((item) => ({ turnId: turn.id, item, startedAtMs: (turn.startedAt ?? 0) * 1000, completedAtMs: (turn.completedAt ?? 0) * 1000 })));
      const result = page(rows, params, 50);
      record({ method, threadId: t.id, limit: params?.limit ?? null, cursor: params?.cursor ?? null, sortDirection: params?.sortDirection ?? "asc",
        ...(params?.turnId ? { turnId: params.turnId } : {}), bytes: JSON.stringify(result).length });
      return result;
    }

    case "thread/name/set": {
      const t = threads.get(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      t.name = String(params?.name ?? "");
      t.updatedAt = secs();
      return {};
    }

    // ある 1 ターンの手前までで履歴を置き換える（codex-cli 0.156.1 の thread/revert。paginated のスレッドだけ）
    case "thread/revert": {
      const t = threads.get(params?.threadId);
      if (!t) throw new Error(`知らない threadId: ${params?.threadId}`);
      record({ method, threadId: t.id, beforeTurnId: params?.beforeTurnId ?? null, ...(LEGACY ? { refused: true } : {}) });
      if (LEGACY) throw new RpcError("thread/revert only supports paginated threads", -32600);
      const at = t.turns.findIndex((turn) => turn.id === params?.beforeTurnId);
      if (at < 0) throw new RpcError(`turn not found: ${params?.beforeTurnId}`, -32600);
      t.turns = t.turns.slice(0, at);
      t.updatedAt = secs();
      notify("thread/reverted", { threadId: t.id });
      return {};
    }

    case "thread/fork": {
      const src = threads.get(params?.threadId);
      if (!src) throw new Error(`知らない threadId: ${params?.threadId}`);
      // beforeTurnId: そのターンの手前までで切る（0.156.1。legacy のスレッドでも効く）
      const cut = params?.beforeTurnId ? src.turns.findIndex((turn) => turn.id === params.beforeTurnId) : -1;
      if (params?.beforeTurnId && cut < 0) throw new RpcError(`turn not found: ${params.beforeTurnId}`, -32600);
      const child = makeThread({
        cwd: src.cwd,
        forkedFromId: src.id,
        turns: (cut >= 0 ? src.turns.slice(0, cut) : src.turns).map((t) => ({ ...t })),
      });
      record({ method, threadId: src.id, childId: child.id, beforeTurnId: params?.beforeTurnId ?? null, excludeTurns: params?.excludeTurns === true });
      child.name = src.name ? `${src.name} (fork)` : null;
      return {
        thread: wire(child, params?.excludeTurns !== true),
        approvalPolicy: "untrusted", approvalsReviewer: "user", cwd: child.cwd,
        model: "fake-model-1", modelProvider: "openai", sandbox: { type: "workspaceWrite" },
      };
    }

    case "config/read": return { config: { model: "fake-model-1", model_reasoning_effort: "medium" } };
    // skills/list: 本物と同じ形（cwd ごとの skills）。fake-codex は自分の Skills を持たないので空で返す
    case "skills/list": return { data: (params?.cwds ?? []).map(cwd => ({ cwd, skills: [], errors: [] })) };
    // hooks/list: 各 cwd の .codex/hooks.json を本物と同じ形（key = <sourcePath>:<snake_case>:<group>:<handler>）で返す。
    // 信頼状態は FAKE_CODEX_HOOK_TRUST（既定 untrusted）。FAKE_CODEX_PLUGIN_HOOK=1 ならプラグインの定義も 1 件足す
    case "hooks/list": {
      return { data: (params?.cwds ?? []).map(cwd => {
        const hooks = nativeHooks(cwd);
        if (process.env.FAKE_CODEX_PLUGIN_HOOK === '1') hooks.push({ key: 'C:/plugins/x/hooks/hooks.json:stop:0:0', eventName: 'stop', handlerType: 'command',
          command: 'node plugin-stop.js --token SECRET-PLUGIN', sourcePath: 'C:/plugins/x/hooks/hooks.json', source: 'plugin', pluginId: 'x', enabled: true, isManaged: false, trustStatus: 'trusted' });
        return { cwd, hooks, errors: [], warnings: [] };
      }) };
    }
    // 2 ページに分けて返す（本物も `nextCursor` で続きを渡す）
    case "model/list": {
      const efforts = ["low", "medium", "high"].map(reasoningEffort => ({ reasoningEffort }));
      const row = (id, displayName, extra = {}) => ({ id, model: id, displayName, isDefault: false,
        hidden: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: efforts, ...extra });
      if (params?.cursor == null) {
        return { data: [row("fake-model-1", "Fake 1", { isDefault: true }), row("fake-model-2", "Fake 2")], nextCursor: "2" };
      }
      if (params.cursor !== "2") throw new RpcError(`知らない cursor: ${params.cursor}`, -32600);
      return { data: [row("fake-model-3", "Fake 3"), row("fake-hidden", "隠し", { hidden: true })], nextCursor: null };
    }

    case "account/read":
      if (readFailure) throw new RpcError('account read failed', -32600);
      return {
        requiresOpenaiAuth: true,
        account: account.loggedIn
          ? { type: "chatgpt", email: account.email, planType: account.planType, chatgptAccountId: account.identity }
          : null,
      };

    case "account/login/start": {
      const loginId = `lg_${++seq}`;
      // 応答を返した直後に完了通知。**この通知は threadId を持たない**
      const finish = () => {
        if (loginBehavior === 'hang') return;
        account.loggedIn = loginBehavior !== 'fail';
        if (account.loggedIn && AUTH_PATH) fs.writeFileSync(AUTH_PATH, JSON.stringify({ fake: { email: account.email, identity: account.identity, usedPercent: account.usedPercent } }), { mode: 0o600 });
        notify("account/login/completed", { loginId, success: account.loggedIn, error: account.loggedIn ? null : 'fake login failed' });
      };
      if (loginBehavior === 'early') finish(); else setTimeout(finish, 5);
      return { type: "chatgpt", loginId, authUrl: "https://auth.example.invalid/codex?code=fake" };
    }

    case "account/logout":
      account.loggedIn = false;
      if (AUTH_PATH && fs.existsSync(AUTH_PATH)) fs.unlinkSync(AUTH_PATH);
      return {};
    case 'account/login/cancel': return { status: 'canceled' };
    case 'account/rateLimits/read':
      if (rateFailure || !account.loggedIn) throw new RpcError('rate limits unavailable', -32600);
      return { rateLimits: { limitId: 'codex', planType: account.planType, primary: { usedPercent: account.usedPercent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } };

    default:
      throw new Error(`fake-codex は ${method} を知らない`);
  }
}

// ---- stdio ------------------------------------------------------------------

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf(NL)) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }

    // client -> server の応答（承認・質問の答え）
    if (msg.id !== undefined && msg.method === undefined) {
      const p = serverPending.get(msg.id);
      if (!p) continue;
      serverPending.delete(msg.id);
      if (msg.error) p.reject(new Error(String(msg.error.message ?? "error")));
      else p.resolve(msg.result);
      continue;
    }

    if (msg.method === "initialized") continue;   // notification。応答しない

    if (msg.id !== undefined) {
      Promise.resolve()
        .then(() => handle(msg.method, msg.params ?? {}))
        .then(
          (result) => { if (STATE_DIR) for (const t of threads.values()) if (t.loaded) persist(t); send({ jsonrpc: "2.0", id: msg.id, result: result ?? {} }); },
          (err) => send({ jsonrpc: "2.0", id: msg.id, error: { code: err?.code ?? -32000, message: String(err?.message ?? err) } }),
        );
    }
  }
});

// 親が消えたら道連れになる。cmd.exe 経由で起動されると kill が届かないことがあるため、
// stdin が閉じたことを終了の合図にする。
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
