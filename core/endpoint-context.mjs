// 互換の接続先で使うモデルの長さを決める 1 か所。圧縮の線の計算（compaction-settings.mjs）からも読むので、何も import しない

/** コンテキスト長として受け取る値（正の整数） */
export const tokensOf = v => Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined;

/**
 * 接続先で使うモデルの長さ（トークン）: 人が入れた options.contextTokens → 接続先の一覧が返した modelInfo[使うモデル].context。
 * どちらも無ければ null（分からない）。model を省けば接続先のメインのモデル
 */
export function endpointContextTokens(endpoint, model) {
  return tokensOf(endpoint?.options?.contextTokens) ?? tokensOf(endpoint?.modelInfo?.[model || endpoint?.roles?.main || '']?.context) ?? null;
}
