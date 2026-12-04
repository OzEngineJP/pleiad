// 窓が OS で前面にあるかを、画面（preload の plyDesktop.windowFront）へ知らせる。
// 基準は windowInFront（desktop/notifications.cjs）と同じ。通知の「見ている」と、ホストへ送る在席の両方がこれを使う。
// focus・blur・最小化・復元・表示・非表示ですぐ送り、前面の窓を読める OS では、別の窓が前に出た変化を拾うために短い間隔でも見る。
const { windowInFront } = require('./notifications.cjs');

const EVENTS = ['focus', 'blur', 'minimize', 'restore', 'show', 'hide', 'maximize', 'unmaximize'];
const CHANGED = 'pleiad:window-front-changed';

function watchWindowFront(win, { foreground = null, pollMs = 1000, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let last = null, timer = null, disposed = false;
  const now = () => { try { return windowInFront(win, foreground); } catch { return false; } };
  const check = () => {
    if (disposed) return last === true;
    if (!win || win.isDestroyed()) { dispose(); return false; }
    const next = now();
    if (next !== last) {
      last = next;
      try { win.webContents.send(CHANGED, next); } catch { /* 読み込み中・閉じる途中は、次の確認で送り直す */ last = null; }
    }
    return next;
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (timer) clearTimer(timer);
    timer = null;
    try { for (const name of EVENTS) win.removeListener(name, check); } catch { /* 窓が先に壊れた */ }
  }
  for (const name of EVENTS) win.on(name, check);
  // 読み込み直した画面は初期値を get で読むが、読み込みの前に送った分は届かないので、終わったら送り直す
  win.webContents?.on?.('did-finish-load', () => { last = null; check(); });
  win.once?.('closed', dispose);
  if (foreground && pollMs > 0) { timer = setTimer(check, pollMs); timer.unref?.(); }
  return { get: () => (disposed ? false : now()), check, dispose };
}

module.exports = { watchWindowFront, FRONT_CHANGED: CHANGED };
