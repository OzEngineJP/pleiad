/**
 * 内部呼び出し（各 backend の internalTurn）が使用量の上限に当たったときの、AI によらない共通の印。
 *
 * `error.backendLimit = { resetsAt, window }` を持つ例外。resetsAt は解除の時刻（epoch ms。分からなければ null）、
 * window は枠の名前（分からなければ null）。心拍（core/brain/pulse.mjs）はこの印を見て、呼んだ枠を上限の記録（limitedSlots）に載せ、
 * 同じ心拍のうちに bot の次の候補へ進む。上限かどうかの見分けは、各 backend のふだんのターンが使っている判定をそのまま使い回す
 * （ここでは文面を読まない。印を作って読むだけ）。上限でない失敗にはこの印を付けない。
 */

/** 既存の例外に上限の印を付ける（ほかの印・code・usage はそのまま）。印を付けた例外を返す */
export function markLimit(error, { resetsAt = null, window = null } = {}) {
  const at = Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt : null;
  return Object.assign(error, { backendLimit: { resetsAt: at, window: window ?? null } });
}

/** 上限の印つきの例外を作る。message は backend が見せてよいと判断した文（上限の文）をそのまま渡す */
export function limitError(message, limit = {}) {
  return markLimit(new Error(String(message ?? '')), limit);
}

/** 例外の上限の印（無ければ null） */
export function limitOf(error) {
  const limit = error?.backendLimit;
  return limit && typeof limit === 'object' ? limit : null;
}
