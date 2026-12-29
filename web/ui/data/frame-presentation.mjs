import { desktopBridge } from '../../shell-bridge.mjs';
import { createFrameTheme } from '../../frame-bridge.mjs';
import { forgetLang, lang as uiLang, rememberLang, resolveClientLocale } from '../../i18n.mjs';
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
    state,
    resolveLocale = resolveClientLocale,
    remember = rememberLang,
    forget = forgetLang,
    getLang = () => uiLang,
    reload = () => location.reload(),
  } = dependencies;

  const { applyTheme, savedTheme, initTheme, watchShellTheme } = createFrameTheme({
    onChange: (theme) => { if (runtime.hostCaps?.browserUnify) updatePanelEnvironment(theme); },
  });

  // ---------------------------------------------------------------- 言語
  // 設定値（auto|ja|en）はサーバーの prefs.json に置く。ready と prefs イベントで届く。
  // ローカルはサーバーが解決した言語に合わせる。Plus のブラウザー版・スマホのアプリは、ホストが auto（explicit === false）なら
  // 見る側の言語のままにし、ホストで明示的に選ばれているときだけ合わせる。今の画面と違えば写し（localStorage）を直して読み直す。
  // 途中で文言を差し替える経路は持たない（読み直せば全部が確実にその言語になる）。

  state.locale = { setting: "auto", lang: getLang() };

  /** サーバーから届いた言語を受ける。読み直すなら true */
  function applyLocale(info) {
    const resolved = resolveLocale(info);
    if (!resolved) return false;
    state.locale = { setting: resolved.setting, lang: resolved.lang };
    if (!resolved.followHost) {
      // ホストが auto で見る側の言語を使う。以前の写し（自動保存・以前選んでいた言語）を消し、今の画面と違えば読み直す
      if (forget() && resolved.lang !== getLang()) { reload(); return true; }
      return false;
    }
    // 写しを書けないとき（保存が禁止されている）は読み直しても同じ言語で始まるので、読み直さない（繰り返さないため）
    const source = info.explicit === false ? 'auto' : 'explicit';
    if (remember(resolved.lang, source) && resolved.lang !== getLang()) { reload(); return true; }
    return false;
  }

  // ---------------------------------------------------------------- 窓の上端（デスクトップ版）
  // 閉じる・最小化のボタンは OS が描くので、地（帯の右端の面）と記号（本文の字）の色を今の配色から読んで送る。
  // 地は脇の開閉・設定・プレビュー・窓の幅でも変わる（style.css の --surface-bar-end）。どの条件で何色かは CSS だけが決め、
  // ここは解決した結果を読むだけ。tokens.css の値も二重に持たない。同じ色は送り直さない
  function watchTitleBar() {
    const desktop = desktopBridge(window);
    const colors = document.querySelector('.titlebar > .modal-title-colors');
    if (colors && desktop?.setTitleBar && desktop.platform !== 'darwin') {
      watchModalTitleBar({ document, window, colors, send: value => desktop.setTitleBar(value) });
    }
  }

  return {
    applyTheme, savedTheme, initTheme, watchShellTheme, applyLocale,
    watchTitleBar
  };
}
