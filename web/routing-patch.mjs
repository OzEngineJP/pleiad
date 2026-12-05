// 委譲の設定のパッチを重ねる純関数。web/routing-levels.mjs（画面の部品を大きく引く）から分けて、
// 起動のときから読む設定の操作（web/ui/data/delegation-page-settings.mjs）が、最初の画面の束に画面の部品を入れずに使えるようにする。
// web/routing-levels.mjs が同じ名前で再び出す（呼び出し側は今までどおり）。

/** 送る値が「既定との差の全体」（サーバーが丸ごと置き換える）の項目。重ねる先は今の値ではなく既定（段の既定に戻した行が残らないように） */
const REPLACED = new Set(['efforts']);

/** 委譲の設定にパッチを重ねた見え方（null は既定、オブジェクトは項目ごとに重ねる） */
export function applyPatch(settings, patch, defaults) {
  const next = structuredClone(settings);
  for (const [key, value] of Object.entries(patch)) {
    next[key] = value === null ? structuredClone(defaults[key])
      : value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(REPLACED.has(key) ? defaults[key] : next[key]), ...structuredClone(value) } : value;
  }
  return next;
}
