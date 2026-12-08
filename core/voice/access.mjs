/**
 * 通話（/voice-ws と、/ws の ready.voice）を受ける接続か。ホストの画面の入口（core/server.mjs）が同じ判定を 2 か所で使う。
 *  - local: この PC の画面
 *  - via: 中継越しのペアリング済み端末（スマホ・リモートの窓）。端末の登録情報があれば truthy
 *  - browserLevel: Plus のブラウザーの接続の範囲（'remote' | 'conversation'。ブラウザーの接続でなければ undefined）。
 *    conversation は 1 つの会話だけを見る範囲なので、通話は出さない
 * 鍵はホストが持ったまま、音声だけが中継を通る（端末・ブラウザーへ鍵は渡らない）。
 */
export function voiceAllowed({ local = false, via = null, browserLevel } = {}) {
  if (browserLevel !== undefined) return browserLevel === 'remote';
  return Boolean(local || via);
}
