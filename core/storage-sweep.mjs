// 接続先ごとの記録の整理（backend.sweepStorage）を、起動の少し後と 1 日ごとに呼ぶ。
// 接続先の CLI が記録の保持を持たないとき（Devin）に、Pleiad 側で古い記録を消して空きを返す口。
// sweepStorage を持たない接続先は何もしない。1 つの接続先の失敗・例外は、ほかの接続先と会話を止めない
export const STORAGE_SWEEP_FIRST_MS = 5 * 60 * 1000;
export const STORAGE_SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;

export async function sweepBackendStorage(backends) {
  const results = {};
  for (const b of backends) {
    if (typeof b?.sweepStorage !== 'function') continue;
    results[b.id] = await Promise.resolve().then(() => b.sweepStorage()).catch(() => null);
  }
  return results;
}

/** 返す関数で止める。起動直後は会話の開始と重ならないよう firstMs 置く（タイマーは unref） */
export function startStorageSweeps({ listBackends, firstMs = STORAGE_SWEEP_FIRST_MS, everyMs = STORAGE_SWEEP_EVERY_MS } = {}) {
  let running = null;
  const tick = () => { running ??= sweepBackendStorage(listBackends()).finally(() => { running = null; }); return running; };
  const first = setTimeout(() => { void tick(); }, firstMs); first.unref?.();
  const every = setInterval(() => { void tick(); }, everyMs); every.unref?.();
  return () => { clearTimeout(first); clearInterval(every); };
}
