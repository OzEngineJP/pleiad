// 元の記録（Claude の transcript）がまだある会話を、Pleiad の記録へ写す掃き出しと、取り込みに失敗した会話の読み直し。
//
// 前提（人の方針）: 利用者ごとに Claude の設定（cleanupPeriodDays など、transcript を残す日数）は違う。
// 利用者の設定を変えることに頼らず、どんな設定でも Pleiad の記録に残す。~/.claude/settings.json は読むだけで書かない。
//
// 動き:
//   - 印（sidecar の historyImport）が付いた会話を先に読み直す（中断したターン・読みや保存に失敗したターン）。
//   - 次に、transcript が消える間際（消える見込みまで残り 2 日を切った。保持日数が 1 日なら即）の会話を、消えるのが早い順に
//     1 件ずつ記録へ写す。まだ消えない会話は写さない（記録は transcript と同じ大きさなので、全部を写すとディスクを埋める）。
//     写し終えた印（historyBackfill）は会話の sidecar に置く。同じ nativeId の会話は 2 度目から飛ばす
//     （その後の増分は毎ターンの終わりの取り込みが写す）。
//   - 書く前に記録の置き場の空きを見る。空きが「書く量の 2 倍」と 10GB の大きい方を下回るなら、写さずに止める（ログと state()）。
//   - 走っているターンが無いときだけ動く。1 件ごとに間を空け、起動直後は動き出すのを遅らせる。
//   - 写すのは、開くときと同じ取り込み（mergeMessages）なので、途中で止まっても・もう一度写しても重複しない。
//   - 読みは保持しない・chunk で読む（core/backends/claude-transcript.mjs の bulk）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CLEANUP_DAYS = 30;
const MAX_CLEANUP_DAYS = 36500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 利用者の Claude の設定（settings.json）から、transcript を残す日数（cleanupPeriodDays）を読む。読むだけ。
 * 読めない・形が違う・1 未満（Claude Code は 0 を設定の誤りとして受け付けない）は既定の 30 日。
 */
export async function readCleanupDays({ configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), io = fs } = {}) {
  try {
    const parsed = JSON.parse(await io.readFile(path.join(configDir, 'settings.json'), 'utf8'));
    const days = parsed?.cleanupPeriodDays;
    if (Number.isFinite(days) && days >= 1) return { days: Math.min(Math.floor(days), MAX_CLEANUP_DAYS), source: 'settings' };
  } catch { /* 無い・読めない */ }
  return { days: DEFAULT_CLEANUP_DAYS, source: 'default' };
}

/** 消える時刻の見積もり（最後に書かれた時刻 + 残す日数） */
export const expiryOf = (mtimeMs, days) => mtimeMs + days * DAY_MS;

// 写すのは、消えるまでの残りがこれを切った会話だけ（まだ消えない会話を起動のたびに全部写すと、記録が transcript と同じだけディスクを使う）。
// 保持日数が 1 日の人は、書いた直後からこの中に入る（すぐ写す）
export const NEAR_EXPIRY_MS = 2 * DAY_MS;
// 空きの守り: 書く量（記録は transcript とほぼ同じ大きさ）の 2 倍と 10GB の大きい方を、記録の置き場の空きが下回るなら写さない
export const FREE_SPACE_FACTOR = 2;
export const FREE_SPACE_FLOOR_BYTES = 10 * 1024 ** 3;
export const freeSpaceNeeded = (writeBytes) => Math.max(FREE_SPACE_FACTOR * Math.max(writeBytes ?? 0, 0), FREE_SPACE_FLOOR_BYTES);

/** 記録の置き場のドライブの空き（バイト。ユーザーが使える分）。調べられなければ null（止めない） */
export async function freeBytesOf(dir, { io = fs } = {}) {
  try {
    const s = await io.statfs(dir);
    const free = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(free) ? free : null;
  } catch { return null; }
}

/** 失敗した会話の読み直しの間隔（失敗した回数が増えるほど空ける。上限 6 時間） */
export const retryDelayMs = (attempts) => Math.min(6 * 60 * 60_000, 60_000 * 2 ** Math.min(Math.max(attempts ?? 0, 0), 10));

