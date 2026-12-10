// 委譲の設定のパッチを重ねる純関数。起動のときから読む設定の操作（web/ui/data/delegation-page-settings.mjs）と
// 画面の部品（web/ui/channels/RoutingLevels.tsx・web/ui/frame/settings/DelegationSettings.tsx）の両方が使う。

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 既定と違う項目だけの形（tiers・table は中の項目ごと）。全部既定なら null */
export function diffFromDefaults(value, defaults) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out = Object.fromEntries(Object.entries(value).filter(([k, v]) => !same(v, defaults?.[k])));
    return Object.keys(out).length ? out : null;
  }
  return same(value, defaults) ? null : value;
}

/** 送る値が「既定との差の全体」（サーバーが丸ごと置き換える）の項目。重ねる先は今の値ではなく既定（段の既定に戻した行が残らないように） */
const REPLACED = new Set(['efforts', 'contexts']);

/**
 * 委譲の設定にパッチを重ねた見え方（null はその範囲の値を外す = 親の範囲の値、親が無ければ既定。オブジェクトは項目ごとに重ねる）。
 * inherited は親の範囲で効く値（フォルダーの範囲ではこの PC の値）。無ければ既定へ戻る
 */
export function applyPatch(settings, patch, defaults, inherited = null) {
  const next = structuredClone(settings);
  for (const [key, value] of Object.entries(patch)) {
    next[key] = value === null ? structuredClone(inherited ? inherited[key] : defaults[key])
      : value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(REPLACED.has(key) ? defaults[key] : next[key]), ...structuredClone(value) } : value;
  }
  return next;
}
