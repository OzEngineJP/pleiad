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

/**
 * ノートテイカー（/voice-ws?mode=notes）を受ける接続か。この PC のページだけで使い、払い先はいつも個人なので、
 * ブラウザーの接続（browserLevel があるもの。組織のクラウドの PC に入った owner・admin も含む）は断る。
 * 受けるのは、この PC の画面（local）と、ペアリング済みの端末（via）だけ。voiceAllowed を通った後に重ねて使う
 */
export function notesAllowed({ local = false, via = null, browserLevel } = {}) {
  if (browserLevel !== undefined) return false;
  return Boolean(local || via);
}
