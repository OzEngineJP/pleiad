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
 * チャンネルの通話の合図（core/ops/call.mjs）。音声そのものではなく、入る・出る・状態・合図の受け渡しと、
 * 終わった通話の控え（自分が入った通話。PC のページへ写す）・組織の「ページに残す」の決まりだけ
 */
export const CALL_SIGNAL_OPS = new Set(['call.join', 'call.leave', 'call.state', 'call.signal', 'call.rooms', 'call.ended', 'call.transcript', 'call.pagesPolicy', 'call.setPagesPolicy']);

/**
 * チャンネルの通話の合図の op を受ける接続か（第 2 段 B1-5）。ブラウザーの接続は、会話の範囲（conversation。
 * 共有ホストのメンバー・組織の窓）でも受ける。どの通話に入れるかは op がチャンネルの people で確かめる（call.mjs の admit）。
 * 音声（/voice-ws）は voiceAllowed のまま変えない
 */
export function callSignalAllowed({ browserLevel, op } = {}) {
  if (!CALL_SIGNAL_OPS.has(op)) return false;
  return browserLevel === undefined || browserLevel === 'remote' || browserLevel === 'conversation';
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
