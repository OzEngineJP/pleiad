// 外部 MCP のツール宣言の予算配分と、入りきらない分を扱う汎用ツール（mcp_search・mcp_call）。
//
// agy（Antigravity CLI）は全 MCP サーバーを合わせて約 57〜59 KB でツール宣言を打ち切り、
// OpenCode（codemode: false）・Pleiad Agent は全ツールをプロバイダーへ直接渡す（OpenAI 128 件・xAI 200 件の上限）。
// AI ごとに渡す道具を絞るのではなく、pleiad_context 側で直接公開の上限と優先度を統一し、
// 入りきらない分はどの AI からも同じ小さな汎用ツール 2 つ（mcp_search・mcp_call）で到達できるようにする。
import { ContextAgentError } from './context-runtime.mjs';
import { agentT } from './i18n.mjs';

/** 直接公開する外部 MCP ツール宣言の合計バイト数上限（Pleiad 自身の内蔵 MCP を合わせて agy の約 57〜59 KB 枠に収める） */
export const DIRECT_EXTERNAL_MCP_MAX_BYTES = 20_000;
/** 直接公開する外部 MCP ツール数の上限（内蔵ツールと合わせて OpenAI 128 件・xAI 200 件の枠に収める） */
export const DIRECT_EXTERNAL_MCP_MAX_TOOLS = 32;
/** 上限超過時に 1 ツールで直接枠を占領しないための単体バイト上限（これを超える大きいツールは mcp_search・mcp_call 経由） */
export const DIRECT_EXTERNAL_MCP_MAX_SINGLE_BYTES = 6_000;

export const DEFAULT_DIRECT_TOOL_BUDGET = Object.freeze({
  maxBytes: DIRECT_EXTERNAL_MCP_MAX_BYTES,
  maxTools: DIRECT_EXTERNAL_MCP_MAX_TOOLS,
  maxSingleBytes: DIRECT_EXTERNAL_MCP_MAX_SINGLE_BYTES,
});

export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 25;
export const MAX_SEARCH_RESPONSE_BYTES = 64_000;
export const GENERIC_MCP_TOOLS = Object.freeze(['mcp_search', 'mcp_call']);

const SEARCH_ALLOWED_KEYS = new Set(['query', 'server', 'limit']);
const CALL_ALLOWED_KEYS = new Set(['tool', 'server', 'name', 'arguments']);

const HIGH_PRIORITY_NAME = /(?:^|[_-])(?:search|find|list|discover|whoami|status|info|docs|overview|help|catalog|schema|schemas)(?:$|[_-])/i;
const MEDIUM_PRIORITY_NAME = /(?:^|[_-])(?:get|read|fetch|query|inspect|describe|show|eval|exec|execute|run|call)(?:$|[_-])/i;
const LOW_PRIORITY_NAME = /(?:^|[_-])(?:delete|remove|destroy|drop|purge|revoke|disable|reset|uninstall|archive|cancel)(?:$|[_-])/i;

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const splitCamel = (s) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1_$2');

/** MCP ツール宣言の UTF-8 バイト数 */
export const toolDeclarationBytes = (tool) => Buffer.byteLength(JSON.stringify(tool), 'utf8');

/**
 * 使い始めに役立つ優先度スコア（サイズには依存しない）。
 * 探索・一覧・状態確認・参照系を先に、破壊的・管理・削除系を後ろへ回す。
 */
export function externalToolPriority(tool) {
  const normalized = splitCamel(tool?.name ?? '');
  const ann = tool?.annotations;
  let score = 0;
  if (ann?.destructiveHint === true) score -= 4;
  if (ann?.readOnlyHint === true) score += 2;
  if (LOW_PRIORITY_NAME.test(normalized)) score -= 3;
  else if (HIGH_PRIORITY_NAME.test(normalized)) score += 3;
  else if (MEDIUM_PRIORITY_NAME.test(normalized)) score += 2;
  return score;
}

/**
 * 外部 MCP ツール候補を「直接公開」と「遅延（mcp_search・mcp_call 経由）」に分ける。
 *
 * candidates: [{ key, serverId, serverName, serverOrder, toolOrder, tool, declaration }]
 * 予算内なら全件そのまま直接公開する（従来と同一）。
 * 予算を超えるときは、サーバー単位のラウンドロビン × 優先度順で直接枠を選び、
 * 選択したツールは決定的な (serverOrder, toolOrder) 順で返す（プロンプトキャッシュ安定のため）。
 */
