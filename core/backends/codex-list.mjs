// thread/list includes previews that can approach 1 MB per row. Keep each
// response below the holder's line limit, and retry the same cursor with fewer
// rows if it still overflows. Never wait indefinitely for a discarded response.
import fs from 'node:fs/promises';
import path from 'node:path';
import { LINE_OVERFLOW, HISTORY_TIMEOUT_MS } from './codex-history.mjs';

// Remember an observed safe count per connection. The first request uses the
// caller's count; no assumed preview size or transport limit is baked in here.
const pageSizes = new WeakMap();

/** パラメータを知らない版の撥ね方。-32602 か、-32600 + unknown field */
export const unknownField = (err) =>
  err?.code === -32602 || (err?.code === -32600 && /unknown field/i.test(String(err?.message ?? "")));

// sourceKinds（どの作り手の thread を頼むか）を知らない版の app-server が拒んだ時刻。接続ごと。
// 拒まれたら付けずに頼み直し、SOURCE_KINDS_RETRY_MS 経ったらもう一度付けて頼む（app-server が新しくなったら戻る）
const kindsRejectedAt = new WeakMap();
export const SOURCE_KINDS_RETRY_MS = 10 * 60_000;

/**
 * sourceKinds を付けた thread/list。最初のページで引数を拒まれた場合だけ付けずに頼み直す。
 * 頼み直しも失敗すれば、最初の失敗を投げて覚えない（sourceKinds のせいではない）。応答の無い失敗（時間切れ・行の溢れ・切断）は頼み直さない。
 * 知らない欄を黙って無視する版は見分けられず、既定の作り手（対話の会話）だけが返る（一覧が狭いだけで、壊れはしない）
 */
export async function listThreadsOfKinds(rpc, { sourceKinds, now = Date.now, ...options } = {}) {
  const rejectedAt = kindsRejectedAt.get(rpc);
  if (rejectedAt !== undefined && now() - rejectedAt < SOURCE_KINDS_RETRY_MS) return listThreads(rpc, options);
  let started = false;
  try {
    const rows = await listThreads(rpc, { ...options, sourceKinds, until(row) {
      started = true;
      return options.until?.(row);
    } });
    kindsRejectedAt.delete(rpc);
    return rows;
  } catch (error) {
    if (started || !unknownField(error)) throw error;
    let rows;
    try { rows = await listThreads(rpc, options); } catch { throw error; }
    kindsRejectedAt.set(rpc, now());
    return rows;
  }
}

// until(row): 読んだ行ごとに呼び、true を返した行を含むページで止める（前回の一覧で読み直す要る行を読み終えたら、それより下は読み直さない。createThreadListMemo）
export async function listThreads(rpc, { limit = 100, strict = false, until = null, ...params } = {}) {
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
    let reached = false;
    if (strict && !Array.isArray(result?.data)) throw new Error('Invalid Codex thread list');
    for (const row of result?.data ?? []) {
      if (!row?.id || seen.has(row.id)) {
        if (strict) throw new Error('Invalid or repeated Codex thread');
        continue;
      }
      seen.add(row.id);
      rows.push(row);
      if (until?.(row)) reached = true;
      if (rows.length === limit) break;
    }
    cursor = result?.nextCursor ?? null;
    if (!cursor || rows.length === limit || reached) break;
    if (cursors.has(cursor) || rows.length === before) {
      if (strict) throw new Error('Incomplete Codex thread list');
      break;
    }
    cursors.add(cursor);
  }
  return rows;
}

const ROLLOUT_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i;

