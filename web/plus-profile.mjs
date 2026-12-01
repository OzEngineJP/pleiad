// Plus のアカウントの表示名（GET /session の user.displayName、PATCH /session/profile）。
// Plus の本文が保存に成功したあと ctx.profileChanged({ displayName }) で知らせてくる値は、ここで検査してから使う。

/** 表示名の長さの上限（Plus の PATCH /session/profile と同じ 1〜40 文字。サロゲートペアは 1 文字と数える） */
export const DISPLAY_NAME_MAX = 40;

/**
 * 表示名として使える値だけを、trim した文字列で返す。文字列でない・空・41 文字以上は undefined（捨てる）。
 * 古い Plus（displayName を返さない応答）や不正な値のときに undefined になるので、呼ぶ側はメールへ戻せばよい。
 */
export function validDisplayName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= DISPLAY_NAME_MAX ? name : undefined;
}
