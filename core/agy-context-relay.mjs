// agy（Antigravity CLI）に Pleiad のコンテキスト（pleiad_context）とコンピューターの操作（pleiad_computer）を渡す stdio MCP の中継。
//
// agy には会話ごとに HTTP の MCP を渡す口が無い（CLI 引数も env も無い。設定はユーザー全体の
// ~/.gemini/config/mcp_config.json かワークスペースの .agents/ だけ）。そこで Pleiad は、自分の置き場に作った
// カスタムエージェント（agent.md の mcpServers）にこのスクリプトを stdio の MCP として書き、agy を
// `--add-dir <その置き場> --agent <名前>` で起こす。agy は MCP の子プロセスに自分の環境変数を引き継ぐ
// （agy 1.2.7 で実測）ので、接続先とトークンはファイルに書かず、agy を起こすときの env だけで渡す:
//   PLEIAD_MCP_RELAY_CONTEXT_URL            pleiad_context の URL（http://127.0.0.1:<port>/mcp/context）
//   PLEIAD_MCP_RELAY_CONTEXT_AUTHORIZATION  `Bearer <会話ごとのトークン>`
//   PLEIAD_MCP_RELAY_CONTEXT_LOCALE         会話の言語（ja|en）。agy へ返すエラーの言語（agent 名前空間）。無ければ英語
// `--computer` を付けて起こした中継は pleiad_computer（/mcp/computer）を中継し、PLEIAD_MCP_RELAY_COMPUTER_URL / PLEIAD_MCP_RELAY_COMPUTER_AUTHORIZATION を読む
// （docs/specs/desktop.md「エージェントへの渡し方」）。agy はツールの定義をサーバー名の階層なしで書くので、ツール名に
// pleiad_computer_ を付けて見せ、呼び出しでは外して Pleiad へ渡す（core/backends/computer-delivery.mjs の AGY_TOOL_PREFIX）。
// `--control` を付けて起こした中継は pleiad_control（/mcp/control。Pleiad の操作の一覧）を中継し、PLEIAD_MCP_RELAY_CONTROL_URL / PLEIAD_MCP_RELAY_CONTROL_AUTHORIZATION を読む。
// `--agents` を付けて起こした中継は pleiad_agents（/mcp/agents。委譲の橋）を中継し、PLEIAD_MCP_RELAY_AGENTS_URL / PLEIAD_MCP_RELAY_AGENTS_AUTHORIZATION を読む。
// `--browser` を付けて起こした中継は pleiad_browser（/mcp/browser。エージェントのブラウザー操作）を中継し、
// PLEIAD_MCP_RELAY_BROWSER_URL / PLEIAD_MCP_RELAY_BROWSER_AUTHORIZATION を読む。ツール名（list_browser_profiles・use_browser_profile・hand_to_user・close_browser_window）は衝突しにくいので付け外ししない。
// agy は agent.md の mcpServers に複数書いても先頭の 1 本しか起こさない（1.2.14 で実測。後ろの中継には initialize も来ない）ので、
// 2 つ以上を渡す会話は 1 本の中継に束ねる。`--context` `--agents` `--computer` `--browser` `--control` を並べて起こすと、接続先ごとの tools/list を足し合わせ、
// 呼び出しは名前で振り分ける（pleiad_computer_ で始まる名前は computer、pleiad_control_ で始まる名前は control、list_browser_profiles・use_browser_profile・list_downloads・hand_to_user・close_browser_window は browser、pleiad_delegate・pleiad_task_*・pleiad_usage は agents、残りは context）。
// 受け取った JSON-RPC をそのまま Pleiad へ POST し、返事を stdout へ書く。env が無ければ（利用者が手で
// このエージェントを選んだなど）ツールを持たない MCP として振る舞う。
import readline from 'node:readline';
import { resolveLegacyToolName } from './legacy-names.mjs';

