// Claude の会話一覧（SDK の listSessions）を 10 秒ごとに引き直すときの使い回し。
//
// SDK の listSessions は、呼ぶたびに上位 limit 件の jsonl の先頭・末尾を開いて読み、解析し直す（500 件で主スレッドが約 0.3 秒止まる。
// 会話が何も動いていなくても毎回）。結果は SDK の中に覚えていない。ここでは、一覧が読む置き場（projects 以下の uuid.jsonl）の
// (名前, 更新時刻, サイズ) の印を先に取り（全部 stat して約 0.03 秒）、前回と同じなら SDK を呼ばずに前回の結果を返す。
//
// 印に入れないもの（SDK は一覧のときに読むが、ここでは見ない）:
//   - 会話ごとの custom-title.json の脇ファイル・移した作業場所（relocated）の実在の確認。どちらも jsonl に追記が無いまま変わる
//     ことがほぼ無い（本体は題を jsonl への追記で付ける）。万一変わっても maxAgeMs のうちに必ず引き直すので、遅れは最大でもそこまで
//   - 一覧の外のファイル（uuid でない名前・jsonl でないもの・サブエージェントの置き場）。SDK も一覧にしない
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GONE = new Set(['ENOENT', 'ENOTDIR']);

/** 置き場が変わったかを見る印。読めない所があれば null（印にしない = 使い回さない）。置き場が無ければ SDK の答え（空）と同じく 'none' */
export async function projectsStamp(root) {
  let dirs;
  try { dirs = await fs.readdir(root); }
  catch (error) { return GONE.has(error?.code) ? `none:${root}` : null; }
  dirs.sort();
  const parts = await Promise.all(dirs.map(async (dir) => {
    let names;
    try { names = await fs.readdir(path.join(root, dir)); }
    catch (error) { return GONE.has(error?.code) ? '' : null; }
    names = names.filter(n => n.endsWith('.jsonl') && UUID.test(n.slice(0, -6))).sort();
    const stats = await Promise.all(names.map(n => fs.stat(path.join(root, dir, n)).then(
      s => `${n}:${s.mtimeMs}:${s.size}`,
      error => (GONE.has(error?.code) ? '' : null),
    )));
    if (stats.includes(null)) return null;
    return stats.length ? `${dir}/${stats.join(',')}` : '';
  }));
  if (parts.includes(null)) return null;
  return crypto.createHash('sha1').update(`${root}\n${parts.join('\n')}`).digest('hex');
}

/**
 * 印が同じ間は load を呼ばず、前回の結果を返す。
 *   stamp()   置き場の印（projectsStamp）。null や例外のときは使い回さず、覚えもしない
 *   maxAgeMs  覚えてから、この時間が経ったら印が同じでも引き直す（印に入れていない入力の遅れの上限）
 *   maxKeys   覚える key（limit）の数。超えたら古いものから捨てる
 * get(key, owner, load): owner は SDK のモジュール（読み直された・差し替えられたら別物として引き直す）。
 * load が投げたら覚えない。印は load の前に取る（load の最中に置き場が変われば、次の呼び出しの印が違って引き直す）
 */
export function createNativeListMemo({ stamp, maxAgeMs = 5 * 60_000, maxKeys = 3, now = Date.now } = {}) {
  const entries = new Map();
  return {
    async get(key, owner, load) {
      let before = null;
      try { before = await stamp(); } catch { before = null; }
      const startedAt = now();
      const hit = entries.get(key);
      if (before !== null && hit && hit.owner === owner && hit.stamp === before && startedAt - hit.at < maxAgeMs) return hit.value;
      entries.delete(key);
      const value = await load();
      if (before !== null) {
        entries.set(key, { owner, stamp: before, at: startedAt, value });
        while (entries.size > maxKeys) entries.delete(entries.keys().next().value);
      }
      return value;
    },
    clear() { entries.clear(); },
  };
}
