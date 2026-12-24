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
 * 文字列を、元の文字列への参照を持たない写しにする（文字列でなければそのまま）。
 * V8 は 13 字以上の部分文字列を、写さずに元の文字列への参照（SlicedString）で表す。SDK の行の題や cwd は、読んだ jsonl の
 * 先頭・末尾（各 64 KiB）の部分文字列なので、行を覚えるだけでログが丸ごと残る（6,800 件で約 1.4 GiB）。
 * slice()・String()・テンプレート文字列は写しになるとは限らないので、いったんバイト列にして作り直す
 */
export const detachString = (s) => (typeof s === 'string' ? Buffer.from(s, 'utf8').toString('utf8') : s);

/** 1 回に SDK へ頼む件数の上限。この件数分のログだけが、写し終わるまで残る（2,000 件で約 0.4 GiB） */
export const NATIVE_LIST_PAGE = 2000;
/** ページを前のページの終わりへ重ねる件数。読んでいる間に会話が消えて順番が詰まっても、境目の会話を落とさない */
const PAGE_OVERLAP = 16;

/**
 * 新しい順の一覧を limit 件まで、小分けに読む。ページごとに compact で小さな行に写し、SDK の行（ログへの参照を持つ）は次のページの前に手放す。
 *   fetchPage({ limit, offset })  SDK の一覧。先頭のページには offset を渡さない
 *   compact(row)                  覚えてよい小さな行（sessionId を持つ）。null なら捨てる
 *   held                          すでに読んである先頭の行（compact 済み）。その続きから読む
 * 読んでいる間に会話が動くと同じ会話が 2 度来るので、id で重ねない。返る行が limit より少ないのは、読み切ったときだけ
 */
export async function listInPages(fetchPage, { limit, compact, held = [], pageSize = NATIVE_LIST_PAGE }) {
  const max = limit > 0 ? limit : Infinity;
  const rows = new Map(held.map(row => [row.sessionId, row]));
  let offset = Math.max(0, held.length - PAGE_OVERLAP);
  let stale = 0;
  while (rows.size < max) {
    const want = Math.min(pageSize, offset ? max - rows.size + PAGE_OVERLAP : max);
    const page = await fetchPage({ limit: want, ...(offset ? { offset } : {}) });
    const before = rows.size;
    for (const raw of page) {
      const row = compact(raw);
      if (row && !rows.has(row.sessionId)) rows.set(row.sessionId, row);
    }
    if (page.length < want) break;   // 読み切った
    // 重なりが動いた会話で埋まり、1 件も増えないページはありうるので先へ進む。続くなら offset を見ない SDK なので止める
    stale = rows.size === before ? stale + 1 : 0;
    if (stale >= 3) break;
    offset = Math.max(offset + 1, offset + page.length - PAGE_OVERLAP);
  }
  return rows.size > max ? [...rows.values()].slice(0, max) : [...rows.values()];
}

/**
 * 印が同じ間は、覚えた一覧（新しい順の先頭 limit 件）を使い回す。覚えるのは最後に読んだ 1 世代だけ。
 *   stamp()   置き場の印（projectsStamp）。null や例外のときは使い回さず、覚えもしない
 *   maxAgeMs  覚えてから、この時間が経ったら印が同じでも引き直す（印に入れていない入力の遅れの上限）。
 *             その後に呼ばれなくても、タイマー（プロセスを生かし続けない）で手放す
 * get(limit, owner, load): 覚えた範囲に収まる limit なら先頭を切り出して返し、load を呼ばない。広い limit なら load(held) に覚えた行を渡し、
 * 続きだけを読ませる（印が変わった・期限が来たなら held は空）。load は limit 件までの行を返し、limit より少なければ読み切りとみなす。
 * owner は SDK のモジュール（読み直された・差し替えられたら別物として引き直す）。
 * load が投げたら覚えない。印は load の前に取る（load の最中に置き場が変われば、次の呼び出しの印が違って引き直す）
 */
export function createNativeListMemo({ stamp, maxAgeMs = 5 * 60_000, now = Date.now } = {}) {
  let entry = null;
  let timer = null;
  const clear = () => { clearTimeout(timer); timer = null; entry = null; };
  return {
    async get(limit, owner, load) {
      let before = null;
      try { before = await stamp(); } catch { before = null; }
      const startedAt = now();
      const hit = before !== null && entry?.owner === owner && entry.stamp === before && startedAt - entry.at < maxAgeMs ? entry : null;
      if (hit && (hit.complete || limit <= hit.rows.length)) return hit.rows.slice(0, limit);
      clear();
      const rows = await load(hit?.rows ?? []);
      if (before !== null) {
        clear();
        // 続きを読み足した一覧の期限は、先頭を読んだ時から数える
        const at = hit?.at ?? startedAt;
        entry = { owner, stamp: before, at, rows, complete: rows.length < limit };
        timer = setTimeout(clear, Math.max(0, at + maxAgeMs - now()));
        timer.unref?.();
      }
      return rows.slice();
    },
    clear,
    /** 覚えている行の数（覚えていなければ 0） */
    get size() { return entry?.rows.length ?? 0; },
  };
}