/**
 * 次に写す会話を決める（純粋な関数）。
 * conversations: [{ id, backend, nativeId }]（記録の索引）／ meta(id): sidecar（historyImport・historyBackfill）／
 * transcripts: Map<nativeId, { mtimeMs, size }>（今ある transcript）／ skip: この起動で諦めた id／
 * backend: transcript の一覧を出すエージェントの id（呼ぶ側が渡す。既定は持たない。core/server.mjs が listTranscripts を持つバックエンドから引く）
 * 1. 印が付いた会話（失敗した回数に応じた間隔が過ぎたもの）を、最初に取りこぼした時刻の古い順に
 * 2. 写し終えていない会話のうち、消えるまでの残りが horizonMs を切ったものを、消える時刻の早い順に（transcript が無ければ対象外）
 * 戻り値: { id, nativeId, kind: 'retry' | 'backfill', gone?: true } か、無ければ null
 */
export function pickNext({ conversations, meta, transcripts, days, now, skip = new Set(), backend, horizonMs = NEAR_EXPIRY_MS }) {
  if (!backend) return null;   // 元の記録（transcript）の一覧を出せるエージェントが無ければ、写すものも無い
  const near = (mtimeMs) => expiryOf(mtimeMs, days) - now <= horizonMs;
  const retries = [];
  const sweeps = [];
  for (const { id, backend: owner, nativeId } of conversations) {
    if (owner !== backend || !nativeId || skip.has(id)) continue;
    const m = meta(id) ?? {};
    const mark = m.historyImport;
    const has = transcripts.get(nativeId);
    if (mark) {
      // 印の nativeId が今の nativeId と違えば、その印は前の区切りのもの。今の区切りは写し直しの対象として見る
      if (mark.nativeId && mark.nativeId !== nativeId) { if (has && m.historyBackfill?.nativeId !== nativeId && near(has.mtimeMs)) sweeps.push({ id, nativeId, at: has.mtimeMs }); continue; }
      if (!has) { retries.push({ id, nativeId, kind: 'retry', gone: true, order: mark.since ?? 0 }); continue; }
      if ((mark.at ?? 0) + retryDelayMs(mark.attempts) > now) continue;
      retries.push({ id, nativeId, kind: 'retry', order: mark.since ?? 0 });
      continue;
    }
    if (!has) continue;
    if (m.historyBackfill?.nativeId === nativeId || !near(has.mtimeMs)) continue;
    sweeps.push({ id, nativeId, at: has.mtimeMs });
  }
  if (retries.length) {
    retries.sort((a, b) => a.order - b.order);
    const { order, ...pick } = retries[0];
    return pick;
  }
  if (!sweeps.length) return null;
  sweeps.sort((a, b) => expiryOf(a.at, days) - expiryOf(b.at, days) || a.at - b.at);
  return { id: sweeps[0].id, nativeId: sweeps[0].nativeId, kind: 'backfill' };
}

/**
 * 掃き出しの実行係。
 * deps:
 *   conversations(): 記録の索引 / meta(id): sidecar / transcripts(): Map / cleanupDays(): { days } /
 *   idle(): 走っているターンが無いか / ingest(id): 1 件を記録へ写す（失敗したら投げる）/
 *   done(id, { nativeId, size, mtimeMs }): 写し終えた印を置く（印を消す）/ gone(id): transcript が消えていた印の会話 /
 *   fail(id, error, nativeId): 失敗の印 / log(msg)
 * timing: startDelayMs（起動して最初に動くまで）・pauseMs（1 件ごとの間）・busyMs（ターンが走っているとき待ち直す間隔）
 */
