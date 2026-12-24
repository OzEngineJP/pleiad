import { agentT } from '../i18n.mjs';
import { rolloutMeta } from './codex-rejections.mjs';

// ライブ通知・履歴とも MCP の表示処理に渡す。全文表示にも画像のデータを残さない。
export function normalizeCompatTool(item) {
  if (item?.type !== 'dynamicToolCall') return item;
  const match = /^(pleiad_[a-z]+)__(.+)$/.exec(item.tool);
  if (!match) return item;
  const [, server, tool] = match;
  const content = (item.contentItems ?? []).filter(block => block.type === 'inputText')
    .map(({ text }) => ({ type: 'text', text }));
  const status = item.success === false ? 'failed' : item.status;
  return {
    type: 'mcpToolCall', id: item.id, server, tool, arguments: item.arguments, status,
    result: status === 'inProgress' ? null : { content, isError: status === 'failed' },
  };
}

// Codex 0.177 は MCP を namespace にまとめる。function しか読まない互換 API には
// thread/start の dynamicTools で個別に渡す。mcp__ は Codex の予約語。
// 定義は Codex がスレッドに保存する。呼び先と認証は毎ターンの会話専用の橋だけから取る。
// list: false（走っているターンの付け直し）は一覧を聞き直さない（付け直しを待たせず、一覧の失敗で落とさない）。呼び先は名前の頭の <server>__ で決める。
export async function codexCompatTools(config, { signal, starting, rolloutPath, locale, list = true }) {
  const routes = new Map();
  const servers = Object.entries(config).filter(([key, port]) =>
    /^mcp_servers\.pleiad_(agents|browser|computer|context|control|shell)$/.test(key) && port.enabled);

  async function request(port, method, params) {
    const timeout = AbortSignal.timeout((method === 'tools/list' ? port.startup_timeout_sec : port.tool_timeout_sec ?? 60) * 1000);
    const response = await fetch(port.url, {
      method: 'POST', redirect: 'error',
      headers: { ...port.http_headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error(`MCP ${method} HTTP ${response.status}`);
    const { result, error } = await response.json();
    if (error) throw new Error(error.message);
    return result;
  }

  const byName = tool => {
    const [, server, name] = /^(pleiad_[a-z]+)__(.+)$/.exec(tool) ?? [];
    const port = servers.find(([key]) => key === `mcp_servers.${server}`)?.[1];
    return port && { port, name };
  };
  const definitions = await Promise.all((list ? servers : []).map(async ([key, port]) => {
    const server = key.slice('mcp_servers.'.length);
    const { tools } = await request(port, 'tools/list', {}).catch(error => {
      if (port.required || signal?.aborted) throw error;
      console.warn(`codex: ${server} tools/list failed`);
      return { tools: [] };
    });
    return tools.map(({ name, description, inputSchema }) => {
      const tool = `${server}__${name}`;
      routes.set(tool, { port, name });
      return { type: 'function', name: tool, description: description ?? '', inputSchema, deferLoading: false };
    });
  }));

  // 再開時は Codex の記録で登録済みと分かるサーバーだけ外す。旧会話や記録が読めない場合は MCP を残す。
  const saved = list && !starting && servers.length ? (await rolloutMeta(rolloutPath))?.dynamic_tools : null;
  for (const [key] of servers) {
    const prefix = key.slice('mcp_servers.'.length) + '__';
    if (starting || (Array.isArray(saved) && saved.some(t => t?.type === 'function' && t.name?.startsWith(prefix)))) delete config[key];
  }
  return {
    dynamicTools: definitions.flat(),
    async call({ tool, arguments: args }) {
      const route = list ? routes.get(tool) : byName(tool);
      if (!route) return null;   // 知らない道具（呼び出していない）
      const result = await request(route.port, 'tools/call', { name: route.name, arguments: args });
      const contentItems = result.content.map(item => {
        if (item.type !== 'image') return { type: 'inputText', text: item.text ?? JSON.stringify(item) };
        // codexCompatThread が選択中のモデルに対して決めた画像の可否をそのまま使う。
        if (config['features.view_image'] === false) return { type: 'inputText', text: agentT(locale, 'compatImageOmitted') };
        return { type: 'inputImage', imageUrl: `data:${item.mimeType};base64,${item.data}` };
      });
      return { success: !result.isError, contentItems };
    },
  };
}
