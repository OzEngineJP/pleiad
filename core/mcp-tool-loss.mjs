// Claude Code の tool_result には HTTP の受信記録と突き合わせる JSON-RPC id がなく、
// 付け直しでは旧サーバーの記録も参照できない。エラー結果の先頭で CLI の切断文だけを見分ける。
// 通常のコマンド出力・MCP の道具が返したエラーの本文・モデルの返答は検索しない。
function disconnected(text, server) {
  const message = String(text ?? '').trim().replace(/^Error:\s*/, '');
  return /^ECONNRESET\b|^ECONNREFUSED:\s*Unable to connect\b/.test(message)
    || message.startsWith('MCP server "' + server + '" is not connected')
    || /^No such tool available\b.*\bhas disconnected\b/s.test(message);
}

// turn.openTools から結果に対応する道具名を引いて渡す。再生でも同じ順で積み直す。
// 引数や結果は通知に残さない。復旧は同じサーバーでの成功だけで判定する。
export function observeMcpResult(losses, name, event) {
  const parts = /^mcp__(pleiad_(?:agents|browser|computer|context|control|shell))__([\w.-]+)$/.exec(name ?? '');
  if (!parts) return;
  const [, server, tool] = parts;
  if (event.isError === false) losses.delete(server);
  else if (event.isError && disconnected(event.text, server)) {
    const calls = losses.get(server) ?? new Set();
    if (calls.size < 6) calls.add(server + '.' + tool);
    losses.set(server, calls);
  }
}
