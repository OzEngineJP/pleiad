// 画面の取り込み（getDisplayMedia）の口を、セッションごとに 1 つにまとめる。
// Electron はセッションに setDisplayMediaRequestHandler を 1 つしか持てない。使う所は 2 つある:
//   system-audio: ノートテイカーの PC の音（desktop/system-audio.cjs）。主画面＋loopback。映像と音の両方を求める要求だけ
//   call-share:   チャンネルの通話の画面共有（web/call/）。自前の選ぶ画面（決定 24）で選んだ画面か窓だけ。音は送らない
// どちらも、画面が直前に開けた数秒の間の 1 回だけ答える。開けていない要求・ほかの枠からの要求は断る（空で答える）。
// 開けられるのは 1 つずつ（後から開けた方が勝つ）。答えたら閉じる。

/**
 * @param {object} o
 * @param {{ setDisplayMediaRequestHandler(fn: Function): void }} o.session
 * @param {() => number} [o.now]
 * @param {(line: string) => void} [o.log]
 */
function createDisplayMedia({ session, now = Date.now, log = () => {} }) {
  /** @type {null | { purpose: string, until: number, accepts(request: any): boolean, answer(request: any): Promise<object> | object }} */
  let slot = null;
  const live = () => (slot && slot.until > now() ? slot : null);

  session.setDisplayMediaRequestHandler((request, callback) => {
    const arm = live();
    // 1 回で閉じる（同じ許しで 2 本目は取らせない）
    slot = null;
    if (!arm || !arm.accepts(request)) { callback({}); return; }
    Promise.resolve()
      .then(() => arm.answer(request))
      .then(answer => callback(answer && answer.video ? answer : {}))
      .catch(error => { log(`display media (${arm.purpose}): ${error?.message ?? error}`); callback({}); });
  });

  return {
    /** 数秒だけ開ける。accepts で要求を確かめ、answer が { video, audio? } を返す */
    arm(purpose, { ms, accepts, answer }) {
      slot = { purpose, until: now() + ms, accepts, answer };
    },
    /** いま開いているか（purpose を渡せばその用途で） */
    armed(purpose) {
      const arm = live();
      return Boolean(arm) && (!purpose || arm.purpose === purpose);
    },
    disarm(purpose) { if (!purpose || slot?.purpose === purpose) slot = null; },
    /** 権限の要求のうち、開いている間の画面の取り込み（getDisplayMedia は media で種類が空になる）を通すか */
    allowsPermission(permission, details, purpose) {
      return this.armed(purpose) && permission === 'media' && Array.isArray(details?.mediaTypes) && details.mediaTypes.length === 0;
    },
  };
}

/** 通話のマイク・カメラ（getUserMedia）。種類が audio・video だけなら通す（画面の取り込みは種類が空になり、ここでは通さない） */
function userMediaOnly(permission, details) {
  return permission === 'media' && Array.isArray(details?.mediaTypes) && details.mediaTypes.length > 0
    && details.mediaTypes.every(type => type === 'audio' || type === 'video');
}

module.exports = { createDisplayMedia, userMediaOnly };
