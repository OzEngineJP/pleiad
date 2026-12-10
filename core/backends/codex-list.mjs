// thread/list includes previews that can approach 1 MB per row. Keep each
// response below the holder's line limit, and retry the same cursor with fewer
// rows if it still overflows. Never wait indefinitely for a discarded response.
import { LINE_OVERFLOW, HISTORY_TIMEOUT_MS } from './codex-history.mjs';

// Remember an observed safe count per connection. The first request uses the
// caller's count; no assumed preview size or transport limit is baked in here.
const pageSizes = new WeakMap();

// sourceKinds（どの作り手の thread を頼むか）を知らない版の app-server が拒んだ時刻。接続ごと。
// 拒まれたら付けずに頼み直し、SOURCE_KINDS_RETRY_MS 経ったらもう一度付けて頼む（app-server が新しくなったら戻る）
const kindsRejectedAt = new WeakMap();
export const SOURCE_KINDS_RETRY_MS = 10 * 60_000;

/**
 * sourceKinds を付けた thread/list。app-server が応答で拒んだ（JSON-RPC のエラー。code が数）ときは、拒みの形によらず付けずに頼み直す。
 * 頼み直しも失敗すれば、最初の失敗を投げて覚えない（sourceKinds のせいではない）。応答の無い失敗（時間切れ・行の溢れ・切断）は頼み直さない。
 * 知らない欄を黙って無視する版は見分けられず、既定の作り手（対話の会話）だけが返る（一覧が狭いだけで、壊れはしない）
 */
export async function listThreadsOfKinds(rpc, { sourceKinds, now = Date.now, ...options } = {}) {
  const rejectedAt = kindsRejectedAt.get(rpc);
  if (rejectedAt !== undefined && now() - rejectedAt < SOURCE_KINDS_RETRY_MS) return listThreads(rpc, options);
  try {
    const rows = await listThreads(rpc, { ...options, sourceKinds });
    kindsRejectedAt.delete(rpc);
    return rows;
  } catch (error) {
    if (typeof error?.code !== 'number') throw error;
    let rows;
    try { rows = await listThreads(rpc, options); } catch { throw error; }
    kindsRejectedAt.set(rpc, now());
    return rows;
  }
}

export async function listThreads(rpc, { limit = 100, strict = false, ...params } = {}) {
  const rows = [];
  const seen = new Set();
  const cursors = new Set();
  let cursor = null;
  let size = Math.min(pageSizes.get(rpc) ?? limit, limit);
  while (rows.length < limit) {
    let result;
    try {
      result = await rpc.request('thread/list', { ...params, cursor, limit: Math.min(size, limit - rows.length) }, HISTORY_TIMEOUT_MS);
    } catch (error) {
      if (error?.code !== LINE_OVERFLOW || size <= 1) throw error;
      size = Math.max(1, Math.floor(size / 2));
      pageSizes.set(rpc, size);
      continue;
    }
    const before = rows.length;
    if (strict && !Array.isArray(result?.data)) throw new Error('Invalid Codex thread list');
    for (const row of result?.data ?? []) {
      if (!row?.id || seen.has(row.id)) {
        if (strict) throw new Error('Invalid or repeated Codex thread');
        continue;
      }
      seen.add(row.id);
      rows.push(row);
      if (rows.length === limit) break;
    }
    cursor = result?.nextCursor ?? null;
    if (!cursor || rows.length === limit) break;
    if (cursors.has(cursor) || rows.length === before) {
      if (strict) throw new Error('Incomplete Codex thread list');
      break;
    }
    cursors.add(cursor);
  }
  return rows;
}
