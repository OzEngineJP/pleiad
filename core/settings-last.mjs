// 起きている時にしか組めない設定の値（使えるモデル・委譲の状態・声の状態など）の、画面が最後に読んだ答え。
// 止まっているクラウドの読み手（core/stopped-read/settings.mjs）が、時刻を付けて返す。
// 覚えるのは画面へ返した答えそのもの（伏せ方は画面と同じ）。常駐して読みに行くことはしない。
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.mjs';

export const SETTINGS_LAST_FILE = 'settings-last.json';
// 覚える数と、1 件・全部の大きさの上限（超えた古いものから捨てる）
export const SETTINGS_LAST_MAX = 200;
const ENTRY_MAX = 256 * 1024;
const TOTAL_MAX = 1024 * 1024;

/** 保存してある中身を { 鍵: { at, result } } にする。無い・壊れているときは空 */
export function parseSettingsLast(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed?.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed.entries).filter(([, e]) => e && typeof e.at === 'number' && Object.hasOwn(e, 'result')));
  } catch { return {}; }
}

export function createSettingsLast(dataDir, { now = Date.now, log = () => {} } = {}) {
  const file = path.join(dataDir, SETTINGS_LAST_FILE);
  let entries = null;
  let queue = Promise.resolve();

  const load = async () => entries ??= new Map(Object.entries(parseSettingsLast(await fs.readFile(file, 'utf8').catch(() => ''))));

  async function save() {
    let total = 0;
    const kept = [];
    for (const [key, entry] of [...entries].sort((a, b) => b[1].at - a[1].at)) {
      const size = JSON.stringify(entry).length + key.length;
      if (kept.length >= SETTINGS_LAST_MAX || total + size > TOTAL_MAX) { entries.delete(key); continue; }
      total += size;
      kept.push([key, entry]);
    }
    await writeAtomic(file, JSON.stringify({ version: 1, entries: Object.fromEntries(kept) }), { mode: 0o600 });
  }

  return {
    /** 画面へ返した答えを覚える。同じ中身なら書かない。失敗しても画面の読み出しは止めない */
    record(key, result) {
      queue = queue.then(async () => {
        await load();
        const text = JSON.stringify(result);
        if (text === undefined || text.length > ENTRY_MAX) return;
        const before = entries.get(key);
        // 中身が同じなら、時刻の書き直しは 1 分に 1 回まで
        if (before && JSON.stringify(before.result) === text && now() - before.at < 60_000) return;
        entries.set(key, { at: now(), result: JSON.parse(text) });
        await save();
      }).catch((e) => log('settings_last.write_failed', { code: String(e?.code ?? e?.name ?? '') }));
      return queue;
    },
  };
}
