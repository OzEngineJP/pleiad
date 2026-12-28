// 外部 MCP のツール一覧の写し。pleiad.db の行（core/db.mjs の mcp_tool_cache）。
//
// 遅延起動（core/context-connections.mjs）が、起きたときに覚えた一覧を次の起動でも広告するために使う。
// 写しがあれば、最初の呼び出しまで MCP のプロセスを起こさない。
import { openData } from './data-schema.mjs';
import { mcpToolCacheTable } from './db.mjs';

/** 残す写しの件数（新しい順） */
const MCP_CACHE_LIMIT = 128;

export function createMcpToolCache({ dataDir, now = Date.now } = {}) {
  let handle = null, table = null;
  const rows = () => {
    if (!table) { handle = openData(dataDir); table = mcpToolCacheTable(handle.db, { limit: MCP_CACHE_LIMIT }); }
    return table;
  };
  return {
    get(key) { try { return rows().get(key); } catch { return undefined; } },
    put(key, serverId, snapshot) { try { rows().put(key, serverId, snapshot, now()); } catch { /* 写しが書けなくても起動は止めない */ } },
    delete(key) { try { rows().delete(key); } catch { /* 同上 */ } },
    /** DB を閉じる（試験。サーバーはプロセスの寿命まで持つ） */
    release() { try { handle?.release(); } catch { /* 閉じるだけ */ } },
  };
}