// computer-delivery.mjs の AGY_TOOL_PREFIX と同じ（中継は正常系で i18n を含め他モジュールを読み込まずに軽く起こす）
const TOOL_PREFIX = 'pleiad_computer_';
// core/ops/surfaces/mcp.mjs の pleiad_control のツール名の接頭辞（同上、軽く起こすため読み込まない）。agy はツールの定義をサーバー名の階層なしで書くので、
// search_sessions のような一般的な名前は他のサーバーと衝突する。tools/list の名前に付け、呼び出しでは外して Pleiad へ渡す
const CONTROL_PREFIX = 'pleiad_control_';
// core/browser-bridge.mjs の browserTools に載せるツール名（軽く起こすため読み込まない）
const BROWSER_TOOLS = new Set(['list_browser_profiles', 'use_browser_profile', 'list_downloads', 'hand_to_user', 'close_browser_window']);
// core/agent-bridge.mjs の agentTools のツール名（同上）。ply_ で始まるので他の接続先と被らないが、束ねた中継では名前で振り分ける
const AGENTS_TOOLS = new Set(['pleiad_delegate', 'pleiad_task_status', 'pleiad_task_wait', 'pleiad_task_send', 'pleiad_task_cancel', 'pleiad_task_list', 'pleiad_usage']);
const locale = process.env.PLEIAD_MCP_RELAY_CONTEXT_LOCALE;
// ツールの呼び出しは Pleiad 側で最長 300 秒まで待つ（context-bridge.mjs）。それより少し長く待つ。
// pleiad_computer のロックの待ちは、橋が 150 秒ごとに分けて返す（agy は 1 回の呼び出しを 3 分で切り、設定では伸びない）
const CALL_TIMEOUT_MS = 330_000;
const KINDS = {
  context: { url: 'PLEIAD_MCP_RELAY_CONTEXT_URL', authorization: 'PLEIAD_MCP_RELAY_CONTEXT_AUTHORIZATION', server: 'Pleiad Context', methods: ['initialize', 'ping', 'tools/list', 'tools/call', 'resources/list', 'resources/read', 'prompts/list', 'prompts/get'] },
  // 委譲の橋（pleiad_agents。/mcp/agents。issue #107）。ツールの説明（instructions）は発言の本文に足すので、MCP の initialize では流さない
  agents: { url: 'PLEIAD_MCP_RELAY_AGENTS_URL', authorization: 'PLEIAD_MCP_RELAY_AGENTS_AUTHORIZATION', server: 'Pleiad Agents', methods: ['initialize', 'ping', 'tools/list', 'tools/call'], timeoutMs: 60_000 },
  computer: { url: 'PLEIAD_MCP_RELAY_COMPUTER_URL', authorization: 'PLEIAD_MCP_RELAY_COMPUTER_AUTHORIZATION', server: 'Pleiad Computer', methods: ['initialize', 'ping', 'tools/list', 'tools/call'] },
  browser: { url: 'PLEIAD_MCP_RELAY_BROWSER_URL', authorization: 'PLEIAD_MCP_RELAY_BROWSER_AUTHORIZATION', server: 'Pleiad Browser', methods: ['initialize', 'ping', 'tools/list', 'tools/call'] },
  // pleiad_control は承認が要る呼び出しも待たずに返る。ほかの Pleiad の MCP と同じ 60 秒で切る
  control: { url: 'PLEIAD_MCP_RELAY_CONTROL_URL', authorization: 'PLEIAD_MCP_RELAY_CONTROL_AUTHORIZATION', server: 'Pleiad Control', methods: ['initialize', 'ping', 'tools/list', 'tools/call'], timeoutMs: 60_000 },
};
// 旗の無い起動は pleiad_context だけ
const wanted = Object.keys(KINDS).filter(kind => process.argv.includes(`--${kind}`));
const upstreams = (wanted.length ? wanted : ['context']).map(kind => {
  const url = process.env[KINDS[kind].url], authorization = process.env[KINDS[kind].authorization];
  return { kind, url, authorization, connected: Boolean(url && /^Bearer [a-f0-9]{64}$/.test(authorization ?? '')), methods: new Set(KINDS[kind].methods), timeoutMs: KINDS[kind].timeoutMs ?? CALL_TIMEOUT_MS };
});
const bundled = upstreams.length > 1;
const live = upstreams.filter(up => up.connected);
const find = kind => live.find(up => up.kind === kind);

const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

// エラー文言が必要になったときだけ i18n.mjs（全ロケール JSON の読み込み）を遅延ロードしてキャッシュする。
// 名前を agentT にそろえ、tests/lint-i18n.mjs がキーを静的に検査できるように保つ
let translate;
async function agentT(lng, key, vars) {
  translate ??= import('./i18n.mjs').then(m => m.agentT);
  return (await translate)(lng, key, vars);
}

/** pleiad_computer の名前の付け外し。tools/list の名前に付け、tools/call の名前から外す */
const PREFIXES = { computer: TOOL_PREFIX, control: CONTROL_PREFIX };
function outgoing(up, message) {
  if (message.method !== 'tools/call' || typeof message.params?.name !== 'string') return message;
  const resolved = resolveLegacyToolName(message.params.name);
  const prefix = PREFIXES[up.kind];
  const name = prefix && resolved.startsWith(prefix) ? resolved.slice(prefix.length) : resolved;
  return name === message.params.name ? message : { ...message, params: { ...message.params, name } };
}
function incoming(up, method, body) {
  const prefix = PREFIXES[up.kind];
  if (!prefix || method !== 'tools/list' || !Array.isArray(body?.result?.tools)) return body;
  return { ...body, result: { ...body.result, tools: body.result.tools.map(tool => ({ ...tool, name: prefix + tool.name })) } };
}

// Pleiad のサーバーが入れ替わる間（無停止の更新。口が閉じて開き直すまで 1〜2 秒、長くても数秒）は、つながらない失敗を数秒だけやり直す。
// 呼び出しは agy の側で 3 分まで待つので、数秒の再試行で時間切れにならない。**つながる前の失敗だけ**やり直す: 送った後の切れ（ECONNRESET など）は
// 呼び出しが二重に走りうるので、そのままエラーにする。待つ上限は PLEIAD_MCP_RELAY_RETRY_MS（0 で再試行しない。試験が短くするのに使う）
const RETRY_MS = Number.isFinite(Number(process.env.PLEIAD_MCP_RELAY_RETRY_MS)) && process.env.PLEIAD_MCP_RELAY_RETRY_MS !== '' ? Number(process.env.PLEIAD_MCP_RELAY_RETRY_MS) : 6_000;
const RETRY_STEP_MS = 150;
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
const notConnected = error => NOT_CONNECTED.has(error?.cause?.code ?? error?.code);

