// 置き換えられた会話（superseded）の印をたどる。
// bot のスレッドの会話は、上限扱いの候補から次の候補へ移るとき、付け替え（retarget）ができなければ新しく作り直される（dispatch の sessionFor）。
// そのとき古い会話の sidecar `bot` に `supersededBy: <新しい会話の id>` を残す。古い会話は消えない（履歴は読める）が、スレッドの会話ではなくなる。
// 置き換えが重なれば鎖になる（A → B → C）。鎖は末尾（今の会話）までたどる。輪（壊れた記録）と、消えた引き継ぎ先は、そこで止める。

/** 鎖をたどる段数の上限（輪の検査とは別の最後の歯止め。実際の鎖は 1〜2 段） */
export const SUPERSEDE_MAX_HOPS = 32;

/** sidecar `bot` が指す引き継ぎ先の会話の id（無ければ null） */
export const supersededByOf = (sb) => (typeof sb?.supersededBy === 'string' && sb.supersededBy ? sb.supersededBy : null);

/**
 * sessionId の会話の「今の会話」を返す。置き換えられていなければ sessionId 自身。
 * read(id) は sidecar `bot`（その会話が無い・bot の会話でなければ null）。
 * - 引き継ぎ先が読めない（消された）: そこへは進まず、今いる会話で止める（無い会話へ転送しない）
 * - 輪（A → B → A）: 末尾が無いので、転送せず sessionId 自身を返す
 */
export async function currentSessionOf(sessionId, read, { maxHops = SUPERSEDE_MAX_HOPS } = {}) {
  const walk = replacements(sessionId, maxHops);
  let step = walk.next();
  while (!step.done) step = walk.next(await read(step.value));
  return step.value;
}

/** 画面の一覧は読み込み済みの会話だけで同じ鎖をたどる。 */
export function workSessionOf(sessionId, peek) {
  const walk = replacements(sessionId, SUPERSEDE_MAX_HOPS);
  let step = walk.next();
  while (!step.done) step = walk.next(peek(step.value));
  return step.value;
}

function* replacements(sessionId, maxHops) {
  if (!sessionId) return sessionId;
  const seen = new Set([sessionId]);
  let id = sessionId;
  let sb = yield id;
  for (let hop = 0; hop < maxHops; hop++) {
    const next = supersededByOf(sb);
    if (!next) return id;
    if (seen.has(next)) return sessionId;
    const nextSb = yield next;
    if (!nextSb) return id;
    seen.add(next);
    id = next;
    sb = nextSb;
  }
  return id;
}
