import { createFrameTheme } from '../../frame-bridge.mjs';
import { lang as uiLang, rememberLang } from '../../i18n.mjs';
import { watchModalTitleBar } from '../../modal-title-bar.mjs';

export function createPanelFrame(document, thread) {
  return {
    browserMenuBounds: () => document.querySelector('.bu-more')?.getBoundingClientRect(),
    browserCloseButton: () => document.querySelector('#filePreview .bu-panel-close:not([hidden])'),
    browserShortcutBlocked(except) {
      return document.body.classList.contains('settings')
        || [...document.querySelectorAll('dialog[open]')].some(dialog => dialog !== except);
    },
    worktreeLines: () => thread.querySelectorAll('.wt-line'),
    focusCompactionToggle: body => body.querySelector('[role=switch]')?.focus(),
  };
}

export function createClientFramePresentation(dependencies) {
  const {
    runtime, updatePanelEnvironment,
    state
  } = dependencies;

  const { applyTheme, savedTheme, initTheme, watchShellTheme } = createFrameTheme({
    onChange: (theme) => { if (runtime.hostCaps?.browserUnify) updatePanelEnvironment(theme); },
  });

  // ---------------------------------------------------------------- 言語
  // 設定値（auto|ja|en）はサーバーの prefs.json に置く。サーバーが OS の言語と合わせて解決した言語が画面の正本で、
  // ready と prefs イベントで届く。今の画面と違う言語が届いたら、写し（localStorage）を直して読み直す。
  // 途中で文言を差し替える経路は持たない（読み直せば全部が確実にその言語になる）。

  state.locale = { setting: "auto", lang: uiLang };

  /** サーバーから届いた言語を受ける。読み直すなら true */
  function applyLocale(info) {
    if (!info || !["ja", "en"].includes(info.lang)) return false;
    state.locale = { setting: info.setting ?? "auto", lang: info.lang };
    // 写しを書けないとき（保存が禁止されている）は読み直しても同じ言語で始まるので、読み直さない（繰り返さないため）
    if (rememberLang(info.lang) && info.lang !== uiLang) { location.reload(); return true; }
    return false;
  }

  // ---------------------------------------------------------------- 窓の上端（デスクトップ版）
  // 閉じる・最小化のボタンは OS が描くので、地（帯の右端の面）と記号（本文の字）の色を今の配色から読んで送る。
  // 地は脇の開閉・設定・プレビュー・窓の幅でも変わる（style.css の --surface-bar-end）。どの条件で何色かは CSS だけが決め、
  // ここは解決した結果を読むだけ。tokens.css の値も二重に持たない。同じ色は送り直さない
  function watchTitleBar() {
    const desktop = window.plyDesktop;
    const bar = document.querySelector('.titlebar');
    if (bar && desktop?.setTitleBar && desktop.platform !== 'darwin') {
      watchModalTitleBar({ document, window, bar, send: colors => desktop.setTitleBar(colors) });
    }
  }

  return {
    applyTheme, savedTheme, initTheme, watchShellTheme, applyLocale,
    watchTitleBar
  };
}
