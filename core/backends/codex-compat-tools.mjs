// Codex 0.177 は MCP を namespace にまとめる。function しか読まない互換 API には
// thread/start の dynamicTools で個別に渡す。mcp__ は Codex の予約語。
// 定義は Codex がスレッドに保存する。呼び先と認証は毎ターンの会話専用の橋だけから取る。
export async function codexCompatTools(config, { signal, starting }) {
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

  const definitions = await Promise.all(servers.map(async ([key, port]) => {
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

  // 更新前のスレッドは再開時に dynamicTools を追加できないので従来の MCP 設定を残す。
  if (starting) for (const [key] of servers) delete config[key];
  return {
    dynamicTools: definitions.flat(),
    async call({ tool, arguments: args }) {
      const route = routes.get(tool);
      if (!route) throw new Error('Unknown Pleiad tool');
      const result = await request(route.port, 'tools/call', { name: route.name, arguments: args });
      const contentItems = result.content.map(item => item.type === 'image'
        ? { type: 'inputImage', imageUrl: `data:${item.mimeType};base64,${item.data}` }
        : { type: 'inputText', text: item.text ?? JSON.stringify(item) });
      return { success: !result.isError, contentItems };
    },
  };
}
