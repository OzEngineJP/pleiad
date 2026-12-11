// チャンネルの通話（C1）の合図の中身の確かめ。部屋（room.mjs）が offer・answer・ice を宛先へ渡す前に通す。
// ホストは SDP を解かずに運ぶだけだが、形の悪いもの・大きすぎるものは相手のブラウザーへ届く前に断る（docs/specs/host.md「チャンネルの通話」）。
//   SDP   12000 字まで。v=0 で始まり、行は CRLF（LF も受ける）。制御文字は入れない。
//         m 行は声 1・映像 2（カメラと画面共有）までの 3 本まで。audio・video のほかの種類は受けない。
//   候補  candidate は 2048 字まで（空は「候補の終わり」）。sdpMid は 64 字まで、sdpMLineIndex は m 行の数の内。

export const SDP_MAX = 12000;
export const CANDIDATE_MAX = 2048;
export const MID_MAX = 64;
export const UFRAG_MAX = 256;
/** m 行の上限（種類ごと）。声 1・映像はカメラと画面共有の 2 */
export const M_LINES = Object.freeze({ audio: 1, video: 2 });
export const M_LINES_MAX = M_LINES.audio + M_LINES.video;

export class SignalError extends Error {
  constructor(reason) {
    super(`bad signal: ${reason}`);
    this.name = 'SignalError';
    this.reason = reason;
  }
}

// CR・LF・TAB のほかの制御文字（と DEL）
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * SDP（offer・answer の本文）を確かめる。正しければ m 行の種類の数を返し、だめなら SignalError を投げる。
 * @param {unknown} sdp
 * @returns {{ audio: number, video: number }}
 */
export function checkSdp(sdp) {
  if (typeof sdp !== 'string' || !sdp) throw new SignalError('sdp-missing');
  if (sdp.length > SDP_MAX) throw new SignalError('sdp-too-long');
  if (CONTROL.test(sdp)) throw new SignalError('sdp-control');
  if (!sdp.startsWith('v=0')) throw new SignalError('sdp-version');
  const counts = { audio: 0, video: 0 };
  for (const line of sdp.split(/\r?\n/)) {
    if (!line.startsWith('m=')) continue;
    const kind = line.slice(2).split(' ', 1)[0];
    if (!Object.hasOwn(M_LINES, kind)) throw new SignalError('sdp-media-kind');
    counts[kind] += 1;
    if (counts[kind] > M_LINES[kind]) throw new SignalError('sdp-media-count');
  }
  if (counts.audio + counts.video === 0) throw new SignalError('sdp-no-media');
  return counts;
}

/**
 * ICE の候補（RTCIceCandidateInit の形）を確かめ、運ぶ欄だけの写しを返す。だめなら SignalError を投げる。
 * @param {unknown} c
 * @returns {{ candidate: string, sdpMid: string|null, sdpMLineIndex: number|null, usernameFragment?: string|null }}
 */
export function checkCandidate(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new SignalError('candidate-missing');
  const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment } = /** @type {any} */ (c);
  if (typeof candidate !== 'string') throw new SignalError('candidate-missing');
  if (candidate.length > CANDIDATE_MAX) throw new SignalError('candidate-too-long');
  if (/[\r\n]/.test(candidate) || CONTROL.test(candidate)) throw new SignalError('candidate-control');
  // 空は「候補の終わり」。それ以外は a=candidate の値（candidate: で始まる）
  if (candidate && !candidate.startsWith('candidate:')) throw new SignalError('candidate-form');
  if (sdpMid !== null && !(typeof sdpMid === 'string' && sdpMid.length <= MID_MAX && !CONTROL.test(sdpMid) && !/[\r\n]/.test(sdpMid))) throw new SignalError('candidate-mid');
  if (sdpMLineIndex !== null && !(Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0 && sdpMLineIndex < M_LINES_MAX)) throw new SignalError('candidate-index');
  if (usernameFragment !== undefined && usernameFragment !== null
    && !(typeof usernameFragment === 'string' && usernameFragment.length <= UFRAG_MAX && !CONTROL.test(usernameFragment) && !/[\r\n]/.test(usernameFragment))) throw new SignalError('candidate-ufrag');
  return { candidate, sdpMid, sdpMLineIndex, ...(usernameFragment !== undefined ? { usernameFragment } : {}) };
}
