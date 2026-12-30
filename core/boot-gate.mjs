// 起動の途中で届いた MCP の呼び出しを、準備が終わるまで保留する門。
//
// デスクトップの更新でサーバーが入れ替わるとき、保持役が生かしている CLI は同じ URL（ポート・トークン）を叩き続ける。
// 新しいサーバーは、データ置き場の鍵を待つ間も、重い起動の段（会話・タスク・worktree の読み込み）の間も待ち受けを続け、
// 付け直したターンの口（会話ごとの MCP の束縛）を戻し終えるまで、届いた呼び出しを断らずに待たせる。
// Claude Code は再接続を試すが、先に失敗を受けたモデルがターンを終えることがある。
// 接続を維持したまま、付け直しが済んでから答える。
//
//   hold(res)   開くまで待つ。'open'（開いた）・'timeout'（上限を過ぎた。呼び出し側が失敗を返す）・
//               'full'（同時に保留している数が maxHeld。待たせずすぐ失敗を返す）・'gone'（呼び出した側が先に切った）
//   open()      準備が終わった（何度呼んでもよい）
// 保留はトークンを確かめる前に行う（付け直したターンのトークンは付け直しの後でないと分からない）ので、同時の数に上限を置く。
// 保留の時間の上限は、context の口の REOPEN_WAIT_MS（120 秒）と同じ
export const MCP_HOLD_MS = 120_000;
export const MCP_HOLD_MAX = 256;

export function heldPath(paths, target = '') {
  const pathname = target.split('?')[0];
  return paths.some(p => pathname === p || pathname.startsWith(p + '/'));
}

export function startingReply(res) {
  res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '5' });
  res.end(JSON.stringify({ error: 'Pleiad is starting' }));
}

export function createBootGate({ holdMs = MCP_HOLD_MS, maxHeld = MCP_HOLD_MAX, now = Date.now } = {}) {
  const createdAt = now();
  let opened = false;
  let openedAfter = null;
  let release;
  let waiting = 0;
  const wait = new Promise(resolve => { release = resolve; });
  const stats = { held: 0, timedOut: 0, gone: 0, full: 0 };

  return {
    get isOpen() { return opened; },
    /** 開いた（open の呼び出しまでの）ms。まだなら null */
    get openedAfterMs() { return openedAfter; },
    /** 今保留している数 */
    get waiting() { return waiting; },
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
      if (waiting >= maxHeld) { stats.full += 1; return 'full'; }
      stats.held += 1;
      waiting += 1;
      let timer;
      let onClose;
      const outcome = await Promise.race([
        wait,
        new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), holdMs); }),
        new Promise(resolve => { onClose = () => resolve('gone'); res.once('close', onClose); }),
      ]);
      waiting -= 1;
      clearTimeout(timer);
      res.off('close', onClose);
      if (outcome === 'timeout') stats.timedOut += 1;
      else if (outcome === 'gone') stats.gone += 1;
      return outcome;
    },
  };
}
