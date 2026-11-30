// Plus のブラウザーが張るホストの接続（web/plus-host-transport.mjs の plusHost）を、入口の「接続の状態」と開始・片付けにつなぐ。
// 再接続・ホストの選び方・承認・版の確かめは plusHost が持つ。ここは、その状態を入口の一行（web/connection-status.mjs）に写し、
// 会話や Channels の画面に入るときに 1 回だけ接続を始め、画面を閉じるときに接続を片付けるだけ。

/** 待っても戻らない状態（connection-status の STOP_STATES の語に写す。文言は app.remoteStop.*） */
const HELD = {
  'sign-in-required': 'signed-out', 'access-denied': 'blocked',
  'approval-required': 'reapprove', 'approval-waiting': 'reapprove', 'version-mismatch': 'update',
};
/** つなぐ途中。まだ「切れた」とは言わない */
const PENDING = new Set(['idle', 'loading-hosts', 'connecting']);

/**
 * @param {object} o
 * @param {any} o.plusHost  createClientTransport が返す、Plus のホストの接続
 * @param {ReturnType<typeof import('./connection-status.mjs').createConnectionStatus>} o.connStatus
 * @param {() => void} o.offline  つながっていない状態に入った（画面の「切れている」の印と、承認の待ちの片付け）
 * @param {() => void} o.online   つながった
 * @param {(status: any) => void} o.versionMismatch  ホストの protocolVersion が合わない（1 回の不一致につき 1 回）
 */
export function createPlusHostLink({ plusHost, connStatus, offline, online, versionMismatch }) {
  let down = false;
  let mismatched = false;

  function apply(status) {
    const { state } = status;
    if (state === 'ready') {
      down = false; mismatched = false;
      connStatus.setRemoteState(null);
      connStatus.opened();
      online();
      return;
    }
    if (PENDING.has(state)) return;
    connStatus.setRemoteState(HELD[state] ?? (state === 'host-offline' ? 'host-offline' : null));
    if (state === 'version-mismatch' && !mismatched) {
      mismatched = true;
      versionMismatch(status);
    }
    if (down) return;
    // 一度も開かなかった接続として数えない（数えると、Plus の入口に無い HTTP の確かめが走る）
    down = true;
    offline();
    connStatus.opened();
    connStatus.closed();
  }

  const stopStatus = plusHost.subscribeStatus(apply);

  return {
    /** 会話・Channels の画面に入ったとき。つなぐのは未接続のときだけ（connect() は今の接続を作り直すため、つながっている間に呼ばない） */
    enter() {
      if (plusHost.status.state === 'idle') void plusHost.connect().catch(console.error);
    },
    dispose() {
      stopStatus();
      plusHost.close();
    },
  };
}
