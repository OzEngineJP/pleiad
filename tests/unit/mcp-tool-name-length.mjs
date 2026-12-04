// MCP のツール名の長さ。バックエンドが見る名前（Claude: mcp__<サーバー>__<ツール>・agy: mcp_<束ねた中継のサーバー>_<ツール>・OpenCode: <サーバー>_<ツール>）が
// 64 字を超えないこと（agy などが 64 字で切る）。名前の付け替え（ply_ → pleiad_。#134）の後の長さも、置き換える前に確かめる。
import { agentTools } from '../../core/agent-bridge.mjs';
import { SHELL_SERVER, SHELL_TOOL_NAMES } from '../../core/shell-bridge.mjs';
import { BROWSER_SERVER, browserTools, profileTools, downloadTools, fillSecretTool } from '../../core/browser-bridge.mjs';
import { COMPUTER_TOOL_NAMES } from '../../core/computer-use/tools.mjs';
import { COMPUTER_SERVER, AGY_TOOL_PREFIX } from '../../core/backends/computer-delivery.mjs';
import { CONTROL_SERVER, mcpTools } from '../../core/ops/surfaces/mcp.mjs';
import { controlTexts } from '../../core/ops/surfaces/control.mjs';
import { registry } from '../../core/ops/index.mjs';
import { relayMcpServers } from '../../core/backends/antigravity-context.mjs';
import { RESERVED } from '../../core/pleiad-mcp.mjs';

export const name = 'mcp-tool-name-length';
export const title = 'MCP のツール名: バックエンドが見る名前は 64 字まで（名前の付け替えの後も）';

/** バックエンドが名前を切る長さ（agy など） */
const LIMIT = 64;
/** 外部 MCP の名前（core/context-bridge.mjs の m_ + ハッシュ 24 桁） */
const EXTERNAL_TOOL = `m_${'0'.repeat(24)}`;
/** 中継が agy に見せる pleiad_control のツール名の接頭辞（core/agy-context-relay.mjs の CONTROL_PREFIX と同じ） */
const AGY_CONTROL_PREFIX = 'pleiad_control_';

/** #134 の付け替え後の名前。ply_ で始まる語（サーバー名・ツール名・接頭辞）を pleiad_ にする */
export const renamed = (value) => value.replace(/(^|_)ply_/g, '$1pleiad_');

/** { server, tools } の一覧。中継を通る agy には、接頭辞の付いたツール名を別に持つ */
function servers() {
  const control = mcpTools({ catalog: registry.describe({ by: 'agent', via: 'mcp' }, 'en'), texts: controlTexts('en') }).map((tool) => tool.name);
  const browser = [...browserTools('en'), ...profileTools('en'), ...downloadTools('en'), fillSecretTool('en')].map((tool) => tool.name);
  return [
    { server: 'pleiad_context', tools: ['mcp_resources', 'mcp_prompts', EXTERNAL_TOOL] },
    { server: 'pleiad_agents', tools: agentTools('en').map((tool) => tool.name) },
    { server: COMPUTER_SERVER, tools: COMPUTER_TOOL_NAMES, agyPrefix: AGY_TOOL_PREFIX },
    { server: BROWSER_SERVER, tools: browser },
    { server: CONTROL_SERVER, tools: control, agyPrefix: AGY_CONTROL_PREFIX },
    { server: SHELL_SERVER, tools: SHELL_TOOL_NAMES },
  ];
}

/** バックエンドが見る名前を全部（理由つき） */
export function visibleNames() {
  const all = [];
  const bundleServers = ['context', 'agents', 'computer', 'browser', 'control'].map((kind) => relayMcpServers({ [`${kind}Enabled`]: true, env: {} })[0].name);
  for (const { server, tools, agyPrefix = '' } of servers()) {
    for (const tool of tools) {
      all.push({ via: 'claude', name: `mcp__${server}__${tool}` });
      all.push({ via: 'opencode', name: `${server}_${tool}` });
      // agy は束ねた中継の先頭の種類の名前がサーバー名になる。どの種類が先頭でも超えないこと
      if (server !== SHELL_SERVER) for (const bundle of bundleServers) all.push({ via: `agy(${bundle})`, name: `mcp_${bundle}_${agyPrefix}${tool}` });
    }
  }
  return all;
}

export default async function (t) {
  const names = visibleNames();
  t.ok('名前を集められている（空でない）', names.length > 100, String(names.length));
  const longest = (list) => list.reduce((a, b) => (b.name.length > a.name.length ? b : a));

  const now = longest(names);
  t.ok(`今の名前は ${LIMIT} 字まで（最長 ${now.name.length}: ${now.via} ${now.name}）`, names.every((n) => n.name.length <= LIMIT), now.name);

  const after = names.map((n) => ({ ...n, name: renamed(n.name) }));
  const next = longest(after);
  t.ok(`付け替え後（ply_ → pleiad_）の名前も ${LIMIT} 字まで（最長 ${next.name.length}: ${next.via} ${next.name}）`, after.every((n) => n.name.length <= LIMIT), next.name);
  t.ok('付け替えは語の頭の ply_ だけ（reply_ などは変えない）', renamed('mcp_pleiad_control_ply_x') === 'mcp_pleiad_control_pleiad_x' && renamed('reply_x') === 'reply_x');

  // 予約名: Pleiad 自身の MCP の名前は、外部 MCP の登録で使えない（サーバー名の一覧と食い違わないこと）
  const own = new Set(servers().map((s) => s.server));
  t.ok('Pleiad 自身の MCP のサーバー名は、すべて予約名に入っている', [...own].every((s) => RESERVED.includes(s)), [...own].filter((s) => !RESERVED.includes(s)).join());
}