export function planExternalTools(candidates, budget = null) {
  const maxBytes = budget?.maxBytes ?? DEFAULT_DIRECT_TOOL_BUDGET.maxBytes;
  const maxTools = budget?.maxTools ?? DEFAULT_DIRECT_TOOL_BUDGET.maxTools;
  const maxSingleBytes = budget?.maxSingleBytes ?? DEFAULT_DIRECT_TOOL_BUDGET.maxSingleBytes;

  const measured = candidates.map((c) => ({ ...c, bytes: toolDeclarationBytes(c.declaration) }));
  const totalBytes = measured.reduce((sum, c) => sum + c.bytes, 0);

  const serverStats = new Map();
  for (const c of measured) {
    let row = serverStats.get(c.serverId);
    if (!row) {
      row = { serverId: c.serverId, name: c.serverName, serverOrder: c.serverOrder, total: 0, direct: 0, deferred: 0 };
      serverStats.set(c.serverId, row);
    }
    row.total++;
  }

  if (measured.length <= maxTools && totalBytes <= maxBytes) {
    const directKeys = new Set(measured.map((c) => c.key));
    for (const row of serverStats.values()) row.direct = row.total;
    return {
      direct: measured.map((c) => c.declaration),
      directKeys,
      deferredCount: 0,
      deferredServers: [],
      servers: [...serverStats.values()].map(({ name, total, direct, deferred }) => ({ name, total, direct, deferred })),
    };
  }

  // サーバーごとに優先度順（同点は元の並び順）へ並べ、サーバー間のラウンドロビンで選ぶ
  const queues = [];
  const byServer = new Map();
  for (const c of measured) {
    if (c.bytes > maxSingleBytes || c.bytes > maxBytes) continue;
    let list = byServer.get(c.serverId);
    if (!list) { list = []; byServer.set(c.serverId, list); queues.push(list); }
    list.push({ ...c, priority: externalToolPriority(c.tool) });
  }
  for (const list of queues) {
    list.sort((a, b) => (b.priority - a.priority) || (a.toolOrder - b.toolOrder));
  }

  const chosen = [];
  const directKeys = new Set();
  let usedBytes = 0;
  let active = queues.filter((q) => q.length > 0);
  while (active.length > 0 && chosen.length < maxTools) {
    const nextActive = [];
    for (const queue of active) {
      if (chosen.length >= maxTools) break;
      const remaining = maxBytes - usedBytes;
      const idx = queue.findIndex((c) => c.bytes <= remaining);
      if (idx < 0) continue;
      const [picked] = queue.splice(idx, 1);
      chosen.push(picked);
      directKeys.add(picked.key);
      usedBytes += picked.bytes;
      if (queue.length > 0) nextActive.push(queue);
    }
    active = nextActive;
  }

  chosen.sort((a, b) => (a.serverOrder - b.serverOrder) || (a.toolOrder - b.toolOrder));
  for (const c of measured) {
    const row = serverStats.get(c.serverId);
    if (directKeys.has(c.key)) row.direct++;
    else row.deferred++;
  }
  const servers = [...serverStats.values()].map(({ name, total, direct, deferred }) => ({ name, total, direct, deferred }));
  const deferredServers = servers.filter((s) => s.deferred > 0);
  return {
    direct: chosen.map((c) => c.declaration),
    directKeys,
    deferredCount: measured.length - chosen.length,
    deferredServers,
    servers,
  };
}

/** 上限超過時に追加する小さな汎用ツール 2 件（宣言上限で絶対に落ちないサイズに保つ） */
export function genericMcpTools(locale) {
  return [
    {
      name: 'mcp_search',
      description: agentT(locale, 'context.tools.mcp_search'),
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          server: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_SEARCH_LIMIT },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'mcp_call',
      description: agentT(locale, 'context.tools.mcp_call'),
      inputSchema: {
        type: 'object',
        properties: {
          tool: { type: 'string' },
          server: { type: 'string' },
          name: { type: 'string' },
          arguments: { type: 'object' },
        },
        additionalProperties: false,
      },
    },
  ];
}

/** 入りきらなかった外部 MCP ツールがあるときだけ返す短い案内文（コンテキスト指示・initialize.instructions 用） */
export function overflowGuideText(locale, deferred) {
  if (!deferred?.count) return '';
  const servers = (deferred.servers ?? []).map((s) => `${s.name} (${s.deferred})`).join(', ');
  return agentT(locale, 'context.prompt.externalMcpDeferred', { deferred: deferred.count, servers });
}

