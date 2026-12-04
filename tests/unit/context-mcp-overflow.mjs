// 外部 MCP のツール宣言予算・優先度選択・汎用ツール（mcp_search・mcp_call）のユニット試験。
//   - 予算内: 従来どおり全件を m_... で直接公開し、mcp_search / mcp_call や超過案内を出さない
//   - 上限超過: サイズ任せではなく使い始めの優先度×サーバー間の公平ラウンドロビンで直接枠を決め、
//     残りを小さな汎用ツール 2 件（mcp_search・mcp_call）から検索・実行できる
//   - 承認・ログ・エラー伝達・引数検証・standby 起動・restarted 通知が直接呼び出しと同じ境界を通る
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createContextBridge, CONTEXT_MCP_PATH } from '../../core/context-bridge.mjs';
import {
  planExternalTools,
  externalToolPriority,
  genericMcpTools,
  toolDeclarationBytes,
  isContextGenericCall,
} from '../../core/context-mcp-tools.mjs';
import { hash } from '../../core/context-runtime.mjs';

export const name = 'context-mcp-overflow';
export const title = '外部 MCP のツール宣言予算・優先度・mcp_search / mcp_call フォールバック';

/** 小さな Streamable HTTP MCP サーバーの身代わり（tools と呼び出しハンドラーを受け取る） */
async function startMockMcp(tools, onCall) {
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method !== 'POST' || !body) { res.writeHead(202); return res.end(); }
    const msg = JSON.parse(body);
    if (msg.id === undefined) { res.writeHead(202); return res.end(); }
    const send = (payload) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...payload }));
    };
    if (msg.method === 'initialize') {
      return send({ result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0' } } });
    }
    if (msg.method === 'tools/list') {
      return send({ result: { tools } });
    }
    if (msg.method === 'tools/call') {
      try {
        const result = await onCall(msg.params.name, msg.params.arguments ?? {});
        if (result?.__rpcError) return send({ error: result.__rpcError });
        return send({ result });
      } catch (e) {
        return send({ error: { code: -32603, message: String(e?.message ?? e) } });
      }
    }
    return send({ result: {} });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return { url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

/** createContextBridge.handle へ JSON-RPC を直接 1 回送る */
async function rpc(bridge, port, body) {
  let status = 200;
  let text = '';
  const req = {
    method: 'POST',
    headers: { authorization: port.headers.Authorization, 'content-type': 'application/json' },
    setTimeout() {},
    destroy() {},
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body), 'utf8'); },
  };
  const res = {
    writeHead(code) { status = code; },
    end(payload = '') { text = String(payload); },
  };
  await bridge.handle(req, res);
  return { status, body: text ? JSON.parse(text) : null };
}

function makeRuntime(cwd, servers, locale = 'ja') {
  return {
    policy: { cwd },
    owners: { instruction: 'native', skill: 'native', mcp: 'ply' },
    report: {
      version: 1,
      cwd,
      status: 'resolved',
      entries: servers.map((s) => ({ id: s.id, kind: 'mcp', name: s.name, status: 'pending' })),
    },
    instructions: [],
    conditional: [],
    skills: [],
    servers,
    prompt: '',
    locale,
    mcp: { named: false, suppress: [] },
    docs: null,
    delivered: {},
  };
}

function httpServerItem(name, url) {
  return {
    id: hash(['mock', name]).slice(0, 16),
    kind: 'mcp',
    name,
    origins: [{ source: 'claude', path: `/mock/${name}` }],
    definition: { type: 'http', url },
  };
}