export function createHistoryBackfill(deps, { startDelayMs = 60_000, pauseMs = 2_000, busyMs = 15_000, idleMs = 10 * 60_000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null;
  let stopped = true;
  let running = false;
  let listed = null;        // { at, map }: 今ある transcript の一覧（見回りの間の使い回し）
  let paused = null;        // 空きが足りず止めている間: { since, at, freeBytes, needBytes, reason }
  const gb = (bytes) => bytes == null ? '?' : (bytes / 1024 ** 3).toFixed(1);
  const skip = new Set();   // この起動で読めなかった id（次の起動で戻す。同じ起動で何度も叩かない）
  const stats = { retried: 0, backfilled: 0, failed: 0, gone: 0 };

  const later = (ms) => {
    if (stopped) return;
    clearTimer(timer);
    timer = setTimer(() => { timer = null; void step(); }, ms);
    timer?.unref?.();
  };

  /** 1 件だけ進める。戻り値: 'busy' | 'none' | 'did'（次の 1 件へ進める） */
  async function step() {
    if (stopped || running) return;
    running = true;
    let next = 'none';
    try {
      if (!deps.idle()) { next = 'busy'; return; }
      // transcript の一覧（全部を stat する）は 1 回の見回りの間は使い回す。読み直すのは、10 分たったとき・
      // 見回りが一巡して写すものが無くなったとき・選んだ会話の transcript が一覧に無かった（消えた）ときだけ
      let fresh = false;
      const listing = async () => {
        if (!listed || now() - listed.at >= idleMs) { listed = { at: now(), map: await deps.transcripts() }; fresh = true; }
        return listed.map;
      };
      const [conversations, { days }] = await Promise.all([deps.conversations(), deps.cleanupDays()]);
      const backend = deps.backend();
      let transcripts = await listing();
      let pick = pickNext({ conversations, meta: deps.meta, transcripts, days, now: now(), skip, backend });
      if (pick?.gone && !fresh) {
        listed = null;
        transcripts = await listing();
        pick = pickNext({ conversations, meta: deps.meta, transcripts, days, now: now(), skip, backend });
      }
      if (!pick) { listed = null; paused = null; return; }   // 写すものが無ければ、止めている理由も無い
      next = 'did';
      if (pick.gone) {
        // 取り込み直しの印が付いたまま transcript が消えた（もう読めない）。印を外して数える
        stats.gone++;
        await deps.gone(pick.id, pick.nativeId);
        return;
      }
      // 空きの守り: 記録の置き場の空きが足りなければ写さずに止める（次の見直しで空いていれば続ける）。止めた・再開した事実はログと state() に残す
      const has = transcripts.get(pick.nativeId);
      const need = freeSpaceNeeded(has?.size);
      const free = await deps.freeBytes?.();
      if (free != null && free < need) {
        next = 'none';
        if (!paused) deps.log?.(`history-backfill: 記録の置き場の空きが足りないので写すのを止める（空き ${gb(free)}GB・必要 ${gb(need)}GB）`);   // i18n-ignore: サーバーのログ
        paused = { since: paused?.since ?? now(), at: now(), freeBytes: free, needBytes: need, reason: 'disk' };
        return;
      }
      if (paused) {
        deps.log?.(`history-backfill: 空きが戻ったので写すのを再開する（空き ${gb(free)}GB）`);   // i18n-ignore: サーバーのログ
        paused = null;
      }
      try {
        await deps.ingest(pick.id);
        await deps.done(pick.id, { nativeId: pick.nativeId, size: has?.size ?? null, mtimeMs: has?.mtimeMs ?? null });
        pick.kind === 'retry' ? stats.retried++ : stats.backfilled++;
      } catch (error) {
        stats.failed++;
        // 印が書けたなら、次の読み直しは印の間隔（retryDelayMs）が決める。書けなかったときだけ、この起動では同じ会話を叩かない
        try { await deps.fail(pick.id, error, pick.nativeId); } catch { skip.add(pick.id); }
        // i18n-ignore: サーバーのログ
        deps.log?.(`history-backfill: ${pick.id} を写せなかった: ${String(error?.message ?? error).slice(0, 200)}`);
      }
    } catch (error) {
      // i18n-ignore: サーバーのログ
      deps.log?.(`history-backfill: 掃き出しが止まった: ${String(error?.message ?? error).slice(0, 200)}`);
      next = 'none';
    } finally {
      running = false;
      if (!stopped) {
        if (next === 'busy') later(busyMs);
        else if (next === 'did') later(pauseMs);
        else later(idleMs);   // 写すものが無い。新しい会話・失敗の印が増えるのでときどき見直す
      }
    }
  }

  return {
    start() { if (!stopped) return; stopped = false; later(startDelayMs); },
    stop() { stopped = true; clearTimer(timer); timer = null; listed = null; },
    /** 試験用: 1 件進める */
    step,
    stats: () => ({ ...stats }),
    /** 画面・診断が読む状態（app.status）。止めているときは paused に理由と空き・必要な量 */
    state: () => ({ ...stats, paused: paused ? { ...paused } : null }),
  };
}