function tokenizeQuery(query) {
  return splitCamel(query)
    .toLowerCase()
    .split(/[\s/_.:-]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * mcp_search の実行。登録済みの全外部 MCP ツール（直接公開・遅延の両方）を検索し、入力スキーマを返す。
 */
export function searchExternalTools(calls, rawArgs = {}, locale) {
  const args = rawArgs ?? {};
  if (!isPlainObject(args)) throw new ContextAgentError(agentT(locale, 'context.errors.invalidSearchArgs'));
  for (const key of Object.keys(args)) {
    if (!SEARCH_ALLOWED_KEYS.has(key)) throw new ContextAgentError(agentT(locale, 'context.errors.invalidSearchArgs'));
  }
  if (args.query !== undefined && typeof args.query !== 'string') {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidSearchArgs'));
  }
  if (args.server !== undefined && typeof args.server !== 'string') {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidSearchArgs'));
  }
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_SEARCH_LIMIT)) {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidSearchArgs'));
  }

  const query = (args.query ?? '').trim();
  const serverFilter = (args.server ?? '').trim();
  const limit = args.limit ?? DEFAULT_SEARCH_LIMIT;

  const entries = [...calls.entries()].map(([key, call]) => ({ key, call }));
  const serverMap = new Map();
  let directCount = 0;
  for (const { call } of entries) {
    let row = serverMap.get(call.item.id);
    if (!row) {
      row = { server: call.item.name, total: 0, direct: 0, deferred: 0 };
      serverMap.set(call.item.id, row);
    }
    row.total++;
    if (call.direct) { row.direct++; directCount++; }
    else row.deferred++;
  }

  let pool = entries;
  if (serverFilter) {
    const low = serverFilter.toLowerCase();
    const exact = pool.filter(({ call }) => call.item.name.toLowerCase() === low);
    pool = exact.length ? exact : pool.filter(({ call }) => call.item.name.toLowerCase().includes(low));
  }

  let ranked;
  if (query) {
    const lowQuery = query.toLowerCase();
    const terms = tokenizeQuery(query);
    const scored = [];
    for (const entry of pool) {
      const { key, call } = entry;
      const serverName = call.item.name;
      const toolName = call.name;
      const desc = String(call.tool?.description ?? '');
      const lowName = toolName.toLowerCase();
      const lowServer = serverName.toLowerCase();
      const lowKey = key.toLowerCase();
      const lowDesc = desc.toLowerCase();
      const normalizedName = splitCamel(toolName).toLowerCase();
      const combined = `${lowServer} ${lowName} ${normalizedName} ${lowKey} ${lowDesc}`;

      let score = 0;
      if (lowName === lowQuery || lowKey === lowQuery || `${lowServer} / ${lowName}` === lowQuery || `${lowServer}/${lowName}` === lowQuery) {
        score += 100;
      } else if (lowName.includes(lowQuery) || normalizedName.includes(lowQuery)) {
        score += 50;
      }

      let matchedTerms = 0;
      for (const term of terms) {
        let hit = false;
        if (lowName.includes(term) || normalizedName.includes(term) || lowKey === term) { score += 20; hit = true; }
        if (lowServer.includes(term)) { score += 12; hit = true; }
        if (lowDesc.includes(term)) { score += 5; hit = true; }
        if (hit || combined.includes(term)) matchedTerms++;
      }
      if (score > 0 || (terms.length > 0 && matchedTerms > 0)) {
        scored.push({ entry, score, allMatched: matchedTerms === terms.length });
      }
    }
    const allHit = scored.filter((s) => s.allMatched);
    const picked = allHit.length ? allHit : scored;
    picked.sort((a, b) => (b.score - a.score)
      || ((a.entry.call.serverOrder ?? 0) - (b.entry.call.serverOrder ?? 0))
      || ((a.entry.call.toolOrder ?? 0) - (b.entry.call.toolOrder ?? 0)));
    ranked = picked.map((s) => s.entry);
  } else {
    // 絞り込みなし: 遅延ツールを先に見せ、元の並び順を保つ
    ranked = [...pool].sort((a, b) => (Number(Boolean(a.call.direct)) - Number(Boolean(b.call.direct)))
      || ((a.call.serverOrder ?? 0) - (b.call.serverOrder ?? 0))
      || ((a.call.toolOrder ?? 0) - (b.call.toolOrder ?? 0)));
  }

  const tools = [];
  let bytes = 0;
  let truncated = false;
  for (const { key, call } of ranked) {
    if (tools.length >= limit) { truncated = true; break; }
    const item = {
      tool: key,
      server: call.item.name,
      name: call.name,
      direct: Boolean(call.direct),
      description: String(call.tool?.description ?? ''),
      inputSchema: call.tool?.inputSchema ?? { type: 'object' },
    };
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8');
    if (tools.length > 0 && bytes + itemBytes > MAX_SEARCH_RESPONSE_BYTES) {
      truncated = true;
      break;
    }
    tools.push(item);
    bytes += itemBytes;
  }

  return {
    servers: [...serverMap.values()],
    total: entries.length,
    direct: directCount,
    deferred: entries.length - directCount,
    matched: ranked.length,
    truncated,
    tools,
  };
}

function parseQualified(raw) {
  const trimmed = raw.trim();
  const bracket = /^\[([^\]]+?)\s*\/\s*([^\]]+)\]$/.exec(trimmed);
  if (bracket) return { server: bracket[1].trim(), name: bracket[2].trim() };
  const slash = /^([^/]+?)\s*\/\s*(.+)$/.exec(trimmed);
  if (slash) return { server: slash[1].trim(), name: slash[2].trim() };
  return null;
}

