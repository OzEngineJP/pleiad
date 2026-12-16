'use strict';
// 入力デスクトップの判定（docs/specs/desktop.md の `locked`）。Default 以外はロック画面か UAC の安全なデスクトップ。
// Screen-saver では、見えている窓へ WM_CLOSE を送ってから Default へ戻るのを待つ。

const DEFAULT_DESKTOP = 'default';
const SCREEN_SAVER_DESKTOP = 'screen-saver';
const SCREEN_SAVER_WAIT_MS = 5_000;
const SCREEN_SAVER_POLL_MS = 100;
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createDesktopState({ win32, sleep = defaultSleep, screenSaverWaitMs = SCREEN_SAVER_WAIT_MS, screenSaverPollMs = SCREEN_SAVER_POLL_MS }) {
  function read() {
    const { name, error } = win32.inputDesktop();
    if (name !== null) {
      const lower = name.toLowerCase();
      return { locked: lower !== DEFAULT_DESKTOP, name, screenSaver: lower === SCREEN_SAVER_DESKTOP };
    }
    // 開けないのはロック画面（Winlogon）で起きる。アクセス拒否以外の失敗は、確かめられないだけなので止めない
    return { locked: error === win32.ERROR_ACCESS_DENIED, name: null, screenSaver: false };
  }

  /** @returns {{ locked: boolean, name: string|null, screenSaver: boolean }} */
  function check() {
    return read();
  }

  /**
   * Screen-saver の見えている窓を閉じ、入力デスクトップが Default へ戻るのを短く待つ。
   * Screen-saver のままなら closeFailed。Winlogon などへ移ったときはロック画面として扱う。
   */
  async function dismissScreenSaver() {
    const before = read();
    if (!before.screenSaver) return before;
    try { win32.closeScreenSaver?.(); } catch { /* 成否は入力デスクトップで判断する */ }
    let state = read();
    const attempts = Math.max(0, Math.ceil(screenSaverWaitMs / screenSaverPollMs));
    // 切り替わる途中は inputDesktop が一時的に開けないことがある。アクセス拒否（ロック）以外の読めなさも、Default へ戻るまで待つ
    const waiting = s => s.screenSaver || (s.name === null && !s.locked);
    for (let i = 0; waiting(state) && i < attempts; i += 1) {
      await sleep(screenSaverPollMs);
      state = read();
    }
    if (state.name?.toLowerCase() === DEFAULT_DESKTOP) return { ...state, locked: false, closeFailed: false };
    if (state.screenSaver) return { ...state, locked: true, closeFailed: true };
    return { ...state, locked: true, closeFailed: false };
  }

  return { check, dismissScreenSaver };
}

module.exports = { createDesktopState };