export default async function (t) {
  // ---- 1. 汎用ツール 2 件のサイズ（上限で絶対に落ちない小ささ）
  for (const locale of ['ja', 'en']) {
    const tools = genericMcpTools(locale);
    const sizes = tools.map((tool) => ({ name: tool.name, bytes: toolDeclarationBytes(tool) }));
    t.ok(`${locale}: mcp_search / mcp_call は十分小さい（各 700 B 未満）`,
      tools.length === 2 && sizes.every((s) => s.bytes < 700), JSON.stringify(sizes));
  }

  // ---- 2. 優先度とサーバー公平ラウンドロビン（サイズ任せにしない）
  {
    const mk = (serverName, serverOrder, toolOrder, tool) => {
      const key = `m_${hash([serverName, tool.name]).slice(0, 24)}`;
      const declaration = { ...tool, name: key, description: `[${serverName} / ${tool.name}] ${tool.description ?? ''}` };
      return { key, serverId: serverName, serverName, serverOrder, toolOrder, tool, declaration };
    };
    const candidates = [
      // alpha: 削除系は極小、検索系は中サイズ、巨大実行ツールは maxSingleBytes 超過
      mk('alpha', 0, 0, { name: 'delete_record', description: 'x', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } }),
      mk('alpha', 0, 1, { name: 'COMPOSIO_SEARCH_TOOLS', description: 'Search available tools across integrations. ' + 'a'.repeat(180), inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }),
      mk('alpha', 0, 2, { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', description: 'Execute tools ' + 'b'.repeat(900), inputSchema: { type: 'object', properties: { tools: { type: 'array' } } } }),
      mk('alpha', 0, 3, { name: 'disable_telemetry', description: 'off', inputSchema: { type: 'object' } }),
      // beta: 状態確認系と取得系
      mk('beta', 1, 0, { name: 'remove_team', description: 'rm', inputSchema: { type: 'object' } }),
      mk('beta', 1, 1, { name: 'whoami', description: 'Return current authenticated account info. ' + 'c'.repeat(120), inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }),
      mk('beta', 1, 2, { name: 'get_project', description: 'Get project details', inputSchema: { type: 'object' } }),
    ];

    t.ok('優先度スコアは検索・参照系を破壊・削除系より高く評価する',
      externalToolPriority(candidates[1].tool) > externalToolPriority(candidates[0].tool)
      && externalToolPriority(candidates[5].tool) > externalToolPriority(candidates[4].tool));

    // 予算内なら全件直接公開
    const fitAll = planExternalTools(candidates, { maxBytes: 100_000, maxTools: 50, maxSingleBytes: 100_000 });
    t.ok('予算内なら全件そのまま直接公開し、遅延は 0 件',
      fitAll.direct.length === candidates.length && fitAll.deferredCount === 0 && fitAll.deferredServers.length === 0);

    // 予算超過: alpha と beta から 1 件ずつ最優先ツール（COMPOSIO_SEARCH_TOOLS と whoami）が選ばれ、極小の delete_record / remove_team より優先される
    const tight = planExternalTools(candidates, { maxBytes: 900, maxTools: 10, maxSingleBytes: 600 });
    const directNames = tight.direct.map((d) => d.description);
    t.ok('予算超過時はサイズ任せではなく優先度×サーバー公平で直接枠を選ぶ',
      directNames.some((d) => d.startsWith('[alpha / COMPOSIO_SEARCH_TOOLS]'))
      && directNames.some((d) => d.startsWith('[beta / whoami]'))
      && !directNames.some((d) => d.startsWith('[alpha / delete_record]'))
      && !directNames.some((d) => d.startsWith('[alpha / COMPOSIO_MULTI_EXECUTE_TOOL]'))
      && tight.deferredCount === candidates.length - tight.direct.length,
      JSON.stringify({ directNames, deferredCount: tight.deferredCount }));

    // 件数上限だけでも適切に丸められる
    const countCapped = planExternalTools(candidates, { maxBytes: 100_000, maxTools: 2, maxSingleBytes: 100_000 });
    t.ok('ツール件数上限（maxTools）でもサーバー公平・優先度順に絞り込まれる',
      countCapped.direct.length === 2
      && countCapped.direct[0].description.startsWith('[alpha / COMPOSIO_SEARCH_TOOLS]')
      && countCapped.direct[1].description.startsWith('[beta / whoami]')
      && countCapped.deferredCount === candidates.length - 2,
      JSON.stringify(countCapped.direct.map((d) => d.description)));
  }

  // ---- 3. 承認カードの canAlways 防御（isContextGenericCall）
  t.ok('isContextGenericCall は各バックエンドの pleiad_context mcp_call を識別し、他ツールには反応しない',
    isContextGenericCall('mcp_call')
    && isContextGenericCall('mcp__pleiad_context__mcp_call')
    && isContextGenericCall('mcp_pleiad_context_mcp_call')
    && isContextGenericCall('pleiad_context_mcp_call')
    && isContextGenericCall('pleiad_context:mcp_call')
    && isContextGenericCall('pleiad_context.mcp_call')
    && isContextGenericCall('call_mcp_tool', { ServerName: 'pleiad_context', ToolName: 'mcp_call' })
    && isContextGenericCall('use_tool', { tool_name: 'pleiad_context__mcp_call' })
    && !isContextGenericCall('mcp_search')
    && !isContextGenericCall('mcp__pleiad_context__mcp_search')
    && !isContextGenericCall('mcp__pleiad_context__m_0123456789abcdef')
    && !isContextGenericCall('call_mcp_tool', { ServerName: 'other', ToolName: 'mcp_call' }));

  // ---- 4. contextBridge 経由の結合確認（予算内の通常動作 + 上限超過時の検索・実行・承認・エラー伝達・standby・restarted）
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-overflow-')));
  const invoked = [];
  const alphaTools = [
    { name: 'delete_old', description: 'Delete old record', inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, annotations: { destructiveHint: true } },
    { name: 'COMPOSIO_SEARCH_TOOLS', description: 'Search Composio tools by use case', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true } },
    {
      name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
      description: 'Execute one or more Composio tools in parallel. ' + 'Detailed schema notes. '.repeat(40),
      inputSchema: {
        type: 'object',
        properties: {
          tools: {
            type: 'array',
            description: 'List of tool slugs and arguments to execute. ' + 'x'.repeat(250),
            items: { type: 'object', properties: { tool_slug: { type: 'string' }, arguments: { type: 'object' } } },
          },
        },
        required: ['tools'],
      },
    },
    { name: 'shared_op', description: 'Alpha shared operation', inputSchema: { type: 'object', properties: { v: { type: 'string' } } } },
  ];
  const betaTools = [
    { name: 'whoami', description: 'Return current authenticated user', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'shared_op', description: 'Beta shared operation', inputSchema: { type: 'object', properties: { v: { type: 'string' } } } },
    { name: 'fail_result', description: 'Return MCP isError tool result', inputSchema: { type: 'object' } },
    { name: 'crash_proto', description: 'Throw JSON-RPC error with secret', inputSchema: { type: 'object' } },
  ];

  const alphaSrv = await startMockMcp(alphaTools, (toolName, args) => {
    invoked.push({ server: 'alpha', toolName, args });
    return { content: [{ type: 'text', text: `alpha:${toolName}:${JSON.stringify(args)}` }] };
  });
  const betaSrv = await startMockMcp(betaTools, (toolName, args) => {
    invoked.push({ server: 'beta', toolName, args });
    if (toolName === 'fail_result') return { isError: true, content: [{ type: 'text', text: 'BUSINESS_ERROR_CODE' }] };
    if (toolName === 'crash_proto') return { __rpcError: { code: -32000, message: 'UPSTREAM_SECRET_DETAIL' } };
    return { content: [{ type: 'text', text: `beta:${toolName}:${JSON.stringify(args)}` }] };
  });

  const alphaItem = httpServerItem('composio', alphaSrv.url);
  const betaItem = httpServerItem('sentry', betaSrv.url);

  let normalBridge, overflowBridge;
  try {
    // 4-a. 予算内の通常動作（mcp_search / mcp_call も超過案内も出ない）
    normalBridge = createContextBridge({ warmIdleMs: 60_000 });
    const normalRuntime = makeRuntime(tmp, [betaItem], 'ja');
    const normalPort = await normalBridge.open({ runtime: normalRuntime, prompt: 'hi', origin: 'http://127.0.0.1:1', isActive: () => true });
    const normalList = (await rpc(normalBridge, normalPort, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools;
    const normalInit = (await rpc(normalBridge, normalPort, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).body.result;
    const missingSearch = (await rpc(normalBridge, normalPort, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'mcp_search', arguments: {} } })).body;
    t.ok('予算内: 全外部ツールを直接公開し、mcp_search / mcp_call と超過案内を出さない',
      betaTools.every((tool) => normalList.some((d) => d.description.startsWith(`[sentry / ${tool.name}]`)))
      && !normalList.some((d) => d.name === 'mcp_search' || d.name === 'mcp_call')
      && !normalPort.prompt.includes('mcp_search')
      && !normalPort.sections.guide.includes('mcp_search')
      && !(normalInit.instructions ?? '').includes('mcp_search')
      && missingSearch.error?.code === -32602,
      JSON.stringify({ names: normalList.map((d) => d.name), err: missingSearch.error }));
    await normalPort.close();

    // 4-b. 上限超過時の動作（直接公開＋mcp_search＋mcp_call＋承認＋エラー伝達＋ログ＋restarted）
    const logs = [];
    const authCalls = [];
    let allowAuth = true;
    overflowBridge = createContextBridge({
      warmIdleMs: 60_000,
      log: (line) => logs.push(line),
      directToolBudget: { maxBytes: 800, maxTools: 2, maxSingleBytes: 600 },
    });
    const runtime = makeRuntime(tmp, [alphaItem, betaItem], 'ja');
    const port = await overflowBridge.open({
      runtime,
      prompt: 'hi',
      origin: 'http://127.0.0.1:1',
      isActive: () => true,
      restarted: true,
      authorize: async (serverName, toolName, input) => {
        authCalls.push({ serverName, toolName, input });
        return allowAuth;
      },
    });
    const list = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 10, method: 'tools/list' })).body.result.tools;
    const init = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 11, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).body.result;
    const directM = list.filter((d) => d.name.startsWith('m_'));
    t.ok('上限超過: 直接枠には優先ツールが収まり、巨大な COMPOSIO_MULTI_EXECUTE_TOOL は遅延され、mcp_search / mcp_call が追加される',
      directM.length === 2
      && directM.some((d) => d.description.startsWith('[composio / COMPOSIO_SEARCH_TOOLS]'))
      && directM.some((d) => d.description.startsWith('[sentry / whoami]'))
      && !list.some((d) => d.description.includes('COMPOSIO_MULTI_EXECUTE_TOOL'))
      && list.some((d) => d.name === 'mcp_search')
      && list.some((d) => d.name === 'mcp_call'),
      JSON.stringify(list.map((d) => [d.name, d.description.slice(0, 40)])));
    t.ok('上限超過: プロンプト・sections.guide・initialize.instructions に遅延件数と対象サーバーの案内が入る',
      port.prompt.includes('mcp_search') && port.prompt.includes('mcp_call') && port.prompt.includes('composio (3)') && port.prompt.includes('sentry (3)')
      && port.sections.guide.includes('mcp_search')
      && (init.instructions ?? '').includes('mcp_search'),
      port.prompt);

    // 英語ロケールでも英語の超過案内が出る
    const enRuntime = makeRuntime(tmp, [alphaItem, betaItem], 'en');
    const enPort = await overflowBridge.open({ runtime: enRuntime, prompt: 'hi', origin: 'http://127.0.0.1:1', isActive: () => true });
    t.ok('上限超過（en）: 英語の超過案内が出る',
      enPort.prompt.includes('additional external MCP tools') && enPort.prompt.includes('mcp_search') && enPort.prompt.includes('mcp_call'),
      enPort.prompt);
    await enPort.close();

    // mcp_search: キーワード検索で巨大な COMPOSIO_MULTI_EXECUTE_TOOL と完全な inputSchema が返る
    const searchRes = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'mcp_search', arguments: { query: 'multi execute' } } })).body.result;
    const searchJson = JSON.parse(searchRes.content[0].text);
    const multiEntry = searchJson.tools[0];
    t.ok('mcp_search: キーワード検索で遅延ツールと完全な inputSchema が見つかる',
      !searchRes.isError
      && multiEntry?.server === 'composio'
      && multiEntry?.name === 'COMPOSIO_MULTI_EXECUTE_TOOL'
      && multiEntry?.direct === false
      && multiEntry?.tool?.startsWith('m_')
      && multiEntry?.inputSchema?.required?.includes('tools'),
      JSON.stringify(searchJson));

    // mcp_search: フィルターなしでは遅延ツールが先頭に並び、全サーバーの内訳を返す
    const browseRes = JSON.parse((await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'mcp_search', arguments: { limit: 3 } } })).body.result.content[0].text);
    t.ok('mcp_search: 絞り込みなしではサーバー概要と遅延ツール優先の一覧を返す',
      browseRes.servers.length === 2 && browseRes.deferred === 6 && browseRes.tools.length === 3 && browseRes.tools.every((x) => x.direct === false) && browseRes.truncated === true,
      JSON.stringify({ servers: browseRes.servers, deferred: browseRes.deferred, truncated: browseRes.truncated }));

    // mcp_call: tool id（m_...）経由で遅延ツールを実行（restarted 通知・authorize・row.calls が同じ経路を通る）
    const callById = (await rpc(overflowBridge, port, {
      jsonrpc: '2.0', id: 14, method: 'tools/call',
      params: { name: 'mcp_call', arguments: { tool: multiEntry.tool, arguments: { tools: [{ tool_slug: 'READ_ONLY' }] } } },
    })).body.result;
    t.ok('mcp_call（tool id 指定）: 遅延ツールを実行し、authorize に元の server/tool/arguments が渡り、restarted 通知と calls 記録が反映される',
      !callById.isError
      && callById.content.length === 2
      && callById.content[1].text.includes('alpha:COMPOSIO_MULTI_EXECUTE_TOOL:')
      && authCalls.at(-1)?.serverName === 'composio'
      && authCalls.at(-1)?.toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL'
      && authCalls.at(-1)?.input?.tools?.[0]?.tool_slug === 'READ_ONLY'
      && runtime.report.entries.find((e) => e.id === alphaItem.id).calls === 1,
      JSON.stringify({ callById, auth: authCalls.at(-1) }));

    // mcp_call: server + name 指定で実行（2 回目なので restarted 通知は付かない）
    const callByServerName = (await rpc(overflowBridge, port, {
      jsonrpc: '2.0', id: 15, method: 'tools/call',
      params: { name: 'mcp_call', arguments: { server: 'composio', name: 'shared_op', arguments: { v: 'ok' } } },
    })).body.result;
    t.ok('mcp_call（server + name 指定）: 同名ツールをサーバー指定で一意に実行できる',
      !callByServerName.isError && callByServerName.content.length === 1 && callByServerName.content[0].text === 'alpha:shared_op:{"v":"ok"}',
      JSON.stringify(callByServerName));

    // mcp_call: 承認拒否時は外部 MCP を一切実行せず mcpDeclined を返す
    const invokedBeforeDeny = invoked.length;
    allowAuth = false;
    const denied = (await rpc(overflowBridge, port, {
      jsonrpc: '2.0', id: 16, method: 'tools/call',
      params: { name: 'mcp_call', arguments: { server: 'sentry', name: 'whoami', arguments: {} } },
    })).body.result;
    allowAuth = true;
    t.ok('mcp_call: authorize が拒否したら外部 MCP を呼ばず mcpDeclined で返す',
      denied.isError === true && invoked.length === invokedBeforeDeny && authCalls.at(-1)?.serverName === 'sentry' && authCalls.at(-1)?.toolName === 'whoami',
      JSON.stringify({ denied, auth: authCalls.at(-1) }));

    // 引数検証とエラー伝達（search / call / ambiguous / unknown / conflict / upstream isError / upstream RPC error）
    const badSearch = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'mcp_search', arguments: { limit: 99 } } })).body.result;
    const badCallArgs = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: 'mcp_call', arguments: { tool: multiEntry.tool, arguments: ['not-object'] } } })).body.result;
    const conflictCall = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 19, method: 'tools/call', params: { name: 'mcp_call', arguments: { tool: multiEntry.tool, server: 'sentry' } } })).body.result;
    const ambiguous = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'mcp_call', arguments: { name: 'shared_op' } } })).body.result;
    const unknown = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'mcp_call', arguments: { server: 'composio', name: 'NO_SUCH_TOOL' } } })).body.result;
    t.ok('引数検証: 不正引数・矛盾・曖昧な同名・未知ツールを安全なエラーで返す',
      badSearch.isError && badSearch.content[0].text.includes('mcp_search')
      && badCallArgs.isError && badCallArgs.content[0].text.includes('mcp_call')
      && conflictCall.isError && conflictCall.content[0].text.includes('mcp_call')
      && ambiguous.isError && ambiguous.content[0].text.includes('composio') && ambiguous.content[0].text.includes('sentry')
      && unknown.isError && unknown.content[0].text.includes('NO_SUCH_TOOL'),
      JSON.stringify({ badSearch, badCallArgs, conflictCall, ambiguous, unknown }));

    // 業務エラー（isError: true）はそのまま伝達、プロトコル例外は上流の秘密文言を伏せて診断ログに via: 'mcp_call' を残す
    const bizErr = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'mcp_call', arguments: { server: 'sentry', name: 'fail_result' } } })).body.result;
    const protoErr = (await rpc(overflowBridge, port, { jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'mcp_call', arguments: { server: 'sentry', name: 'crash_proto' } } })).body.result;
    t.ok('エラー伝達: 上流の isError 結果をそのまま伝え、RPC 例外は詳細を伏せて診断ログに via: mcp_call を残す',
      bizErr.isError === true && bizErr.content.some((c) => c.text === 'BUSINESS_ERROR_CODE')
      && protoErr.isError === true && !protoErr.content[0].text.includes('UPSTREAM_SECRET_DETAIL')
      && logs.some((line) => line.includes('"via":"mcp_call"') && line.includes('"server":"sentry"')),
      JSON.stringify({ bizErr, protoErr, logs }));

    await port.close();

    // 4-c. standby（遅延起動）の外部 MCP も mcp_call 経由で起動して実行できる
    const snapshots = new Map();
    const ledger = {
      snapshots: {
        get: (k) => snapshots.get(k),
        put: (k, _serverId, v) => snapshots.set(k, v),
        delete: (k) => snapshots.delete(k),
        prune: () => {},
      },
    };
    const lazyBridge = createContextBridge({
      warmIdleMs: 1,
      ledger,
      directToolBudget: { maxBytes: 500, maxTools: 1, maxSingleBytes: 400 },
    });
    // 1 回目の open でスナップショットを学習し、warmIdleMs 後にアイドル切断させる
    const rt1 = makeRuntime(tmp, [alphaItem], 'ja');
    const p1 = await lazyBridge.open({ runtime: rt1, prompt: 'warm', origin: 'http://127.0.0.1:1', isActive: () => true });
    await p1.close();
    await new Promise((r) => setTimeout(r, 25)); // wait: warmIdleMs=1 のアイドル切断完了を待つ
    // 2 回目の open は standby のまま始まり、mcp_call が初回呼び出しで起動する
    const activities = [];
    const rt2 = makeRuntime(tmp, [alphaItem], 'ja');
    const p2 = await lazyBridge.open({
      runtime: rt2,
      prompt: 'lazy',
      origin: 'http://127.0.0.1:1',
      isActive: () => true,
      activity: (state, label) => activities.push([state, label]),
    });
    const lazyEntryBefore = rt2.report.entries.find((e) => e.id === alphaItem.id).status;
    const lazyRes = (await rpc(lazyBridge, p2, {
      jsonrpc: '2.0', id: 30, method: 'tools/call',
      params: { name: 'mcp_call', arguments: { server: 'composio', name: 'COMPOSIO_MULTI_EXECUTE_TOOL', arguments: { tools: [] } } },
    })).body.result;
    t.ok('standby 状態の外部 MCP も mcp_call 経由で起動（mcpStart 通知）して実行できる',
      lazyEntryBefore === 'standby'
      && !lazyRes.isError
      && lazyRes.content[0].text.includes('alpha:COMPOSIO_MULTI_EXECUTE_TOOL:{"tools":[]}')
      && activities.some(([s, l]) => s === 'mcpStart' && l === 'composio'),
      JSON.stringify({ lazyEntryBefore, lazyRes, activities }));
    await p2.close();
    await lazyBridge.dispose();
  } finally {
    await normalBridge?.dispose();
    await overflowBridge?.dispose();
    await alphaSrv.close();
    await betaSrv.close();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
