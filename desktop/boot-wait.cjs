// 起動で、サーバーの ready を待つ（desktop/main.cjs の boot）。
// 起動の速さは PC の混み具合と、前の起動から拾うもの（付け直すターン・外部 MCP・pleiad_shell のジョブ）の数で大きく変わる。
// 以前は 60 秒の固定の上限で、越えると「起動に失敗しました」を出して終わっていた（更新の直後、重い PC で 63 秒掛かり、開かなかった）。
// 今は:
//   - サーバーが生きている間は待ち続ける（上限 limitMs は、固まったときの保険。既定 10 分 + α。パイプの経路は server-boot.cjs の上限が先に来る）
//   - slowMs（60 秒）を過ぎたら notice で「まだ起動中」を知らせ、待つ・ログを開く・やめるを選べる。待つなら renoticeMs 後にまた知らせる
//   - ready が届いたら、出している知らせを閉じる（signal の中断。dialog.showMessageBox の signal）
//   - 利用者がやめたら code 'cancelled'（main はダイアログを出さずに終わる。パイプのサーバーは止めない）
// 戻り値 { promise, nudge }。promise は { message（ready）, elapsedMs } で解ける。nudge() は今すぐ知らせを出す（二重起動で前に出すとき）
const { SERVER_START_TIMEOUT_MS } = require('./server-boot.cjs');

const SLOW_NOTICE_MS = 60_000;
const RENOTICE_MS = 2 * 60_000;
/** main の待ちの上限。パイプの経路は server-boot.cjs の上限（ログの末尾つき）が先に来るよう、少し長く */
const BOOT_LIMIT_MS = SERVER_START_TIMEOUT_MS + 30_000;

const codedError = (message, code) => Object.assign(new Error(message), code ? { code } : {});

/**
 * @param messages        サーバーの message の受け手（desktop/worker-messages.cjs）。type: 'ready' を待つ
 * @param worker          'exit' を出すもの（utilityProcess か、パイプの包み）
 * @param connect         signal => Promise（パイプの経路で付け直す・起こす。utilityProcess の経路は null）
 * @param onConnected     connect が済んだとき（記録用）
 * @param notice          ({ elapsedMs, signal }) => Promise<'wait' | 'quit' | null>。null は知らせを出さない
 * @param describeError   connect の失敗を利用者向けの文にする
 * @param exitMessage     () => 文。起動の前にサーバーが終わったとき
 * @param timeoutMessage  () => 文。上限を越えたとき
 */
function waitForServerReady({ messages, worker, connect = null, onConnected = () => {}, notice = null, describeError = error => error?.message ?? String(error),
  exitMessage = () => 'the server exited during startup', timeoutMessage = () => 'the server did not come up in time',
  slowMs = SLOW_NOTICE_MS, renoticeMs = RENOTICE_MS, limitMs = BOOT_LIMIT_MS, setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now() }) {
  const startedAt = now();
  // 待ちが済んだ（ready・失敗・やめた）: 出している知らせを閉じ、connect の待ちをやめる
  const done = new AbortController();
  let settled = false, noticing = false, slowTimer = null, limitTimer = null;
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  const finish = (settle, value) => {
    if (settled) return;
    settled = true;
    clearTimer(limitTimer);
    clearTimer(slowTimer);
    messages.off('message', onReady);
    done.abort();
    settle(value);
  };
  const fail = error => finish(reject, error);
  function onReady(message) { if (message?.type === 'ready') finish(resolve, { message, elapsedMs: now() - startedAt }); }
  const arm = ms => { clearTimer(slowTimer); slowTimer = settled ? null : setTimer(showNotice, ms); };
  function showNotice() {
    slowTimer = null;
    if (settled || noticing || !notice) return;
    noticing = true;
    Promise.resolve()
      .then(() => notice({ elapsedMs: now() - startedAt, signal: done.signal }))
      .then(choice => {
        noticing = false;
        if (settled) return;
        if (choice === 'quit') fail(codedError('stopped waiting for the server', 'cancelled'));
        else arm(renoticeMs);
      }, () => { noticing = false; arm(renoticeMs); });
  }
  messages.on('message', onReady);
  limitTimer = setTimer(() => fail(codedError(timeoutMessage(), 'timeout')), limitMs);
  arm(slowMs);
  worker.once('exit', () => { if (!settled) fail(codedError(exitMessage(), 'exited')); });
  // パイプの経路は、ここで付け直す・起こす（message の受け手は付けた後。つながった直後に最新の ready が届く）
  if (connect) {
    Promise.resolve()
      .then(() => connect(done.signal))
      .then(result => { if (!settled) onConnected(result); },
        error => fail(error?.code === 'cancelled' ? error : codedError(describeError(error), error?.code)));
  }
  return {
    promise,
    nudge() { if (!settled && !noticing) { clearTimer(slowTimer); showNotice(); } },
  };
}

module.exports = { waitForServerReady, SLOW_NOTICE_MS, RENOTICE_MS, BOOT_LIMIT_MS };
