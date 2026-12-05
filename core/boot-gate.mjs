// 起動の途中で届いた MCP の呼び出しを、準備が終わるまで保留する門。
//
// デスクトップの更新でサーバーが入れ替わるとき、保持役が生かしている CLI は同じ URL（ポート・トークン）を叩き続ける。
// 新しいサーバーは、重い起動の段（会話・タスク・worktree の読み込み）より前に待ち受けを始め、
// 付け直したターンの口（会話ごとの MCP の束縛）を戻し終えるまで、届いた呼び出しを断らずに待たせる。
// CLI の MCP クライアントは、一度つなぎ損ねた HTTP の MCP をその run の間は再接続しないので、
// つなぎ損ねさせない（ECONNREFUSED も 503 も返さない）のがこの門の役目。
//
//   hold(res)   開くまで待つ。'open'（開いた）・'timeout'（上限を過ぎた。呼び出し側が失敗を返す）・'gone'（呼び出した側が先に切った）
//   open()      準備が終わった（何度呼んでもよい）
export const MCP_HOLD_MS = 120_000;

export function createBootGate({ holdMs = MCP_HOLD_MS, now = Date.now } = {}) {
  const createdAt = now();
  let opened = false;
  let openedAfter = null;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const stats = { held: 0, timedOut: 0, gone: 0 };

  return {
    get isOpen() { return opened; },
    /** 開いた（open の呼び出しまでの）ms。まだなら null */
    get openedAfterMs() { return openedAfter; },
    stats: () => ({ ...stats }),
    open() {
      if (opened) return;
      opened = true;
      openedAfter = now() - createdAt;
      release('open');
    },
    async hold(res) {
      if (opened) return 'open';
      if (res.destroyed) return 'gone';
      stats.held += 1;
      let timer;
      let onClose;
      const outcome = await Promise.race([
        wait,
        new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), holdMs); }),
        new Promise(resolve => { onClose = () => resolve('gone'); res.once('close', onClose); }),
      ]);
      clearTimeout(timer);
      res.off('close', onClose);
      if (outcome === 'timeout') stats.timedOut += 1;
      else if (outcome === 'gone') stats.gone += 1;
      return outcome;
    },
  };
}
