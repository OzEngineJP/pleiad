// この PC に出す通知の種類（設定 › 通知 › この PC の 3 つ）。設定の notifyEvents（アカウントの範囲。docs/specs/host.md「設定の範囲」）に
// { done, reply, failed } で持ち、書くのは設定の口（core/server.mjs の savePref）だけ。
// 前の版は <data>/notify.json の pc に持っていた。設定の範囲の移行（core/prefs-migrations.mjs）が 1 回だけ写し、ここからは書かない
// （前の版へ戻したときのために消さずに残す）。移行が済んでいない間（失敗して次の起動でやり直す間）だけ notify.json を読む。
// スマホの設定は端末ごと（端末が持ち、ホストの端末一覧 devices.json にも写す）なので、ここには置かない。
import fs from 'node:fs/promises';
import path from 'node:path';
import { scoped } from '../settings-scope.mjs';
import { DEFAULT_PC_SETTINGS, normalizePcSettings } from './policy.mjs';

/** 設定のキー（prefs.json） */
export const NOTIFY_PREF = 'notifyEvents';

/** 前の版の notify.json の pc（形を直したもの）。無い・壊れていれば null */
export async function readLegacyPc(dataDir) {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dataDir, 'notify.json'), 'utf8'));
    return raw?.pc && typeof raw.pc === 'object' ? normalizePcSettings(raw.pc) : null;
  } catch { return null; }
}

/**
 * prefs: 今の設定を返す関数。save(key, value): 設定を書く口（変えた後の設定を返す）。dataDir: 前の版の notify.json の置き場。
 */
export function createNotifySettings({ prefs, save, dataDir }) {
  let legacy;
  let queue = Promise.resolve();
  const current = async () => {
    const all = await prefs();
    const value = all?.[NOTIFY_PREF];
    if (scoped(all) || (value && typeof value === 'object')) return normalizePcSettings(value);
    if (legacy === undefined) legacy = await readLegacyPc(dataDir);
    return legacy ?? { ...DEFAULT_PC_SETTINGS };
  };
  return {
    async pc() { return current(); },
    /** 書いた項目だけ置き換える。 */
    set(patch) {
      const run = queue.catch(() => {}).then(async () => {
        const next = normalizePcSettings(patch, await current());
        await save(NOTIFY_PREF, next);
        return { ...next };
      });
      queue = run;
      return run;
    },
  };
}