/**
 * mcp_call の引数を検証し、呼び出し先の外部 MCP ツールを 1 件に特定する。
 * 特定できなければ ContextAgentError を投げる（安全にエージェントへ返す）。
 */
export function resolveGenericCall(calls, rawArgs, locale) {
  if (!isPlainObject(rawArgs)) throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  for (const key of Object.keys(rawArgs)) {
    if (!CALL_ALLOWED_KEYS.has(key)) throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  }
  const hasTool = rawArgs.tool !== undefined;
  const hasServer = rawArgs.server !== undefined;
  const hasName = rawArgs.name !== undefined;
  if (hasTool && (typeof rawArgs.tool !== 'string' || !rawArgs.tool.trim())) {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  }
  if (hasServer && (typeof rawArgs.server !== 'string' || !rawArgs.server.trim())) {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  }
  if (hasName && (typeof rawArgs.name !== 'string' || !rawArgs.name.trim())) {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  }
  if (rawArgs.arguments !== undefined && !isPlainObject(rawArgs.arguments)) {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  }
  if (!hasTool && !hasName) {
    throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
  }

  const toolArgs = rawArgs.arguments ?? {};
  const entries = [...calls.entries()];
  const byServerAndName = (server, name) => entries.find(([, c]) => c.item.name === server && c.name === name)
    ?? entries.find(([, c]) => c.item.name.toLowerCase() === server.toLowerCase() && c.name === name);

  let found = null;
  if (hasTool) {
    const id = rawArgs.tool.trim();
    if (calls.has(id)) {
      found = [id, calls.get(id)];
    } else if (hasServer) {
      found = byServerAndName(rawArgs.server.trim(), id);
    } else {
      const qual = parseQualified(id);
      if (qual) found = byServerAndName(qual.server, qual.name);
      if (!found) {
        const byName = entries.filter(([, c]) => c.name === id);
        if (byName.length === 1) found = byName[0];
        else if (byName.length > 1) {
          throw new ContextAgentError(agentT(locale, 'context.errors.ambiguousMcpTool', {
            name: id,
            servers: byName.map(([, c]) => c.item.name).join(', '),
          }));
        }
      }
    }
    if (found) {
      const [, call] = found;
      if (hasServer && call.item.name.toLowerCase() !== rawArgs.server.trim().toLowerCase()) {
        throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
      }
      if (hasName && call.name !== rawArgs.name.trim()) {
        throw new ContextAgentError(agentT(locale, 'context.errors.invalidCallArgs'));
      }
    }
  } else {
    const name = rawArgs.name.trim();
    if (hasServer) {
      found = byServerAndName(rawArgs.server.trim(), name);
    } else {
      const byName = entries.filter(([, c]) => c.name === name);
      if (byName.length === 1) found = byName[0];
      else if (byName.length > 1) {
        throw new ContextAgentError(agentT(locale, 'context.errors.ambiguousMcpTool', {
          name,
          servers: byName.map(([, c]) => c.item.name).join(', '),
        }));
      }
    }
  }

  if (!found) {
    const label = hasTool ? rawArgs.tool.trim() : (hasServer ? `${rawArgs.server.trim()} / ${rawArgs.name.trim()}` : rawArgs.name.trim());
    throw new ContextAgentError(agentT(locale, 'context.errors.unknownMcpTool', { tool: label }));
  }

  return { key: found[0], call: found[1], toolArgs };
}

/**
 * 承認カードが pleiad_context の汎用呼び出し（mcp_call）に対するものかを判定する。
 * 汎用呼び出しに「常に許可」を出すと無関係な外部 MCP ツールまでまとめて許可されてしまうため、
 * canAlways を必ず false に落とすために使う。
 */
export function isContextGenericCall(toolName, input = null) {
  if (typeof toolName !== 'string') return false;
  // 更新の前から生きている子は旧名（ply_context）のまま承認を求めるので、旧名も同じ扱いにする // legacy-name-ok
  if (toolName === 'mcp_call' || /(?:^|__|_|\/|:|\.)(?:pleiad|ply)_context(?:__|_|\/|:|\.)mcp_call$/.test(toolName)) return true; // legacy-name-ok
  if (toolName === 'call_mcp_tool' && (input?.ServerName === 'pleiad_context' || input?.ServerName === 'ply_context') && input?.ToolName === 'mcp_call') return true; // legacy-name-ok
  if (toolName === 'use_tool' && (input?.tool_name === 'pleiad_context__mcp_call' || input?.tool_name === 'ply_context__mcp_call')) return true; // legacy-name-ok
  return false;
}
