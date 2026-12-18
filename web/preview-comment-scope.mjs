// プレビューの窓のタブのページへ、コメントの道具を出すか（とコメントの置き場）。docs/specs/desktop.md
// 決めるのは、タブを開いた画面の中継（web/panel-windows.mjs の createPreviewSessionRelay）が pleiad.preview で知らせる
// { type: 'session', sessionId, scopes }。窓の iframe（web/ui/preview-window/PreviewWindow.tsx）と、
// つなぎ先の画面から開いた view のページ（web/pages/bridge.mjs）が同じ決まりを使う。

/**
 * 画面が知らせた「束の見えている会話 → scope」。文字列どうしの組だけを受ける（無い・形が違えば null: メインの会話だけで判断する）
 * @param {unknown} value
 * @returns {Record<string, string> | null}
 */
export function readScopes(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  /** @type {Record<string, string>} */
  const scopes = {};
  for (const [id, scope] of Object.entries(value)) if (id && typeof scope === 'string' && scope) scopes[id] = scope;
  return scopes;
}

/**
 * タブの会話のコメントの束の scope。束が見えていなければ null（コメントの道具を出さない）。
 * scopes が届いていればその表で、届かない古い画面では「画面で今開いている会話と同じとき」だけ
 * @param {string | null | undefined} sessionId  タブの会話
 * @param {string | null} shown  画面で今開いている会話
 * @param {Record<string, string> | null} scopes
 */
export function commentScopeFor(sessionId, shown, scopes) {
  if (!sessionId) return null;
  if (scopes) return Object.hasOwn(scopes, sessionId) ? scopes[sessionId] : null;
  return sessionId === shown ? sessionId : null;
}