async function signatureOf(file) {
  try {
    const st = await fs.stat(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch (error) {
    if (error?.code === 'ENOENT') return 'none';
    throw error;
  }
}

async function dirsOf(dir) {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => path.join(dir, entry.name));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * thread/list が読む rollout の今の形。files: thread の id -> ファイルの名前・更新時刻・大きさ、index: session_index.jsonl（会話の名前）の更新時刻・大きさ。
 * rollout は home/sessions/年/月/日/rollout-…-<id>.jsonl[.zst]。読めなければ投げる（createThreadListMemo は覚えずに読む）
 */
export async function codexSessionsStamp(home) {
  const files = new Map();
  const days = [];
  for (const year of await dirsOf(path.join(home, 'sessions'))) {
    for (const month of await dirsOf(year)) days.push(...await dirsOf(month));
  }
  await Promise.all(days.map(async (day) => {
    for (const name of await fs.readdir(day)) {
      const id = ROLLOUT_ID.exec(name)?.[1];
      if (!id) continue;
      const sig = `${name}:${await signatureOf(path.join(day, name))}`;
      files.set(id, files.has(id) ? `${files.get(id)}|${sig}` : sig);
    }
  }));
  return { index: await signatureOf(path.join(home, 'session_index.jsonl')), files };
}

/**
 * thread/list の結果を limit ごとに覚える。Codex は thread/list のたびに古い rollout まで開き直す（.zst は展開し直す）ので、
 * 一覧の定期の照合（core/session-list.mjs）が毎回全部を頼むと、app-server が CPU とディスクを使い続ける。
 * - stamp（codexSessionsStamp）が前と同じなら、頼まずに前の結果を返す
 * - 動いた thread があるだけ（消えた thread が無く、名前の索引も同じ）なら、前の結果にあって動いた行を全部読み直し、かつ動いていない行に届いた
 *   ページで止めて、上に重ねる。新しい thread は、更新時刻の順でも作成時刻の順（sortKey を渡さないときの Codex の既定。0.169・0.170 の実機で確認）でも、
 *   動いていない行より上に並ぶ。前の結果に無かった古い thread が動くと、更新時刻の順では上に来て、作成時刻の順では前の範囲の外のまま。
 *   どちらの並びでも、止めた所より下は前の結果のままでよい
 * - 消えた thread がある・名前の索引が変わった・maxAgeMs 経った（戻した古い thread など、上の見方で拾えないものを拾い直す）ときは全部を読む
 * load(until) は thread/list を読む（listThreads の until を渡す。null なら全部）。読めない・stamp が取れない・stamp に無い行があるときは覚えない
 */
export function createThreadListMemo({ stamp, maxAgeMs = 5 * 60_000, maxKeys = 3, now = Date.now } = {}) {
  const entries = new Map();
  return {
    async get(limit, load) {
      let next = null;
      try { next = await stamp(); } catch { next = null; }
      const startedAt = now();
      const hit = entries.get(limit);
      entries.delete(limit);
      if (next === null) return load(null);
      const usable = hit && startedAt - hit.at < maxAgeMs && hit.stamp.index === next.index
        && [...hit.stamp.files.keys()].every(id => next.files.has(id));
      let rows = null;
      let at = startedAt;
      if (usable) {
        const listed = new Set(hit.rows.map(row => row.id));
        const moved = new Set([...listed].filter(id => hit.stamp.files.get(id) !== next.files.get(id)));
        const changed = next.files.size !== hit.stamp.files.size || [...next.files].some(([id, sig]) => hit.stamp.files.get(id) !== sig);
        if (!changed) rows = hit.rows;
        else {
          let reachedStill = false;
          const top = await load((row) => {
            moved.delete(row.id);
            if (listed.has(row.id) && hit.stamp.files.get(row.id) === next.files.get(row.id)) reachedStill = true;
            return reachedStill && moved.size === 0;
          });
          const seen = new Set(top.map(row => row.id));
          rows = [...top, ...hit.rows.filter(row => !seen.has(row.id))].slice(0, limit);
        }
        at = hit.at;
      } else rows = await load(null);
      // stamp が見ていない行（rollout が別の場所にある・消えた）は、動いても気づけないので覚えない
      if (rows.every(row => next.files.has(row.id))) entries.set(limit, { stamp: next, at, rows });
      while (entries.size > maxKeys) entries.delete(entries.keys().next().value);
      return rows;
    },
    clear() { entries.clear(); },
  };
}