async function connect(up, message) {
  const signal = AbortSignal.timeout(up.timeoutMs);
  const body = JSON.stringify(outgoing(up, message));
  const started = Date.now();
  for (;;) {
    try {
      return await fetch(up.url, { method: 'POST', headers: { authorization: up.authorization, 'content-type': 'application/json', accept: 'application/json' }, body, signal });
    } catch (error) {
      if (!notConnected(error) || Date.now() - started >= RETRY_MS) throw error;
      await new Promise(resolve => setTimeout(resolve, RETRY_STEP_MS));
    }
  }
}

/** 1 つの接続先へ POST する。通知（id なし）は返事を待たず null。失敗は { error: [code, message] } */
async function post(up, message) {
  const response = await connect(up, message);
  if (message.id === undefined) { await response.body?.cancel().catch(() => {}); return null; }
  if (response.status === 401) return { error: [-32001, await agentT(locale, 'relay.inactive')] };
  if (!response.ok) return { error: [-32603, await agentT(locale, 'relay.unreachableStatus', { status: response.status })] };
  return { body: incoming(up, message.method, await response.json()) };
}

async function forward(up, message) {
  const reply = await post(up, message);
  if (!reply) return;
  if (reply.error) return fail(message.id, ...reply.error);
  write({ ...reply.body, id: message.id });
}

/** 束ねた中継の tools/list。接続先ごとの一覧を足し合わせる（つながらない接続先は黙って外す） */
async function listBundled(message) {
  const replies = await Promise.all(live.map(up => post(up, message).catch(() => null)));
  const tools = replies.flatMap(reply => (Array.isArray(reply?.body?.result?.tools) ? reply.body.result.tools : []));
  write({ jsonrpc: '2.0', id: message.id, result: { tools } });
}

/** 束ねた中継の initialize。接続先すべてへ送り、context があればその返事（resources・prompts を持つ）を、無ければ先頭の返事を返す */
async function initializeBundled(message) {
  const replies = await Promise.all(live.map(up => post(up, message).catch(() => null)));
  const body = replies[Math.max(0, live.findIndex(up => up.kind === 'context'))]?.body ?? replies.find(reply => reply?.body)?.body;
  if (!body?.result) return local(message);
  write({ ...body, id: message.id });
}

/** 束ねた中継で、この要求を受け持つ接続先。tools/call は名前で、それ以外（resources・prompts）は context */
function target(message) {
  if (message.method !== 'tools/call') return find('context') ?? null;
  const name = resolveLegacyToolName(message.params?.name);
  if (typeof name === 'string' && name.startsWith(TOOL_PREFIX) && find('computer')) return find('computer');
  if (typeof name === 'string' && name.startsWith(CONTROL_PREFIX) && find('control')) return find('control');
  if (BROWSER_TOOLS.has(name) && find('browser')) return find('browser');
  if (AGENTS_TOOLS.has(name) && find('agents')) return find('agents');
  return find('context') ?? null;
}

function local(message) {
  if (message.method === 'initialize') {
    return write({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: bundled ? 'Pleiad' : KINDS[upstreams[0].kind].server, version: '1.0.0' } } });
  }
  if (message.method === 'ping') return write({ jsonrpc: '2.0', id: message.id, result: {} });
  if (message.method === 'tools/list') return write({ jsonrpc: '2.0', id: message.id, result: { tools: [] } });
  return fail(message.id, -32601, 'Method not found');
}

const onError = message => async error => {
  const detail = error?.message ?? error;
  const text = await agentT(locale, 'relay.unreachable', { error: detail }).catch(() => `Cannot reach Pleiad context: ${detail}`);
  fail(message.id, -32603, text);
};

for await (const line of readline.createInterface({ input: process.stdin })) {
  let message;
  try { message = JSON.parse(line); } catch { continue; }
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') continue;
  // 通知（id なし）は Pleiad へ流すだけ。agy が最初に送る server/discover など、知らない要求は MCP の約束どおり断る
  if (message.id === undefined) {
    if (message.method.startsWith('notifications/')) for (const up of live) post(up, message).catch(() => {});
    continue;
  }
  if (!live.length) { local(message); continue; }
  if (!bundled) {
    const [up] = live;
    if (up.methods.has(message.method)) forward(up, message).catch(onError(message)); else local(message);
    continue;
  }
  if (message.method === 'initialize') { initializeBundled(message).catch(onError(message)); continue; }
  if (message.method === 'ping') { local(message); continue; }
  if (message.method === 'tools/list') { listBundled(message).catch(onError(message)); continue; }
  const up = target(message);
  if (up?.methods.has(message.method)) forward(up, message).catch(onError(message)); else local(message);
}
